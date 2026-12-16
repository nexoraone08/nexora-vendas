// Autenticação do NEXORA VENDAS (v6; v8.7 Etapa 3 — conta utilizável).
// Supabase Auth, e-mail e senha. A senha nunca fica guardada no app: quem
// guarda (com criptografia) é o Supabase. Sem Supabase configurado, as
// funções devolvem erro estruturado "not-configured" em pt-BR e a tela de
// Conta explica como configurar. Login com Google fica para depois.
//
// Ordem de uma sessão (quem orquestra é o App, listener central):
//   gate de recuperação -> ativar escopo da conta -> ensureProfile ->
//   syncPlanFromProfile -> auto-sync.
// Por isso signIn/signUp NÃO sincronizam plano aqui: plano é cache do
// escopo da conta, e o escopo só é ativado pelo App.

import { getSupabase, isSupabaseConfigured } from './supabase';
import {
  savePlanCache,
  loadPlanCache,
  emptyPlanCache,
  effectivePlanIdFromCache,
  type PlanId,
  type PlanCache,
} from './nexoraData';
import { getActiveScope, scopeForUser, type StorageLike } from './accountScope';

export type AuthUser = { id: string; email: string; name: string };

export type AuthErrorCode =
  | 'email_not_confirmed'
  | 'invalid_credentials'
  | 'rate_limited'
  | 'weak_password'
  | 'user_exists'
  | 'invalid_email'
  | 'network'
  | 'expired_link'
  | 'same_password'
  | 'session_missing'
  | 'not_configured'
  | 'unknown';

export type AuthResult =
  | {
      ok: true;
      user: AuthUser | null;
      session: boolean;
      needsConfirmation: boolean;
      obfuscated?: boolean;
      profileError?: string;
    }
  | { ok: false; error: string; code: AuthErrorCode };

export type AuthEvent =
  | 'INITIAL_SESSION'
  | 'SIGNED_IN'
  | 'SIGNED_OUT'
  | 'PASSWORD_RECOVERY'
  | 'USER_UPDATED'
  | 'TOKEN_REFRESHED'
  | string;

// ---------------------------------------------------------------------------
// Erros em pt-BR (nunca inglês cru na tela)
// ---------------------------------------------------------------------------

export function authErrorCode(message: string, code?: string): AuthErrorCode {
  const m = (message || '').toLowerCase();
  const c = (code || '').toLowerCase();
  if (c === 'email_not_confirmed' || m.includes('email not confirmed')) {
    return 'email_not_confirmed';
  }
  if (
    c === 'over_email_send_rate_limit' ||
    c === 'over_request_rate_limit' ||
    m.includes('rate limit') ||
    m.includes('too many requests') ||
    m.includes('for security purposes')
  ) {
    return 'rate_limited';
  }
  if (
    m.includes('invalid login credentials') ||
    m.includes('invalid email or password') ||
    c === 'invalid_credentials'
  ) {
    return 'invalid_credentials';
  }
  if (m.includes('already registered') || c === 'user_already_exists') {
    return 'user_exists';
  }
  if (
    m.includes('password should be at least') ||
    m.includes('weak password') ||
    c === 'weak_password'
  ) {
    return 'weak_password';
  }
  if (
    m.includes('same password') ||
    m.includes('different from the old password') ||
    c === 'same_password'
  ) {
    return 'same_password';
  }
  if (
    m.includes('otp_expired') ||
    m.includes('link is invalid') ||
    m.includes('link has expired') ||
    m.includes('token has expired') ||
    c === 'otp_expired'
  ) {
    return 'expired_link';
  }
  if (m.includes('invalid email') || c === 'validation_failed') {
    return 'invalid_email';
  }
  if (
    m.includes('auth session missing') ||
    m.includes('session missing') ||
    m.includes('session_not_found') ||
    c === 'session_not_found'
  ) {
    return 'session_missing';
  }
  if (
    m.includes('network') ||
    m.includes('fetch failed') ||
    m.includes('failed to fetch') ||
    m.includes('load failed')
  ) {
    return 'network';
  }
  return 'unknown';
}

