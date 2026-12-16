// Separação de contas no aparelho (v8.7, Etapa 2 — auditoria C3).
// ---------------------------------------------------------------------------
// Módulo PURO: não importa Supabase nem auth. Só sabe onde cada dado mora
// no LocalStorage e qual escopo está ativo.
//
// Escopos:
//   'legacy'    -> chaves atuais intactas (nexora-clients, nexora-sales...).
//                  É o arquivo congelado de quem usava o app antes das
//                  contas separadas. Nunca é apagado nem misturado sozinho.
//   'local'     -> uso sem conta: nexora:v2:local:<chave lógica>
//   'u:<userId>'-> conta logada:  nexora:v2:u:<userId>:<chave lógica>
//
// A meta global (nexora:v2:meta) NÃO guarda dado de negócio: só flags de
// navegação (já logou alguma vez, último escopo, decisões de adoção).

export type ScopeId = 'local' | 'legacy' | `u:${string}`;
export type ScopeKind = 'local' | 'legacy' | 'account';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length?: number;
  key?(index: number): string | null;
}

/**
 * Existe sessão persistida do Supabase neste aparelho? Só olha o NOME da
 * chave (sb-...-auth-token): nunca lê, guarda ou loga o token. Usado no
 * boot offline para manter o escopo da conta para trabalho local.
 */
export function hasPersistedSupabaseSession(
  storage: StorageLike | null = defaultStorage()
): boolean {
  if (!storage || typeof storage.key !== 'function') return false;
  try {
    const length = storage.length ?? 0;
    for (let i = 0; i < length; i++) {
      const key = storage.key(i);
      if (key && key.startsWith('sb-') && key.endsWith('-auth-token')) return true;
    }
  } catch {
    return false;
  }
  return false;
}

export const META_KEY = 'nexora:v2:meta';
export const SCOPE_CHANGED_EVENT = 'nexora-scope-changed';

/** Chaves lógicas de negócio (as mesmas de sempre, sem mudar nome). */
export const BUSINESS_KEYS = [
  'nexora-clients',
  'nexora-sales',
  'nexora-receipts',
  'nexora-credits',
  'nexora-routes',
  'nexora-products',
  'nexora-orders',
  'nexora-support',
  'nexora-profile',
  'nexora-sync-queue',
  'nexora-sync-queue-blocked',
  'nexora-sync-discarded',
  'nexora-plan-cache',
  'nexora-plan',
  'nexora-cloud-migrated',
  'nexora-last-sync',
] as const;

/** Listas de registros (contagem de "tem dados" e união por id). */
export const RECORD_LIST_KEYS = [
  'nexora-clients',
  'nexora-sales',
  'nexora-receipts',
  'nexora-credits',
  'nexora-routes',
  'nexora-products',
  'nexora-orders',
] as const;

/**
 * O que pode ser adotado de um escopo para outro. Plano, cache de plano,
 * marca de migração e última sincronização NUNCA são adotados: plano é do
 * servidor e da conta de destino; migração/last-sync são fatos da conta
 * de destino, não do arquivo adotado. Perfil e suporte são adotados.
 */
export const ADOPTABLE_KEYS = [
  'nexora-clients',
  'nexora-sales',
  'nexora-receipts',
  'nexora-credits',
  'nexora-routes',
  'nexora-products',
  'nexora-orders',
  'nexora-support',
  'nexora-profile',
  'nexora-sync-queue',
  'nexora-sync-queue-blocked',
  'nexora-sync-discarded',
] as const;

/** Chaves transitórias (pré-preenchimento entre telas), sempre com escopo. */
export const TRANSIENT_KEYS = ['nexora-sale-prefill', 'nexora-statement-client'] as const;

export function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function isScopeId(value: unknown): value is ScopeId {
  return (
    value === 'local' ||
    value === 'legacy' ||
    (typeof value === 'string' && value.startsWith('u:') && value.length > 2)
  );
}

export function scopeKind(scope: ScopeId): ScopeKind {
  if (scope === 'local') return 'local';
  if (scope === 'legacy') return 'legacy';
  return 'account';
}

export function scopeForUser(userId: string): ScopeId {
  return `u:${userId}`;
}

/** Dono (owner_id) do escopo: só escopo de conta tem dono. */
export function ownerIdForScope(scope: ScopeId): string | null {
  return scope.startsWith('u:') ? scope.slice(2) : null;
}

/**
 * Chave física no LocalStorage.
 * legacy = chave atual intacta; demais = nexora:v2:<escopo>:<nome>.
 */
