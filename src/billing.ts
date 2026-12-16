// Camada de cobrança do app (v8.7 — Asaas via Supabase Edge Functions).
// ---------------------------------------------------------------------------
// O app NUNCA fala com a Asaas diretamente e NUNCA vê a chave da Asaas:
// ele só chama as Edge Functions (asaas-checkout / asaas-billing) com o
// JWT do usuário logado. O cartão nunca passa pelo app — o pagamento é
// feito na página hospedada do Checkout da Asaas. CPF/CNPJ não é coletado
// nem armazenado no NEXORA: se a Asaas pedir, é no Checkout dela.
// Sem Supabase configurado ou sem login, todas as funções devolvem
// mensagem em pt-BR. Os códigos 409 do servidor (already-active,
// cancel-scheduled, overdue, use-change-plan, needs-reconciliation...)
// viram mensagens claras na tela.

import { getSupabase, isSupabaseConfigured } from './supabase';
import { getCurrentUser, syncPlanFromProfile, type AuthUser } from './auth';
import {
  loadPlanCache,
  emptyPlanCache,
  effectivePlanIdFromCache,
  type PlanId,
  type PlanCache,
} from './nexoraData';

export type BillingResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; code?: string };

export type CheckoutResponse = {
  checkoutUrl: string;
  checkoutId: string | null;
  subscriptionId?: string | null;
  purpose?: 'new' | 'upgrade';
  paymentMethod?: 'card' | 'pix';
  reused?: boolean;
  note?: string;
};

export type BillingStatus = PlanCache & {
  /** Plano efetivo (com a regra "vencido = Gratuito até reconfirmar"). */
  effectivePlan: PlanId;
  /** O usuário já usou o trial de 30 dias (uma única vez por conta). */
  trialUsed: boolean;
  /** Dias restantes do trial (0 se não está em trial). */
  trialDaysLeft: number;
};

export type RefreshResult = BillingStatus & {
  /** A reconciliação com a Asaas foi concluída? */
  reconciled: boolean;
  /** Alguma assinatura foi encontrada na Asaas? */
  found: boolean;
  /** Explicação honesta do servidor (conferido / não encontrado / erro). */
  reason: string;
};

const CODE_MESSAGES: Record<string, string> = {
  'not-configured':
    'A nuvem ainda não está configurada neste aparelho. Configure o Supabase primeiro.',
  'not-logged-in': 'Faça login na sua conta para assinar ou testar um plano.',
  'trial-already-used':
    'Você já usou seu teste grátis de 30 dias. Para continuar com o Profissional, assine um plano.',
  'trial-not-available':
    'O teste grátis não está disponível com uma assinatura ativa, em carência ou com cancelamento programado.',
  'already-active': 'Este plano já está ativo na sua conta.',
  'cancel-scheduled':
    'Você tem um cancelamento programado. Mantenha a assinatura atual ou aguarde o fim do período pago para assinar outro plano.',
  overdue:
    'Há um pagamento atrasado na sua assinatura. Use "Pagar agora" para pagar a cobrança aberta e manter o plano.',
  'use-change-plan':
    'Para o plano menor, use a troca agendada: ela vale a partir do próximo ciclo, sem nova cobrança agora.',
  'needs-reconciliation':
    'Não encontrei sua assinatura atual vinculada. Use "Atualizar status" para conferir antes de continuar.',
  'checkout-in-progress':
    'Já existe um pagamento em andamento para a sua conta. Aguarde alguns minutos ou use "Atualizar status".',
  'no-open-charge':
    'Não há cobrança aberta para pagar nesta assinatura. Use "Atualizar status" para conferir; se o plano não voltar, assine novamente.',
  'no-active-subscription': 'Não há assinatura ativa para esta ação.',
  'no-cancel-scheduled': 'Não há cancelamento programado para reverter.',
  'uncancel-not-possible':
    'A assinatura já foi encerrada e não pode ser mantida. Para voltar, assine um plano novamente.',
  'billing-backend-unavailable':
    'Serviço de cobrança indisponível no momento. Tente de novo em alguns minutos.',
  'asaas-unavailable':
    'Não consegui falar com a Asaas agora. Tente de novo em alguns minutos.',
  'pix-document-invalid': 'CPF/CNPJ inválido. Confira os números e tente de novo.',
  'pix-payer-name-required': 'Informe o nome completo do pagador para assinar por Pix.',
  'pix-customer-rejected':
    'A Asaas não aceitou os dados do pagador. Confira nome e CPF/CNPJ e tente de novo.',
  cpf_required_by_asaas:
    'A Asaas pediu os dados do pagador (CPF/CNPJ) no Checkout. Continue na página da Asaas para completar — o NEXORA não guarda esses dados.',
};

