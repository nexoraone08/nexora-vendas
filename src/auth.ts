// Autenticação do NEXORA VENDAS (v6) — Supabase Auth, e-mail e senha.
// A senha nunca fica guardada no app: quem guarda (com criptografia) é o
// Supabase. Sem Supabase configurado, todas as funções devolvem
// "not-configured" e a tela de Conta explica como configurar.
// Login com Google fica para depois (preparado no plano, não implementado).

import { getSupabase, isSupabaseConfigured } from './supabase';
import {
  loadPlanId,
  savePlanCache,
  loadPlanCache,
  effectivePlanIdFromCache,
  type PlanId,
  type PlanCache,
} from './nexoraData';

export type AuthUser = { id: string; email: string };

export type AuthResult =
  | { ok: true; user: AuthUser | null }
  | { ok: false; error: string };

function friendlyError(message: string): string {
  const m = (message || '').toLowerCase();
  if (m.includes('invalid login credentials') || m.includes('invalid email or password')) {
    return 'E-mail ou senha incorretos. Confira os dois e tente de novo.';
  }
  if (m.includes('user already registered') || m.includes('already registered')) {
    return 'Já existe uma conta com este e-mail. Use "Entrar" em vez de "Criar conta".';
  }
  if (m.includes('password should be at least') || m.includes('weak password')) {
    return 'A senha precisa ter pelo menos 6 caracteres. Escolha uma senha mais forte.';
  }
  if (m.includes('email not confirmed') || m.includes('email link is invalid')) {
    return 'Confirme seu e-mail pelo link enviado antes de entrar.';
  }
  if (m.includes('invalid email')) {
    return 'Informe um e-mail válido.';
  }
  if (m.includes('network') || m.includes('fetch failed') || m.includes('failed to fetch')) {
    return 'Sem conexão com a nuvem. Confira a internet e tente de novo — seus dados continuam salvos neste aparelho.';
  }
  return 'Não consegui completar. ' + (message || 'Tente de novo.');
}

function toAuthUser(raw: { id: string; email?: string | null } | null): AuthUser | null {
  if (!raw) return null;
  return { id: raw.id, email: raw.email || '' };
}

export async function getCurrentUser(): Promise<AuthUser | null> {
  const supabase = getSupabase();
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return toAuthUser(data.session?.user ?? null);
}

export function onAuthChange(cb: (user: AuthUser | null) => void): () => void {
  const supabase = getSupabase();
  if (!supabase) return () => undefined;
  const { data } = supabase.auth.onAuthStateChange((_event, session) => {
    cb(toAuthUser(session?.user ?? null));
  });
  return () => data.subscription.unsubscribe();
}

export async function signUp(
  email: string,
  password: string,
  name: string
): Promise<AuthResult> {
  if (!isSupabaseConfigured()) {
    return { ok: false, error: 'Supabase não configurado. Configure o projeto de desenvolvimento primeiro (veja NEXORA_Configurar_Supabase.md).' };
  }
  const supabase = getSupabase();
  if (!supabase) return { ok: false, error: 'Supabase não configurado.' };
  const { data, error } = await supabase.auth.signUp({
    email: email.trim(),
    password,
    options: { data: { name: name.trim() } },
  });
  if (error) return { ok: false, error: friendlyError(error.message) };
  const user = toAuthUser(data.user ?? null);
  if (user) await ensureProfile(user, name.trim());
  return { ok: true, user };
}

export async function signIn(email: string, password: string): Promise<AuthResult> {
  if (!isSupabaseConfigured()) {
    return { ok: false, error: 'Supabase não configurado. Configure o projeto de desenvolvimento primeiro (veja NEXORA_Configurar_Supabase.md).' };
  }
  const supabase = getSupabase();
  if (!supabase) return { ok: false, error: 'Supabase não configurado.' };
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error) return { ok: false, error: friendlyError(error.message) };
  const user = toAuthUser(data.user ?? null);
  if (user) await syncPlanFromProfile(user);
  return { ok: true, user };
}

export async function signOut(): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) return;
  await supabase.auth.signOut();
}