export function physicalKey(scope: ScopeId, logicalKey: string): string {
  if (scope === 'legacy') return logicalKey;
  return `nexora:v2:${scope}:${logicalKey}`;
}

/**
 * A chave física é uma lista de registros DESTE escopo? (v8.14.0, P0-2)
 * Usado no evento `storage`: outra aba gravou clientes/vendas/etc. da
 * conta ativa -> a tela aberta está velha e precisa remontar. Fila,
 * meta e outras contas não remontam.
 */
export function isRecordListStorageKey(
  physical: string | null | undefined,
  scope: ScopeId | null | undefined
): boolean {
  if (!physical || !scope) return false;
  return RECORD_LIST_KEYS.some((logical) => physicalKey(scope, logical) === physical);
}

// ---------------------------------------------------------------------------
// Meta global (sem dados de negócio)
// ---------------------------------------------------------------------------

export type ScopeMeta = {
  version: 2;
  /** Já houve login confirmado neste aparelho alguma vez. */
  everLoggedIn: boolean;
  /** Último escopo ativo (para trabalho offline com sessão persistida). */
  lastScope: ScopeId | null;
  /** Conta que adotou o legado, se já adotou (legado continua congelado). */
  legacyAdoptedBy: string | null;
  /** "Decidir depois" sobre o legado: não some, só adia o aviso forte. */
  legacyDecision: 'pending' | 'later' | 'adopted';
  /** Decisão sobre dados 'local' ao entrar numa conta. */
  localDecision: 'pending' | 'later' | 'adopted';
};

export function emptyMeta(): ScopeMeta {
  return {
    version: 2,
    everLoggedIn: false,
    lastScope: null,
    legacyAdoptedBy: null,
    legacyDecision: 'pending',
    localDecision: 'pending',
  };
}

export function loadMeta(storage: StorageLike | null = defaultStorage()): ScopeMeta {
  const base = emptyMeta();
  if (!storage) return base;
  try {
    const raw = storage.getItem(META_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<ScopeMeta>;
    return {
      version: 2,
      everLoggedIn: parsed.everLoggedIn === true,
      lastScope: isScopeId(parsed.lastScope) ? parsed.lastScope : null,
      legacyAdoptedBy:
        typeof parsed.legacyAdoptedBy === 'string' ? parsed.legacyAdoptedBy : null,
      legacyDecision:
        parsed.legacyDecision === 'later' || parsed.legacyDecision === 'adopted'
          ? parsed.legacyDecision
          : 'pending',
      localDecision:
        parsed.localDecision === 'later' || parsed.localDecision === 'adopted'
          ? parsed.localDecision
          : 'pending',
    };
  } catch {
    return base;
  }
}

export function saveMeta(
  meta: ScopeMeta,
  storage: StorageLike | null = defaultStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(META_KEY, JSON.stringify(meta));
  } catch {
    // Sem espaço/acesso: a meta é só navegação; o app segue no escopo atual.
  }
}

export function updateMeta(
  patch: Partial<ScopeMeta>,
  storage: StorageLike | null = defaultStorage()
): ScopeMeta {
  const next = { ...loadMeta(storage), ...patch, version: 2 as const };
  saveMeta(next, storage);
  return next;
}

// ---------------------------------------------------------------------------
// Escopo ativo (memória + evento). Começa null: nenhuma tela de negócio
// pode ler/gravar antes do boot resolver o escopo (gate no App).
// ---------------------------------------------------------------------------

let activeScope: ScopeId | null = null;

export function getActiveScope(): ScopeId | null {
  return activeScope;
}

export function setActiveScope(
  scope: ScopeId,
  storage: StorageLike | null = defaultStorage()
): ScopeId {
  const changed = activeScope !== scope;
  activeScope = scope;
  updateMeta({ lastScope: scope }, storage);
  if (changed) {
    try {
      window.dispatchEvent(
        new CustomEvent(SCOPE_CHANGED_EVENT, { detail: { scope } })
      );
    } catch {
      // Sem janela (testes): o escopo fica só na memória.
    }
  }
  return scope;
}

/** Só para testes: volta ao estado "boot não resolvido". */
export function resetActiveScopeForTests(): void {
  activeScope = null;
}

// ---------------------------------------------------------------------------
// Leitura/escrita crua com escopo explícito
// ---------------------------------------------------------------------------

