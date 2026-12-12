// Camada de cobrança do app (v7.1 — Asaas via Supabase Edge Functions).
// ---------------------------------------------------------------------------
// O app NUNCA fala com a Asaas diretamente e NUNCA vê a chave da Asaas:
// ele só chama as Edge Functions (asaas-checkout / asaas-billing) com o
// JWT do usuário logado. O cartão nunca passa pelo app — o pagamento é
// feito na página hospedada do Checkout da Asaas. CPF/CNPJ não é coletado
// nem armazenado no NEXORA: se a Asaas pedir, é no Checkout dela.
// Sem Supabase configurado ou sem login, todas as funções devolvem
// "not-configured" / "not-logged-in" com mensagem em pt-BR.

import { getSupabase, isSupabaseConfigured } from './supabase';
import { getCurrentUser, syncPlanFromProfile, type AuthUser } from './auth';
import {
  loadPlanCache,
  effectivePlanIdFromCache,
  type PlanId,
  type PlanCache,
} from './nexoraData';

export type BillingResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export type CheckoutResponse = {
  checkoutUrl: string;
  checkoutId: string | null;
};

export type BillingStatus = PlanCache & {
  /** Plano efetivo (com a regra "vencido = Gratuito até reconfirmar"). */
  effectivePlan: PlanId;
  /** O usuário já usou o trial de 30 dias (uma única vez por conta). */
  trialUsed: boolean;
  /** Dias restantes do trial (0 se não está em trial). */
  trialDaysLeft: number;
};

function friendlyBillingError(message: string): string {
  const m = (message || '').toLowerCase();
  if (m.includes('not-configured') || m.includes('supabase não configurado')) {
    return 'A nuvem ainda não está configurada neste aparelho. Configure o Supabase primeiro.';
  }
  if (m.includes('not-logged-in') || m.includes('faça login')) {
    return 'Faça login na sua conta para assinar ou testar um plano.';
  }
  if (m.includes('trial-already-used') || m.includes('já usou')) {
    return 'Você já usou seu teste grátis de 30 dias. Para continuar com o Profissional, assine um plano.';
  }
  if (m.includes('already-active') || m.includes('já está ativo')) {
    return 'Este plano já está ativo na sua conta.';
  }
  if (m.includes('cpf_required_by_asaas') || m.includes('cpf')) {
    return 'A Asaas pediu os dados do pagador (CPF/CNPJ) no Checkout. Continue na página da Asaas para completar — o NEXORA não guarda esses dados.';
  }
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
    return { ok: false, error: 'Supabase não configurado. Configure o projeto de desenvolvimento primeiro.' };
  }
  const supabase = getSupabase();
  if (!supabase) return { ok: false, error: 'Supabase não configurado.' };
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: 'Faça login na sua conta para continuar.' };
  try {
    const { data, error } = await supabase.functions.invoke(name, { body });
    if (error) return { ok: false, error: friendlyBillingError(error.message) };
    const payload = data as { ok?: boolean; error?: string } | null;
    if (payload && payload.ok === false) {
      return { ok: false, error: friendlyBillingError(payload.error || 'Erro no servidor de cobrança.') };
    }
    return { ok: true, data: (data as T) ?? ({} as T) };
  } catch (err) {
    return { ok: false, error: friendlyBillingError(err instanceof Error ? err.message : 'Erro de rede.') };
  }
}

/** Status atual da cobrança, lido do banco (fonte da verdade) + cache. */
export async function getBillingStatus(user?: AuthUser | null): Promise<BillingStatus> {
  const cache = loadPlanCache();
  const currentUser = user ?? (await getCurrentUser());
  if (currentUser && isSupabaseConfigured()) {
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
 * Uma única vez por conta. O servidor recusa se o trial já foi usado.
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
 * Cria o Checkout recorrente (só cartão de crédito na v7.1) e devolve a URL
 * da página hospedada da Asaas. O app abre essa URL numa nova aba.
 */
export async function createCheckout(
  plan: Exclude<PlanId, 'gratuito'>
): Promise<BillingResult<CheckoutResponse>> {
  return invokeBillingFunction<CheckoutResponse>('asaas-checkout', {
    plan,
    // v7.3: origem do app para o callback obrigatório do Checkout Asaas
    // (success/cancel/expired voltam para esta origem com ?checkout=...).
    returnUrl: window.location.origin,
  });
}

/**
 * Troca de plano — só usada para DOWNGRADE (plano menor): agenda a troca
 * para o próximo ciclo, sem Checkout e sem reembolso automático.
 * Upgrade usa createCheckout() (novo Checkout; o plano só muda com o
 * pagamento confirmado).
 */
export async function changePlan(
  plan: Exclude<PlanId, 'gratuito'>
): Promise<BillingResult<{ scheduled: boolean; message: string }>> {
  return invokeBillingFunction('asaas-billing', { action: 'change-plan', plan });
}

/**
 * Cancela a assinatura de forma PROGRAMADA (correção C4): nenhum DELETE
 * imediato na Asaas; o acesso pago continua até o fim do período pago.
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

/** Reconferir o status na Asaas (reconciliação, sem polling automático). */
export async function refreshBillingStatus(): Promise<BillingResult<BillingStatus>> {
  const result = await invokeBillingFunction('asaas-billing', { action: 'status' });
  if (!result.ok) return result;
  const user = await getCurrentUser();
  if (user) await syncPlanFromProfile(user);
  return { ok: true, data: await getBillingStatus(user) };
}
