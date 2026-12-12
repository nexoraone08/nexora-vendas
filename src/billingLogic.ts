// Lógica pura de cobrança do NEXORA VENDAS (v7.1 — Asaas).
// ---------------------------------------------------------------------------
// Este arquivo NÃO fala com rede, Supabase ou Asaas. É só regra de negócio
// pura, para poder ser testada localmente (scripts/billing-logic.test.ts)
// e reutilizada pelo app. As Edge Functions (supabase/functions/_shared)
// têm uma cópia equivalente desta máquina de estados, adaptada ao Deno —
// se mudar uma regra aqui, mude lá também e rode os testes locais.
//
// Regras (plano v7.1, aprovado pelo Ailton):
// - Preços: Gratuito R$ 0, Profissional R$ 19,90/mês, Premium R$ 29,90/mês.
// - Trial de 30 dias, uma única vez por conta, sem cartão, sem cobrança.
//   Fim do trial sem contratar -> Gratuito. NENHUMA cobrança automática.
// - O plano só sobe com confirmação de pagamento (PAYMENT_CONFIRMED, ou
//   PAYMENT_RECEIVED + reconfirmação na Asaas). CHECKOUT_PAID e
//   SUBSCRIPTION_CREATED sozinhos NÃO liberam o acesso pago.
// - Cancelamento é programado (sem DELETE imediato): acesso até o fim do
//   período pago; downgrade só depois. Downgrade de plano vale no próximo
//   ciclo. Upgrade vale após a confirmação do novo pagamento.
// - Inadimplência: carência de 7 dias; depois, Gratuito sem apagar dados.
// - Datas de vencimento/renovação são as retornadas pela Asaas — nunca
//   calculadas no app para assinatura paga. A única data calculada pelo
//   NEXORA é a do trial (início + 30 dias), porque o trial não existe na Asaas.
// - Eventos repetidos ou fora de ordem não mudam o plano errado:
//   idempotência por asaas_event_id + máquina de estados + event_date.
// - Nenhuma função essencial é bloqueada por plano nesta etapa (decisão 9);
//   a sincronização na nuvem continua em todos os planos (decisão 10).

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

export const PLAN_PRICES_LABEL: Record<PlanId, string> = {
  gratuito: 'R$ 0',
  profissional: 'R$ 19,90',
  premium: 'R$ 29,90',
};

export const TRIAL_DAYS = 30;
export const GRACE_DAYS = 7;

export const PLAN_STATUS_LABELS: Record<PlanStatus, string> = {
  gratuito: 'Gratuito',
  trial: 'Teste grátis',
  ativo: 'Ativo',
  em_carencia: 'Pagamento atrasado (em carência)',
  inadimplente: 'Inadimplente',
  cancelado: 'Cancelado',
  cancelado_programado: 'Cancelamento programado',
};

/** Estado de cobrança de um usuário (espelho de profiles + cache local). */
export type BillingState = {
  plan: PlanId;
  planStatus: PlanStatus;
  /** Início do trial (ISO), null se nunca fez trial. */
  trialStartedAt: string | null;
  /** Fim do trial (ISO). Só o trial tem esta data calculada pelo NEXORA. */
  trialEndsAt: string | null;
  /** Fim do ciclo pago, vindo da Asaas (ISO ou null). */
  currentPeriodEnd: string | null;
  /** Próximo vencimento, vindo da Asaas (AAAA-MM-DD ou null). */
  nextDueDate: string | null;
  /** Cancelamento pedido, encerramento no fim do período pago. */
  cancelAtPeriodEnd: boolean;
  /** Quando o cancelamento foi pedido (ISO ou null). */
  cancelScheduledAt: string | null;
  /** Fim da carência de 7 dias (ISO ou null). */
  graceEndsAt: string | null;
  /** Troca de plano agendada para o próximo ciclo (downgrade). */
  pendingPlan: PlanId | null;
  /** Data da última transição de plano aplicada (ISO ou null) — ordenação. */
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

/**
 * Plano efetivo de leitura (app offline / cache): o banco é a fonte da
 * verdade, mas se o cache diz "trial" ou "ativo" com a data já vencida e
 * o app ainda não conseguiu reconfirmar, trata como Gratuito até
 * reconfirmar. Nunca libera plano pago com data vencida indefinidamente.
 */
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
  return state.plan === 'profissional' || state.plan === 'premium'
    ? state.plan
    : 'gratuito';
}