export function readRaw(
  scope: ScopeId,
  logicalKey: string,
  storage: StorageLike | null = defaultStorage()
): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(physicalKey(scope, logicalKey));
  } catch {
    return null;
  }
}

export function writeRaw(
  scope: ScopeId,
  logicalKey: string,
  value: string,
  storage: StorageLike | null = defaultStorage()
): void {
  if (!storage) return;
  storage.setItem(physicalKey(scope, logicalKey), value);
}

export function removeRaw(
  scope: ScopeId,
  logicalKey: string,
  storage: StorageLike | null = defaultStorage()
): void {
  if (!storage) return;
  try {
    storage.removeItem(physicalKey(scope, logicalKey));
  } catch {
    // Sem acesso: nada a remover.
  }
}

export function readScoped<T>(
  scope: ScopeId,
  logicalKey: string,
  fallback: T,
  storage: StorageLike | null = defaultStorage()
): T {
  const raw = readRaw(scope, logicalKey, storage);
  if (raw === null || raw === '') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    // Valores simples (ex.: '1', ISO) podem não ser JSON.
    return raw as unknown as T;
  }
}

/** Limpa as chaves transitórias de um escopo (logout/troca de conta). */
export function clearTransient(
  scope: ScopeId,
  storage: StorageLike | null = defaultStorage()
): void {
  for (const key of TRANSIENT_KEYS) removeRaw(scope, key, storage);
}

// ---------------------------------------------------------------------------
// Resumo/contagens de um escopo (detecção de legado por conteúdo)
// ---------------------------------------------------------------------------

export type ScopeSummary = {
  scope: ScopeId;
  counts: {
    clients: number;
    sales: number;
    receipts: number;
    credits: number;
    routes: number;
    products: number;
    orders: number;
    queue: number;
    discarded: number;
  };
  totalRecords: number;
  hasProfile: boolean;
  hasSupport: boolean;
  /** Tem dado de negócio de verdade (listas ou fila). Perfil/suporte
   *  sozinhos NÃO contam: o app grava padrões ao abrir. */
  hasData: boolean;
};

function countList(
  scope: ScopeId,
  key: string,
  storage: StorageLike | null
): number {
  const value = readScoped<unknown>(scope, key, [], storage);
  return Array.isArray(value) ? value.length : 0;
}

export function summarizeScope(
  scope: ScopeId,
  storage: StorageLike | null = defaultStorage()
): ScopeSummary {
  const counts = {
    clients: countList(scope, 'nexora-clients', storage),
    sales: countList(scope, 'nexora-sales', storage),
    receipts: countList(scope, 'nexora-receipts', storage),
    credits: countList(scope, 'nexora-credits', storage),
    routes: countList(scope, 'nexora-routes', storage),
    products: countList(scope, 'nexora-products', storage),
    orders: countList(scope, 'nexora-orders', storage),
    queue: countList(scope, 'nexora-sync-queue', storage),
    discarded: countList(scope, 'nexora-sync-discarded', storage),
  };
  const profile = readScoped<{ name?: unknown } | null>(
    scope,
    'nexora-profile',
    null,
    storage
  );
  const support = readScoped<unknown>(scope, 'nexora-support', null, storage);
  const totalRecords =
    counts.clients +
    counts.sales +
    counts.receipts +
    counts.credits +
    counts.routes +
    counts.products +
    counts.orders;
  return {
    scope,
    counts,
    totalRecords,
    hasProfile: Boolean(
      profile && typeof profile.name === 'string' && profile.name.trim()
    ),
    hasSupport: support !== null && support !== undefined,
    hasData: totalRecords > 0 || counts.queue > 0,
  };
}

export function legacySummary(
  storage: StorageLike | null = defaultStorage()
): ScopeSummary {
  return summarizeScope('legacy', storage);
}

export function describeSummary(summary: ScopeSummary): string {
  const c = summary.counts;
  const parts: string[] = [];
  if (c.clients) parts.push(`${c.clients} cliente(s)`);
  if (c.sales) parts.push(`${c.sales} venda(s)`);
  if (c.receipts) parts.push(`${c.receipts} recebimento(s)`);
  if (c.credits) parts.push(`${c.credits} crédito(s)`);
  if (c.products) parts.push(`${c.products} produto(s)`);
  if (c.routes) parts.push(`${c.routes} rota(s)`);
  if (c.orders) parts.push(`${c.orders} encomenda(s)`);
  if (c.queue) parts.push(`${c.queue} operação(ões) aguardando sincronização`);
  return parts.length ? parts.join(', ') : 'nenhum registro';
}

