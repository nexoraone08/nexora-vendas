// Utilidades compartilhadas das Edge Functions Asaas (v7.2) — Deno.
// ---------------------------------------------------------------------------
// Sem dependências externas: só fetch nativo do Deno e o PostgREST do
// Supabase. A chave da Asaas NUNCA sai daqui: ela é lida de segredo do
// Supabase (ASAAS_API_KEY) e enviada só no header `access_token` para a
// Asaas. Nenhuma função aceita `user_id` vindo do corpo da requisição —
// o usuário sempre vem do JWT validado (ou do token do webhook).

// Deno é o runtime das Edge Functions; o `declare` abaixo só existe para
// editores/ferramentas que não conhecem o global Deno.
declare const Deno: {
  env: { get(name: string): string | undefined };
};

export function env(name: string): string {
  return (Deno.env.get(name) || '').trim();
}

/** Base da API Asaas v3. Padrão = SANDBOX; produção só com ASAAS_ENV=production. */
export function asaasBaseUrl(): string {
  const configured = env('ASAAS_BASE_URL');
  if (configured) return configured.replace(/\/$/, '');
  return env('ASAAS_ENV').toLowerCase() === 'production'
    ? 'https://api.asaas.com/v3'
    : 'https://api-sandbox.asaas.com/v3';
}

export function asaasEnvLabel(): string {
  return env('ASAAS_ENV').toLowerCase() === 'production' ? 'production' : 'sandbox';
}

export function getAsaasApiKey(): string {
  return env('ASAAS_API_KEY');
}

/** Validação mínima da chave (sem registrar o valor): começa com $aact_. */
export function asaasKeyLooksValid(key: string): boolean {
  return key.startsWith('$aact_');
}

export type AsaasResponse<T> = { ok: true; status: number; data: T } | { ok: false; status: number; error: string };

/** Chamada à API Asaas v3 (header `access_token`, User-Agent obrigatório). */
export async function asaasFetch<T>(
  path: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  body?: unknown
): Promise<AsaasResponse<T>> {
  const apiKey = getAsaasApiKey();
  if (!apiKey) return { ok: false, status: 500, error: 'ASAAS_API_KEY não configurada (segredo do Supabase).' };
  if (!asaasKeyLooksValid(apiKey)) {
    return { ok: false, status: 500, error: 'ASAAS_API_KEY inválida (esperado $aact_...). Confira o segredo.' };
  }
  let res: Response;
  try {
    res = await fetch(asaasBaseUrl() + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        access_token: apiKey,
        'User-Agent': 'NEXORA-VENDAS/7.1',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    return { ok: false, status: 0, error: 'Falha de rede ao falar com a Asaas: ' + (err instanceof Error ? err.message : String(err)) };
  }
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    const msg =
      (parsed as { errors?: Array<{ description?: string }> } | null)?.errors
        ?.map((e) => e.description)
        .filter(Boolean)
        .join('; ') || `Asaas respondeu HTTP ${res.status}`;
    return { ok: false, status: res.status, error: msg };
  }
  return { ok: true, status: res.status, data: parsed as T };
}

/** Comparação de token em tempo constante (evita vazamento por timing). */
export function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------------------------------------------------------------------------
// CORS (correção v7.1 — 2026-12-11): o app chama asaas-billing e
// asaas-checkout pelo navegador (supabase.functions.invoke), com
// Content-Type: application/json + Authorization + apikey. Por isso o
// navegador envia antes um preflight OPTIONS. Sem estes cabeçalhos e sem
// resposta ao OPTIONS, o navegador bloqueia a chamada e o app mostra
// "Failed to send a request to the Edge Function" (FunctionsFetchError),
// mesmo com a função no ar. TODAS as respostas destas funções carregam
// os cabeçalhos CORS, e o preflight é respondido com 200 antes de
// qualquer verificação (auth/token) — ver handleCorsPreflight().
// ---------------------------------------------------------------------------

/** Cabeçalhos CORS enviados em todas as respostas das Edge Functions. */
export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

/**
 * Responde ao preflight CORS do navegador. Devolve a Response 200 quando
 * o método é OPTIONS, ou null quando não é preflight (seguir o fluxo
 * normal). Chamar no início de cada Deno.serve, antes de qualquer
 * verificação de método, auth ou token.
 */
export function handleCorsPreflight(req: Request): Response | null {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: CORS_HEADERS });
  }
  return null;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

export function errorResponse(message: string, status = 400, code?: string): Response {
  return jsonResponse({ ok: false, error: message, ...(code ? { code } : {}) }, status);
}

// ---------------------------------------------------------------------------
// Supabase (PostgREST) — sem SDK, só fetch. Dois papéis:
// - Cliente "do usuário": anon key + JWT do usuário (passa pelo RLS).
// - Cliente "de serviço": service_role (passa por cima do RLS) — SÓ onde é
//   inevitável (webhook validado por token, worker, scheduler).
// ---------------------------------------------------------------------------

