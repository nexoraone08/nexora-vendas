// Estado de cobrança do profile (v8.7) — compartilhado pelas funções.
// ---------------------------------------------------------------------------
// Uma única tradução profiles <-> BillingState e o upsert da linha de
// subscriptions, para checkout/billing/worker/scheduler/reconciliação
// não divergirem. Tudo via service_role (segurança v8.6: authenticated
// não grava plano/cobrança; NÃO há fallback com JWT do usuário).

import { supabaseRest, toCents, type AsaasSubscription } from './asaas.ts';
import {
  emptyBillingState,
  endOfDayBrt,
  planFromValueCents,
  type BillingState,
  type PlanId,
} from './planLogic.ts';

export type ProfileRow = {
  id: string;
  email: string | null;
  name: string | null;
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
  asaas_checkout_id: string | null;
  last_payment_at: string | null;
  last_transition_at: string | null;
  last_event_at: string | null;
  billing_type: string | null;
};

export const PROFILE_SELECT =
  'id,email,name,plan,plan_status,trial_started_at,trial_ends_at,current_period_start,current_period_end,next_due_date,cancel_at_period_end,cancel_scheduled_at,grace_ends_at,pending_plan,asaas_customer_id,asaas_subscription_id,asaas_checkout_id,last_payment_at,last_transition_at,last_event_at,billing_type';

// Banco ainda sem a migração Pix v8.9 (ou cache do PostgREST atrasado):
// as funções leem/gravam sem billing_type em vez de derrubar TODA a
// cobrança — inclusive o "Pagar agora" de uma assinatura de cartão
// antiga em carência (bug v8.9.0: loadProfile falhava e a tela só via
// "Serviço de cobrança indisponível"). Mesmo fallback que o app já
// tinha em src/auth.ts. A migração continua necessária para o Pix
// registrar o meio de pagamento.
export const PROFILE_SELECT_SEM_BILLING_TYPE = PROFILE_SELECT.replace(
  ',billing_type',
  ''
);

function semBillingType(
  body: Record<string, unknown>
): Record<string, unknown> | null {
  if (!('billing_type' in body)) return null;
  const { billing_type: _ignorado, ...resto } = body;
  return resto;
}

export function profileToState(row: ProfileRow): BillingState {
  return {
    ...emptyBillingState(),
    plan: (row.plan === 'profissional' || row.plan === 'premium'
      ? row.plan
      : 'gratuito') as PlanId,
    planStatus: (row.plan_status || 'gratuito') as BillingState['planStatus'],
    trialStartedAt: row.trial_started_at,
    trialEndsAt: row.trial_ends_at,
    currentPeriodStart: row.current_period_start,
    currentPeriodEnd: row.current_period_end,
    nextDueDate: row.next_due_date,
    cancelAtPeriodEnd: row.cancel_at_period_end === true,
    cancelScheduledAt: row.cancel_scheduled_at,
    graceEndsAt: row.grace_ends_at,
    pendingPlan:
      row.pending_plan === 'profissional' || row.pending_plan === 'premium'
        ? row.pending_plan
        : null,
    lastPaymentAt: row.last_payment_at,
    lastTransitionAt: row.last_transition_at,
    lastEventAt: row.last_event_at,
  };
}

/**
 * Patch de profiles a partir do estado. last_event_at só entra quando
 * `includeLastEventAt` (worker aplicando evento); o scheduler nunca
 * toca esse campo (guarda fora-de-ordem viva).
 */
export function stateToProfilePatch(
  state: BillingState,
  extra: Record<string, unknown> = {},
  includeLastEventAt = false
): Record<string, unknown> {
  return {
    plan: state.plan,
    plan_status: state.planStatus,
    trial_started_at: state.trialStartedAt,
    trial_ends_at: state.trialEndsAt,
    current_period_start: state.currentPeriodStart,
    current_period_end: state.currentPeriodEnd,
    next_due_date: state.nextDueDate,
    cancel_at_period_end: state.cancelAtPeriodEnd,
    cancel_scheduled_at: state.cancelScheduledAt,
    grace_ends_at: state.graceEndsAt,
    pending_plan: state.pendingPlan,
    last_payment_at: state.lastPaymentAt,
    last_transition_at: state.lastTransitionAt,
    ...(includeLastEventAt ? { last_event_at: state.lastEventAt } : {}),
    ...extra,
  };
}

export async function loadProfile(
  userId: string
): Promise<{ profile: ProfileRow | null; backendOk: boolean; error?: string }> {
  let res = await supabaseRest<ProfileRow[]>('profiles', {
    service: true,
    query: `select=${PROFILE_SELECT}&id=eq.${encodeURIComponent(userId)}`,
  });
  if (!res.ok) {
    // Fallback pré-migração Pix: sem a coluna billing_type.
    res = await supabaseRest<ProfileRow[]>('profiles', {
      service: true,
      query: `select=${PROFILE_SELECT_SEM_BILLING_TYPE}&id=eq.${encodeURIComponent(userId)}`,
    });
  }
  if (!res.ok) return { profile: null, backendOk: false, error: res.error };
  const row = res.data && res.data[0] ? res.data[0] : null;
  return {
    profile: row ? { ...row, billing_type: row.billing_type ?? null } : null,
    backendOk: true,
  };
}

