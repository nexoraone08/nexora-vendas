// Lógica pura de cobrança do NEXORA VENDAS (v8.7 — Asaas, Etapa 4).
// ---------------------------------------------------------------------------
// Este arquivo NÃO fala com rede, Supabase ou Asaas. É só regra de negócio
// pura, testada localmente (scripts/billing-logic.test.ts) e reutilizada
// pelo app. As Edge Functions têm o ESPELHO desta lógica em
// supabase/functions/_shared/planLogic.ts — o corpo é idêntico; se mudar
// uma regra aqui, mude lá também e rode `npm run test:local`.
//
// Regras aprovadas (não mudar sem aprovação): Profissional R$ 19,90 /
// Premium R$ 29,90; trial de 30 dias sem cartão e sem cobrança automática;
// carência de 7 dias a partir do vencimento; cancelamento mantém o acesso
// até o fim do período pago; downgrade no próximo ciclo; upgrade libera
// após a confirmação do pagamento (nova assinatura, anterior cancelada,
// sem pró-rata); CPF/CNPJ só no Checkout hospedado da Asaas; o plano só
// sobe com PAYMENT_CONFIRMED (ou RECEIVED reconfirmado). Datas de
// vencimento/renovação são as retornadas pela Asaas — nunca chutadas.

export type PlanId = 'gratuito' | 'profissional' | 'premium';

export type PlanStatus =
  | 'gratuito'
  | 'trial'
  | 'ativo'
  | 'em_carencia'
  | 'inadimplente'
  | 'cancelado'
  | 'cancelado_programado';

/** Única fonte dos preços pagos (centavos). Nenhum outro lugar hardcoda valor. */
export const PLAN_PRICES_CENTS: Record<Exclude<PlanId, 'gratuito'>, number> = {
  profissional: 1990,
  premium: 2990,
};

export const TRIAL_DAYS = 30;
export const GRACE_DAYS = 7;
/** Teto de tentativas do worker antes de o evento virar 'morto' (v8.7). */
export const WORKER_MAX_ATTEMPTS = 10;
/** Lease de um evento 'processando': depois disso outro worker pode resgatar. */
export const WORKER_LEASE_MS = 10 * 60 * 1000;

const PLAN_ORDER: PlanId[] = ['gratuito', 'profissional', 'premium'];

/** Plano a partir do valor em centavos; valor fora da tabela = null (não chuta). */
export function planFromValueCents(cents: number): PlanId | null {
  if (cents === PLAN_PRICES_CENTS.profissional) return 'profissional';
  if (cents === PLAN_PRICES_CENTS.premium) return 'premium';
  return null;
}

/**
 * Premissa de fuso (v8.7, documentada): datas da Asaas são "AAAA-MM-DD"
 * (dia civil brasileiro). O fim do período/carência é o FIM DESSE DIA em
 * America/Sao_Paulo, tratado como UTC-03:00 fixo (o Brasil não tem mais
 * horário de verão desde 2019). Ex.: nextDueDate 2027-01-10 ->
 * 2027-01-11T02:59:59.999Z. Nunca usar T23:59:59Z (cortaria 3h do dia pago).
 */
export function endOfDayBrt(dateOnly: string | null | undefined): string | null {
  if (!dateOnly || !/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) return null;
  const d = new Date(`${dateOnly}T23:59:59.999-03:00`);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

/** Início do dia civil brasileiro (AAAA-MM-DD -> 00:00 -03:00). */
export function startOfDayBrt(dateOnly: string | null | undefined): string | null {
  if (!dateOnly || !/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) return null;
  const d = new Date(`${dateOnly}T00:00:00.000-03:00`);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

/** Soma dias a uma data AAAA-MM-DD (aritmética de calendário, sem fuso). */
export function addDaysToDateOnly(dateOnly: string, days: number): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) return null;
  const [y, m, d] = dateOnly.split('-').map(Number);
  const base = new Date(Date.UTC(y, m - 1, d));
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString().slice(0, 10);
}

/**
 * Fim da carência: vencimento (dueDate da cobrança vencida) + 7 dias,
 * fim do dia em America/Sao_Paulo (-03:00). A carência conta do
 * VENCIMENTO, não do dia em que o webhook foi processado.
 */
export function graceEndsAtForDueDate(dueDate: string | null | undefined): string | null {
  if (!dueDate) return null;
  const plus = addDaysToDateOnly(dueDate, GRACE_DAYS);
  return plus ? endOfDayBrt(plus) : null;
}

/** Estado de cobrança de um usuário (espelho de profiles + cache local). */
export type BillingState = {
  plan: PlanId;
  planStatus: PlanStatus;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  /** Início do ciclo pago atual (dueDate da cobrança confirmada). */
  currentPeriodStart: string | null;
  /** Fim do ciclo pago, vindo da Asaas (nextDueDate, fim do dia BRT). */
  currentPeriodEnd: string | null;
  /** Próximo vencimento, vindo da Asaas (AAAA-MM-DD ou null). */
  nextDueDate: string | null;
  cancelAtPeriodEnd: boolean;
  cancelScheduledAt: string | null;
  /** Fim da carência de 7 dias (dueDate + 7, fim do dia BRT). */
  graceEndsAt: string | null;
  /** Troca de plano agendada para o próximo ciclo (downgrade). */
  pendingPlan: PlanId | null;
  /** Data real do último pagamento confirmado (Asaas). */
  lastPaymentAt: string | null;
  /** Última transição aplicada (auditoria; scheduler também grava). */
  lastTransitionAt: string | null;
  /**
   * Maior event_date de evento Asaas já APLICADO (v8.7). É a guarda
   * fora-de-ordem viva: evento com event_date anterior é ignorado.
   * O scheduler NÃO toca neste campo.
   */
  lastEventAt: string | null;
};