export function friendlyError(message: string, code?: string): string {
  switch (authErrorCode(message, code)) {
    case 'invalid_credentials':
      return 'E-mail ou senha incorretos. Confira os dois e tente de novo.';
    case 'email_not_confirmed':
      return 'Confirme seu e-mail pelo link enviado antes de entrar. Se não chegou, toque em "Reenviar confirmação".';
    case 'user_exists':
      return 'Já existe uma conta com este e-mail. Use "Entrar" em vez de "Criar conta".';
    case 'weak_password':
      return 'A senha precisa ter pelo menos 6 caracteres. Escolha uma senha mais forte.';
    case 'same_password':
      return 'A nova senha precisa ser diferente da senha atual.';
    case 'expired_link':
      return 'Este link expirou ou já foi usado. Peça um novo link e tente de novo.';
    case 'rate_limited':
      return 'Muitas tentativas em pouco tempo. Aguarde um minuto e tente de novo.';
    case 'invalid_email':
      return 'Informe um e-mail válido.';
    case 'session_missing':
      return 'Sua sessão não está mais ativa. Entre de novo para continuar.';
    case 'network':
      return 'Sem conexão com a nuvem. Confira a internet e tente de novo — seus dados continuam salvos neste aparelho.';
    default:
      return 'Não consegui completar agora. Confira a internet e tente de novo.';
  }
}

function structuredError(error: { message: string; code?: string }): {
  ok: false;
  error: string;
  code: AuthErrorCode;
} {
  return {
    ok: false,
    error: friendlyError(error.message, error.code),
    code: authErrorCode(error.message, error.code),
  };
}

const NOT_CONFIGURED = {
  ok: false as const,
  error:
    'A nuvem ainda não está configurada neste aparelho. Configure o Supabase primeiro (veja o runbook de autenticação).',
  code: 'not_configured' as AuthErrorCode,
};

// ---------------------------------------------------------------------------
// Validações puras (testáveis sem rede)
// ---------------------------------------------------------------------------

export function validateEmail(email: string): { ok: boolean; error?: string } {
  const value = (email || '').trim();
  if (!value) return { ok: false, error: 'Informe seu e-mail.' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    return { ok: false, error: 'Informe um e-mail válido.' };
  }
  return { ok: true };
}

export function validateNewPassword(
  password: string,
  confirmation: string
): { ok: boolean; error?: string } {
  if (!password || password.length < 6) {
    return { ok: false, error: 'A senha precisa ter pelo menos 6 caracteres.' };
  }
  if (password !== confirmation) {
    return { ok: false, error: 'A confirmação não é igual à nova senha.' };
  }
  return { ok: true };
}

/** Cooldown visual de reenvio (60s): segundos restantes, 0 = pode reenviar. */
export const RESEND_COOLDOWN_SECONDS = 60;
export function resendCooldownRemaining(
  lastSentAtMs: number | null,
  nowMs: number = Date.now()
): number {
  if (!lastSentAtMs) return 0;
  const elapsed = Math.floor((nowMs - lastSentAtMs) / 1000);
  return Math.max(0, RESEND_COOLDOWN_SECONDS - elapsed);
}

// ---------------------------------------------------------------------------
// Retorno de link de e-mail — parse puro. O snapshot é tirado na carga
// deste módulo, ANTES de o cliente Supabase consumir o hash
// (detectSessionInUrl). Token nunca é guardado nem logado: o resultado
// só diz o TIPO do retorno e, se houver, o erro.
// ---------------------------------------------------------------------------

export type AuthReturn = {
  kind: 'recovery' | 'signup' | 'error' | 'none';
  errorCode?: string;
  errorMessage?: string;
};