export async function patchProfile(
  userId: string,
  body: Record<string, unknown>
): Promise<boolean> {
  const res = await supabaseRest('profiles', {
    service: true,
    method: 'PATCH',
    query: `id=eq.${encodeURIComponent(userId)}`,
    body,
  });
  if (res.ok) return true;
  const fallback = semBillingType(body);
  if (!fallback) return false;
  const retry = await supabaseRest('profiles', {
    service: true,
    method: 'PATCH',
    query: `id=eq.${encodeURIComponent(userId)}`,
    body: fallback,
  });
  return retry.ok;
}

export type SubscriptionRow = {
  id: string;
  owner_id: string;
  asaas_customer_id: string;
  asaas_subscription_id: string;
  plan: string;
  value_cents: number;
  status: string;
  current_period_start: string | null;
  current_period_end: string | null;
  next_due_date: string | null;
  cancel_at_period_end: boolean | null;
  cancel_scheduled_at: string | null;
  canceled_at: string | null;
  cancel_delete_attempts: number | null;
  cancel_delete_next_retry_at: string | null;
  cancel_delete_error: string | null;
  billing_type: string | null;
  created_at: string;
  updated_at: string;
};

export const SUBSCRIPTION_SELECT =
  'id,owner_id,asaas_customer_id,asaas_subscription_id,plan,value_cents,status,current_period_start,current_period_end,next_due_date,cancel_at_period_end,cancel_scheduled_at,canceled_at,cancel_delete_attempts,cancel_delete_next_retry_at,cancel_delete_error,billing_type,created_at,updated_at';

export const SUBSCRIPTION_SELECT_SEM_BILLING_TYPE = SUBSCRIPTION_SELECT.replace(
  'billing_type,',
  ''
);

export async function loadSubscriptionRow(
  asaasSubscriptionId: string
): Promise<SubscriptionRow | null> {
  let res = await supabaseRest<SubscriptionRow[]>('subscriptions', {
    service: true,
    query: `select=${SUBSCRIPTION_SELECT}&asaas_subscription_id=eq.${encodeURIComponent(asaasSubscriptionId)}&limit=1`,
  });
  if (!res.ok) {
    res = await supabaseRest<SubscriptionRow[]>('subscriptions', {
      service: true,
      query: `select=${SUBSCRIPTION_SELECT_SEM_BILLING_TYPE}&asaas_subscription_id=eq.${encodeURIComponent(asaasSubscriptionId)}&limit=1`,
    });
  }
  if (!res.ok || !res.data || !res.data[0]) return null;
  return { ...res.data[0], billing_type: res.data[0].billing_type ?? null };
}

/** Status Asaas -> status da tabela subscriptions (espelho real). */
export function subscriptionRowStatus(asaasStatus: string | undefined, deleted?: boolean): string {
  if (deleted === true) return 'cancelada';
  switch (asaasStatus) {
    case 'ACTIVE':
      return 'ativa';
    case 'INACTIVE':
    case 'EXPIRED':
      return 'expirada';
    default:
      return 'ativa';
  }
}

/**
 * Upsert da linha de subscriptions a partir da assinatura reconfirmada.
 * Valor fora dos planos conhecidos NÃO inventa linha (retorna false).
 * Não sobrescreve a fila de cancelamento (cancel_delete_*) nem as
 * marcas de cancelamento programado, salvo pedido explícito em `extra`.
 */
export async function upsertSubscriptionRow(
  ownerId: string,
  asaas: AsaasSubscription,
  status: string,
  extra: Record<string, unknown> = {}
): Promise<boolean> {
  const plan = planFromValueCents(toCents(asaas.value));
  if (!plan || plan === 'gratuito') return false;
  const body: Record<string, unknown> = {
    owner_id: ownerId,
    asaas_customer_id: asaas.customer,
    asaas_subscription_id: asaas.id,
    plan,
    value_cents: toCents(asaas.value),
    cycle: asaas.cycle || 'MONTHLY',
    billing_type: asaas.billingType || null,
    status,
    current_period_end: endOfDayBrt(asaas.nextDueDate || null),
    next_due_date: asaas.nextDueDate || null,
    ...extra,
  };
  const existing = await loadSubscriptionRow(asaas.id);
  if (existing) {
    // Não rouba linha de outro dono: divergência vira erro de quem chama.
    if (existing.owner_id !== ownerId) return false;
    const res = await supabaseRest('subscriptions', {
      service: true,
      method: 'PATCH',
      query: `id=eq.${existing.id}`,
      body,
    });
    if (res.ok) return true;
    const fallback = semBillingType(body);
    if (!fallback) return false;
    const retry = await supabaseRest('subscriptions', {
      service: true,
      method: 'PATCH',
      query: `id=eq.${existing.id}`,
      body: fallback,
    });
    return retry.ok;
  }
  const res = await supabaseRest('subscriptions', {
    service: true,
    method: 'POST',
    body,
  });
  if (res.ok) return true;
  const fallback = semBillingType(body);
  if (!fallback) return false;
  const retry = await supabaseRest('subscriptions', {
    service: true,
    method: 'POST',
    body: fallback,
  });
  return retry.ok;
}

export async function patchSubscriptionRow(
  rowId: string,
  body: Record<string, unknown>
): Promise<boolean> {
  const res = await supabaseRest('subscriptions', {
    service: true,
    method: 'PATCH',
    query: `id=eq.${encodeURIComponent(rowId)}`,
    body,
  });
  if (res.ok) return true;
  const fallback = semBillingType(body);
  if (!fallback) return false;
  const retry = await supabaseRest('subscriptions', {
    service: true,
    method: 'PATCH',
    query: `id=eq.${encodeURIComponent(rowId)}`,
    body: fallback,
  });
  return retry.ok;
}
