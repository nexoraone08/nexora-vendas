// Edge Function: asaas-worker (v7.6) — processa a fila persistente.
// ---------------------------------------------------------------------------
// Correção C1: o webhook só GRAVA o evento e responde 200; quem aplica a
// mudança de plano é este worker, em segundo plano, lendo billing_events
// (a fila persistente no Postgres — nunca só em memória).
// - Busca eventos 'recebido' e 'falhou' com next_retry_at vencido, em ordem
//   (event_date, created_at), e aplica a máquina de estados (§4.7).
// - Estados: recebido -> processando -> processado | falhou (backoff).
// - Reprocessamento: automático (próxima varredura) e manual ({eventId}).
// - Idempotência: evento 'processado' nunca é reaplicado; asaas_event_id é
//   único; transições inválidas são registradas sem mudar o plano.
// - PAYMENT_CONFIRMED antes de SUBSCRIPTION_CREATED: reconfere a assinatura
//   na Asaas (GET /v3/subscriptions/{id}) antes de aplicar (C2).
// - PAYMENT_RECEIVED sozinho não sobe o plano: só com reconfirmação.
// - Datas de vencimento/renovação são as da Asaas (C6) — nunca calculadas.
// - Quem chama: só interno (x-internal-token == ASAAS_INTERNAL_TOKEN) ou
//   o agendador; nunca o app diretamente.

import {
  asaasFetch,
  env,
  errorResponse,
  handleCorsPreflight,
  jsonResponse,
  serviceRoleKey,
  supabaseRest,
  toCents,
} from '../_shared/asaas.ts';
import {
  checkoutSessionIdFromPayload,
  customerIdFromPayload,
  externalReferenceFromPayload,
  normalizeEmail,
  subscriptionIdFromPayload,
  uniqueOwnerId,
} from '../_shared/ownerResolution.ts';
import {
  applyBillingEvent,
  backoffMs,
  emptyBillingState,
  shouldApplyEvent,
  WORKER_MAX_ATTEMPTS,
  type BillingEventInput,
  type BillingEventType,
  type BillingState,
  type PlanId,
} from '../_shared/planLogic.ts';

type ProfileRow = {
  id: string;
  plan: string;
  plan_status: string | null;
  trial_started_at: string | null;
  trial_ends_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  next_due_date: string | null;
  cancel_at_period_end: boolean | null;
  cancel_scheduled_at: string | null;
  grace_ends_at: string | null;
  pending_plan: string | null;
  asaas_customer_id: string | null;
  asaas_subscription_id: string | null;
  last_payment_at: string | null;
  last_transition_at?: string | null;
};

type SubscriptionRow = {
  id: string;
  owner_id: string;
  plan: string;
  value_cents: number;
  status: string;
};

type BillingEventRow = {
  id: string;
  owner_id: string | null;
  asaas_event_id: string;
  event: string;
  resource_type: string | null;
  resource_id: string | null;
  asaas_customer_id: string | null;
  asaas_subscription_id: string | null;
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
  next_retry_at: string | null;
  event_date: string | null;
  created_at: string;
};

type AsaasSubscription = {
  id: string;
  customer: string;
  value?: number;
  cycle?: string;
  nextDueDate?: string;
  dateCreated?: string;
  status?: string;
  externalReference?: string;
  deleted?: boolean;
};

function profileToState(row: ProfileRow): BillingState {
  const base = emptyBillingState();
  return {
    ...base,
    plan: (row.plan === 'profissional' || row.plan === 'premium' ? row.plan : 'gratuito') as PlanId,
    planStatus: (row.plan_status || 'gratuito') as BillingState['planStatus'],
    trialStartedAt: row.trial_started_at,
    trialEndsAt: row.trial_ends_at,
    currentPeriodEnd: row.current_period_end,
    nextDueDate: row.next_due_date,
    cancelAtPeriodEnd: row.cancel_at_period_end === true,
    cancelScheduledAt: row.cancel_scheduled_at,
    graceEndsAt: row.grace_ends_at,
    pendingPlan:
      row.pending_plan === 'profissional' || row.pending_plan === 'premium'
        ? row.pending_plan
        : null,
    lastTransitionAt: row.last_transition_at || null,
  };
}

