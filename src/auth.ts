// Autenticação do NEXORA VENDAS (v6) — Supabase Auth, e-mail e senha.
// A senha nunca fica guardada no app: quem guarda (com criptografia) é o
// Supabase. Sem Supabase configurado, todas as funções devolvem
// "not-configured" e a tela de Conta explica como configurar.
// Login com Google fica para depois (preparado no plano, não implementado).

import { getSupabase, isSupabaseConfigured } from './supabase';
import { loadPlanId, savePlanId, type PlanId } from './nexoraData';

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

/** Cria/atualiza a linha do vendedor em profiles (plano local vira o plano inicial). */
export async function ensureProfile(user: AuthUser, name?: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) return;
  const plan = loadPlanId();
  await supabase.from('profiles').upsert(
    {
      id: user.id,
      email: user.email,
      name: name || undefined,
      plan,
    },
    { onConflict: 'id' }
  );
}

/** Lê o plano da nuvem (profiles) e guarda no aparelho. */
export async function syncPlanFromProfile(user: AuthUser): Promise<PlanId> {
  const supabase = getSupabase();
  const current = loadPlanId();
  if (!supabase) return current;
  const { data } = await supabase
    .from('profiles')
    .select('plan')
    .eq('id', user.id)
    .maybeSingle();
  const plan = (data as { plan?: string } | null)?.plan;
  if (plan === 'profissional' || plan === 'premium' || plan === 'gratuito') {
    savePlanId(plan);
    return plan;
  }
  return current;
}