export function parseAuthReturn(input: string): AuthReturn {
  const raw = input || '';
  const hashIndex = raw.indexOf('#');
  const hash = hashIndex >= 0 ? raw.slice(hashIndex + 1) : '';
  const beforeHash = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
  const queryIndex = beforeHash.indexOf('?');
  const search = queryIndex >= 0 ? beforeHash.slice(queryIndex + 1) : '';
  const hashParams = new URLSearchParams(hash);
  const searchParams = new URLSearchParams(search);
  // Retorno do Checkout Asaas (?checkout=...) não é retorno de auth.
  const type = hashParams.get('type') || searchParams.get('type') || '';
  const error =
    hashParams.get('error') ||
    searchParams.get('error') ||
    hashParams.get('error_code') ||
    searchParams.get('error_code') ||
    '';
  const errorDescription =
    hashParams.get('error_description') ||
    searchParams.get('error_description') ||
    '';
  if (type === 'recovery') return { kind: 'recovery' };
  if (type === 'signup' || type === 'invite' || type === 'magiclink') {
    return { kind: 'signup' };
  }
  if (error) {
    return {
      kind: 'error',
      errorCode: error,
      errorMessage: friendlyError(errorDescription || error, error),
    };
  }
  return { kind: 'none' };
}

let authReturnSnapshot: AuthReturn = { kind: 'none' };
try {
  if (typeof window !== 'undefined') {
    authReturnSnapshot = parseAuthReturn(
      window.location.pathname + window.location.search + window.location.hash
    );
  }
} catch {
  authReturnSnapshot = { kind: 'none' };
}

export function getAuthReturnSnapshot(): AuthReturn {
  return authReturnSnapshot;
}

/** Limpa o hash da URL depois que a sessão foi estabelecida/erro capturado. */
export function clearAuthHash(): void {
  try {
    if (typeof window !== 'undefined' && window.location.hash) {
      window.history.replaceState(
        null,
        '',
        window.location.pathname + window.location.search
      );
    }
  } catch {
    // Sem janela: nada a limpar.
  }
}

// ---------------------------------------------------------------------------
// Flag de recuperação pendente (sem token): {userId, at}.
// Sobrevive a reload; limpa em sucesso/cancelar/logout/troca de usuário.
// ---------------------------------------------------------------------------

export const RECOVERY_FLAG_KEY = 'nexora:v2:recovery-pending';

export type RecoveryFlag = { userId: string; at: string };

function flagStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function setRecoveryFlag(userId: string, storage?: StorageLike | null): void {
  const store = flagStorage(storage);
  if (!store) return;
  try {
    const flag: RecoveryFlag = { userId, at: new Date().toISOString() };
    store.setItem(RECOVERY_FLAG_KEY, JSON.stringify(flag));
  } catch {
    // Sem acesso: o gate continua valendo nesta carga pelo evento.
  }
}