// ---------------------------------------------------------------------------
// Tabela de boot: qual escopo abrir
// ---------------------------------------------------------------------------

export type BootInput = {
  /** Usuário confirmado da sessão atual (null = sem sessão). */
  sessionUserId: string | null;
  /** Legado (chaves antigas) tem dados de negócio. */
  legacyHasData: boolean;
  /** Já logou alguma vez neste aparelho (meta). */
  everLoggedIn: boolean;
  /** Último escopo ativo gravado na meta. */
  persistedScope: ScopeId | null;
  /** Logout explícito nesta abertura (botão Sair). */
  explicitLogout?: boolean;
  /** Sessão expirou sozinha (sem o usuário pedir para sair). */
  sessionExpired?: boolean;
  /** Offline, mas existe sessão persistida do Supabase no aparelho. */
  offlinePersistedSession?: boolean;
};

export type BootResolution = {
  scope: ScopeId;
  reason:
    | 'session'
    | 'explicit-logout'
    | 'expired-kept'
    | 'offline-persisted'
    | 'legacy-first-run'
    | 'local-default';
  /** Manter escopo da conta com banner de sessão expirada. */
  showExpiredBanner: boolean;
};

/**
 * Regras (Etapa 2):
 * - Com sessão X -> u:X.
 * - Logout explícito -> local (dados da conta somem da tela, ficam guardados).
 * - Expiração involuntária -> mantém o escopo da conta, com banner, até
 *   fechar/reabrir (na reabertura sem sessão vale a regra de baixo).
 * - Offline com sessão persistida -> escopo persistido para trabalho local
 *   (sync só com usuário confirmado dono do escopo).
 * - Sem sessão + legado com dados + nunca logou -> legacy (trabalha nos
 *   dados atuais, como antes das contas).
 * - Sem sessão nos demais casos -> local (dado de conta/legado já exposto
 *   não aparece deslogado).
 */
export function resolveBootScope(input: BootInput): BootResolution {
  if (input.sessionUserId) {
    return {
      scope: scopeForUser(input.sessionUserId),
      reason: 'session',
      showExpiredBanner: false,
    };
  }
  if (input.explicitLogout) {
    return { scope: 'local', reason: 'explicit-logout', showExpiredBanner: false };
  }
  if (
    input.sessionExpired &&
    input.persistedScope &&
    scopeKind(input.persistedScope) === 'account'
  ) {
    return {
      scope: input.persistedScope,
      reason: 'expired-kept',
      showExpiredBanner: true,
    };
  }
  if (
    input.offlinePersistedSession &&
    input.persistedScope &&
    scopeKind(input.persistedScope) === 'account'
  ) {
    return {
      scope: input.persistedScope,
      reason: 'offline-persisted',
      showExpiredBanner: false,
    };
  }
  if (!input.everLoggedIn && input.legacyHasData) {
    return { scope: 'legacy', reason: 'legacy-first-run', showExpiredBanner: false };
  }
  return { scope: 'local', reason: 'local-default', showExpiredBanner: false };
}

// ---------------------------------------------------------------------------
// Adoção de dados entre escopos (nunca silenciosa, nunca apaga a origem
// salvo no modo "mover" dos dados locais, nunca mistura sem contar)
// ---------------------------------------------------------------------------

export type AdoptionResult = {
  ok: boolean;
  from: ScopeId;
  to: ScopeId;
  /** Registros novos que entraram no destino. */
  added: number;
  /** Registros com mesmo id já no destino (destino venceu). */
  conflicts: number;
  keysCopied: string[];
  /** Origem limpa depois de verificar (só no modo mover). */
  moved: boolean;
  error?: string;
  rolledBack?: boolean;
};

type Rec = Record<string, unknown>;

function isRecordArray(value: unknown): value is Rec[] {
  return Array.isArray(value);
}

/**
 * Adota os dados de `from` em `to`, chave a chave:
 * - Listas: união por id; em conflito de id, o DESTINO vence (contado).
 * - Perfil/suporte: só entram se o destino não tiver valor próprio.
 * - Fila: união por id da operação e recarimbo do dono para o destino
 *   (operação adotada passa a pertencer à conta que adotou; sem conta,
 *   dono null). Tombstones (descartadas) também unem por id.
 * - Plano/cache/migrado/last-sync nunca são adotados.
 * - Verifica relendo o destino; se algo falhar (ex.: quota), tenta
 *   restaurar o destino como estava (rollback) e devolve ok=false.
 * - `move=true` (dados 'local' ao primeiro login): depois de verificar,
 *   limpa a origem. Sem move, a origem permanece arquivo congelado.
 */