function stateToProfilePatch(state: BillingState, extra: Record<string, unknown> = {}) {
  return {
    plan: state.plan,
    plan_status: state.planStatus,
    trial_started_at: state.trialStartedAt,
    trial_ends_at: state.trialEndsAt,
    current_period_end: state.currentPeriodEnd,
    next_due_date: state.nextDueDate,
    cancel_at_period_end: state.cancelAtPeriodEnd,
    cancel_scheduled_at: state.cancelScheduledAt,
    grace_ends_at: state.graceEndsAt,
    pending_plan: state.pendingPlan,
    // Data da última transição (ordenação de eventos fora de ordem, C7).
    last_transition_at: state.lastTransitionAt,
    ...extra,
  };
}

function planFromValue(value: unknown): PlanId | null {
  const cents = toCents(value);
  if (cents === 1990) return 'profissional';
  if (cents === 2990) return 'premium';
  return null;
}

/** nextDueDate (AAAA-MM-DD) vira fim do ciclo (fim do dia, ISO). */
function dueDateToPeriodEnd(nextDueDate: string | null | undefined): string | null {
  if (!nextDueDate) return null;
  const d = new Date(nextDueDate + 'T23:59:59.999Z');
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

type AsaasCustomer = {
  id: string;
  email?: string;
  externalReference?: string;
};

async function fetchAsaasCustomer(customerId: string): Promise<AsaasCustomer | null> {
  const res = await asaasFetch<AsaasCustomer>(
    `/customers/${encodeURIComponent(customerId)}`,
    'GET'
  );
  return res.ok ? res.data : null;
}

/**
 * Resolve o dono do evento (v7.6). Fato real em sandbox (2026-12-12):
 * eventos de checkout chegavam identificados, mas os de assinatura e
 * pagamento ficavam
 * owner_id NULO -> "owner_not_found": o externalReference não vem nesses
 * payloads e customer/subscription ainda não estavam em
 * profiles/subscriptions. Ordem segura das vias (nunca adivinhar entre
 * contas: candidato ambíguo é descartado):
 *  a. externalReference do payload (= user.id);
 *  b. payment.checkoutSession / checkout.id -> profiles.asaas_checkout_id;
 *  c. evento irmão já identificado (owner_id não nulo) com o mesmo
 *     asaas_customer_id, asaas_subscription_id ou checkoutSession;
 *  d. asaas_customer_id -> profiles; asaas_subscription_id -> subscriptions;
 *  e. reconfirmar assinatura e cliente na Asaas: externalReference da
 *     assinatura, ou e-mail do cliente batendo com exatamente um profile.
 */
async function resolveOwnerId(ev: BillingEventRow): Promise<string | null> {
  const payload = ev.payload || {};
  const customerId = ev.asaas_customer_id || customerIdFromPayload(payload);
  const subscriptionId = ev.asaas_subscription_id || subscriptionIdFromPayload(payload);
  const checkoutSessionId =
    checkoutSessionIdFromPayload(payload) ||
    (ev.resource_type === 'checkout' ? ev.resource_id : null);

  // a) externalReference do checkout/assinatura/pagamento = user.id.
  const extRef = externalReferenceFromPayload(payload);
  if (extRef) return extRef;

  // b) checkoutSession -> profiles.asaas_checkout_id (salvo na criação
  //    do Checkout; é a via principal do PAYMENT_CONFIRMED).
  if (checkoutSessionId) {
    const res = await supabaseRest<Array<{ id: string }>>('profiles', {
      service: true,
      query: `select=id&asaas_checkout_id=eq.${encodeURIComponent(checkoutSessionId)}&limit=2`,
    });
    if (res.ok && res.data) {
      const owner = uniqueOwnerId(res.data.map((row) => row.id));
      if (owner) return owner;
    }
  }

  // c) Evento irmão já identificado: mesmo customer, mesma assinatura ou
  //    mesmo checkoutSession (ex.: o CHECKOUT_PAID da mesma compra).
  const siblingConditions: string[] = [];
  if (customerId) {
    siblingConditions.push(`asaas_customer_id.eq.${encodeURIComponent(customerId)}`);
  }
  if (subscriptionId) {
    siblingConditions.push(`asaas_subscription_id.eq.${encodeURIComponent(subscriptionId)}`);
  }
  if (checkoutSessionId) {
    const encoded = encodeURIComponent(checkoutSessionId);
    siblingConditions.push(
      `resource_id.eq.${encoded}`,
      `payload->payment->>checkoutSession.eq.${encoded}`,
      `payload->checkout->>id.eq.${encoded}`
    );
  }
  if (siblingConditions.length > 0) {
    const res = await supabaseRest<Array<{ owner_id: string | null }>>('billing_events', {
      service: true,
      query:
        `select=owner_id&owner_id=not.is.null&id=neq.${encodeURIComponent(ev.id)}` +
        `&or=(${siblingConditions.join(',')})&limit=20`,
    });
    if (res.ok && res.data) {
      const owner = uniqueOwnerId(res.data.map((row) => row.owner_id));
      if (owner) return owner;
    }
  }

  // d) Vínculos já gravados: customer -> profiles, assinatura -> subscriptions.
  if (customerId) {
    const res = await supabaseRest<Array<{ id: string }>>('profiles', {
      service: true,
      query: `select=id&asaas_customer_id=eq.${encodeURIComponent(customerId)}&limit=2`,
    });
    if (res.ok && res.data) {
      const owner = uniqueOwnerId(res.data.map((row) => row.id));
      if (owner) return owner;
    }
  }
  if (subscriptionId) {
    const res = await supabaseRest<Array<{ owner_id: string }>>('subscriptions', {
      service: true,
      query: `select=owner_id&asaas_subscription_id=eq.${encodeURIComponent(subscriptionId)}&limit=2`,
    });
    if (res.ok && res.data) {
      const owner = uniqueOwnerId(res.data.map((row) => row.owner_id));
      if (owner) return owner;
    }
  }

  // e) Reconfirmar na Asaas: assinatura (externalReference) e cliente
  //    (e-mail batendo com exatamente um profile; ambíguo não adivinha).
  let asaasCustomerId = customerId;
  if (subscriptionId) {
    const asaasSub = await fetchAsaasSubscription(subscriptionId);
    if (asaasSub) {
      if (typeof asaasSub.externalReference === 'string' && asaasSub.externalReference) {
        return asaasSub.externalReference;
      }
      if (!asaasCustomerId && asaasSub.customer) asaasCustomerId = asaasSub.customer;
    }
  }
  if (asaasCustomerId) {
    const asaasCustomer = await fetchAsaasCustomer(asaasCustomerId);
    const email = normalizeEmail(asaasCustomer?.email);
    if (email) {
      const res = await supabaseRest<Array<{ id: string }>>('profiles', {
        service: true,
        query: `select=id&email=ilike.${encodeURIComponent(email)}&limit=2`,
      });
      if (res.ok && res.data) {
        const owner = uniqueOwnerId(res.data.map((row) => row.id));
        if (owner) return owner;
      }
    }
  }
  return null;
}

async function loadProfile(userId: string): Promise<ProfileRow | null> {
  const res = await supabaseRest<ProfileRow[]>('profiles', {
    service: true,
    query: `select=id,plan,plan_status,trial_started_at,trial_ends_at,current_period_start,current_period_end,next_due_date,cancel_at_period_end,cancel_scheduled_at,grace_ends_at,pending_plan,asaas_customer_id,asaas_subscription_id,last_payment_at&id=eq.${userId}`,
  });
  return res.ok && res.data && res.data[0] ? res.data[0] : null;
}

async function fetchAsaasSubscription(
  subscriptionId: string
): Promise<AsaasSubscription | null> {
  const res = await asaasFetch<AsaasSubscription>(
    `/subscriptions/${encodeURIComponent(subscriptionId)}`,
    'GET'
  );
  return res.ok ? res.data : null;
}

async function upsertSubscriptionRow(
  ownerId: string,
  asaas: AsaasSubscription,
  status: string
): Promise<void> {
  const plan = planFromValue(asaas.value);
  if (!plan) return; // Valor desconhecido: não inventa plano.
  const body = {
    owner_id: ownerId,
    asaas_customer_id: asaas.customer,
    asaas_subscription_id: asaas.id,
    plan,
    value_cents: toCents(asaas.value),
    cycle: asaas.cycle || 'MONTHLY',
    status,
    current_period_end: dueDateToPeriodEnd(asaas.nextDueDate || null),
    next_due_date: asaas.nextDueDate || null,
  };
  // Upsert por asaas_subscription_id (único): sem duplicar.
  const existing = await supabaseRest<Array<{ id: string }>>('subscriptions', {
    service: true,
    query: `select=id&asaas_subscription_id=eq.${encodeURIComponent(asaas.id)}&limit=1`,
  });
  if (existing.ok && existing.data && existing.data[0]) {
    await supabaseRest('subscriptions', {
      service: true,
      method: 'PATCH',
      query: `id=eq.${existing.data[0].id}`,
      body,
    });
  } else {
    await supabaseRest('subscriptions', {
      service: true,
      method: 'POST',
      body,
    });
  }
}

async function processEvent(ev: BillingEventRow): Promise<{ applied: boolean; note: string }> {
  const now = new Date();
  const payload = ev.payload || {};
  const event = ev.event as BillingEventType;

  // Resolve o dono do evento (nunca confia em user_id vindo do corpo cru).
  let ownerId = ev.owner_id;
  if (!ownerId) {
    ownerId = await resolveOwnerId(ev);
    if (ownerId) {
      await supabaseRest('billing_events', {
        service: true,
        method: 'PATCH',
        query: `id=eq.${ev.id}`,
        body: { owner_id: ownerId },
      });
    }
  }
  if (!ownerId) throw new Error('owner_not_found: não consegui identificar o usuário do evento');

  const profile = await loadProfile(ownerId);
  if (!profile) throw new Error('profile_not_found: usuário sem perfil no banco');

  // v7.4/T17 + v7.6: ao resolver o dono, grava o vínculo
  // customer/assinatura no profile (qualquer evento, não só
  // CHECKOUT_PAID) para os próximos eventos resolverem direto pelas
  // vias d/c. Não sobe plano aqui — só vínculo.
  const linkPatch: Record<string, unknown> = {};
  const eventCustomerId = ev.asaas_customer_id || customerIdFromPayload(payload);
  const eventSubscriptionId =
    ev.asaas_subscription_id || subscriptionIdFromPayload(payload);
  if (eventCustomerId && profile.asaas_customer_id !== eventCustomerId) {
    linkPatch.asaas_customer_id = eventCustomerId;
  }
  if (eventSubscriptionId && profile.asaas_subscription_id !== eventSubscriptionId) {
    linkPatch.asaas_subscription_id = eventSubscriptionId;
  }
  if (Object.keys(linkPatch).length > 0) {
    await supabaseRest('profiles', {
      service: true,
      method: 'PATCH',
      query: `id=eq.${ownerId}`,
      body: linkPatch,
    });
    if (typeof linkPatch.asaas_customer_id === 'string') {
      profile.asaas_customer_id = linkPatch.asaas_customer_id;
    }
    if (typeof linkPatch.asaas_subscription_id === 'string') {
      profile.asaas_subscription_id = linkPatch.asaas_subscription_id;
    }
  }
  const state = profileToState(profile);

  const subPayload = (payload.subscription || {}) as Record<string, unknown>;
  const paymentPayload = (payload.payment || {}) as Record<string, unknown>;

  // Plano e datas da assinatura: prefere a tabela subscriptions (já registrada),
  // depois o payload do evento, depois reconfirmação na Asaas quando preciso.
  let plan: PlanId | null = null;
  let currentPeriodEnd: string | null = null;
  let nextDueDate: string | null = null;
  let asaasSubscription: AsaasSubscription | null = null;

  const subscriptionId = ev.asaas_subscription_id || (typeof subPayload.id === 'string' ? subPayload.id : null);
  if (subscriptionId) {
    const subRow = await supabaseRest<SubscriptionRow[]>('subscriptions', {
      service: true,
      query: `select=id,owner_id,plan,value_cents,status&asaas_subscription_id=eq.${encodeURIComponent(subscriptionId)}&limit=1`,
    });
    if (subRow.ok && subRow.data && subRow.data[0]) {
      plan = subRow.data[0].plan as PlanId;
    }
  }
  if (!plan) plan = planFromValue(subPayload.value ?? paymentPayload.value);
  nextDueDate =
    (typeof subPayload.nextDueDate === 'string' ? subPayload.nextDueDate : null) ||
    (typeof paymentPayload.dueDate === 'string' ? paymentPayload.dueDate : null);
  currentPeriodEnd = dueDateToPeriodEnd(nextDueDate);

  // SUBSCRIPTION_CREATED / UPDATED: registra a assinatura (sem subir o plano).
  if (event === 'SUBSCRIPTION_CREATED' || event === 'SUBSCRIPTION_UPDATED') {
    if (subscriptionId) {
      asaasSubscription = await fetchAsaasSubscription(subscriptionId);
      if (asaasSubscription) {
        await upsertSubscriptionRow(
          ownerId,
          asaasSubscription,
          event === 'SUBSCRIPTION_CREATED' ? 'ativa' : 'ativa'
        );
        plan = planFromValue(asaasSubscription.value) || plan;
        nextDueDate = asaasSubscription.nextDueDate || nextDueDate;
        currentPeriodEnd = dueDateToPeriodEnd(nextDueDate);
        await supabaseRest('profiles', {
          service: true,
          method: 'PATCH',
          query: `id=eq.${ownerId}`,
          body: {
            asaas_subscription_id: asaasSubscription.id,
            asaas_customer_id: asaasSubscription.customer,
            next_due_date: nextDueDate,
            current_period_end: currentPeriodEnd,
          },
        });
      }
    }
    return { applied: false, note: 'assinatura registrada; plano não sobe sem pagamento confirmado' };
  }

  // PAYMENT_CONFIRMED sem assinatura registrada: reconfere na Asaas (C2).
  if (event === 'PAYMENT_CONFIRMED' && !plan && subscriptionId) {
    asaasSubscription = await fetchAsaasSubscription(subscriptionId);
    if (asaasSubscription) {
      await upsertSubscriptionRow(ownerId, asaasSubscription, 'ativa');
      plan = planFromValue(asaasSubscription.value);
      nextDueDate = asaasSubscription.nextDueDate || nextDueDate;
      currentPeriodEnd = dueDateToPeriodEnd(nextDueDate);
    }
  }

  // PAYMENT_RECEIVED sozinho não sobe o plano: só com reconfirmação (C2).
  let effectiveEvent: BillingEventInput = {
    event,
    plan: plan || undefined,
    currentPeriodEnd,
    nextDueDate,
    eventDate: ev.event_date,
  };
  if (event === 'PAYMENT_RECEIVED') {
    if (!subscriptionId) return { applied: false, note: 'PAYMENT_RECEIVED sem assinatura: só registro' };
    asaasSubscription = await fetchAsaasSubscription(subscriptionId);
    if (!asaasSubscription || asaasSubscription.status !== 'ACTIVE') {
      return { applied: false, note: 'PAYMENT_RECEIVED sem assinatura ativa na Asaas: só registro' };
    }
    plan = planFromValue(asaasSubscription.value) || plan;
    nextDueDate = asaasSubscription.nextDueDate || nextDueDate;
    currentPeriodEnd = dueDateToPeriodEnd(nextDueDate);
    effectiveEvent = {
      event: 'PAYMENT_CONFIRMED',
      plan: plan || undefined,
      currentPeriodEnd,
      nextDueDate,
      eventDate: ev.event_date,
    };
  }

  const decision = shouldApplyEvent(state, effectiveEvent);
  if (!decision.apply) {
    return { applied: false, note: decision.reason };
  }

  const next = applyBillingEvent(state, effectiveEvent, now);
  const patch: Record<string, unknown> = stateToProfilePatch(next, {
    last_payment_at:
      effectiveEvent.event === 'PAYMENT_CONFIRMED' ? now.toISOString() : profile.last_payment_at,
  });
  if (subscriptionId) patch.asaas_subscription_id = subscriptionId;
  if (ev.asaas_customer_id) patch.asaas_customer_id = ev.asaas_customer_id;

  const updated = await supabaseRest('profiles', {
    service: true,
    method: 'PATCH',
    query: `id=eq.${ownerId}`,
    body: patch,
  });
  if (!updated.ok) throw new Error('profile_update_failed: ' + (updated.error || 'erro'));

  // SUBSCRIPTION_DELETED / INACTIVATED: espelha o status na tabela subscriptions.
  if (
    (event === 'SUBSCRIPTION_DELETED' || event === 'SUBSCRIPTION_INACTIVATED') &&
    subscriptionId
  ) {
    const subRow = await supabaseRest<Array<{ id: string }>>('subscriptions', {
      service: true,
      query: `select=id&asaas_subscription_id=eq.${encodeURIComponent(subscriptionId)}&limit=1`,
    });
    if (subRow.ok && subRow.data && subRow.data[0]) {
      await supabaseRest('subscriptions', {
        service: true,
        method: 'PATCH',
        query: `id=eq.${subRow.data[0].id}`,
        body: {
          status: next.planStatus === 'cancelado_programado' ? 'cancelada_programada' : 'cancelada',
          cancel_at_period_end: next.cancelAtPeriodEnd,
          canceled_at: next.planStatus === 'cancelado' ? now.toISOString() : null,
          current_period_end: next.currentPeriodEnd,
          next_due_date: next.nextDueDate,
        },
      });
    }
  }

  return { applied: true, note: decision.reason };
}

async function markEvent(
  ev: BillingEventRow,
  status: string,
  error: string | null,
  attempts: number
): Promise<void> {
  const nextRetry =
    status === 'falhou'
      ? new Date(Date.now() + backoffMs(attempts)).toISOString()
      : null;
  await supabaseRest('billing_events', {
    service: true,
    method: 'PATCH',
    query: `id=eq.${ev.id}`,
    body: {
      status,
      attempts,
      processing_error: error,
      next_retry_at: nextRetry,
      processed_at: status === 'processado' ? new Date().toISOString() : null,
    },
  });
}

Deno.serve(async (req: Request) => {
  // CORS (v7.1): responder ao preflight OPTIONS antes de qualquer
  // verificação (método, auth, token). Sem isto o navegador bloqueia
  // a chamada do app e o supabase-js devolve FunctionsFetchError.
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return errorResponse('Método não permitido.', 405);

  // Só interno: token interno ou service_role. Nunca o app diretamente.
  const internalToken = req.headers.get('x-internal-token') || '';
  const expectedInternal = env('ASAAS_INTERNAL_TOKEN');
  const authHeader = req.headers.get('Authorization') || '';
  const serviceKey = serviceRoleKey(); // v7.2: legada ou SUPABASE_SECRET_KEYS
  const authorized =
    (expectedInternal && internalToken === expectedInternal) ||
    (serviceKey && authHeader === 'Bearer ' + serviceKey);
  if (!authorized) return errorResponse('Não autorizado.', 401, 'unauthorized');

  let body: { eventId?: unknown; trigger?: unknown } = {};
  try {
    body = (await req.json()) as { eventId?: unknown; trigger?: unknown };
  } catch {
    body = {};
  }

  const nowIso = new Date().toISOString();
  let events: BillingEventRow[] = [];

  if (typeof body.eventId === 'string' && body.eventId) {
    // Reprocessamento manual de um evento específico.
    const res = await supabaseRest<BillingEventRow[]>('billing_events', {
      service: true,
      query: `select=*&asaas_event_id=eq.${encodeURIComponent(body.eventId)}&limit=1`,
    });
    if (!res.ok || !res.data || res.data.length === 0) {
      return errorResponse('Evento não encontrado.', 404);
    }
    events = res.data;
    // Reprocessar um evento já processado não reaplica (idempotência).
    if (events[0].status === 'processado') {
      return jsonResponse({ ok: true, processed: 0, skipped: 1, note: 'evento já processado' });
    }
  } else {
    // Varredura: pendentes ('recebido' ou 'falhou' com retry vencido).
    const res = await supabaseRest<BillingEventRow[]>('billing_events', {
      service: true,
      query:
        `select=*&or=(status.eq.recebido,and(status.eq.falhou,next_retry_at.lte.${encodeURIComponent(nowIso)}))` +
        `&order=event_date.asc.nullsfirst,created_at.asc&limit=50`,
    });
    if (!res.ok) return errorResponse('Não consegui ler a fila: ' + (res.error || 'erro'), 500);
    events = res.data || [];
  }

  let processed = 0;
  let failed = 0;
  let skipped = 0;
  const details: Array<{ eventId: string; result: string }> = [];

  for (const ev of events) {
    await markEvent(ev, 'processando', null, ev.attempts);
    try {
      const result = await processEvent(ev);
      await markEvent(ev, 'processado', null, ev.attempts);
      if (result.applied) processed += 1;
      else skipped += 1;
      details.push({ eventId: ev.asaas_event_id, result: result.note });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const attempts = ev.attempts + 1;
      // Após o limite, fica em 'falhou' aguardando reprocessamento manual.
      await markEvent(ev, 'falhou', message, attempts);
      failed += 1;
      details.push({ eventId: ev.asaas_event_id, result: 'falhou: ' + message });
    }
  }

  return jsonResponse({
    ok: true,
    checked: events.length,
    processed,
    skipped,
    failed,
    maxAttempts: WORKER_MAX_ATTEMPTS,
    details,
  });
});
