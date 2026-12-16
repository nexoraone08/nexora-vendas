// Edge Function: asaas-worker (v8.7, Etapa 4) — processa a fila persistente.
// ---------------------------------------------------------------------------
// O webhook só GRAVA o evento e responde 200; quem aplica é este worker,
// lendo billing_events (fila no Postgres, nunca só em memória).
// v8.7:
// - Claim atômico: PATCH condicional PostgREST (status/next_retry/lease)
//   com Prefer: return=representation; 0 linhas = outro worker pegou.
//   claimed_at + claim_token; marcação final condicional ao token.
//   Lease 'processando' > 10min é resgatável.
// - Teto WORKER_MAX_ATTEMPTS=10: vira 'morto' + dead_letter_at + alerta.
//   Reprocesso manual de morto zera attempts; sucesso zera attempts.
// - Lote cheio re-dispara no máximo 2x (depth). Webhook duplicado também
//   acorda o worker (ver asaas-webhook).
// - Guarda fora-de-ordem viva: profiles.last_event_at = maior event_date
//   aplicado; evento anterior é ignorado (scheduler não toca o campo).
// - Evento de pagamento/assinatura com subscriptionId: sempre
//   GET /subscriptions/{id} antes de aplicar; falha = retry, nunca data
//   chutada. Valor fora de 1990/2990 em CONFIRMED = erro + alerta.
// - CONFIRMED de assinatura não vinculada (sem adoção/upgrade legítimo
//   registrado em checkout_sessions) não aplica nem toca o profile; a
//   extra é enfileirada para DELETE + alerta (uma ACTIVE por dono).
// - CONFIRMED não descancela: mantém o cancelamento, atualiza o período
//   cobrado, alerta renewal_after_cancel e agenda o DELETE no novo fim.
// - SUBSCRIPTION_CREATED/UPDATED: só espelha status real e vínculo
//   esperado; não sobrescreve datas do profile nem marca ativa sem
//   pagamento. linkPatch restrito (sem vínculo ou troca legítima).
// - CHECKOUT_PAID/CANCELED/EXPIRED fecha a checkout_session.
// - Estorno/chargeback: reconfirma o pagamento; total vigente corta +
//   enfileira DELETE; parcial/antigo só registro + alerta.
// Quem chama: só interno (x-internal-token ou service_role).

import {
  asaasFetch,
  createBillingAlert,
  env,
  errorResponse,
  fetchAsaasPayment,
  fetchAsaasSubscription,
  handleCorsPreflight,
  jsonResponse,
  listSubscriptionsByCustomer,
  serviceRoleKey,
  supabaseRest,
  timingSafeEqual,
  toCents,
  type AsaasPayment,
  type AsaasSubscription,
} from '../_shared/asaas.ts';
import { enqueueSubscriptionCancel, processCancelQueue } from '../_shared/cancelQueue.ts';
import {
  checkoutSessionIdFromPayload,
  customerIdFromPayload,
  externalReferenceFromPayload,
  normalizeEmail,
  subscriptionIdFromPayload,
  uniqueOwnerId,
} from '../_shared/ownerResolution.ts';
import {
  loadProfile,
  loadSubscriptionRow,
  patchProfile,
  patchSubscriptionRow,
  profileToState,
  stateToProfilePatch,
  subscriptionRowStatus,
  upsertSubscriptionRow,
  type ProfileRow,
} from '../_shared/profileState.ts';
import { paymentRealDate } from '../_shared/reconcile.ts';
import {
  applyBillingEvent,
  backoffMs,
  endOfDayBrt,
  isPixBillingType,
  planFromValueCents,
  shouldApplyEvent,
  startOfDayBrt,
  workerClaimDecision,
  workerFailureOutcome,
  WORKER_LEASE_MS,
  WORKER_MAX_ATTEMPTS,
  type BillingEventInput,
  type BillingEventType,
  type PlanId,
} from '../_shared/planLogic.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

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
  claimed_at: string | null;
  claim_token: string | null;
  event_date: string | null;
  created_at: string;
};

type CheckoutSessionRow = {
  id: string;
  owner_id: string;
  plan: string;
  purpose: string;
  replaces_subscription_id: string | null;
  asaas_checkout_id: string | null;
  asaas_customer_id: string | null;
  status: string;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}