export function adoptScopeData(options: {
  from: ScopeId;
  to: ScopeId;
  move?: boolean;
  storage?: StorageLike | null;
}): AdoptionResult {
  const { from, to } = options;
  const move = options.move === true;
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const result: AdoptionResult = {
    ok: false,
    from,
    to,
    added: 0,
    conflicts: 0,
    keysCopied: [],
    moved: false,
  };
  if (from === to) {
    return { ...result, ok: true };
  }
  if (!storage) {
    return { ...result, error: 'Armazenamento indisponível neste aparelho.' };
  }

  const destOwner = ownerIdForScope(to);
  // Snapshot do destino para rollback (quota etc.).
  const snapshot = new Map<string, string | null>();
  for (const key of ADOPTABLE_KEYS) snapshot.set(key, readRaw(to, key, storage));

  try {
    for (const key of ADOPTABLE_KEYS) {
      const sourceRaw = readRaw(from, key, storage);
      if (sourceRaw === null) continue;
      const source = readScoped<unknown>(from, key, null, storage);
      const dest = readScoped<unknown>(to, key, null, storage);

      if (key === 'nexora-sync-queue-blocked') {
        // Flag simples: só marca se a origem estava bloqueada.
        if (sourceRaw === '1' && readRaw(to, key, storage) !== '1') {
          writeRaw(to, key, '1', storage);
          result.keysCopied.push(key);
        }
        continue;
      }

      if (isRecordArray(source)) {
        const destList: Rec[] = isRecordArray(dest) ? [...(dest as Rec[])] : [];
        const destIds = new Set(
          destList
            .map((r) => (r && typeof r.id === 'string' ? r.id : null))
            .filter((id): id is string => id !== null)
        );
        let changed = false;
        for (const item of source as Rec[]) {
          const id = item && typeof item.id === 'string' ? item.id : null;
          if (id !== null && destIds.has(id)) {
            result.conflicts += 1;
            continue; // destino vence
          }
          const copy: Rec =
            key === 'nexora-sync-queue'
              ? { ...item, ownerId: destOwner }
              : { ...item };
          destList.push(copy);
          if (id !== null) destIds.add(id);
          result.added += 1;
          changed = true;
        }
        if (changed || readRaw(to, key, storage) === null) {
          writeRaw(to, key, JSON.stringify(destList), storage);
          result.keysCopied.push(key);
        }
        continue;
      }

      // Objeto simples (perfil/suporte): destino com valor próprio vence.
      const destHasValue =
        dest !== null &&
        dest !== undefined &&
        !(typeof dest === 'object' && Object.keys(dest as Rec).length === 0) &&
        !(
          key === 'nexora-profile' &&
          typeof (dest as Rec).name === 'string' &&
          !(dest as Rec).name
        );
      if (!destHasValue && source !== null && source !== undefined) {
        writeRaw(to, key, JSON.stringify(source), storage);
        result.keysCopied.push(key);
        result.added += 1;
      } else if (source !== null && source !== undefined) {
        result.conflicts += 1;
      }
    }

    // Verificação: todo registro da origem existe no destino (pelo id).
    for (const key of ADOPTABLE_KEYS) {
      const source = readScoped<unknown>(from, key, null, storage);
      if (!isRecordArray(source)) continue;
      const dest = readScoped<unknown>(to, key, [], storage);
      const destIds = new Set(
        (isRecordArray(dest) ? (dest as Rec[]) : [])
          .map((r) => (r && typeof r.id === 'string' ? r.id : null))
          .filter((id): id is string => id !== null)
      );
      for (const item of source as Rec[]) {
        const id = item && typeof item.id === 'string' ? item.id : null;
        if (id !== null && !destIds.has(id)) {
          throw new Error(`Verificação da adoção falhou em ${key}.`);
        }
      }
    }
  } catch (err) {
    // Rollback do destino para o estado anterior à tentativa.
    let rolledBack = true;
    for (const [key, raw] of snapshot.entries()) {
      try {
        if (raw === null) removeRaw(to, key, storage);
        else writeRaw(to, key, raw, storage);
      } catch {
        rolledBack = false;
      }
    }
    return {
      ...result,
      ok: false,
      rolledBack,
      error:
        err instanceof Error && /quota|exceeded|space/i.test(err.message)
          ? 'Sem espaço no armazenamento deste aparelho para adotar os dados. Faça backup e libere espaço; nada foi misturado.'
          : 'Não consegui concluir a adoção dos dados. Nada foi apagado da origem; tente de novo.',
    };
  }

  if (move) {
    // Só limpa a origem DEPOIS de copiar e verificar.
    for (const key of ADOPTABLE_KEYS) removeRaw(from, key, storage);
    result.moved = true;
  }
  result.ok = true;
  return result;
}

