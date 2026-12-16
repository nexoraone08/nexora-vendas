// Reconciliação real com a Asaas (v8.7) — rotina compartilhada.
// ---------------------------------------------------------------------------
// Usada por: asaas-billing (action status / pay-overdue), asaas-checkout
// (reconciliação rápida antes de criar Checkout) e asaas-scheduler
// (varredura leve de divergências). Busca, nesta ordem:
//   assinatura vinculada -> customer vinculado -> checkout_sessions ->
//   eventos irmãos já identificados -> e-mail com exatamente um customer.
// externalReference NÃO é usado para listar (não presumimos suporte da
// API a esse filtro); ele continua valendo na resolução de dono do worker.
// Corrige plano/status/datas/last_payment a partir da Asaas + cobranças
// (decisão pura em planLogic.reconcileDecision). Múltiplas ACTIVE: adota
// a confirmada mais recente e enfileira o DELETE das extras + alerta.
// Nunca rebaixa por "não encontrei" e nunca toca last_event_at.

import {
  createBillingAlert,
  fetchAsaasSubscription,
  findCustomersByEmail,
  listPaymentsBySubscription,
  listSubscriptionsByCustomer,
  supabaseRest,
  toCents,
  type AsaasPayment,
  type AsaasSubscription,
} from './asaas.ts';
import { enqueueSubscriptionCancel } from './cancelQueue.ts';
import {
  patchProfile,
  profileToState,
  stateToProfilePatch,
  upsertSubscriptionRow,
  type ProfileRow,
} from './profileState.ts';
import {
  reconcileDecision,
  type ReconcileSubscriptionInfo,
} from './planLogic.ts';
import { normalizeEmail } from './ownerResolution.ts';

export type ReconcileResult = {
  reconciled: boolean;
  found: boolean;
  reason: string;
  adoptedSubscriptionId: string | null;
  cancelledExtraIds: string[];
};

/** Data real de um pagamento (paymentDate/clientPaymentDate/confirmedDate). */
export function paymentRealDate(payment: AsaasPayment): string | null {
  const raw = payment.paymentDate || payment.clientPaymentDate || payment.confirmedDate;
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    // Meio-dia BRT: a data exibida em pt-BR não muda por fuso.
    return new Date(`${raw}T12:00:00.000-03:00`).toISOString();
  }
  const d = new Date(raw);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

function summarizePayments(payments: AsaasPayment[], billingType?: string): {
  hasConfirmedPayment: boolean;
  lastConfirmedPaymentAt: string | null;
  lastConfirmedDueDate: string | null;
  overdueDueDate: string | null;
} {
  let lastConfirmed: AsaasPayment | null = null;
  let lastConfirmedMs = -1;
  let overdueDueDate: string | null = null;
  for (const payment of payments) {
    const status = (payment.status || '').toUpperCase();
    // Pix só conta como pago no RECEIVED (CONFIRMED pode ser cautelar).
    const paid =
      (billingType || '').toUpperCase() === 'PIX'
        ? status === 'RECEIVED'
        : status === 'CONFIRMED' || status === 'RECEIVED';
    if (paid) {
      const when = paymentRealDate(payment);
      const ms = when ? new Date(when).getTime() : 0;
      if (ms >= lastConfirmedMs) {
        lastConfirmedMs = ms;
        lastConfirmed = payment;
      }
    }
    if (status === 'OVERDUE' && payment.dueDate) {
      if (!overdueDueDate || payment.dueDate < overdueDueDate) {
        overdueDueDate = payment.dueDate;
      }
    }
  }
  // Cobrança vencida só conta como carência se não houve confirmação
  // posterior ao vencimento dela.
  if (overdueDueDate && lastConfirmed?.dueDate && lastConfirmed.dueDate >= overdueDueDate) {
    overdueDueDate = null;
  }
  return {
    hasConfirmedPayment: lastConfirmed !== null,
    lastConfirmedPaymentAt: lastConfirmed ? paymentRealDate(lastConfirmed) : null,
    lastConfirmedDueDate: lastConfirmed?.dueDate || null,
    overdueDueDate,
  };
}

async function customerCandidates(profile: ProfileRow): Promise<string[]> {
  const ids = new Set<string>();
  if (profile.asaas_customer_id) ids.add(profile.asaas_customer_id);

  // checkout_sessions (histórico do dono) pode guardar o customer.
  const sessions = await supabaseRest<Array<{ asaas_customer_id: string | null }>>(
    'checkout_sessions',
    {
      service: true,
      query: `select=asaas_customer_id&owner_id=eq.${profile.id}&asaas_customer_id=not.is.null&order=created_at.desc&limit=5`,
    }
  );
  if (sessions.ok && sessions.data) {
    for (const row of sessions.data) {
      if (row.asaas_customer_id) ids.add(row.asaas_customer_id);
    }
  }

  // Eventos irmãos já identificados deste dono.
  const events = await supabaseRest<Array<{ asaas_customer_id: string | null }>>(
    'billing_events',
    {
      service: true,
      query: `select=asaas_customer_id&owner_id=eq.${profile.id}&asaas_customer_id=not.is.null&order=created_at.desc&limit=5`,
    }
  );
  if (events.ok && events.data) {
    for (const row of events.data) {
      if (row.asaas_customer_id) ids.add(row.asaas_customer_id);
    }
  }

  // E-mail: só se houver exatamente um customer com esse e-mail.
  if (ids.size === 0) {
    const email = normalizeEmail(profile.email);
    if (email) {
      const found = await findCustomersByEmail(email);
      if (found.ok && found.data.length === 1) ids.add(found.data[0].id);
    }
  }
  return [...ids];
}