export function emptyBillingState(): BillingState {
  return {
    plan: 'gratuito',
    planStatus: 'gratuito',
    trialStartedAt: null,
    trialEndsAt: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    nextDueDate: null,
    cancelAtPeriodEnd: false,
    cancelScheduledAt: null,
    graceEndsAt: null,
    pendingPlan: null,
    lastPaymentAt: null,
    lastTransitionAt: null,
    lastEventAt: null,
  };
}

function toMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function maxIso(a: string | null, b: string | null | undefined): string | null {
  const am = toMs(a);
  const bm = toMs(b);
  if (am === null) return bm === null ? a : (b as string);
  if (bm === null) return a;
  return bm > am ? (b as string) : a;
}

/**
 * Plano efetivo de leitura: o banco é a fonte da verdade, mas data
 * vencida sem reconfirmação não libera plano pago para sempre.
 * Carência mantém o plano até graceEndsAt (mesmo com o período pago
 * vencido) — espelho do cache do app (effectivePlanIdFromCache).
 */
export function effectivePlanId(state: BillingState, now: Date = new Date()): PlanId {
  const nowMs = now.getTime();
  if (state.planStatus === 'trial') {
    const ends = toMs(state.trialEndsAt);
    if (ends !== null && nowMs >= ends) return 'gratuito';
    return state.plan;
  }
  if (state.planStatus === 'em_carencia') {
    const grace = toMs(state.graceEndsAt);
    if (grace !== null && nowMs >= grace) return 'gratuito';
    return state.plan;
  }
  if (state.planStatus === 'ativo' || state.planStatus === 'cancelado_programado') {
    const ends = toMs(state.currentPeriodEnd);
    if (ends !== null && nowMs >= ends) return 'gratuito';
    return state.plan;
  }
  // gratuito / inadimplente / cancelado: sem acesso pago.
  return 'gratuito';
}

/**
 * Pode iniciar o trial? Uma única vez por conta e nunca com assinatura
 * ativa, em carência ou com cancelamento programado (v8.7: mesmo sem
 * trial anterior, quem já paga não ganha trial por cima).
 */
export function canStartTrial(state: BillingState): boolean {
  if (state.trialStartedAt) return false;
  if (
    state.planStatus === 'ativo' ||
    state.planStatus === 'em_carencia' ||
    state.planStatus === 'cancelado_programado' ||
    state.planStatus === 'trial'
  ) {
    return false;
  }
  if (state.cancelAtPeriodEnd) return false;
  return true;
}

/** Código de recusa do trial (para a tela diferenciar as mensagens). */
export function trialRefusalCode(
  state: BillingState
): 'trial-already-used' | 'trial-not-available' | null {
  if (canStartTrial(state)) return null;
  if (state.trialStartedAt) return 'trial-already-used';
  return 'trial-not-available';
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

// ---------------------------------------------------------------------------
// Guarda anti-dupla-assinatura do Checkout (v8.7, auditoria C4)
// ---------------------------------------------------------------------------

export type CheckoutPurpose = 'new' | 'upgrade';

export type CheckoutGuardResult =
  | { allowed: true; purpose: CheckoutPurpose }
  | {
      allowed: false;
      code:
        | 'already-active'
        | 'cancel-scheduled'
        | 'overdue'
        | 'use-change-plan'
        | 'needs-reconciliation';
      message: string;
      /** Ação sugerida para a tela (ex.: 'pay-overdue', 'uncancel'). */
      action?: 'pay-overdue' | 'uncancel' | 'change-plan' | 'refresh-status';
    };

/**
 * Decide se um novo Checkout pode ser criado. Regras aprovadas:
 * - ativo/carência/cancelado_programado no MESMO plano: already-active.
 * - cancelado_programado em qualquer outro plano: cancel-scheduled
 *   (manter a assinatura ou aguardar o fim; nunca uma segunda recorrente).
 * - em carência (outro plano): overdue — a ação é pagar a cobrança aberta.
 * - downgrade NUNCA via Checkout: use-change-plan (vale no próximo ciclo).
 * - upgrade com assinatura ativa: permitido, mas só como intenção
 *   registrada purpose=upgrade substituindo a assinatura vinculada
 *   (linkedSubscriptionId obrigatório; sem vínculo, reconciliar antes).
 * - trial pode assinar (o trial encerra na confirmação do pagamento).
 * - gratuito/inadimplente/cancelado: permitido DEPOIS da reconciliação
 *   rápida na função (se a Asaas tiver uma ACTIVE perdida, ela é adotada
 *   e esta guarda passa a bloquear).
 */
export function checkoutGuard(
  state: BillingState,
  targetPlan: Exclude<PlanId, 'gratuito'>,
  opts: { linkedSubscriptionId?: string | null } = {}
): CheckoutGuardResult {
  const status = state.planStatus;
  const cancelScheduled = status === 'cancelado_programado' || state.cancelAtPeriodEnd;
  if (
    (status === 'ativo' || status === 'em_carencia' || cancelScheduled) &&
    state.plan === targetPlan
  ) {
    return {
      allowed: false,
      code: 'already-active',
      message: 'Este plano já está ativo na sua conta.',
    };
  }
  if (cancelScheduled) {
    return {
      allowed: false,
      code: 'cancel-scheduled',
      message:
        'Você tem um cancelamento programado. Mantenha a assinatura atual ou aguarde o fim do período pago para assinar outro plano.',
      action: 'uncancel',
    };
  }
  if (status === 'em_carencia') {
    return {
      allowed: false,
      code: 'overdue',
      message:
        'Há um pagamento atrasado na sua assinatura. Pague a cobrança aberta para manter o plano, em vez de criar uma nova assinatura.',
      action: 'pay-overdue',
    };
  }
  if (status === 'ativo') {
    if (PLAN_ORDER.indexOf(targetPlan) < PLAN_ORDER.indexOf(state.plan)) {
      return {
        allowed: false,
        code: 'use-change-plan',
        message:
          'Para o plano menor, use a troca agendada: ela vale a partir do próximo ciclo, sem nova cobrança agora.',
        action: 'change-plan',
      };
    }
    // Upgrade: só com assinatura vinculada conhecida para substituir.
    if (!opts.linkedSubscriptionId) {
      return {
        allowed: false,
        code: 'needs-reconciliation',
        message:
          'Não encontrei sua assinatura atual vinculada. Use "Atualizar status" para conferir antes do upgrade.',
        action: 'refresh-status',
      };
    }
    return { allowed: true, purpose: 'upgrade' };
  }
  // trial / gratuito / inadimplente / cancelado
  return { allowed: true, purpose: 'new' };
}

/** Guardas da troca agendada (downgrade) — espelho tela/servidor. */
export function downgradeGuard(
  state: BillingState,
  targetPlan: Exclude<PlanId, 'gratuito'>,
  opts: { linkedSubscriptionId?: string | null } = {}
): { allowed: true } | { allowed: false; code: string; message: string } {
  if (state.planStatus === 'cancelado_programado' || state.cancelAtPeriodEnd) {
    return {
      allowed: false,
      code: 'cancel-scheduled',
      message: 'Há um cancelamento programado; a troca de plano não se aplica.',
    };
  }
  if (state.planStatus === 'em_carencia') {
    return {
      allowed: false,
      code: 'overdue',
      message: 'Há um pagamento atrasado. Pague a cobrança aberta antes de trocar de plano.',
    };
  }
  if (state.planStatus !== 'ativo') {
    return {
      allowed: false,
      code: 'no-active-subscription',
      message: 'Você ainda não tem assinatura ativa. Use "Assinar" em vez de trocar de plano.',
    };
  }
  if (state.plan === targetPlan) {
    return {
      allowed: false,
      code: 'already-active',
      message: 'Este plano já está ativo na sua conta.',
    };
  }
  if (PLAN_ORDER.indexOf(targetPlan) > PLAN_ORDER.indexOf(state.plan)) {
    return {
      allowed: false,
      code: 'use-checkout',
      message: 'Upgrade é pelo Checkout do plano maior; o plano muda após a confirmação do pagamento.',
    };
  }
  if (!opts.linkedSubscriptionId) {
    return {
      allowed: false,
      code: 'needs-reconciliation',
      message: 'Não encontrei sua assinatura vinculada. Use "Atualizar status" antes da troca.',
    };
  }
  return { allowed: true };
}

// ---------------------------------------------------------------------------
// Eventos de webhook (máquina de estados)
// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// Pix (v8.9): assinatura billingType=PIX, pagamento manual mensal.
// Plano Pix só libera no PAYMENT_RECEIVED reconfirmado (CONFIRMED pode
// ser temporário em bloqueio cautelar). CPF/CNPJ validado aqui e enviado
// à Asaas pelo servidor; nunca gravado no banco do NEXORA.
// ---------------------------------------------------------------------------

export type BillingType = 'CREDIT_CARD' | 'PIX';

export function normalizeDocument(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\D/g, '') : '';
}