export async function resetPassword(email: string): Promise<{ ok: boolean; error?: string }> {
  if (!isSupabaseConfigured()) {
    return { ok: false, error: 'Supabase não configurado. Configure o projeto de desenvolvimento primeiro.' };
  }
  const supabase = getSupabase();
  if (!supabase) return { ok: false, error: 'Supabase não configurado.' };
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
    redirectTo: window.location.origin,
  });
  if (error) return { ok: false, error: friendlyError(error.message) };
  return { ok: true };
}

/**
 * Cria/atualiza a linha do vendedor em profiles.
 * v7.1 (correção do plano §2.2): o upsert NUNCA envia `plan`/`plan_status`.
 * Se a linha já existe, o plano do servidor é mantido — um aparelho
 * desatualizado não pode rebaixar quem pagou. Se a linha não existe, o
 * banco cria com o padrão `plan = 'gratuito'` (default da tabela).
 */
export async function ensureProfile(user: AuthUser, name?: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) return;
  // SEGURANÇA (v8.6, auditoria C1): insert que ignora conflito — nunca
  // envia plan/plan_status/datas/ids Asaas (o banco cria gratuito pelos
  // padrões e recusa nascer pago) e nunca sobrescreve a linha existente.
  // O e-mail só entra na criação; depois, authenticated não tem UPDATE
  // de email (a resolução de dono do worker usa profiles.email, então
  // ele não pode ser trocado pelo app). Nome é a única atualização aqui.
  await supabase.from('profiles').upsert(
    {
      id: user.id,
      email: user.email,
      name: name || undefined,
    },
    { onConflict: 'id', ignoreDuplicates: true }
  );
  if (name) {
    await supabase.from('profiles').update({ name }).eq('id', user.id);
  }
}

/**
 * Lê o plano da nuvem (profiles) e guarda no aparelho (cache).
 * v7.1: lê plan + plan_status + datas vindas da Asaas e aplica a regra
 * "trial vencido = Gratuito" e "período pago vencido = Gratuito até
 * reconfirmar" já na leitura. Retorna o plano efetivo.
 */
export async function syncPlanFromProfile(user: AuthUser): Promise<PlanId> {
  const supabase = getSupabase();
  const current = loadPlanId();
  if (!supabase) return current;
  const { data } = await supabase
    .from('profiles')
    .select(
      'plan, plan_status, trial_started_at, trial_ends_at, current_period_end, next_due_date, cancel_at_period_end, cancel_scheduled_at, grace_ends_at, pending_plan'
    )
    .eq('id', user.id)
    .maybeSingle();
  const row = data as Record<string, unknown> | null;
  if (!row) return current;
  const plan = row.plan;
  if (plan !== 'profissional' && plan !== 'premium' && plan !== 'gratuito') return current;
  const cache: Partial<PlanCache> = {
    plan: plan as PlanId,
    trialStartedAt: typeof row.trial_started_at === 'string' ? row.trial_started_at : null,
    trialEndsAt: typeof row.trial_ends_at === 'string' ? row.trial_ends_at : null,
    currentPeriodEnd:
      typeof row.current_period_end === 'string' ? row.current_period_end : null,
    nextDueDate: typeof row.next_due_date === 'string' ? row.next_due_date : null,
    cancelAtPeriodEnd: row.cancel_at_period_end === true,
    cancelScheduledAt:
      typeof row.cancel_scheduled_at === 'string' ? row.cancel_scheduled_at : null,
    graceEndsAt: typeof row.grace_ends_at === 'string' ? row.grace_ends_at : null,
    pendingPlan:
      row.pending_plan === 'profissional' || row.pending_plan === 'premium'
        ? row.pending_plan
        : null,
  };
  const status = row.plan_status;
  if (
    status === 'trial' ||
    status === 'ativo' ||
    status === 'em_carencia' ||
    status === 'inadimplente' ||
    status === 'cancelado' ||
    status === 'cancelado_programado'
  ) {
    cache.planStatus = status;
  } else {
    cache.planStatus = plan === 'gratuito' ? 'gratuito' : 'ativo';
  }
  savePlanCache(cache);
  return effectivePlanIdFromCache(loadPlanCache());
}