function asString(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

async function fetchAsaasCustomer(
  customerId: string
): Promise<{ id: string; email?: string } | null> {
  const res = await asaasFetch<{ id: string; email?: string }>(
    `/customers/${encodeURIComponent(customerId)}`,
    'GET'
  );
  return res.ok ? res.data : null;
}

async function loadCheckoutSession(
  checkoutSessionId: string | null
): Promise<CheckoutSessionRow | null> {
  if (!checkoutSessionId) return null;
  const res = await supabaseRest<CheckoutSessionRow[]>('checkout_sessions', {
    service: true,
    query: `select=*&asaas_checkout_id=eq.${encodeURIComponent(checkoutSessionId)}&limit=1`,
  });
  return res.ok && res.data && res.data[0] ? res.data[0] : null;
}

/**
 * Resolve o dono do evento (v7.6 + checkout_sessions v8.7). Nunca
 * adivinha entre contas: candidato ambíguo é descartado.
 *  a. externalReference (= user.id);
 *  b. checkoutSession -> checkout_sessions (histórico) / profiles;
 *  c. evento irmão já identificado;
 *  d. customer -> profiles; assinatura -> subscriptions;
 *  e. reconfirmar na Asaas (externalReference / e-mail único).
 */
async function resolveOwnerId(ev: BillingEventRow): Promise<string | null> {
  const payload = ev.payload || {};
  const customerId = ev.asaas_customer_id || customerIdFromPayload(payload);
  const subscriptionId = ev.asaas_subscription_id || subscriptionIdFromPayload(payload);
  const checkoutSessionId =
    checkoutSessionIdFromPayload(payload) ||
    (ev.resource_type === 'checkout' ? ev.resource_id : null);

  const extRef = externalReferenceFromPayload(payload);
  if (extRef) return extRef;

  if (checkoutSessionId) {
    const session = await loadCheckoutSession(checkoutSessionId);
    if (session) return session.owner_id;
    const res = await supabaseRest<Array<{ id: string }>>('profiles', {
      service: true,
      query: `select=id&asaas_checkout_id=eq.${encodeURIComponent(checkoutSessionId)}&limit=2`,
    });
    if (res.ok && res.data) {
      const owner = uniqueOwnerId(res.data.map((row) => row.id));
      if (owner) return owner;
    }
  }

  const siblingConditions: string[] = [];
  if (customerId) siblingConditions.push(`asaas_customer_id.eq.${encodeURIComponent(customerId)}`);
  if (subscriptionId) siblingConditions.push(`asaas_subscription_id.eq.${encodeURIComponent(subscriptionId)}`);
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

  let asaasCustomerId = customerId;
  if (subscriptionId) {
    const asaasSub = await fetchAsaasSubscription(subscriptionId);
    if (asaasSub.ok) {
      if (asaasSub.data.externalReference) return asaasSub.data.externalReference;
      if (!asaasCustomerId && asaasSub.data.customer) asaasCustomerId = asaasSub.data.customer;
    }
  }
  if (asaasCustomerId) {
    const asaasCustomer = await fetchAsaasCustomer(asaasCustomerId);
    const email = normalizeEmail(asaasCustomer?.email);
    if (email) {
      const res = await supabaseRest<Array<{ id: string }>>('profiles', {
        service: true,
        query: `select=id&email=ilike.${encodeURIComponent(email.replace(/[%_\\]/g, '\\$&'))}&limit=2`,
      });
      if (res.ok && res.data) {
        const owner = uniqueOwnerId(res.data.map((row) => row.id));
        if (owner) return owner;
      }
    }
  }
  return null;
}

async function closeCheckoutSession(
  session: CheckoutSessionRow | null,
  status: string,
  customerId: string | null
): Promise<void> {
  if (!session || session.status !== 'aberto') return;
  await supabaseRest('checkout_sessions', {
    service: true,
    method: 'PATCH',
    query: `id=eq.${session.id}`,
    body: {
      status,
      closed_at: new Date().toISOString(),
      ...(customerId ? { asaas_customer_id: customerId } : {}),
    },
  });
}

async function processEvent(
  ev: BillingEventRow
): Promise<{ applied: boolean; note: string }> {
  const now = new Date();
  const payload = ev.payload || {};
  const event = ev.event as BillingEventType;
  const paymentPayload = asRecord(payload.payment);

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

  const loaded = await loadProfile(ownerId);
  if (!loaded.profile) throw new Error('profile_not_found: usuário sem perfil no banco');
  const profile: ProfileRow = loaded.profile;
  const state = profileToState(profile);

  const checkoutSessionId =
    checkoutSessionIdFromPayload(payload) ||
    (ev.resource_type === 'checkout' ? ev.resource_id : null);
  const session = await loadCheckoutSession(checkoutSessionId);
  const eventCustomerId = ev.asaas_customer_id || customerIdFromPayload(payload);
  const subscriptionId =
    ev.asaas_subscription_id || subscriptionIdFromPayload(payload);

  // --- CHECKOUT_*: fecha a sessão; nunca sobe o plano sozinho. ---------
  if (event.startsWith('CHECKOUT_')) {
    if (event === 'CHECKOUT_PAID') await closeCheckoutSession(session, 'pago', eventCustomerId);
    if (event === 'CHECKOUT_CANCELED') await closeCheckoutSession(session, 'cancelado', eventCustomerId);
    if (event === 'CHECKOUT_EXPIRED') await closeCheckoutSession(session, 'expirado', eventCustomerId);
    // Vínculo de customer restrito: só se ainda não houver ou for o mesmo.
    if (
      eventCustomerId &&
      session &&
      session.owner_id === ownerId &&
      (!profile.asaas_customer_id || profile.asaas_customer_id === eventCustomerId)
    ) {
      await patchProfile(ownerId, { asaas_customer_id: eventCustomerId });
    }
    return { applied: false, note: 'checkout registrado; plano só sobe com pagamento confirmado' };
  }

  // Eventos sem assinatura: só registro (ex.: PAYMENT_CREATED avulso).
  if (!subscriptionId) {
    return { applied: false, note: 'evento sem assinatura: só registro' };
  }

  // --- Reconfirma a assinatura na Asaas antes de aplicar qualquer coisa.
  const subRes = await fetchAsaasSubscription(subscriptionId);
  let asaasSub: AsaasSubscription | null = null;
  let subscriptionDeleted = false;
  if (subRes.ok) {
    asaasSub = subRes.data;
    subscriptionDeleted = asaasSub.deleted === true;
  } else if (subRes.status === 404) {
    subscriptionDeleted = true;
  } else {
    throw new Error(`asaas_subscription_fetch_failed: ${subRes.error}`);
  }

  const linked = profile.asaas_subscription_id === subscriptionId;
  const sessionForOwner = session && session.owner_id === ownerId ? session : null;
  const isUpgradeSession =
    sessionForOwner?.purpose === 'upgrade' &&
    (sessionForOwner.replaces_subscription_id === profile.asaas_subscription_id ||
      sessionForOwner.replaces_subscription_id === null);
  const valuePlan = asaasSub ? planFromValueCents(toCents(asaasSub.value)) : null;
  const isAdoption =
    !profile.asaas_subscription_id &&
    (sessionForOwner !== null ||
      state.planStatus === 'gratuito' ||
      state.planStatus === 'trial' ||
      state.planStatus === 'inadimplente' ||
      state.planStatus === 'cancelado' ||
      // Vínculo perdido mas plano pago do mesmo valor: é a assinatura
      // da conta, não uma extra — adota em vez de enfileirar DELETE.
      ((state.planStatus === 'ativo' ||
        state.planStatus === 'em_carencia' ||
        state.planStatus === 'cancelado_programado') &&
        valuePlan !== null &&
        valuePlan === state.plan));
  const legitAdoptionOrUpgrade = Boolean(isUpgradeSession || isAdoption);

  // --- SUBSCRIPTION_CREATED/UPDATED: espelho, sem tocar datas/plano. ---
  if (event === 'SUBSCRIPTION_CREATED' || event === 'SUBSCRIPTION_UPDATED') {
    if (asaasSub && (linked || legitAdoptionOrUpgrade)) {
      await upsertSubscriptionRow(
        ownerId,
        asaasSub,
        subscriptionRowStatus(asaasSub.status, subscriptionDeleted)
      );
      // linkPatch restrito: sem vínculo ou troca legítima registrada.
      if (!linked && legitAdoptionOrUpgrade && sessionForOwner) {
        await patchProfile(ownerId, {
          asaas_subscription_id: subscriptionId,
          ...(asaasSub.customer ? { asaas_customer_id: asaasSub.customer } : {}),
          ...(asaasSub.billingType ? { billing_type: asaasSub.billingType } : {}),
        });
      }
    }
    return {
      applied: false,
      note: 'assinatura espelhada; plano não sobe sem pagamento confirmado',
    };
  }

  // Pagamento do evento (reconfirmado quando o evento é de pagamento).
  const paymentId = asString(paymentPayload.id) || (ev.resource_type === 'payment' ? ev.resource_id : null);
  let asaasPayment: AsaasPayment | null = null;
  if (event.startsWith('PAYMENT_') && paymentId) {
    const payRes = await fetchAsaasPayment(paymentId);
    if (payRes.ok) asaasPayment = payRes.data;
    else if (
      event === 'PAYMENT_CONFIRMED' ||
      event === 'PAYMENT_RECEIVED' ||
      event === 'PAYMENT_REFUNDED' ||
      event === 'PAYMENT_CHARGEBACK_REQUESTED'
    ) {
      throw new Error(`asaas_payment_fetch_failed: ${payRes.error}`);
    }
  }
  const paymentDueDate =
    asaasPayment?.dueDate || asString(paymentPayload.dueDate) || null;

  // --- Pix (v8.9): CONFIRMED pode ser temporário (bloqueio cautelar);
  // plano só sobe no PAYMENT_RECEIVED reconfirmado abaixo.
  const eventBillingType =
    asaasSub?.billingType || asaasPayment?.billingType || profile.billing_type;
  if (event === 'PAYMENT_CONFIRMED' && isPixBillingType(eventBillingType)) {
    return {
      applied: false,
      note: 'Pix PAYMENT_CONFIRMED registrado; aguardando PAYMENT_RECEIVED para liberar o plano',
    };
  }

  // --- PAYMENT_RECEIVED: só vira confirmação com reconfirmação. --------
  let effectiveEvent: BillingEventType = event;
  if (event === 'PAYMENT_RECEIVED') {
    const paymentStatus = (asaasPayment?.status || '').toUpperCase();
    const pixReceivedOk = isPixBillingType(eventBillingType)
      ? paymentStatus === 'RECEIVED'
      : paymentStatus === 'RECEIVED' || paymentStatus === 'CONFIRMED';
    if (!asaasSub || asaasSub.status !== 'ACTIVE' || !pixReceivedOk) {
      return { applied: false, note: 'PAYMENT_RECEIVED sem reconfirmação ativa: só registro' };
    }
    effectiveEvent = 'PAYMENT_CONFIRMED';
  }

  // --- Estorno/chargeback: total vigente x parcial/antigo. -------------
  let refundScope: BillingEventInput['refundScope'];
  if (event === 'PAYMENT_REFUNDED' || event === 'PAYMENT_CHARGEBACK_REQUESTED') {
    const refundedCents = toCents(asaasPayment?.refundedValue ?? asaasPayment?.value);
    const planCents =
      state.plan === 'gratuito' ? 0 : planFromValueCents(toCents(asaasSub?.value)) ? toCents(asaasSub?.value) : 0;
    const paymentDate = asaasPayment ? paymentRealDate(asaasPayment) : null;
    const isOldPayment =
      (paymentDueDate !== null &&
        state.currentPeriodStart !== null &&
        startOfDayBrt(paymentDueDate) !== null &&
        (startOfDayBrt(paymentDueDate) as string) < state.currentPeriodStart) ||
      (paymentDate !== null &&
        state.lastPaymentAt !== null &&
        paymentDate < state.lastPaymentAt);
    refundScope =
      !isOldPayment && planCents > 0 && refundedCents >= planCents
        ? 'full-current'
        : 'partial-or-old';
    if (refundScope === 'partial-or-old') {
      await createBillingAlert(
        ownerId,
        'refund_partial_or_old',
        `Estorno/chargeback parcial ou antigo na assinatura ${subscriptionId}: acesso mantido, conferir manualmente.`,
        { asaasSubscriptionId: subscriptionId, paymentId, refundedCents }
      );
    }
  }

  // Plano e datas reconfirmados (nunca do payload cru).
  let plan: PlanId | null = null;
  let currentPeriodEnd: string | null | undefined;
  let nextDueDate: string | null | undefined;
  let currentPeriodStart: string | null | undefined;
  let lastPaymentAt: string | null | undefined;

  if (effectiveEvent === 'PAYMENT_CONFIRMED') {
    if (!asaasSub || subscriptionDeleted) {
      throw new Error('confirmed_without_subscription: assinatura não reconfirmada na Asaas');
    }
    plan = planFromValueCents(toCents(asaasSub.value));
    if (!plan) {
      await createBillingAlert(
        ownerId,
        'unknown_subscription_value',
        `PAYMENT_CONFIRMED com valor fora dos planos (${toCents(asaasSub.value)} centavos) na assinatura ${subscriptionId}; plano não foi alterado.`,
        { asaasSubscriptionId: subscriptionId, valueCents: toCents(asaasSub.value) }
      );
      throw new Error('unknown_subscription_value: valor fora de 1990/2990 centavos');
    }
    if (!asaasSub.nextDueDate) {
      throw new Error('confirmed_without_next_due_date: Asaas não devolveu nextDueDate');
    }
    nextDueDate = asaasSub.nextDueDate;
    currentPeriodEnd = endOfDayBrt(asaasSub.nextDueDate);
    currentPeriodStart =
      startOfDayBrt(paymentDueDate) || startOfDayBrt(state.nextDueDate) || state.currentPeriodStart;
    lastPaymentAt =
      (asaasPayment ? paymentRealDate(asaasPayment) : null) || ev.event_date || now.toISOString();
  }

  const input: BillingEventInput = {
    event: effectiveEvent,
    plan: plan || undefined,
    currentPeriodStart,
    currentPeriodEnd,
    nextDueDate,
    dueDate: paymentDueDate,
    lastPaymentAt,
    eventDate: ev.event_date,
    subscriptionLinked: linked,
    isLegitAdoptionOrUpgrade: legitAdoptionOrUpgrade,
    refundScope,
  };

  const decision = shouldApplyEvent(state, input);
  if (!decision.apply) {
    // CONFIRMED de extra não vinculada: enfileira DELETE + alerta.
    if (
      effectiveEvent === 'PAYMENT_CONFIRMED' &&
      !linked &&
      !legitAdoptionOrUpgrade &&
      asaasSub
    ) {
      const queued = await enqueueSubscriptionCancel({
        ownerId,
        asaasSubscriptionId: subscriptionId,
        asaasCustomerId: asaasSub.customer,
        plan: plan || 'profissional',
        valueCents: toCents(asaasSub.value),
        reason: 'pagamento confirmado de assinatura não vinculada (extra)',
      });
      await createBillingAlert(
        ownerId,
        'unlinked_subscription_payment',
        `Pagamento confirmado de assinatura não vinculada ${subscriptionId}; plano não alterado e DELETE ${queued ? 'enfileirado' : 'NÃO enfileirado'}.`,
        { asaasSubscriptionId: subscriptionId }
      );
    }
    return { applied: false, note: decision.reason };
  }

  const next = applyBillingEvent(state, input, now);
  const keepCancel = next.cancelAtPeriodEnd && effectiveEvent === 'PAYMENT_CONFIRMED';
  const patch = stateToProfilePatch(
    next,
    {
      // Vínculo só muda em adoção/upgrade legítimo ou se já era o mesmo.
      ...(linked || legitAdoptionOrUpgrade
        ? {
            asaas_subscription_id: subscriptionId,
            ...(asaasSub?.customer ? { asaas_customer_id: asaasSub.customer } : {}),
            ...(asaasSub?.billingType ? { billing_type: asaasSub.billingType } : {}),
          }
        : {}),
      // Cancelamento finalizado (período acabou): desvincula para um
      // CONFIRMED atrasado não ressuscitar a conta.
      ...(next.planStatus === 'cancelado' ? { asaas_subscription_id: null } : {}),
    },
    true // last_event_at: maior event_date aplicado
  );
  const updated = await patchProfile(ownerId, patch);
  if (!updated) throw new Error('profile_update_failed');

  // Espelho da assinatura + efeitos colaterais por evento.
  if (asaasSub && (linked || legitAdoptionOrUpgrade)) {
    const rowStatus =
      effectiveEvent === 'PAYMENT_CONFIRMED'
        ? keepCancel
          ? 'cancelada_programada'
          : 'ativa'
        : effectiveEvent === 'PAYMENT_OVERDUE'
          ? 'em_carencia'
          : subscriptionRowStatus(asaasSub.status, subscriptionDeleted);
    await upsertSubscriptionRow(ownerId, asaasSub, rowStatus, {
      ...(currentPeriodStart !== undefined
        ? { current_period_start: currentPeriodStart }
        : {}),
      ...(keepCancel
        ? {
            cancel_at_period_end: true,
            cancel_scheduled_at: next.cancelScheduledAt,
          }
        : {}),
    });
  }

  if (effectiveEvent === 'PAYMENT_CONFIRMED') {
    await closeCheckoutSession(sessionForOwner, 'pago', asaasSub?.customer || eventCustomerId);
    if (keepCancel) {
      await createBillingAlert(
        ownerId,
        'renewal_after_cancel',
        `Renovação confirmada após cancelamento programado na assinatura ${subscriptionId}; cancelamento mantido até ${next.currentPeriodEnd || 'o fim do período'}.`,
        { asaasSubscriptionId: subscriptionId, currentPeriodEnd: next.currentPeriodEnd }
      );
      const row = await loadSubscriptionRow(subscriptionId);
      if (row && next.currentPeriodEnd) {
        await patchSubscriptionRow(row.id, {
          cancel_delete_next_retry_at: next.currentPeriodEnd,
          cancel_delete_error: 'DELETE agendado para o novo fim do período (renovação após cancelamento)',
        });
      }
    }
    // Upgrade: a anterior entra na fila de DELETE.
    const replacedId =
      sessionForOwner?.purpose === 'upgrade'
        ? sessionForOwner.replaces_subscription_id
        : profile.asaas_subscription_id !== subscriptionId
          ? profile.asaas_subscription_id
          : null;
    if (replacedId && replacedId !== subscriptionId) {
      const oldRow = await loadSubscriptionRow(replacedId);
      const queued = await enqueueSubscriptionCancel({
        ownerId,
        asaasSubscriptionId: replacedId,
        asaasCustomerId: oldRow?.asaas_customer_id || profile.asaas_customer_id,
        plan: oldRow?.plan || state.plan,
        valueCents: oldRow?.value_cents || 0,
        reason: 'assinatura anterior substituída em upgrade confirmado',
      });
      if (!queued) {
        await createBillingAlert(
          ownerId,
          'upgrade_old_cancel_enqueue_failed',
          `Upgrade confirmado, mas não consegui enfileirar o DELETE da assinatura anterior ${replacedId}.`,
          { asaasSubscriptionId: replacedId, newSubscriptionId: subscriptionId }
        );
      }
    }
    // Invariante: nenhuma outra ACTIVE do customer pode sobrar.
    const customerId = asaasSub?.customer || profile.asaas_customer_id;
    if (customerId) {
      const actives = await listSubscriptionsByCustomer(customerId);
      if (actives.ok) {
        for (const extra of actives.data.filter(
          (s) => s.status === 'ACTIVE' && s.id !== subscriptionId && s.id !== replacedId
        )) {
          await enqueueSubscriptionCancel({
            ownerId,
            asaasSubscriptionId: extra.id,
            asaasCustomerId: extra.customer,
            plan: planFromValueCents(toCents(extra.value)) || 'profissional',
            valueCents: toCents(extra.value),
            reason: 'ACTIVE extra descoberta após PAYMENT_CONFIRMED',
          });
          await createBillingAlert(
            ownerId,
            'extra_active_subscription',
            `ACTIVE extra ${extra.id} descoberta após confirmação; DELETE enfileirado.`,
            { asaasSubscriptionId: extra.id }
          );
        }
      }
    }
  }

  if (
    (event === 'PAYMENT_REFUNDED' || event === 'PAYMENT_CHARGEBACK_REQUESTED') &&
    refundScope === 'full-current'
  ) {
    const queued = await enqueueSubscriptionCancel({
      ownerId,
      asaasSubscriptionId: subscriptionId,
      asaasCustomerId: asaasSub?.customer || profile.asaas_customer_id,
      plan: state.plan,
      valueCents: toCents(asaasSub?.value),
      reason: 'estorno/chargeback total vigente',
    });
    await createBillingAlert(
      ownerId,
      'refund_full_cut',
      `Estorno/chargeback total cortou o acesso; DELETE da assinatura ${subscriptionId} ${queued ? 'enfileirado' : 'NÃO enfileirado'}.`,
      { asaasSubscriptionId: subscriptionId, paymentId }
    );
  }

  if (event === 'SUBSCRIPTION_DELETED' || event === 'SUBSCRIPTION_INACTIVATED') {
    const row = await loadSubscriptionRow(subscriptionId);
    if (row) {
      await patchSubscriptionRow(row.id, {
        status: next.planStatus === 'cancelado_programado' ? 'cancelada_programada' : 'cancelada',
        cancel_at_period_end: next.cancelAtPeriodEnd,
        cancel_scheduled_at: next.cancelScheduledAt,
        canceled_at: next.planStatus === 'cancelado' ? now.toISOString() : row.canceled_at,
        cancel_delete_next_retry_at: null,
        cancel_delete_error: null,
      });
    }
  }

  // Fila de cancelamento vencida também anda quando o worker roda.
  await processCancelQueue(10);

  return { applied: true, note: decision.reason };
}

// ---------------------------------------------------------------------------
// Claim atômico + marcação final condicional ao token
// ---------------------------------------------------------------------------

async function claimEvent(ev: BillingEventRow): Promise<string | null> {
  const decision = workerClaimDecision(
    {
      status: ev.status,
      attempts: ev.attempts,
      claimedAt: ev.claimed_at,
      nextRetryAt: ev.next_retry_at,
    },
    new Date()
  );
  if (decision === 'skip') return null;
  const token = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  let condition: string;
  if (decision === 'dead') {
    condition = `status=eq.${ev.status}`;
  } else if (ev.status === 'recebido') {
    condition = 'status=eq.recebido';
  } else if (ev.status === 'falhou') {
    condition = `status=eq.falhou&next_retry_at=lte.${encodeURIComponent(nowIso)}`;
  } else {
    // processando com lease vencido (ou sem claimed_at)
    const cutoff = new Date(Date.now() - WORKER_LEASE_MS).toISOString();
    condition =
      `status=eq.processando&or=(claimed_at.is.null,claimed_at.lt.${encodeURIComponent(cutoff)})`;
  }
  const body =
    decision === 'dead'
      ? {
          status: 'morto',
          dead_letter_at: nowIso,
          claimed_at: null,
          claim_token: null,
          next_retry_at: null,
        }
      : { status: 'processando', claimed_at: nowIso, claim_token: token };
  const res = await supabaseRest<Array<{ id: string }>>('billing_events', {
    service: true,
    method: 'PATCH',
    query: `id=eq.${ev.id}&${condition}`,
    returnRepresentation: true,
    body,
  });
  if (!res.ok || !res.data || res.data.length === 0) return null; // outro pegou
  if (decision === 'dead') {
    await createBillingAlert(
      ev.owner_id,
      'billing_event_dead',
      `Evento ${ev.asaas_event_id} (${ev.event}) atingiu o teto de tentativas e virou 'morto'.`,
      { asaasEventId: ev.asaas_event_id, event: ev.event, attempts: ev.attempts }
    );
    return 'dead';
  }
  return token;
}

async function markClaimedEvent(
  ev: BillingEventRow,
  token: string,
  outcome: 'processado' | 'falhou' | 'morto',
  error: string | null,
  attempts: number
): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const body: Record<string, unknown> = {
    status: outcome,
    attempts: outcome === 'processado' ? 0 : attempts,
    processing_error: error,
    claimed_at: null,
    claim_token: null,
    next_retry_at:
      outcome === 'falhou'
        ? new Date(Date.now() + backoffMs(attempts)).toISOString()
        : null,
    processed_at: outcome === 'processado' ? nowIso : null,
    ...(outcome === 'morto' ? { dead_letter_at: nowIso } : {}),
  };
  const res = await supabaseRest<Array<{ id: string }>>('billing_events', {
    service: true,
    method: 'PATCH',
    query: `id=eq.${ev.id}&claim_token=eq.${encodeURIComponent(token)}`,
    returnRepresentation: true,
    body,
  });
  return Boolean(res.ok && res.data && res.data.length > 0);
}