export function isValidCpfCnpj(value: unknown): boolean {
  const doc = normalizeDocument(value);
  if (doc.length !== 11 && doc.length !== 14) return false;
  if (/^(\d)\1+$/.test(doc)) return false;
  const digit = (base: string, weights: number[]) => {
    const sum = weights.reduce((acc, w, i) => acc + Number(base[i]) * w, 0);
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  if (doc.length === 11) {
    const d1 = digit(doc, [10,9,8,7,6,5,4,3,2]);
    const d2 = digit(doc, [11,10,9,8,7,6,5,4,3,2]);
    return d1 === Number(doc[9]) && d2 === Number(doc[10]);
  }
  const d1 = digit(doc, [5,4,3,2,9,8,7,6,5,4,3,2]);
  const d2 = digit(doc, [6,5,4,3,2,9,8,7,6,5,4,3,2]);
  return d1 === Number(doc[12]) && d2 === Number(doc[13]);
}

export function isPixBillingType(value: unknown): boolean {
  return typeof value === 'string' && value.toUpperCase() === 'PIX';
}

/** Pix: só RECEIVED libera. Cartão: CONFIRMED (ou RECEIVED) libera. */
export function paymentEventReleasesPlan(
  event: string,
  billingType: unknown
): boolean {
  if (isPixBillingType(billingType)) return event === 'PAYMENT_RECEIVED';
  return event === 'PAYMENT_CONFIRMED' || event === 'PAYMENT_RECEIVED';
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
  /** Plano da assinatura envolvida (do valor reconfirmado na Asaas). */
  plan?: PlanId;
  currentPeriodStart?: string | null;
  /** Fim do ciclo corrente, vindo da Asaas (ISO). Nunca calculado aqui. */
  currentPeriodEnd?: string | null;
  /** Próximo vencimento, vindo da Asaas (AAAA-MM-DD). */
  nextDueDate?: string | null;
  /** Vencimento da cobrança do evento (AAAA-MM-DD) — base da carência. */
  dueDate?: string | null;
  /** Data real do pagamento (Asaas), para last_payment_at. */
  lastPaymentAt?: string | null;
  /** Data do evento na Asaas (dateCreated, ISO) — guarda fora-de-ordem. */
  eventDate?: string | null;
  /**
   * A assinatura do evento é a vinculada ao profile? (v8.7)
   * undefined = chamador antigo/sem informação (não bloqueia);
   * false = assinatura de outra origem: CONFIRMED não aplica nem toca
   * o profile, salvo adoção/upgrade legítimo registrado.
   */
  subscriptionLinked?: boolean;
  /** Adoção (primeira assinatura) ou upgrade com intenção registrada. */
  isLegitAdoptionOrUpgrade?: boolean;
  /**
   * Estorno/chargeback reconfirmado na Asaas: 'full-current' corta o
   * acesso; 'partial-or-old' é só registro + alerta (não corta).
   */
  refundScope?: 'full-current' | 'partial-or-old';
};

export function shouldApplyEvent(
  state: BillingState,
  input: BillingEventInput
): { apply: boolean; reason: string } {
  // Guarda fora-de-ordem viva (v8.7): evento anterior ao maior
  // event_date já aplicado é ignorado. O scheduler não grava
  // lastEventAt, então ele nunca bloqueia um evento legítimo.
  const eventMs = toMs(input.eventDate);
  const lastEventMs = toMs(state.lastEventAt);
  if (eventMs !== null && lastEventMs !== null && eventMs < lastEventMs) {
    return { apply: false, reason: 'evento anterior ao último já aplicado (fora de ordem)' };
  }
  switch (input.event) {
    case 'PAYMENT_CONFIRMED':
      if (input.subscriptionLinked === false && !input.isLegitAdoptionOrUpgrade) {
        return {
          apply: false,
          reason: 'pagamento de assinatura não vinculada e sem adoção/upgrade legítimo',
        };
      }
      return { apply: true, reason: 'pagamento confirmado' };
    case 'PAYMENT_OVERDUE':
      if (input.subscriptionLinked === false && !input.isLegitAdoptionOrUpgrade) {
        return { apply: false, reason: 'vencimento de assinatura não vinculada' };
      }
      if (state.planStatus === 'em_carencia') {
        return { apply: false, reason: 'já está em carência; a data-limite não reinicia' };
      }
      if (state.cancelAtPeriodEnd || state.planStatus === 'cancelado_programado') {
        return {
          apply: false,
          reason: 'cancelamento programado prevalece; sem carência nova',
        };
      }
      if (state.planStatus !== 'ativo') {
        return { apply: false, reason: 'sem assinatura ativa para entrar em carência' };
      }
      return { apply: true, reason: 'pagamento vencido: entra em carência' };
    case 'PAYMENT_REFUNDED':
    case 'PAYMENT_CHARGEBACK_REQUESTED':
      if (input.refundScope === 'partial-or-old') {
        return {
          apply: false,
          reason: 'estorno/chargeback parcial ou de cobrança antiga: só registro e alerta',
        };
      }
      if (
        state.planStatus === 'gratuito' ||
        state.planStatus === 'cancelado' ||
        state.planStatus === 'inadimplente'
      ) {
        return { apply: false, reason: 'já sem acesso pago' };
      }
      return { apply: true, reason: 'estorno/contestação total vigente: corta o acesso pago' };
    case 'SUBSCRIPTION_DELETED':
    case 'SUBSCRIPTION_INACTIVATED':
      if (input.subscriptionLinked === false && !input.isLegitAdoptionOrUpgrade) {
        return { apply: false, reason: 'assinatura encerrada não é a vinculada' };
      }
      if (state.planStatus === 'cancelado') {
        return { apply: false, reason: 'assinatura já cancelada no banco' };
      }
      return { apply: true, reason: 'assinatura encerrada/inativada na Asaas' };
    default:
      // CHECKOUT_*, SUBSCRIPTION_CREATED/UPDATED, PAYMENT_CREATED/
      // RECEIVED/DELETED: registram, mas sozinhos não mudam o plano.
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
  const base: BillingState = {
    ...state,
    lastTransitionAt: nowIso,
    lastEventAt: maxIso(state.lastEventAt, input.eventDate ?? null),
  };
  switch (input.event) {
    case 'PAYMENT_CONFIRMED': {
      const plan = input.plan && input.plan !== 'gratuito' ? input.plan : state.plan;
      // Não descancela (v8.7): renovação confirmada com cancelamento
      // programado mantém o cancelamento e só atualiza o período cobrado;
      // o DELETE acontece no novo fim do período (worker alerta).
      const keepCancel = state.cancelAtPeriodEnd || state.planStatus === 'cancelado_programado';
      return {
        ...base,
        plan,
        planStatus: keepCancel ? 'cancelado_programado' : 'ativo',
        currentPeriodStart:
          input.currentPeriodStart !== undefined
            ? input.currentPeriodStart
            : state.currentPeriodStart,
        currentPeriodEnd:
          input.currentPeriodEnd !== undefined ? input.currentPeriodEnd : state.currentPeriodEnd,
        nextDueDate: input.nextDueDate !== undefined ? input.nextDueDate : state.nextDueDate,
        lastPaymentAt:
          input.lastPaymentAt !== undefined ? input.lastPaymentAt : state.lastPaymentAt,
        cancelAtPeriodEnd: keepCancel,
        cancelScheduledAt: keepCancel ? state.cancelScheduledAt : null,
        graceEndsAt: null,
        pendingPlan: null,
      };
    }
    case 'PAYMENT_OVERDUE': {
      // Carência do VENCIMENTO da cobrança (dueDate + 7, fim do dia BRT).
      // Sem dueDate (payload antigo), +7 dias de agora. NÃO sobrescreve
      // currentPeriodEnd/nextDueDate: o período pago não muda por atraso.
      const graceEndsAt =
        graceEndsAtForDueDate(input.dueDate) ||
        new Date(now.getTime() + GRACE_DAYS * 24 * 60 * 60 * 1000).toISOString();
      return { ...base, planStatus: 'em_carencia', graceEndsAt };
    }
    case 'PAYMENT_REFUNDED':
    case 'PAYMENT_CHARGEBACK_REQUESTED':
      return {
        ...base,
        plan: 'gratuito',
        planStatus: 'inadimplente',
        graceEndsAt: null,
        pendingPlan: null,
        cancelAtPeriodEnd: false,
        cancelScheduledAt: null,
      };
    case 'SUBSCRIPTION_DELETED':
    case 'SUBSCRIPTION_INACTIVATED': {
      // Com ciclo pago ainda vigente, mantém o acesso até o fim do ciclo
      // (datas do estado, nunca chutadas a partir do evento).
      const ends = toMs(state.currentPeriodEnd);
      if (ends !== null && ends > now.getTime() && state.plan !== 'gratuito') {
        return {
          ...base,
          planStatus: 'cancelado_programado',
          cancelAtPeriodEnd: true,
          cancelScheduledAt: state.cancelScheduledAt || nowIso,
        };
      }
      return {
        ...base,
        plan: 'gratuito',
        planStatus: 'cancelado',
        cancelAtPeriodEnd: false,
        pendingPlan: null,
        graceEndsAt: null,
      };
    }
    default:
      return state;
  }
}

// ---------------------------------------------------------------------------
// Scheduler (transições por data) + decisão de finalização de cancelamento
// ---------------------------------------------------------------------------

export type SchedulerOptions = {
  /**
   * Valor atual da assinatura reconfirmado na Asaas (centavos).
   * Downgrade só vira se o valor já for o do plano pendente — ou se um
   * PAYMENT_CONFIRMED no novo valor já tiver virado o plano (worker).
   * undefined = chamador sem reconfirmação (comportamento antigo/testes).
   */
  asaasValueCents?: number | null;
  downgradeConfirmedByPayment?: boolean;
};

export function schedulerTransitions(
  state: BillingState,
  now: Date = new Date(),
  opts: SchedulerOptions = {}
): { next: BillingState; applied: string[]; blocked: string[] } {
  const applied: string[] = [];
  const blocked: string[] = [];
  let next = { ...state };
  const nowMs = now.getTime();
  const nowIso = now.toISOString();

  // 1) Trial vencido sem assinatura ativa -> Gratuito (sem cobrança).
  if (next.planStatus === 'trial') {
    const ends = toMs(next.trialEndsAt);
    if (ends !== null && nowMs >= ends) {
      next = { ...next, plan: 'gratuito', planStatus: 'gratuito', lastTransitionAt: nowIso };
      applied.push('SCHEDULER_TRIAL_EXPIRED');
    }
  }

  // 2) Cancelamento programado vencido -> Gratuito. Vale para qualquer
  //    status com cancelAtPeriodEnd (inclusive carência+cancelamento:
  //    quem cancelou não ganha carência além do período pago).
  //    ATENÇÃO: no scheduler real, esta transição só é GRAVADA depois de
  //    a Asaas confirmar o DELETE/inativa/404 (cancelamento garantido);
  //    aqui é só a decisão pura de que venceu. Período nulo NÃO finaliza
  //    aqui — ver cancelFinalizationDecision (reconfirma na Asaas).
  if (next.cancelAtPeriodEnd) {
    const ends = toMs(next.currentPeriodEnd);
    if (ends !== null && nowMs >= ends && next.planStatus !== 'cancelado') {
      next = {
        ...next,
        plan: 'gratuito',
        planStatus: 'cancelado',
        cancelAtPeriodEnd: false,
        pendingPlan: null,
        graceEndsAt: null,
        lastTransitionAt: nowIso,
      };
      applied.push('SCHEDULER_CANCELLATION_APPLIED');
    }
  }

  // 3) Downgrade agendado no fim do ciclo — só com o valor da Asaas já
  //    no plano pendente (ou pagamento confirmado no novo valor).
  if (next.pendingPlan && next.planStatus === 'ativo' && !next.cancelAtPeriodEnd) {
    const ends = toMs(next.currentPeriodEnd);
    if (ends !== null && nowMs >= ends) {
      const pendingCents = PLAN_PRICES_CENTS[next.pendingPlan as Exclude<PlanId, 'gratuito'>];
      const valueOk =
        opts.downgradeConfirmedByPayment === true ||
        opts.asaasValueCents === undefined ||
        opts.asaasValueCents === pendingCents;
      if (valueOk) {
        next = { ...next, plan: next.pendingPlan, pendingPlan: null, lastTransitionAt: nowIso };
        applied.push('SCHEDULER_DOWNGRADE_APPLIED');
      } else {
        blocked.push('SCHEDULER_DOWNGRADE_VALUE_MISMATCH');
      }
    }
  }

  // 4) Carência vencida sem pagamento -> Gratuito/inadimplente.
  //    NÃO deleta a assinatura na Asaas: o usuário pode pagar a cobrança
  //    aberta (pay-overdue) e reativar; só o cancelamento deleta.
  if (next.planStatus === 'em_carencia' && !next.cancelAtPeriodEnd) {
    const graceEnds = toMs(next.graceEndsAt);
    if (graceEnds !== null && nowMs >= graceEnds) {
      next = {
        ...next,
        plan: 'gratuito',
        planStatus: 'inadimplente',
        graceEndsAt: null,
        lastTransitionAt: nowIso,
      };
      applied.push('SCHEDULER_GRACE_EXPIRED');
    }
  }

  // lastEventAt nunca é tocado pelo scheduler (guarda de eventos).
  return { next: { ...next, lastEventAt: state.lastEventAt }, applied, blocked };
}

export type CancelFinalizationDecision =
  | { action: 'wait'; reason: string; periodEnd?: string | null }
  | { action: 'delete-and-finalize'; reason: string; accessUntil: string | null }
  | { action: 'finalize-already-deleted'; reason: string; accessUntil: string | null }
  | { action: 'update-period-end'; reason: string; periodEnd: string };

/**
 * Decisão pura de finalização do cancelamento programado (v8.7).
 * `asaas` = reconfirmação da assinatura vinculada (null = ainda não
 * reconfirmada / sem assinatura vinculada conhecida).
 * - Período conhecido e futuro: espera.
 * - Período conhecido e vencido: DELETE primeiro; só finaliza após a
 *   Asaas confirmar exclusão/inativa/404 (quem chama garante a ordem).
 * - Período nulo: reconfirma — já excluída finaliza; nextDueDate vira o
 *   fim do período; sem data e cancelamento pedido há mais de um ciclo
 *   (30 dias): DELETE mantendo o acesso registrado até
 *   cancelScheduledAt + 30 dias (ou a data da Asaas, se houver).
 */
export function cancelFinalizationDecision(
  state: BillingState,
  now: Date = new Date(),
  asaas: { deleted: boolean; nextDueDate: string | null } | null = null
): CancelFinalizationDecision {
  if (!state.cancelAtPeriodEnd && state.planStatus !== 'cancelado_programado') {
    return { action: 'wait', reason: 'sem cancelamento programado' };
  }
  const nowMs = now.getTime();
  const periodEndMs = toMs(state.currentPeriodEnd);

  if (asaas?.deleted) {
    // Assinatura já não existe na Asaas: finaliza respeitando o acesso
    // até o fim do período pago conhecido (se ainda futuro, espera).
    if (periodEndMs !== null && nowMs < periodEndMs) {
      return {
        action: 'wait',
        reason: 'assinatura já excluída, mas o período pago ainda não acabou',
        periodEnd: state.currentPeriodEnd,
      };
    }
    return {
      action: 'finalize-already-deleted',
      reason: 'assinatura já excluída/inativa na Asaas',
      accessUntil: state.currentPeriodEnd,
    };
  }

  if (periodEndMs !== null) {
    if (nowMs < periodEndMs) {
      return { action: 'wait', reason: 'período pago ainda vigente', periodEnd: state.currentPeriodEnd };
    }
    return {
      action: 'delete-and-finalize',
      reason: 'período pago vencido: DELETE na Asaas e só então finalizar',
      accessUntil: state.currentPeriodEnd,
    };
  }

  // Período nulo: precisa da reconfirmação.
  if (!asaas) {
    return { action: 'wait', reason: 'período desconhecido: reconfirmar assinatura e cobranças na Asaas' };
  }
  if (asaas.nextDueDate) {
    const periodEnd = endOfDayBrt(asaas.nextDueDate);
    if (periodEnd) {
      if (nowMs < (toMs(periodEnd) as number)) {
        return {
          action: 'update-period-end',
          reason: 'nextDueDate da Asaas vira o fim do período',
          periodEnd,
        };
      }
      return {
        action: 'delete-and-finalize',
        reason: 'nextDueDate da Asaas já venceu: DELETE e finalizar',
        accessUntil: periodEnd,
      };
    }
  }
  const scheduledMs = toMs(state.cancelScheduledAt);
  const cycleMs = 30 * 24 * 60 * 60 * 1000;
  if (scheduledMs !== null && nowMs > scheduledMs + cycleMs) {
    return {
      action: 'delete-and-finalize',
      reason: 'sem data na Asaas e cancelamento há mais de um ciclo: DELETE',
      accessUntil: new Date(scheduledMs + cycleMs).toISOString(),
    };
  }
  return { action: 'wait', reason: 'sem data confirmada e dentro de um ciclo do pedido' };
}

// ---------------------------------------------------------------------------
// Worker: claim/lease/teto (decisões puras)
// ---------------------------------------------------------------------------

export type WorkerEventSnapshot = {
  status: string;
  attempts: number;
  claimedAt: string | null;
  nextRetryAt: string | null;
};

/** Um evento 'processando' com lease vencido pode ser resgatado. */
export function isLeaseExpired(claimedAt: string | null, now: Date = new Date()): boolean {
  const claimedMs = toMs(claimedAt);
  if (claimedMs === null) return true; // processando sem claimed_at = resgatável
  return now.getTime() - claimedMs > WORKER_LEASE_MS;
}

export function workerClaimDecision(
  ev: WorkerEventSnapshot,
  now: Date = new Date()
): 'claim' | 'skip' | 'dead' {
  if (ev.status === 'processado' || ev.status === 'morto') return 'skip';
  if (ev.attempts >= WORKER_MAX_ATTEMPTS) return 'dead';
  if (ev.status === 'recebido') return 'claim';
  if (ev.status === 'falhou') {
    const retryMs = toMs(ev.nextRetryAt);
    return retryMs === null || retryMs <= now.getTime() ? 'claim' : 'skip';
  }
  if (ev.status === 'processando') {
    return isLeaseExpired(ev.claimedAt, now) ? 'claim' : 'skip';
  }
  return 'skip';
}

/** Depois de uma falha: volta para a fila ou morre (teto de tentativas). */
export function workerFailureOutcome(attemptsAfterFailure: number): 'falhou' | 'morto' {
  return attemptsAfterFailure >= WORKER_MAX_ATTEMPTS ? 'morto' : 'falhou';
}

/** Backoff de reprocessamento do worker (ms): 1min, 5min, 15min, 1h, 6h, 6h... */
export function backoffMs(attempts: number): number {
  const table = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];
  return table[Math.min(Math.max(attempts - 1, 0), table.length - 1)];
}

// ---------------------------------------------------------------------------
// Reconciliação (decisão pura a partir do que a Asaas respondeu)
// ---------------------------------------------------------------------------

export type ReconcileSubscriptionInfo = {
  id: string;
  customerId: string | null;
  /** Status Asaas: ACTIVE / INACTIVE / EXPIRED (ou 'DELETED' sintético). */
  status: string;
  valueCents: number;
  nextDueDate: string | null;
  /** Há cobrança CONFIRMED/RECEIVED nesta assinatura? */
  hasConfirmedPayment: boolean;
  lastConfirmedPaymentAt: string | null;
  lastConfirmedDueDate: string | null;
  /** Vencimento da cobrança OVERDUE aberta, se houver. */
  overdueDueDate: string | null;
  /**
   * Ligada a checkout/upgrade aberto ou recente (ex.: upgrade Pix
   * aguardando pagamento): NUNCA entra na fila de cancelamento da
   * reconciliação (auditoria v8.10, A2). Na dúvida, não deleta.
   */
  protectedFromCancel?: boolean;
};

/** Sessão de checkout como lida pela reconciliação (só o necessário). */
export type CheckoutSessionGuardInfo = {
  asaasSubscriptionId: string | null;
  status: string;
  purpose: string;
  expiresAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

/**
 * Quais assinaturas a reconciliação NÃO pode cancelar (A2):
 * - assinatura de sessão aberta e não expirada (upgrade Pix aguardando
 *   pagamento fica aberto por até 30 dias);
 * - assinatura de sessão de upgrade recente (24h), mesmo já fechada,
 *   enquanto o pagamento confirma e o vínculo troca;
 * - se há sessão aberta/recente de upgrade SEM id de assinatura
 *   gravado, protege TODAS as extras (não dá para saber qual é a nova).
 */
export function checkoutCancelProtection(
  sessions: CheckoutSessionGuardInfo[],
  now: Date = new Date()
): { protectedIds: Set<string>; protectAllExtras: boolean } {
  const protectedIds = new Set<string>();
  let protectAllExtras = false;
  const RECENT_MS = 24 * 60 * 60 * 1000;
  for (const session of sessions) {
    const open = session.status === 'aberto';
    const notExpired =
      !session.expiresAt || (toMs(session.expiresAt) ?? 0) > now.getTime();
    const lastTouchMs =
      toMs(session.updatedAt) ?? toMs(session.createdAt) ?? null;
    const recent =
      lastTouchMs !== null && now.getTime() - lastTouchMs < RECENT_MS;
    const guarded =
      (open && notExpired) || (session.purpose === 'upgrade' && recent);
    if (!guarded) continue;
    if (session.asaasSubscriptionId) {
      protectedIds.add(session.asaasSubscriptionId);
    } else if (session.purpose === 'upgrade') {
      protectAllExtras = true;
    }
  }
  return { protectedIds, protectAllExtras };
}

export type ReconcileDecision = {
  found: boolean;
  reconciled: boolean;
  reason: string;
  adoptSubscriptionId: string | null;
  adoptCustomerId: string | null;
  /** Assinaturas ACTIVE extras para enfileirar DELETE + alerta. */
  cancelExtraIds: string[];
  patch: Partial<BillingState> | null;
};

/**
 * Decide a reconciliação a partir das assinaturas encontradas na Asaas.
 * - Nenhuma: found=false, nada muda (nunca rebaixa por "não achei").
 * - Múltiplas ACTIVE: adota a confirmada mais recente; extras vão para
 *   a fila de cancelamento + alerta (invariante: uma ACTIVE por dono),
 *   EXCETO as protegidas por checkout/upgrade aberto ou recente
 *   (protectedFromCancel — upgrade Pix aguardando pagamento, A2).
 * - ACTIVE + pagamento confirmado: ativo (respeitando cancelamento
 *   programado da mesma assinatura vinculada).
 * - ACTIVE + cobrança vencida sem confirmação do ciclo: carência do
 *   vencimento.
 * - ACTIVE sem pagamento confirmado: NÃO sobe o plano; só alinha datas.
 * - INACTIVE/EXPIRED/deleted: respeita o período pago conhecido.
 */
export function reconcileDecision(
  state: BillingState,
  linkedSubscriptionId: string | null,
  subscriptions: ReconcileSubscriptionInfo[],
  now: Date = new Date()
): ReconcileDecision {
  const none = (reason: string): ReconcileDecision => ({
    found: false,
    reconciled: false,
    reason,
    adoptSubscriptionId: null,
    adoptCustomerId: null,
    cancelExtraIds: [],
    patch: null,
  });
  if (subscriptions.length === 0) {
    return none('nenhuma assinatura encontrada na Asaas para esta conta');
  }
  const actives = subscriptions.filter((s) => s.status === 'ACTIVE');
  const byRecency = (a: ReconcileSubscriptionInfo, b: ReconcileSubscriptionInfo) => {
    const am = toMs(a.lastConfirmedPaymentAt) ?? -1;
    const bm = toMs(b.lastConfirmedPaymentAt) ?? -1;
    if (bm !== am) return bm - am;
    return (b.nextDueDate || '').localeCompare(a.nextDueDate || '');
  };

  if (actives.length > 0) {
    const sorted = [...actives].sort(byRecency);
    // Com pagamento confirmado vence; sem nenhum confirmado, mantém a
    // vinculada (se ativa) em vez de adotar uma desconhecida.
    const confirmed = sorted.filter((s) => s.hasConfirmedPayment);
    const chosen =
      confirmed[0] ||
      sorted.find((s) => s.id === linkedSubscriptionId) ||
      sorted[0];
    const extras = actives
      .filter((s) => s.id !== chosen.id && !s.protectedFromCancel)
      .map((s) => s.id);
    const plan = planFromValueCents(chosen.valueCents);
    if (!plan) {
      return {
        found: true,
        reconciled: false,
        reason: 'assinatura ativa com valor fora dos planos conhecidos; nada foi alterado',
        adoptSubscriptionId: null,
        adoptCustomerId: null,
        cancelExtraIds: extras,
        patch: null,
      };
    }
    const periodEnd = endOfDayBrt(chosen.nextDueDate);
    const keepCancel =
      state.cancelAtPeriodEnd && chosen.id === linkedSubscriptionId;
    if (chosen.hasConfirmedPayment && !chosen.overdueDueDate) {
      return {
        found: true,
        reconciled: true,
        reason: extras.length
          ? 'assinatura ativa confirmada adotada; extras enfileiradas para cancelamento'
          : 'assinatura ativa e pagamento confirmado conferidos na Asaas',
        adoptSubscriptionId: chosen.id,
        adoptCustomerId: chosen.customerId,
        cancelExtraIds: extras,
        patch: {
          plan,
          planStatus: keepCancel ? 'cancelado_programado' : 'ativo',
          currentPeriodStart: startOfDayBrt(chosen.lastConfirmedDueDate) ?? state.currentPeriodStart,
          currentPeriodEnd: periodEnd ?? state.currentPeriodEnd,
          nextDueDate: chosen.nextDueDate ?? state.nextDueDate,
          lastPaymentAt: chosen.lastConfirmedPaymentAt ?? state.lastPaymentAt,
          graceEndsAt: null,
          cancelAtPeriodEnd: keepCancel,
          cancelScheduledAt: keepCancel ? state.cancelScheduledAt : null,
          pendingPlan: keepCancel ? state.pendingPlan : state.pendingPlan,
        },
      };
    }
    if (
      chosen.overdueDueDate &&
      !keepCancel &&
      (chosen.hasConfirmedPayment ||
        state.planStatus === 'ativo' ||
        state.planStatus === 'em_carencia')
    ) {
      return {
        found: true,
        reconciled: true,
        reason: 'cobrança vencida encontrada na Asaas: carência a partir do vencimento',
        adoptSubscriptionId: chosen.id,
        adoptCustomerId: chosen.customerId,
        cancelExtraIds: extras,
        patch: {
          plan,
          planStatus: 'em_carencia',
          graceEndsAt: graceEndsAtForDueDate(chosen.overdueDueDate),
          nextDueDate: chosen.nextDueDate ?? state.nextDueDate,
          lastPaymentAt: chosen.lastConfirmedPaymentAt ?? state.lastPaymentAt,
          // currentPeriodEnd não é sobrescrito por atraso.
        },
      };
    }
    // ACTIVE sem pagamento confirmado: não sobe o plano, só alinha vínculo/datas.
    return {
      found: true,
      reconciled: true,
      reason: 'assinatura ativa na Asaas, mas sem pagamento confirmado: plano não foi liberado',
      adoptSubscriptionId: chosen.id,
      adoptCustomerId: chosen.customerId,
      cancelExtraIds: extras,
      patch: {
        nextDueDate: chosen.nextDueDate ?? state.nextDueDate,
      },
    };
  }

  // Nenhuma ACTIVE: INACTIVE/EXPIRED/deleted respeitando o período.
  const linked =
    subscriptions.find((s) => s.id === linkedSubscriptionId) || subscriptions[0];
  const periodEndMs = toMs(state.currentPeriodEnd);
  if (periodEndMs !== null && now.getTime() < periodEndMs && state.plan !== 'gratuito') {
    return {
      found: true,
      reconciled: true,
      reason: 'assinatura encerrada na Asaas; acesso mantido até o fim do período pago',
      adoptSubscriptionId: linked.id,
      adoptCustomerId: linked.customerId,
      cancelExtraIds: [],
      patch: {
        planStatus: 'cancelado_programado',
        cancelAtPeriodEnd: true,
        cancelScheduledAt: state.cancelScheduledAt || now.toISOString(),
      },
    };
  }
  if (state.planStatus === 'ativo' || state.planStatus === 'em_carencia' || state.cancelAtPeriodEnd) {
    return {
      found: true,
      reconciled: true,
      reason: 'assinatura encerrada na Asaas e período pago já acabou',
      adoptSubscriptionId: linked.id,
      adoptCustomerId: linked.customerId,
      cancelExtraIds: [],
      patch: {
        plan: 'gratuito',
        planStatus: 'cancelado',
        cancelAtPeriodEnd: false,
        pendingPlan: null,
        graceEndsAt: null,
      },
    };
  }
  return {
    found: true,
    reconciled: true,
    reason: 'assinatura encerrada na Asaas conferida; conta já estava sem plano pago',
    adoptSubscriptionId: linked.id,
    adoptCustomerId: linked.customerId,
    cancelExtraIds: [],
    patch: null,
  };
}

/** Valida a URL da fatura (invoiceUrl) devolvida pela Asaas. */
export function isAsaasInvoiceUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    return parsed.hostname === 'asaas.com' || parsed.hostname.endsWith('.asaas.com');
  } catch {
    return false;
  }
}

export const PLAN_PRICES_LABEL: Record<PlanId, string> = {
  gratuito: 'R$ 0',
  profissional: 'R$ 19,90',
  premium: 'R$ 29,90',
};

export const PLAN_STATUS_LABELS: Record<PlanStatus, string> = {
  gratuito: 'Gratuito',
  trial: 'Teste grátis',
  ativo: 'Ativo',
  em_carencia: 'Pagamento atrasado (em carência)',
  inadimplente: 'Inadimplente',
  cancelado: 'Cancelado',
  cancelado_programado: 'Cancelamento programado',
};

/**
 * Formata uma data em DD/MM/AAAA (pt-BR) para exibição.
 * Data só-dia (AAAA-MM-DD, ex.: nextDueDate) é formatada direto, sem
 * passar por fuso (new Date('2027-01-10') é meia-noite UTC e viraria
 * 09/01 no Brasil). Datetime é exibido em America/Sao_Paulo.
 */
export function formatBillingDate(value: string | null | undefined): string {
  if (!value) return '';
  const dayOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (dayOnly) return `${dayOnly[3]}/${dayOnly[2]}/${dayOnly[1]}`;
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}