export function supabaseUrl(): string {
  return env('SUPABASE_URL');
}

// ---------------------------------------------------------------------------
// Chaves do Supabase (correção v7.2 — 2026-12-11): este projeto usa as
// chaves NOVAS do Supabase (sb_publishable_ / sb_secret_) e NÃO tem as
// chaves legadas (anon / service_role, eyJ). Nas Edge Functions, as chaves
// novas são injetadas como OBJETO JSON nas variáveis SUPABASE_SECRET_KEYS
// e SUPABASE_PUBLISHABLE_KEYS (ex.: {"default": "sb_secret_..."}), enquanto
// SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY podem vir vazias. Sem o
// fallback abaixo, supabaseRest(service: true) falhava silenciosamente
// (chave vazia -> loadProfile devolve null) e asaas-billing respondia
// 404 "Perfil não encontrado" mesmo com o perfil existindo no banco.
// Ordem: variável legada primeiro (compatibilidade com projetos antigos),
// depois o JSON novo, depois a string direta. O valor NUNCA é registrado
// em log — só é devolvido para uso interno (header apikey/Authorization).
// ---------------------------------------------------------------------------

/** Extrai uma chave de uma variável que pode ser string direta ou JSON {"default": "..."}. */
function keyFromJsonEnv(raw: string, keyName = 'default'): string {
  const value = (raw || '').trim();
  if (!value) return '';
  if (!value.startsWith('{')) return value;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    const found = parsed[keyName];
    return typeof found === 'string' ? found.trim() : '';
  } catch {
    return '';
  }
}

/** Chave de serviço (bypassa o RLS). Legada primeiro, depois SUPABASE_SECRET_KEYS. */
export function serviceRoleKey(): string {
  return env('SUPABASE_SERVICE_ROLE_KEY') || keyFromJsonEnv(env('SUPABASE_SECRET_KEYS'));
}

/** Chave anônima/publicável (passa pelo RLS com o JWT do usuário). Legada primeiro, depois SUPABASE_PUBLISHABLE_KEYS. */
export function anonKey(): string {
  return env('SUPABASE_ANON_KEY') || keyFromJsonEnv(env('SUPABASE_PUBLISHABLE_KEYS'));
}

type RestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  query?: string;
  body?: unknown;
  /** true = service_role; false = anon + JWT do usuário. */
  service?: boolean;
  jwt?: string;
  /** Prefer: resolution=ignore-duplicates (insert idempotente). */
  ignoreDuplicates?: boolean;
  /** Prefer: return=representation (devolve a linha). */
  returnRepresentation?: boolean;
};

export async function supabaseRest<T>(
  table: string,
  options: RestOptions = {}
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const url = supabaseUrl();
  const key = options.service ? serviceRoleKey() : anonKey();
  if (!url || !key) {
    return { ok: false, status: 500, data: null, error: 'Supabase não configurado na função.' };
  }
  const headers: Record<string, string> = {
    apikey: key,
    Authorization: 'Bearer ' + (options.service ? key : options.jwt || key),
    'Content-Type': 'application/json',
  };
  if (options.ignoreDuplicates) headers['Prefer'] = 'resolution=ignore-duplicates';
  if (options.returnRepresentation) {
    headers['Prefer'] = (headers['Prefer'] ? headers['Prefer'] + ',' : '') + 'return=representation';
  }
  let res: Response;
  try {
    res = await fetch(
      `${url}/rest/v1/${table}${options.query ? '?' + options.query : ''}`,
      {
        method: options.method || 'GET',
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      }
    );
  } catch (err) {
    return { ok: false, status: 0, data: null, error: 'Falha de rede com o Supabase: ' + (err instanceof Error ? err.message : String(err)) };
  }
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    const msg =
      (parsed as { message?: string } | null)?.message || `Supabase respondeu HTTP ${res.status}`;
    return { ok: false, status: res.status, data: null, error: msg };
  }
  return { ok: true, status: res.status, data: parsed as T };
}