/** Pode iniciar o trial? Só uma vez por conta e sem assinatura ativa. */
export function canStartTrial(state: BillingState): boolean {
  if (state.trialStartedAt) return false;
  if (state.planStatus === 'ativo' || state.planStatus === 'em_carencia') return false;
  if (state.planStatus === 'trial') return false;
  return true;
}

/** Inicia o trial (puro): trial_started_at = agora, trial_ends_at = +30 dias. */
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

/** Eventos de webhook da Asaas relevantes para o plano. */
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
  /** Plano da assinatura envolvida (quando houver). */
  plan?: PlanId;
  /** Fim do ciclo corrente, vindo da Asaas (ISO). Nunca calculado aqui. */
  currentPeriodEnd?: string | null;
  /** Próximo vencimento, vindo da Asaas (AAAA-MM-DD). */
  nextDueDate?: string | null;
  /** Data do evento na Asaas (dateCreated, ISO) — ordenação fora de ordem. */
  eventDate?: string | null;
};

/**
 * Decide se um evento deve ser aplicado, dado o estado atual.
 * Camada 2 e 3 da garantia C7: transições permitidas + ignorar evento
 * mais antigo que a última transição já aplicada.
 * Retorna { apply: true } ou { apply: false, reason }.
 */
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
    case 'SUBSCRIPTION_CREATED':
    case 'SUBSCRIPTION_UPDATED':
    case 'CHECKOUT_CREATED':
    case 'CHECKOUT_PAID':
    case 'CHECKOUT_CANCELED':
    case 'CHECKOUT_EXPIRED':
    case 'PAYMENT_CREATED':
    case 'PAYMENT_RECEIVED':
    case 'PAYMENT_DELETED':
      // Registram, mas sozinhos não mudam o plano (C2).
      return { apply: false, reason: 'evento só de registro; não muda o plano sozinho' };
    default:
      return { apply: false, reason: 'evento desconhecido' };
  }
}

/**
 * Aplica um evento de webhook ao estado (puro). Assume que shouldApplyEvent
 * já foi consultado; eventos "só de registro" devolvem o estado sem mudar.
 * PAYMENT_RECEIVED sozinho não sobe o plano — o worker só o aplica quando
 * já reconfirmou a assinatura na Asaas (ver asaas-worker).
 */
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
      // Com ciclo pago ainda vigente, mantém o acesso até o fim do ciclo.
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

/** Rotina agendada (pura): o que expira hoje, por data, sem apagar dados. */
export function schedulerTransitions(
  state: BillingState,
  now: Date = new Date()
): { next: BillingState; applied: string[] } {
  const applied: string[] = [];
  let next = { ...state };
  const nowMs = now.getTime();

  // 1) Trial vencido sem assinatura ativa -> Gratuito (sem cobrança).
  if (next.planStatus === 'trial') {
    const ends = toMs(next.trialEndsAt);
    if (ends !== null && nowMs >= ends) {
      next = { ...next, plan: 'gratuito', planStatus: 'gratuito', lastTransitionAt: now.toISOString() };
      applied.push('SCHEDULER_TRIAL_EXPIRED');
    }
  }
  // 2) Cancelamento programado vencido -> Gratuito (dados intactos).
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
  // 3) Downgrade agendado (pending_plan) no fim do ciclo -> plano novo.
  if (next.pendingPlan && next.planStatus === 'ativo') {
    const ends = toMs(next.currentPeriodEnd);
    if (ends !== null && nowMs >= ends) {
      next = {
        ...next,
        plan: next.pendingPlan,
        pendingPlan: null,
        lastTransitionAt: now.toISOString(),
      };
      applied.push('SCHEDULER_DOWNGRADE_APPLIED');
    }
  }
  // 4) Carência de 7 dias vencida sem pagamento -> Gratuito.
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

/** Backoff de reprocessamento do worker (ms): 1min, 5min, 15min, 1h, 6h, 6h... */
export function backoffMs(attempts: number): number {
  const table = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];
  return table[Math.min(Math.max(attempts - 1, 0), table.length - 1)];
}

export const WORKER_MAX_ATTEMPTS = 10;

/** Formata uma data ISO em DD/MM/AAAA (pt-BR) para exibição. */
export function formatBillingDate(value: string | null | undefined): string {
  if (!value) return '';
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleDateString('pt-BR');
}