// ---------------------------------------------------------------------------
// Registros órfãos (referência para cliente/produto/venda que não existe
// neste escopo — ex.: venda de cliente de outra conta)
// ---------------------------------------------------------------------------

export type OrphanRecord = {
  entity: 'venda' | 'recebimento' | 'credito' | 'encomenda' | 'rota';
  id: string;
  label: string;
  missing: 'cliente' | 'produto' | 'venda';
  missingId: string;
  reason: string;
};

export type OrphanInput = {
  clients?: Rec[];
  products?: Rec[];
  sales?: Rec[];
  receipts?: Rec[];
  credits?: Rec[];
  orders?: Rec[];
  routes?: Rec[];
};

export function findOrphanRecords(data: OrphanInput): OrphanRecord[] {
  const clientIds = new Set((data.clients || []).map((c) => String(c.id)));
  const productIds = new Set((data.products || []).map((p) => String(p.id)));
  const saleIds = new Set((data.sales || []).map((s) => String(s.id)));
  const orphans: OrphanRecord[] = [];

  const checkClient = (
    entity: OrphanRecord['entity'],
    record: Rec,
    label: string
  ) => {
    const clientId = typeof record.clientId === 'string' ? record.clientId : '';
    if (clientId && !clientIds.has(clientId)) {
      orphans.push({
        entity,
        id: String(record.id || ''),
        label,
        missing: 'cliente',
        missingId: clientId,
        reason:
          'O cliente deste registro não existe nesta conta (pode ser de outra conta ou ter sido excluído).',
      });
    }
  };

  for (const sale of data.sales || []) {
    checkClient('venda', sale, String(sale.description || sale.clientName || 'Venda'));
    const productId = typeof sale.productId === 'string' ? sale.productId : '';
    if (productId && data.products && !productIds.has(productId)) {
      orphans.push({
        entity: 'venda',
        id: String(sale.id || ''),
        label: String(sale.description || 'Venda'),
        missing: 'produto',
        missingId: productId,
        reason: 'O produto desta venda não existe nesta conta.',
      });
    }
  }
  for (const receipt of data.receipts || []) {
    checkClient('recebimento', receipt, String(receipt.clientName || 'Recebimento'));
    const allocations = Array.isArray(receipt.allocations)
      ? (receipt.allocations as Rec[])
      : [];
    for (const alloc of allocations) {
      const saleId = typeof alloc.saleId === 'string' ? alloc.saleId : '';
      if (saleId && data.sales && !saleIds.has(saleId)) {
        orphans.push({
          entity: 'recebimento',
          id: String(receipt.id || ''),
          label: String(receipt.clientName || 'Recebimento'),
          missing: 'venda',
          missingId: saleId,
          reason: 'Uma venda abatida neste recebimento não existe nesta conta.',
        });
      }
    }
  }
  for (const credit of data.credits || []) {
    checkClient('credito', credit, String(credit.clientName || 'Crédito'));
  }
  for (const order of data.orders || []) {
    checkClient('encomenda', order, String(order.description || 'Encomenda'));
    const productId = typeof order.productId === 'string' ? order.productId : '';
    if (productId && data.products && !productIds.has(productId)) {
      orphans.push({
        entity: 'encomenda',
        id: String(order.id || ''),
        label: String(order.description || 'Encomenda'),
        missing: 'produto',
        missingId: productId,
        reason: 'O produto desta encomenda não existe nesta conta.',
      });
    }
  }
  for (const route of data.routes || []) {
    const visits = Array.isArray(route.visits) ? (route.visits as Rec[]) : [];
    for (const visit of visits) {
      const clientId = typeof visit.clientId === 'string' ? visit.clientId : '';
      if (clientId && !clientIds.has(clientId)) {
        orphans.push({
          entity: 'rota',
          id: String(route.id || ''),
          label: String(route.name || 'Rota'),
          missing: 'cliente',
          missingId: clientId,
          reason: 'Um cliente desta rota não existe nesta conta.',
        });
      }
    }
  }
  return orphans;
}
