// Lógica pura de cobrança (v7.1) — cópia para as Edge Functions (Deno).
// ---------------------------------------------------------------------------
// Equivalente a src/billingLogic.ts (a versão canônica, testada localmente).
// Se mudar uma regra aqui, mude lá também e rode `npm run test:local`.
// Não importa nada do app: este arquivo é autocontido para o Deno.
// Regras: trial 30 dias 1x por conta sem cartão/cobrança; plano só sobe
// com PAYMENT_CONFIRMED (ou RECEIVED + reconfirmação); CHECKOUT_PAID e
// SUBSCRIPTION_CREATED sozinhos não liberam; cancelamento programado sem
// DELETE imediato; carência de 7 dias; datas da Asaas, nunca calculadas.

export type PlanId = 'gratuito' | 'profissional' | 'premium';

export type PlanStatus =
  | 'gratuito'
  | 'trial'
  | 'ativo'
  | 'em_carencia'
  | 'inadimplente'
  | 'cancelado'
  | 'cancelado_programado';

export const PLAN_PRICES_CENTS: Record<Exclude<PlanId, 'gratuito'>, number> = {
  profissional: 1990,
  premium: 2990,
};

export const TRIAL_DAYS = 30;
export const GRACE_DAYS = 7;

export type BillingState = {
  plan: PlanId;
  planStatus: PlanStatus;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  nextDueDate: string | null;
  cancelAtPeriodEnd: boolean;
  cancelScheduledAt: string | null;
  graceEndsAt: string | null;
  pendingPlan: PlanId | null;
  lastTransitionAt: string | null;
};

export function emptyBillingState(): BillingState {
  return {
    plan: 'gratuito',
    planStatus: 'gratuito',
    trialStartedAt: null,
    trialEndsAt: null,
    currentPeriodEnd: null,
    nextDueDate: null,
    cancelAtPeriodEnd: false,
    cancelScheduledAt: null,
    graceEndsAt: null,
    pendingPlan: null,
    lastTransitionAt: null,
  };
}

function toMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function effectivePlanId(state: BillingState, now: Date = new Date()): PlanId {
  const nowMs = now.getTime();
  if (state.planStatus === 'trial') {
    const ends = toMs(state.trialEndsAt);
    if (ends !== null && nowMs >= ends) return 'gratuito';
    return state.plan;
  }
  if (
    state.planStatus === 'ativo' ||
    state.planStatus === 'em_carencia' ||
    state.planStatus === 'cancelado_programado'
  ) {
    const ends = toMs(state.currentPeriodEnd);
    if (ends !== null && nowMs >= ends) return 'gratuito';
    return state.plan;
  }
  return state.plan === 'profissional' || state.plan === 'premium' ? state.plan : 'gratuito';
}

export function canStartTrial(state: BillingState): boolean {
  if (state.trialStartedAt) return false;
  if (state.planStatus === 'ativo' || state.planStatus === 'em_carencia') return false;
  if (state.planStatus === 'trial') return false;
  return true;
}