export async function reconcileOwner(
  profile: ProfileRow,
  opts: { light?: boolean } = {}
): Promise<ReconcileResult> {
  const state = profileToState(profile);
  const subscriptions = new Map<string, AsaasSubscription>();
  let asaasError: string | null = null;

  // 1) Assinatura vinculada.
  if (profile.asaas_subscription_id) {
    const linked = await fetchAsaasSubscription(profile.asaas_subscription_id);
    if (linked.ok) {
      subscriptions.set(linked.data.id, linked.data);
    } else if (linked.status === 404) {
      subscriptions.set(profile.asaas_subscription_id, {
        id: profile.asaas_subscription_id,
        customer: profile.asaas_customer_id || '',
        status: 'DELETED',
        deleted: true,
        value: undefined,
      });
    } else {
      asaasError = linked.error;
    }
  }

  // 2) Assinaturas dos customers candidatos (na varredura leve do
  //    scheduler, só o customer vinculado para não pesar).
  const customers = opts.light
    ? profile.asaas_customer_id
      ? [profile.asaas_customer_id]
      : []
    : await customerCandidates(profile);
  for (const customerId of customers.slice(0, 3)) {
    const list = await listSubscriptionsByCustomer(customerId);
    if (!list.ok) {
      asaasError = asaasError || list.error;
      continue;
    }
    for (const sub of list.data) subscriptions.set(sub.id, sub);
  }

  if (subscriptions.size === 0) {
    return {
      reconciled: false,
      found: false,
      reason: asaasError
        ? `não consegui falar com a Asaas agora (${asaasError})`
        : 'nenhuma assinatura encontrada na Asaas para esta conta',
      adoptedSubscriptionId: null,
      cancelledExtraIds: [],
    };
  }

  // 3) Cobranças de cada candidata (teto para não estourar a função).
  const infos: ReconcileSubscriptionInfo[] = [];
  for (const sub of [...subscriptions.values()].slice(0, 10)) {
    let summary = {
      hasConfirmedPayment: false,
      lastConfirmedPaymentAt: null as string | null,
      lastConfirmedDueDate: null as string | null,
      overdueDueDate: null as string | null,
    };
    if (sub.status === 'ACTIVE') {
      const payments = await listPaymentsBySubscription(sub.id);
      if (payments.ok) summary = summarizePayments(payments.data, sub.billingType);
      else asaasError = asaasError || payments.error;
    }
    infos.push({
      id: sub.id,
      customerId: sub.customer || null,
      status: sub.deleted ? 'DELETED' : sub.status || 'ACTIVE',
      valueCents: toCents(sub.value),
      nextDueDate: sub.nextDueDate || null,
      ...summary,
    });
  }

  const decision = reconcileDecision(state, profile.asaas_subscription_id, infos);
  const result: ReconcileResult = {
    reconciled: decision.reconciled,
    found: decision.found,
    reason: decision.reason,
    adoptedSubscriptionId: decision.adoptSubscriptionId,
    cancelledExtraIds: decision.cancelExtraIds,
  };

  // 4) Extras ACTIVE: fila de cancelamento + alerta (invariante).
  for (const extraId of decision.cancelExtraIds) {
    const extra = subscriptions.get(extraId);
    const queued = await enqueueSubscriptionCancel({
      ownerId: profile.id,
      asaasSubscriptionId: extraId,
      asaasCustomerId: extra?.customer || profile.asaas_customer_id,
      plan: 'profissional',
      valueCents: toCents(extra?.value),
      reason: 'assinatura ACTIVE extra descoberta na reconciliação',
    });
    await createBillingAlert(
      profile.id,
      'extra_active_subscription',
      `Assinatura ACTIVE extra ${extraId} descoberta na reconciliação; DELETE ${queued ? 'enfileirado' : 'NÃO enfileirado (falha ao gravar)'}.`,
      { asaasSubscriptionId: extraId, adoptedSubscriptionId: decision.adoptSubscriptionId }
    );
  }

  // 5) Aplica o patch decidido + vínculo adotado.
  if (decision.patch || decision.adoptSubscriptionId) {
    const nextState = { ...state, ...(decision.patch || {}) };
    const patch = stateToProfilePatch(
      { ...nextState, lastTransitionAt: new Date().toISOString() },
      {
        ...(decision.adoptSubscriptionId
          ? { asaas_subscription_id: decision.adoptSubscriptionId }
          : {}),
        ...(decision.adoptCustomerId
          ? { asaas_customer_id: decision.adoptCustomerId }
          : {}),
        ...(decision.adoptSubscriptionId &&
        subscriptions.get(decision.adoptSubscriptionId)?.billingType
          ? {
              billing_type:
                subscriptions.get(decision.adoptSubscriptionId)?.billingType,
            }
          : {}),
      }
    );
    const ok = await patchProfile(profile.id, patch);
    if (!ok) {
      return {
        ...result,
        reconciled: false,
        reason: 'conferi na Asaas, mas não consegui gravar o alinhamento no banco',
      };
    }
    const adopted = decision.adoptSubscriptionId
      ? subscriptions.get(decision.adoptSubscriptionId)
      : undefined;
    if (adopted && adopted.status === 'ACTIVE') {
      await upsertSubscriptionRow(
        profile.id,
        adopted,
        nextState.planStatus === 'em_carencia' ? 'em_carencia' : 'ativa'
      );
    }
  }
  return result;
}