function friendlyBillingError(message: string, code?: string): string {
  // Erro de backend com detalhe do servidor (ex.: "(falha ao ler sua
  // conta: column ... does not exist)"): mostra o detalhe em vez da
  // mensagem genérica, para o problema ser diagnosticável na tela.
  if (
    code === 'billing-backend-unavailable' &&
    message &&
    message.includes('(')
  ) {
    return message;
  }
  if (code && CODE_MESSAGES[code]) return CODE_MESSAGES[code];
  const m = (message || '').toLowerCase();
  for (const [knownCode, text] of Object.entries(CODE_MESSAGES)) {
    if (m.includes(knownCode)) return text;
  }
  if (m.includes('supabase não configurado')) return CODE_MESSAGES['not-configured'];
  if (m.includes('faça login')) return CODE_MESSAGES['not-logged-in'];
  if (m.includes('já usou')) return CODE_MESSAGES['trial-already-used'];
  if (m.includes('já está ativo')) return CODE_MESSAGES['already-active'];
  if (m.includes('network') || m.includes('fetch failed') || m.includes('failed to fetch')) {
    return 'Sem conexão com o servidor de cobrança. Confira a internet e tente de novo.';
  }
  return 'Não consegui completar. ' + (message || 'Tente de novo.');
}

async function invokeBillingFunction<T>(
  name: 'asaas-checkout' | 'asaas-billing',
  body: Record<string, unknown>
): Promise<BillingResult<T>> {
  if (!isSupabaseConfigured()) {
    return {
      ok: false,
      error: 'Supabase não configurado. Configure o projeto de desenvolvimento primeiro.',
      code: 'not-configured',
    };
  }
  const supabase = getSupabase();
  if (!supabase) return { ok: false, error: 'Supabase não configurado.', code: 'not-configured' };
  const user = await getCurrentUser();
  if (!user) {
    return { ok: false, error: 'Faça login na sua conta para continuar.', code: 'not-logged-in' };
  }
  try {
    const { data, error } = await supabase.functions.invoke(name, { body });
    if (error) {
      // Função respondeu com erro HTTP: o corpo traz { error, code }.
      let serverError = '';
      let serverCode: string | undefined;
      const context = (error as { context?: Response }).context;
      if (context && typeof context.json === 'function') {
        try {
          const payload = (await context.clone().json()) as {
            error?: string;
            code?: string;
          };
          serverError = payload.error || '';
          serverCode = payload.code;
        } catch {
          // corpo não-JSON: usa a mensagem do cliente
        }
      }
      return {
        ok: false,
        error: friendlyBillingError(serverError || error.message, serverCode),
        code: serverCode,
      };
    }
    const payload = data as { ok?: boolean; error?: string; code?: string } | null;
    if (payload && payload.ok === false) {
      return {
        ok: false,
        error: friendlyBillingError(payload.error || 'Erro no servidor de cobrança.', payload.code),
        code: payload.code,
      };
    }
    return { ok: true, data: (data as T) ?? ({} as T) };
  } catch (err) {
    return {
      ok: false,
      error: friendlyBillingError(err instanceof Error ? err.message : 'Erro de rede.'),
    };
  }
}

/** Status atual da cobrança, lido do banco (fonte da verdade) + cache. */
export async function getBillingStatus(user?: AuthUser | null): Promise<BillingStatus> {
  const currentUser = user ?? (await getCurrentUser());
  if (!currentUser) {
    // Sem usuário, plano vazio (v8.7): nunca mostra cache de outra conta.
    return {
      ...emptyPlanCache(),
      effectivePlan: 'gratuito',
      trialUsed: false,
      trialDaysLeft: 0,
    };
  }
  if (isSupabaseConfigured()) {
    // Reconferir no servidor quando der (login / abrir Planos).
    try {
      await syncPlanFromProfile(currentUser);
    } catch {
      // Sem internet: usa o cache local, sem travar o app.
    }
  }
  const fresh = loadPlanCache();
  const effectivePlan = effectivePlanIdFromCache(fresh);
  const trialDaysLeft =
    fresh.planStatus === 'trial' && fresh.trialEndsAt
      ? Math.max(
          0,
          Math.ceil(
            (new Date(fresh.trialEndsAt).getTime() - Date.now()) / (24 * 60 * 60 * 1000)
          )
        )
      : 0;
  return {
    ...fresh,
    effectivePlan,
    trialUsed: fresh.trialStartedAt !== null,
    trialDaysLeft,
  };
}