async function retriggerWorker(depth: number): Promise<void> {
  const url = env('SUPABASE_URL');
  const internalToken = env('ASAAS_INTERNAL_TOKEN');
  if (!url || !internalToken) return;
  try {
    await fetch(`${url}/functions/v1/asaas-worker`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-token': internalToken,
      },
      body: JSON.stringify({ trigger: 'batch-full', depth }),
    });
  } catch {
    // A próxima varredura (cron 15min) pega o restante.
  }
}

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return errorResponse('Método não permitido.', 405);

  const internalToken = req.headers.get('x-internal-token') || '';
  const expectedInternal = env('ASAAS_INTERNAL_TOKEN');
  const authHeader = req.headers.get('Authorization') || '';
  const serviceKey = serviceRoleKey();
  const authorized =
    (expectedInternal && timingSafeEqual(internalToken, expectedInternal)) ||
    (serviceKey && authHeader === 'Bearer ' + serviceKey);
  if (!authorized) return errorResponse('Não autorizado.', 401, 'unauthorized');

  let body: { eventId?: unknown; trigger?: unknown; depth?: unknown; limit?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    body = {};
  }
  const depth = typeof body.depth === 'number' ? body.depth : 0;
  const limit =
    typeof body.limit === 'number' && body.limit > 0
      ? Math.min(Math.floor(body.limit), 50)
      : 50;

  let events: BillingEventRow[] = [];
  if (typeof body.eventId === 'string' && body.eventId) {
    const res = await supabaseRest<BillingEventRow[]>('billing_events', {
      service: true,
      query: `select=*&asaas_event_id=eq.${encodeURIComponent(body.eventId)}&limit=1`,
    });
    if (!res.ok || !res.data || res.data.length === 0) {
      return errorResponse('Evento não encontrado.', 404);
    }
    events = res.data;
    if (events[0].status === 'processado') {
      return jsonResponse({ ok: true, processed: 0, skipped: 1, note: 'evento já processado' });
    }
    if (events[0].status === 'morto') {
      // Reprocesso manual de morto: zera attempts e volta para a fila.
      const reset = await supabaseRest<BillingEventRow[]>('billing_events', {
        service: true,
        method: 'PATCH',
        query: `id=eq.${events[0].id}&status=eq.morto`,
        returnRepresentation: true,
        body: {
          status: 'recebido',
          attempts: 0,
          dead_letter_at: null,
          next_retry_at: null,
          processing_error: null,
          claimed_at: null,
          claim_token: null,
        },
      });
      if (reset.ok && reset.data && reset.data[0]) events = reset.data;
    }
  } else {
    const nowIso = new Date().toISOString();
    const leaseCutoff = new Date(Date.now() - WORKER_LEASE_MS).toISOString();
    const res = await supabaseRest<BillingEventRow[]>('billing_events', {
      service: true,
      query:
        `select=*&or=(status.eq.recebido,` +
        `and(status.eq.falhou,next_retry_at.lte.${encodeURIComponent(nowIso)}),` +
        `and(status.eq.processando,or(claimed_at.is.null,claimed_at.lt.${encodeURIComponent(leaseCutoff)})))` +
        `&order=event_date.asc.nullsfirst,created_at.asc&limit=${limit}`,
    });
    if (!res.ok) return errorResponse('Não consegui ler a fila: ' + (res.error || 'erro'), 500);
    events = res.data || [];
  }

  let processed = 0;
  let failed = 0;
  let skipped = 0;
  let dead = 0;
  let claimed = 0;
  const details: Array<{ eventId: string; result: string }> = [];

  for (const ev of events) {
    const token = await claimEvent(ev);
    if (!token) {
      skipped += 1;
      details.push({ eventId: ev.asaas_event_id, result: 'claim perdido/lease vigente' });
      continue;
    }
    if (token === 'dead') {
      dead += 1;
      details.push({ eventId: ev.asaas_event_id, result: 'morto (teto de tentativas)' });
      continue;
    }
    claimed += 1;
    try {
      const result = await processEvent(ev);
      const marked = await markClaimedEvent(ev, token, 'processado', null, 0);
      if (!marked) {
        skipped += 1;
        details.push({ eventId: ev.asaas_event_id, result: 'lease perdido na marcação final' });
        continue;
      }
      if (result.applied) processed += 1;
      else skipped += 1;
      details.push({ eventId: ev.asaas_event_id, result: result.note });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const attempts = ev.attempts + 1;
      const outcome = workerFailureOutcome(attempts);
      await markClaimedEvent(ev, token, outcome, message, attempts);
      if (outcome === 'morto') {
        dead += 1;
        await createBillingAlert(
          ev.owner_id,
          'billing_event_dead',
          `Evento ${ev.asaas_event_id} (${ev.event}) virou 'morto' após ${attempts} tentativas: ${message}`,
          { asaasEventId: ev.asaas_event_id, event: ev.event, attempts }
        );
      } else {
        failed += 1;
      }
      details.push({ eventId: ev.asaas_event_id, result: `${outcome}: ${message}` });
    }
  }

  // Lote cheio: re-dispara no máximo 2x para drenar a fila.
  if (events.length >= limit && depth < 2 && typeof body.eventId !== 'string') {
    const p = retriggerWorker(depth + 1);
    try {
      if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(p);
      else void p;
    } catch {
      void p;
    }
  }

  return jsonResponse({
    ok: true,
    checked: events.length,
    claimed,
    processed,
    skipped,
    failed,
    dead,
    maxAttempts: WORKER_MAX_ATTEMPTS,
    details,
  });
});