export function getRecoveryFlag(storage?: StorageLike | null): RecoveryFlag | null {
  const store = flagStorage(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(RECOVERY_FLAG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RecoveryFlag>;
    if (typeof parsed.userId !== 'string' || !parsed.userId) return null;
    return {
      userId: parsed.userId,
      at: typeof parsed.at === 'string' ? parsed.at : '',
    };
  } catch {
    return null;
  }
}

export function clearRecoveryFlag(storage?: StorageLike | null): void {
  const store = flagStorage(storage);
  if (!store) return;
  try {
    store.removeItem(RECOVERY_FLAG_KEY);
  } catch {
    // Sem acesso: nada a limpar.
  }
}

// ---------------------------------------------------------------------------
// Gate de boot (v8.8.1) — decisão pura de qual tela o boot mostra.
// BUG REAL 2026-12-15: o ramo de recuperação marcava ready=true mas nunca
// definia scope, e o render exigia ready && scope ANTES do gate — a tela
// "Carregando sua conta..." ficava para sempre, inclusive após F5 (a flag
// reentrava no mesmo ramo). Recuperação tem precedência sobre scope:
// ela é uma tela sem dados, não precisa de escopo ativo.
// ---------------------------------------------------------------------------

export const BOOT_TIMEOUT_MS = 12000;

export type BootGateView = 'recovery' | 'link-error' | 'loading' | 'boot-error' | 'app';

export function resolveBootGateView(input: {
  ready: boolean;
  hasScope: boolean;
  hasRecoveryUser: boolean;
  hasLinkError: boolean;
  bootTimedOut: boolean;
}): BootGateView {
  if (input.hasRecoveryUser) return 'recovery';
  if (input.hasLinkError) return 'link-error';
  if (input.ready && input.hasScope) return 'app';
  if (input.bootTimedOut) return 'boot-error';
  return 'loading';
}

/** Recuperação pendente? Evento, retorno na URL ou flag do mesmo usuário. */
export function isRecoveryPending(input: {
  event: string;
  snapshotKind: AuthReturn['kind'];
  flag: RecoveryFlag | null;
  userId: string;
}): boolean {
  return (
    input.event === 'PASSWORD_RECOVERY' ||
    input.snapshotKind === 'recovery' ||
    (input.flag !== null && input.flag.userId === input.userId)
  );
}

// ---------------------------------------------------------------------------
// Sessão
// ---------------------------------------------------------------------------

type RawUser = {
  id: string;
  email?: string | null;
  user_metadata?: Record<string, unknown> | null;
  identities?: unknown[] | null;
};

function toAuthUser(raw: RawUser | null | undefined): AuthUser | null {
  if (!raw) return null;
  const metaName = raw.user_metadata?.name;
  return {
    id: raw.id,
    email: raw.email || '',
    name: typeof metaName === 'string' ? metaName : '',
  };
}

export async function getCurrentUser(): Promise<AuthUser | null> {
  const supabase = getSupabase();
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return toAuthUser(data.session?.user ?? null);
}

/** Listener central: entrega usuário E evento (o App orquestra a ordem). */
export function onAuthChange(
  cb: (user: AuthUser | null, event: AuthEvent) => void
): () => void {
  const supabase = getSupabase();
  if (!supabase) return () => undefined;
  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    cb(toAuthUser(session?.user ?? null), event);
  });
  return () => data.subscription.unsubscribe();
}

function origin(): string {
  try {
    return window.location.origin;
  } catch {
    return '';
  }
}

export async function signUp(
  email: string,
  password: string,
  name: string
): Promise<AuthResult> {
  if (!isSupabaseConfigured()) return NOT_CONFIGURED;
  const emailCheck = validateEmail(email);
  if (!emailCheck.ok) {
    return { ok: false, error: emailCheck.error!, code: 'invalid_email' };
  }
  if (password.length < 6) {
    return {
      ok: false,
      error: 'A senha precisa ter pelo menos 6 caracteres.',
      code: 'weak_password',
    };
  }
  const supabase = getSupabase();
  if (!supabase) return NOT_CONFIGURED;
  const { data, error } = await supabase.auth.signUp({
    email: email.trim(),
    password,
    options: {
      data: { name: name.trim() },
      emailRedirectTo: origin(),
    },
  });
  if (error) return structuredError(error);
  const rawUser = (data.user ?? null) as RawUser | null;
  const hasSession = Boolean(data.session);
  // Usuário ofuscado: e-mail já cadastrado com confirmação ligada. O
  // Supabase devolve um usuário falso sem identities — mensagem neutra,
  // sem fingir login nem revelar que a conta já existe.
  if (rawUser && Array.isArray(rawUser.identities) && rawUser.identities.length === 0) {
    return {
      ok: true,
      user: null,
      session: false,
      needsConfirmation: true,
      obfuscated: true,
    };
  }
  const user = toAuthUser(rawUser);
  if (!hasSession || !user) {
    // Aguardando confirmação: sem sessão, não finge login nem cria perfil.
    return { ok: true, user: null, session: false, needsConfirmation: true };
  }
  const ensured = await ensureProfile(user, name.trim() || undefined);
  return {
    ok: true,
    user,
    session: true,
    needsConfirmation: false,
    profileError: ensured.ok ? undefined : ensured.error,
  };
}