/** Valida o JWT do usuário e devolve { id, email } — nunca confia no corpo. */
export async function getUserFromJwt(
  jwt: string
): Promise<{ id: string; email: string } | null> {
  const url = supabaseUrl();
  const key = anonKey();
  if (!url || !key || !jwt) return null;
  try {
    const res = await fetch(`${url}/auth/v1/user`, {
      headers: { apikey: key, Authorization: 'Bearer ' + jwt },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { id?: string; email?: string };
    if (!data.id) return null;
    return { id: data.id, email: data.email || '' };
  } catch {
    return null;
  }
}

export function bearerToken(req: Request): string {
  const header = req.headers.get('Authorization') || '';
  return header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
}

/** Data de hoje em AAAA-MM-DD (America/Sao_Paulo, -03:00) — nextDueDate. */
export function todayDate(): string {
  return new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Converte valor da Asaas (reais) para centavos inteiros. */
export function toCents(value: unknown): number {
  const n = Number(value || 0);
  return Math.round(n * 100);
}

// ---------------------------------------------------------------------------
// v8.7 (Etapa 4): tipos e chamadas Asaas compartilhadas + alertas.
// ---------------------------------------------------------------------------

export type AsaasSubscription = {
  id: string;
  customer: string;
  value?: number;
  cycle?: string;
  nextDueDate?: string;
  dateCreated?: string;
  status?: string; // ACTIVE | INACTIVE | EXPIRED
  externalReference?: string;
  billingType?: string;
  description?: string;
  deleted?: boolean;
};

export type AsaasPayment = {
  id: string;
  customer?: string;
  subscription?: string;
  checkoutSession?: string;
  value?: number;
  netValue?: number;
  refundedValue?: number;
  status?: string;
  dueDate?: string;
  paymentDate?: string;
  clientPaymentDate?: string;
  confirmedDate?: string;
  invoiceUrl?: string;
  billingType?: string;
  externalReference?: string;
};

export type AsaasList<T> = { data?: T[]; totalCount?: number };

export function fetchAsaasSubscription(id: string) {
  return asaasFetch<AsaasSubscription>(`/subscriptions/${encodeURIComponent(id)}`, 'GET');
}

export function fetchAsaasPayment(id: string) {
  return asaasFetch<AsaasPayment>(`/payments/${encodeURIComponent(id)}`, 'GET');
}

export async function listSubscriptionsByCustomer(
  customerId: string
): Promise<AsaasResponse<AsaasSubscription[]>> {
  const res = await asaasFetch<AsaasList<AsaasSubscription>>(
    `/subscriptions?customer=${encodeURIComponent(customerId)}&limit=100`,
    'GET'
  );
  if (!res.ok) return res;
  return { ok: true, status: res.status, data: res.data.data || [] };
}

export async function listPaymentsBySubscription(
  subscriptionId: string
): Promise<AsaasResponse<AsaasPayment[]>> {
  const res = await asaasFetch<AsaasList<AsaasPayment>>(
    `/payments?subscription=${encodeURIComponent(subscriptionId)}&limit=100`,
    'GET'
  );
  if (!res.ok) return res;
  return { ok: true, status: res.status, data: res.data.data || [] };
}

export async function findCustomersByEmail(
  email: string
): Promise<AsaasResponse<Array<{ id: string; email?: string }>>> {
  const res = await asaasFetch<AsaasList<{ id: string; email?: string }>>(
    `/customers?email=${encodeURIComponent(email)}&limit=10`,
    'GET'
  );
  if (!res.ok) return res;
  return { ok: true, status: res.status, data: res.data.data || [] };
}

/**
 * DELETE de assinatura com confirmação: sucesso, 404 (já não existe) ou
 * status inativo/deletado contam como "encerrada confirmada". Qualquer
 * outra falha NÃO confirma — quem chama mantém a fila e tenta de novo.
 */
export async function deleteAsaasSubscriptionConfirmed(
  subscriptionId: string
): Promise<{ confirmed: boolean; error?: string }> {
  const res = await asaasFetch<{ deleted?: boolean; id?: string }>(
    `/subscriptions/${encodeURIComponent(subscriptionId)}`,
    'DELETE'
  );
  if (res.ok) return { confirmed: true };
  if (res.status === 404) return { confirmed: true };
  // Pode já estar inativa/excluída: reconfirma antes de desistir.
  const check = await fetchAsaasSubscription(subscriptionId);
  if (!check.ok && check.status === 404) return { confirmed: true };
  if (check.ok && (check.data.deleted === true || check.data.status !== 'ACTIVE')) {
    return { confirmed: true };
  }
  return { confirmed: false, error: res.error };
}

/** Cancela um Checkout ainda aberto na Asaas (troca de plano na trava). */
export function cancelAsaasCheckout(checkoutId: string) {
  return asaasFetch(`/checkouts/${encodeURIComponent(checkoutId)}/cancel`, 'POST', {});
}

/**
 * Alerta operacional persistente (billing_alerts, só service_role).
 * Nunca lança: alerta que falha não pode derrubar o processamento.
 */
export async function createBillingAlert(
  ownerId: string | null,
  kind: string,
  message: string,
  payload: Record<string, unknown> = {}
): Promise<void> {
  try {
    await supabaseRest('billing_alerts', {
      service: true,
      method: 'POST',
      body: { owner_id: ownerId, kind, message, payload },
    });
  } catch {
    // ignora
  }
}

export type AsaasCustomer = { id: string; name?: string; email?: string; cpfCnpj?: string };
export function createAsaasCustomer(body: Record<string, unknown>) {
  return asaasFetch<AsaasCustomer>('/customers', 'POST', body);
}
export function createAsaasSubscription(body: Record<string, unknown>) {
  return asaasFetch<AsaasSubscription>('/subscriptions', 'POST', body);
}