/**
 * Inicia o trial de 30 dias (sem cartão, sem cobrança, sem Asaas).
 * Uma única vez por conta. O servidor recusa com assinatura ativa, em
 * carência ou cancelamento programado, mesmo sem trial anterior.
 */
export async function startTrial(): Promise<BillingResult<BillingStatus>> {
  const result = await invokeBillingFunction<{ plan: string; trialEndsAt: string }>(
    'asaas-billing',
    { action: 'start-trial' }
  );
  if (!result.ok) return result;
  const user = await getCurrentUser();
  if (user) await syncPlanFromProfile(user);
  return { ok: true, data: await getBillingStatus(user) };
}

/**
 * Cria o Checkout recorrente (só cartão de crédito) e devolve a URL da
 * página hospedada da Asaas. Upgrade também passa por aqui: o servidor
 * registra a intenção (purpose=upgrade) e a assinatura anterior é
 * cancelada após a confirmação, sem pró-rata.
 */
export async function createCheckout(
  plan: Exclude<PlanId, 'gratuito'>
): Promise<BillingResult<CheckoutResponse>> {
  return invokeBillingFunction<CheckoutResponse>('asaas-checkout', {
    plan,
    returnUrl: window.location.origin,
  });
}

/**
 * Assinatura por Pix (v8.9): nome + CPF/CNPJ vão só para a Edge Function
 * criar o cliente na Asaas — não são guardados no NEXORA. Devolve a URL
 * da fatura com o QR Code; o plano só libera no PAYMENT_RECEIVED.
 */
export async function createPixSubscription(
  plan: Exclude<PlanId, 'gratuito'>,
  payerName: string,
  payerDocument: string
): Promise<BillingResult<CheckoutResponse>> {
  return invokeBillingFunction<CheckoutResponse>('asaas-checkout', {
    plan,
    paymentMethod: 'pix',
    payerName,
    payerDocument,
    returnUrl: window.location.origin,
  });
}

/**
 * Troca de plano — só usada para DOWNGRADE (plano menor): agenda a troca
 * para o próximo ciclo, sem Checkout e sem reembolso automático.
 * Upgrade usa createCheckout().
 */
export async function changePlan(
  plan: Exclude<PlanId, 'gratuito'>
): Promise<BillingResult<{ scheduled: boolean; message: string; effectiveAt?: string | null }>> {
  return invokeBillingFunction('asaas-billing', { action: 'change-plan', plan });
}

/**
 * Cancela a assinatura de forma PROGRAMADA: nenhum DELETE imediato na
 * Asaas; o acesso pago continua até o fim do período pago.
 */
export async function cancelSubscription(): Promise<BillingResult<BillingStatus>> {
  const result = await invokeBillingFunction('asaas-billing', { action: 'cancel' });
  if (!result.ok) return result;
  const user = await getCurrentUser();
  if (user) await syncPlanFromProfile(user);
  return { ok: true, data: await getBillingStatus(user) };
}

/** Desiste do cancelamento programado antes do fim do ciclo pago. */
export async function uncancelSubscription(): Promise<BillingResult<BillingStatus>> {
  const result = await invokeBillingFunction('asaas-billing', { action: 'uncancel' });
  if (!result.ok) return result;
  const user = await getCurrentUser();
  if (user) await syncPlanFromProfile(user);
  return { ok: true, data: await getBillingStatus(user) };
}

/**
 * Pagar a cobrança vencida/aberta (carência ou inadimplência): devolve a
 * URL da fatura na Asaas para abrir em nova aba. Sem cobrança aberta, o
 * servidor orienta atualizar o status ou assinar novamente.
 */
export async function payOverdue(): Promise<
  BillingResult<{ invoiceUrl: string; dueDate: string | null; valueCents: number }>
> {
  return invokeBillingFunction('asaas-billing', { action: 'pay-overdue' });
}

/**
 * Reconferir o status na Asaas (reconciliação real, sem polling).
 * Devolve reconciled/found/reason para a tela diferenciar "conferido"
 * de "não encontrei assinatura".
 */
export async function refreshBillingStatus(): Promise<BillingResult<RefreshResult>> {
  const result = await invokeBillingFunction<{
    reconciled?: boolean;
    found?: boolean;
    reason?: string;
  }>('asaas-billing', { action: 'status' });
  if (!result.ok) return result;
  const user = await getCurrentUser();
  if (user) await syncPlanFromProfile(user);
  const status = await getBillingStatus(user);
  return {
    ok: true,
    data: {
      ...status,
      reconciled: result.data.reconciled === true,
      found: result.data.found === true,
      reason: result.data.reason || '',
    },
  };
}