export async function signIn(email: string, password: string): Promise<AuthResult> {
  if (!isSupabaseConfigured()) return NOT_CONFIGURED;
  const emailCheck = validateEmail(email);
  if (!emailCheck.ok) {
    return { ok: false, error: emailCheck.error!, code: 'invalid_email' };
  }
  const supabase = getSupabase();
  if (!supabase) return NOT_CONFIGURED;
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error) return structuredError(error);
  const user = toAuthUser(data.user ?? null);
  return {
    ok: true,
    user,
    session: Boolean(data.session),
    needsConfirmation: false,
  };
}

export async function signOut(): Promise<void> {
  clearRecoveryFlag();
  resetEnsureProfileCache();
  const supabase = getSupabase();
  if (!supabase) return;
  await supabase.auth.signOut();
}

/**
 * Recuperação de senha: só e-mail, mensagem neutra (anti-enumeração).
 * Só rate limit/rede aparecem como erro; o resto responde igual exista
 * ou não conta com esse e-mail.
 */
export async function resetPassword(
  email: string
): Promise<{ ok: boolean; error?: string; code?: AuthErrorCode }> {
  if (!isSupabaseConfigured()) {
    return { ok: false, error: NOT_CONFIGURED.error, code: 'not_configured' };
  }
  const emailCheck = validateEmail(email);
  if (!emailCheck.ok) {
    return { ok: false, error: emailCheck.error, code: 'invalid_email' };
  }
  const supabase = getSupabase();
  if (!supabase) {
    return { ok: false, error: NOT_CONFIGURED.error, code: 'not_configured' };
  }
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
    redirectTo: origin(),
  });
  if (error) {
    const code = authErrorCode(error.message, error.code);
    if (code === 'rate_limited' || code === 'network') {
      return { ok: false, error: friendlyError(error.message, error.code), code };
    }
    return { ok: true }; // neutro: não revela se o e-mail existe
  }
  return { ok: true };
}

export const NEUTRAL_RESET_MESSAGE =
  'Se existir uma conta com este e-mail, enviamos um link para criar uma nova senha. Confira sua caixa de entrada e o spam.';

export const NEUTRAL_SIGNUP_MESSAGE =
  'Se este e-mail ainda não tiver conta, enviamos um link de confirmação. Confira sua caixa de entrada e o spam; depois entre com e-mail e senha.';

/** Reenvia o e-mail de confirmação de cadastro. */
export async function resendConfirmation(
  email: string
): Promise<{ ok: boolean; error?: string; code?: AuthErrorCode }> {
  if (!isSupabaseConfigured()) {
    return { ok: false, error: NOT_CONFIGURED.error, code: 'not_configured' };
  }
  const emailCheck = validateEmail(email);
  if (!emailCheck.ok) {
    return { ok: false, error: emailCheck.error, code: 'invalid_email' };
  }
  const supabase = getSupabase();
  if (!supabase) {
    return { ok: false, error: NOT_CONFIGURED.error, code: 'not_configured' };
  }
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email: email.trim(),
    options: { emailRedirectTo: origin() },
  });
  if (error) {
    const code = authErrorCode(error.message, error.code);
    if (code === 'rate_limited' || code === 'network') {
      return { ok: false, error: friendlyError(error.message, error.code), code };
    }
    return { ok: true }; // neutro
  }
  return { ok: true };
}