export function startTrialState(state: BillingState, now: Date = new Date()): BillingState {
  if (!canStartTrial(state)) return state;
  const ends = new Date(now.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
  return {
    ...state,
    plan: 'profissional',
    planStatus: 'trial',
    trialStartedAt: now.toISOString(),
    trialEndsAt: ends.toISOString(),
    lastTransitionAt: now.toISOString(),
  };
}

export type BillingEventType =
  | 'CHECKOUT_CREATED'
  | 'CHECKOUT_PAID'
  | 'CHECKOUT_CANCELED'
  | 'CHECKOUT_EXPIRED'
  | 'SUBSCRIPTION_CREATED'
  | 'SUBSCRIPTION_UPDATED'
  | 'SUBSCRIPTION_INACTIVATED'
  | 'SUBSCRIPTION_DELETED'
  | 'PAYMENT_CREATED'
  | 'PAYMENT_CONFIRMED'
  | 'PAYMENT_RECEIVED'
  | 'PAYMENT_OVERDUE'
  | 'PAYMENT_REFUNDED'
  | 'PAYMENT_CHARGEBACK_REQUESTED'
  | 'PAYMENT_DELETED';

export type BillingEventInput = {
  event: BillingEventType;
  plan?: PlanId;
  currentPeriodEnd?: string | null;
  nextDueDate?: string | null;
  eventDate?: string | null;
};

export function shouldApplyEvent(
  state: BillingState,
  input: BillingEventInput
): { apply: boolean; reason: string } {
  const eventMs = toMs(input.eventDate);
  const lastMs = toMs(state.lastTransitionAt);
  if (eventMs !== null && lastMs !== null && eventMs < lastMs) {
    return { apply: false, reason: 'evento mais antigo que o estado atual' };
  }
  switch (input.event) {
    case 'PAYMENT_CONFIRMED':
      return { apply: true, reason: 'pagamento confirmado' };
    case 'PAYMENT_OVERDUE':
      if (state.planStatus === 'em_carencia') {
        return { apply: false, reason: 'já está em carência; a data-limite não reinicia' };
      }
      if (state.planStatus !== 'ativo') {
        return { apply: false, reason: 'sem assinatura ativa para entrar em carência' };
      }
      return { apply: true, reason: 'pagamento vencido: entra em carência' };
    case 'PAYMENT_REFUNDED':
    case 'PAYMENT_CHARGEBACK_REQUESTED':
      if (
        state.planStatus === 'gratuito' ||
        state.planStatus === 'cancelado' ||
        state.planStatus === 'inadimplente'
      ) {
        return { apply: false, reason: 'já sem acesso pago' };
      }
      return { apply: true, reason: 'estorno/contestação: corta o acesso pago' };
    case 'SUBSCRIPTION_DELETED':
    case 'SUBSCRIPTION_INACTIVATED':
      return { apply: true, reason: 'assinatura encerrada/inativada na Asaas' };
    default:
      return { apply: false, reason: 'evento só de registro; não muda o plano sozinho' };
  }
}

export function applyBillingEvent(
  state: BillingState,
  input: BillingEventInput,
  now: Date = new Date()
): BillingState {
  const decision = shouldApplyEvent(state, input);
  if (!decision.apply) return state;
  const nowIso = now.toISOString();
  const withDates = (partial: Partial<BillingState>): BillingState => ({
    ...state,
    ...partial,
    currentPeriodEnd:
      input.currentPeriodEnd !== undefined ? input.currentPeriodEnd : state.currentPeriodEnd,
    nextDueDate: input.nextDueDate !== undefined ? input.nextDueDate : state.nextDueDate,
    lastTransitionAt: nowIso,
  });
  switch (input.event) {
    case 'PAYMENT_CONFIRMED': {
      const plan = input.plan && input.plan !== 'gratuito' ? input.plan : state.plan;
      return withDates({
        plan,
        planStatus: 'ativo',
        cancelAtPeriodEnd: false,
        cancelScheduledAt: null,
        graceEndsAt: null,
        pendingPlan: null,
      });
    }
    case 'PAYMENT_OVERDUE': {
      const graceEnds = new Date(now.getTime() + GRACE_DAYS * 24 * 60 * 60 * 1000);
      return withDates({ planStatus: 'em_carencia', graceEndsAt: graceEnds.toISOString() });
    }
    case 'PAYMENT_REFUNDED':
    case 'PAYMENT_CHARGEBACK_REQUESTED':
      return withDates({ plan: 'gratuito', planStatus: 'inadimplente', graceEndsAt: null });
    case 'SUBSCRIPTION_DELETED':
    case 'SUBSCRIPTION_INACTIVATED': {
      const ends = toMs(state.currentPeriodEnd);
      if (ends !== null && ends > now.getTime() && state.plan !== 'gratuito') {
        return withDates({ planStatus: 'cancelado_programado', cancelAtPeriodEnd: true });
      }
      return withDates({
        plan: 'gratuito',
        planStatus: 'cancelado',
        cancelAtPeriodEnd: false,
        pendingPlan: null,
      });
    }
    default:
      return state;
  }
}

export function schedulerTransitions(
  state: BillingState,
  now: Date = new Date()
): { next: BillingState; applied: string[] } {
  const applied: string[] = [];
  let next = { ...state };
  const nowMs = now.getTime();
  if (next.planStatus === 'trial') {
    const ends = toMs(next.trialEndsAt);
    if (ends !== null && nowMs >= ends) {
      next = { ...next, plan: 'gratuito', planStatus: 'gratuito', lastTransitionAt: now.toISOString() };
      applied.push('SCHEDULER_TRIAL_EXPIRED');
    }
  }
  if (next.cancelAtPeriodEnd && next.planStatus === 'cancelado_programado') {
    const ends = toMs(next.currentPeriodEnd);
    if (ends !== null && nowMs >= ends) {
      next = {
        ...next,
        plan: 'gratuito',
        planStatus: 'cancelado',
        cancelAtPeriodEnd: false,
        pendingPlan: null,
        lastTransitionAt: now.toISOString(),
      };
      applied.push('SCHEDULER_CANCELLATION_APPLIED');
    }
  }
  if (next.pendingPlan && next.planStatus === 'ativo') {
    const ends = toMs(next.currentPeriodEnd);
    if (ends !== null && nowMs >= ends) {
      next = { ...next, plan: next.pendingPlan, pendingPlan: null, lastTransitionAt: now.toISOString() };
      applied.push('SCHEDULER_DOWNGRADE_APPLIED');
    }
  }
  if (next.planStatus === 'em_carencia') {
    const graceEnds = toMs(next.graceEndsAt);
    if (graceEnds !== null && nowMs >= graceEnds) {
      next = {
        ...next,
        plan: 'gratuito',
        planStatus: 'inadimplente',
        graceEndsAt: null,
        lastTransitionAt: now.toISOString(),
      };
      applied.push('SCHEDULER_GRACE_EXPIRED');
    }
  }
  return { next, applied };
}

export function backoffMs(attempts: number): number {
  const table = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];
  return table[Math.min(Math.max(attempts - 1, 0), table.length - 1)];
}

export const WORKER_MAX_ATTEMPTS = 10;