/** Troca a senha do usuário logado (gate de recuperação / conta). */
export async function updatePassword(
  newPassword: string
): Promise<{ ok: boolean; error?: string; code?: AuthErrorCode }> {
  if (newPassword.length < 6) {
    return {
      ok: false,
      error: 'A senha precisa ter pelo menos 6 caracteres.',
      code: 'weak_password',
    };
  }
  const supabase = getSupabase();
  if (!supabase) {
    return { ok: false, error: NOT_CONFIGURED.error, code: 'not_configured' };
  }
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) {
    return {
      ok: false,
      error: friendlyError(error.message, error.code),
      code: authErrorCode(error.message, error.code),
    };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// ensureProfile — garante a linha em profiles sem nunca tocar em plano.
// SEGURANÇA (v8.6, auditoria C1): insert que ignora conflito, payload
// exatamente id/email/name; o banco cria gratuito pelos padrões e recusa
// nascer pago. E-mail nunca é atualizado pelo app (a resolução de dono
// do worker usa profiles.email). Nome só atualiza quando pedido.
// ---------------------------------------------------------------------------

export type EnsureProfileResult = {
  ok: boolean;
  error?: string;
  emailMismatch: boolean;
};

export type ProfilePayload = { id: string; email: string; name?: string };

/** Payload de criação do perfil: SOMENTE id/email/name, nada de plano. */
export function buildProfilePayload(user: AuthUser, name?: string): ProfilePayload {
  const payload: ProfilePayload = { id: user.id, email: user.email };
  const trimmed = (name ?? user.name ?? '').trim();
  if (trimmed) payload.name = trimmed;
  return payload;
}

export type EnsureProfileDeps = {
  upsert: (
    payload: ProfilePayload
  ) => Promise<{ error: { message: string; code?: string } | null }>;
  select: (
    id: string
  ) => Promise<{
    data: { id: string; email?: string | null; name?: string | null } | null;
    error: { message: string; code?: string } | null;
  }>;
  updateName: (
    id: string,
    name: string
  ) => Promise<{ error: { message: string; code?: string } | null }>;
};

function defaultEnsureDeps(): EnsureProfileDeps | null {
  const supabase = getSupabase();
  if (!supabase) return null;
  return {
    upsert: async (payload) => {
      const { error } = await supabase.from('profiles').upsert(payload, {
        onConflict: 'id',
        ignoreDuplicates: true,
      });
      return { error };
    },
    select: async (id) => {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, email, name')
        .eq('id', id)
        .maybeSingle();
      return {
        data: data as { id: string; email?: string | null; name?: string | null } | null,
        error,
      };
    },
    updateName: async (id, name) => {
      const { error } = await supabase.from('profiles').update({ name }).eq('id', id);
      return { error };
    },
  };
}

const ensureInFlight = new Map<string, Promise<EnsureProfileResult>>();
const ensuredThisLoad = new Set<string>();

export function resetEnsureProfileCache(): void {
  ensureInFlight.clear();
  ensuredThisLoad.clear();
}

export async function ensureProfile(
  user: AuthUser,
  name?: string,
  options?: { force?: boolean; deps?: EnsureProfileDeps }
): Promise<EnsureProfileResult> {
  const wantName = name !== undefined && name.trim() !== '';
  if (!options?.force && !wantName && ensuredThisLoad.has(user.id)) {
    return { ok: true, emailMismatch: false };
  }
  const inFlight = ensureInFlight.get(user.id);
  if (inFlight && !options?.force) return inFlight;

  const promise = (async (): Promise<EnsureProfileResult> => {
    const deps = options?.deps ?? defaultEnsureDeps();
    if (!deps) {
      return {
        ok: false,
        emailMismatch: false,
        error: 'A nuvem ainda não está configurada neste aparelho.',
      };
    }
    try {
      const upserted = await deps.upsert(buildProfilePayload(user, name));
      if (upserted.error) {
        return {
          ok: false,
          emailMismatch: false,
          error: friendlyError(upserted.error.message, upserted.error.code),
        };
      }
      const selected = await deps.select(user.id);
      if (selected.error) {
        return {
          ok: false,
          emailMismatch: false,
          error: friendlyError(selected.error.message, selected.error.code),
        };
      }
      if (!selected.data) {
        return {
          ok: false,
          emailMismatch: false,
          error:
            'Não consegui confirmar seu perfil na nuvem. Seus dados locais estão salvos; tente de novo.',
        };
      }
      const rowEmail = (selected.data.email || '').trim().toLowerCase();
      const emailMismatch =
        rowEmail !== '' && rowEmail !== user.email.trim().toLowerCase();
      if (wantName && (selected.data.name || '') !== name!.trim()) {
        const updated = await deps.updateName(user.id, name!.trim());
        if (updated.error) {
          return {
            ok: false,
            emailMismatch,
            error: friendlyError(updated.error.message, updated.error.code),
          };
        }
      }
      ensuredThisLoad.add(user.id);
      return { ok: true, emailMismatch };
    } catch (err) {
      return {
        ok: false,
        emailMismatch: false,
        error: friendlyError(err instanceof Error ? err.message : ''),
      };
    } finally {
      ensureInFlight.delete(user.id);
    }
  })();

  ensureInFlight.set(user.id, promise);
  const result = await promise;
  if (!result.ok) {
    // Retry limpa o dedupe: próxima chamada tenta de verdade.
    ensuredThisLoad.delete(user.id);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Plano: cache por escopo da conta, fonte da verdade é o banco (profiles).
// Sem linha/erro, grava cache VAZIO no escopo da conta — nunca mantém
// plano de outra conta nem plano anterior sem confirmação do servidor.
// ---------------------------------------------------------------------------

export async function syncPlanFromProfile(user: AuthUser): Promise<PlanId> {
  // Só escreve no escopo da própria conta (App ativa o escopo antes).
  if (getActiveScope() !== scopeForUser(user.id)) return 'gratuito';
  const supabase = getSupabase();
  if (!supabase) {
    savePlanCache(emptyPlanCache());
    return 'gratuito';
  }
  const selectProfile = (columns: string) =>
    supabase.from('profiles').select(columns).eq('id', user.id).maybeSingle();
  let { data, error } = await selectProfile(
    'plan, plan_status, trial_started_at, trial_ends_at, current_period_start, current_period_end, next_due_date, last_payment_at, cancel_at_period_end, cancel_scheduled_at, grace_ends_at, pending_plan, billing_type'
  );
  if (error) {
    // Banco ainda sem a migração Pix v8.9: lê sem billing_type.
    ({ data, error } = await selectProfile(
      'plan, plan_status, trial_started_at, trial_ends_at, current_period_start, current_period_end, next_due_date, last_payment_at, cancel_at_period_end, cancel_scheduled_at, grace_ends_at, pending_plan'
    ));
  }
  const row = data as Record<string, unknown> | null;
  const plan = row?.plan;
  if (
    error ||
    !row ||
    (plan !== 'profissional' && plan !== 'premium' && plan !== 'gratuito')
  ) {
    savePlanCache(emptyPlanCache());
    return 'gratuito';
  }
  const cache: PlanCache = {
    ...emptyPlanCache(),
    plan: plan as PlanId,
    trialStartedAt: typeof row.trial_started_at === 'string' ? row.trial_started_at : null,
    trialEndsAt: typeof row.trial_ends_at === 'string' ? row.trial_ends_at : null,
    currentPeriodStart:
      typeof row.current_period_start === 'string' ? row.current_period_start : null,
    currentPeriodEnd:
      typeof row.current_period_end === 'string' ? row.current_period_end : null,
    nextDueDate: typeof row.next_due_date === 'string' ? row.next_due_date : null,
    lastPaymentAt: typeof row.last_payment_at === 'string' ? row.last_payment_at : null,
    cancelAtPeriodEnd: row.cancel_at_period_end === true,
    cancelScheduledAt:
      typeof row.cancel_scheduled_at === 'string' ? row.cancel_scheduled_at : null,
    graceEndsAt: typeof row.grace_ends_at === 'string' ? row.grace_ends_at : null,
    pendingPlan:
      row.pending_plan === 'profissional' || row.pending_plan === 'premium'
        ? row.pending_plan
        : null,
    billingType: typeof row.billing_type === 'string' ? row.billing_type : null,
    planStatus: 'gratuito',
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
