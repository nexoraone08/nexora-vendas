// Sincronização real do NEXORA VENDAS (v6; v8.7 Etapa 2 — fila com dono).
// Regras de segurança e de dados (não mudam sem aprovação):
// - Tudo grava LOCAL primeiro; a sincronização nunca bloqueia o uso.
// - Só remove uma operação da fila DEPOIS de confirmar o sucesso no Supabase.
// - Idempotência por UUID: upsert por id — enviar duas vezes não duplica.
// - FILA COM DONO: operação só é enviada pela conta dona (ownerId).
//   Operação de outra conta, ou sem dono em escopo de conta, NUNCA é
//   enviada: fica visível como bloqueada, com motivo em pt-BR, sem travar
//   o resto da fila. Ex.: venda de cliente de outra conta (FK) bloqueia
//   só ela.
// - Ordem por dependência: cliente/produto -> venda -> recebimento
//   (créditos junto) -> rota -> encomenda; exclusões na ordem inversa.
// - Erro permanente (FK 23503, duplicado 23505, RLS 42501) = bloqueada,
//   sem retry automático. Rede/5xx/429 = erro, tenta de novo depois.
// - Conflito no download (v8.8, Etapa 6): vence a versão mais recente
//   por updated_at (última escrita vence). Edição local ainda não
//   enviada (operação na fila) nunca é sobrescrita pela nuvem: fica
//   local e o conflito é contado/avisado, sem perda silenciosa.
// - Exclusões propagam por tombstone (tabela sync_tombstones): excluir
//   grava o tombstone antes de apagar a linha; o outro aparelho apaga
//   a cópia local se o tombstone for mais recente que a edição local.
//   Edição mais recente que a exclusão vence (registro volta).
// - Download paginado (range) e atômico por leitura: busca tudo antes
//   de gravar qualquer lista; teto de linhas do PostgREST não trunca.
// - Sem Supabase configurado ou sem login: nada é enviado; app segue local.
// - Se o escopo trocar no meio da sincronização, ela aborta sem gravar
//   nada no escopo novo.
// - v8.14.0 (P0-1/P0-2 da revisão técnica): uma sincronização por vez
//   (trava na aba + Web Locks entre abas; chamada durante outra agenda
//   nova passagem); a fila NUNCA é regravada de cópia em memória —
//   confirmar/falhar relê a fila e mexe só naquela operação, então
//   edição feita durante o sync não se perde; operação editada durante
//   o próprio envio (revisão maior) continua na fila; registro só
//   local sem operação é enfileirado no download (reconciliação); e
//   download que muda dados dispara SYNC_DATA_CHANGED_EVENT para a
//   tela aberta remontar em vez de trabalhar com dado velho.

import { getSupabase, isSupabaseConfigured } from './supabase';
import {
  loadSyncQueue,
  saveSyncQueue,
  readStorage,
  writeStorage,
  enqueueSyncOperation,
  enqueueSyncOperationsBulk,
  SYNC_ENTITY_LABELS,
  type SyncEntity,
  type SyncOperation,
  type SyncOperationKind,
} from './nexoraData';
import {
  getActiveScope,
  readRaw,
  scopeForUser,
  writeRaw,
} from './accountScope';
import {
  toCloudClient,
  toCloudProduct,
  toCloudSale,
  toCloudReceipt,
  toCloudCredit,
  toCloudRoute,
  toCloudOrder,
  type CloudRow,
} from './cloudRows';

export type SyncStatusState =
  | 'not-configured'
  | 'not-logged-in'
  | 'offline'
  | 'syncing'
  | 'error'
  | 'ok';

export type SyncResult = {
  ok: boolean;
  uploaded: number;
  failed: number;
  /** Operações bloqueadas (não enviadas, visíveis na tela). */
  blocked: number;
  downloaded: number;
  /** Registros existentes atualizados pela versão mais nova da nuvem. */
  updated: number;
  /** Registros locais apagados por exclusão feita em outro aparelho. */
  deleted: number;
  conflictsKeptLocal: number;
  /** Escopo trocou no meio: sincronização abortada sem contaminar. */
  aborted?: boolean;
  error?: string;
};

const TABLE_BY_ENTITY: Record<SyncEntity, string> = {
  cliente: 'clients',
  venda: 'sales',
  recebimento: 'receipts',
  credito: 'credits',
  produto: 'products',
  rota: 'routes',
  encomenda: 'orders',
};

const LOCAL_KEY_BY_ENTITY: Record<SyncEntity, string> = {
  cliente: 'nexora-clients',
  venda: 'nexora-sales',
  recebimento: 'nexora-receipts',
  credito: 'nexora-credits',
  produto: 'nexora-products',
  rota: 'nexora-routes',
  encomenda: 'nexora-orders',
};

const TO_CLOUD: Record<SyncEntity, (r: Record<string, unknown>, ownerId: string) => CloudRow> = {
  cliente: toCloudClient,
  venda: toCloudSale,
  recebimento: toCloudReceipt,
  credito: toCloudCredit,
  produto: toCloudProduct,
  rota: toCloudRoute,
  encomenda: toCloudOrder,
};

const LAST_SYNC_KEY = 'nexora-last-sync';
const MIGRATED_KEY = 'nexora-cloud-migrated';

/**
 * Download mudou dados locais (baixou/atualizou/apagou registro).
 * O App escuta e remonta o conteúdo: tela aberta não pode continuar
 * com a lista velha e regravar por cima (P0-2, v8.14.0).
 */
export const SYNC_DATA_CHANGED_EVENT = 'nexora-data-changed';

let currentState: SyncStatusState = 'not-configured';
let lastError = '';

export function getSyncState(): { state: SyncStatusState; error: string } {
  return { state: currentState, error: lastError };
}

/** Última sincronização DESTE escopo (cada conta tem a sua). */
export function getLastSyncAt(): string {
  const scope = getActiveScope();
  if (!scope) return '';
  return readRaw(scope, LAST_SYNC_KEY) || '';
}

/** Migração feita NESTE escopo (não é adotada de outro escopo). */
export function wasMigrated(): boolean {
  const scope = getActiveScope();
  if (!scope) return false;
  return readRaw(scope, MIGRATED_KEY) === '1';
}

function setState(state: SyncStatusState, error = '') {
  currentState = state;
  lastError = error;
  try {
    window.dispatchEvent(new Event('nexora-sync-status'));
    window.dispatchEvent(new Event('nexora-sync-changed'));
  } catch {
    // Sem janela (testes): o estado fica só na memória.
  }
}

function isOnline(): boolean {
  try {
    return navigator.onLine !== false;
  } catch {
    return true;
  }
}

function loadLocalRecords(key: string): Record<string, unknown>[] {
  const saved = readStorage<Record<string, unknown>[]>(key, []);
  return Array.isArray(saved) ? saved : [];
}

function findLocalRecord(entity: SyncEntity, entityId: string): Record<string, unknown> | null {
  return loadLocalRecords(LOCAL_KEY_BY_ENTITY[entity]).find((r) => r.id === entityId) ?? null;
}

// ---------------------------------------------------------------------------
// Classificação de erro (pura, testável)
// ---------------------------------------------------------------------------

export type SyncErrorInfo = {
  message?: string;
  code?: string;
  status?: number;
};

export type ClassifiedSyncError = {
  kind: 'blocked' | 'retry';
  code: string;
  reason: string;
};

export function classifySyncError(error: SyncErrorInfo): ClassifiedSyncError {
  const code = String(error.code || '');
  const message = (error.message || '').toLowerCase();
  const status = error.status || 0;
  if (code === '23503' || message.includes('foreign key')) {
    return {
      kind: 'blocked',
      code: code || '23503',
      reason:
        'Este registro depende de um cliente/produto que não existe nesta conta na nuvem. Ele fica guardado neste aparelho, sem travar os outros.',
    };
  }
  if (code === '23505' || message.includes('duplicate key')) {
    return {
      kind: 'blocked',
      code: code || '23505',
      reason: 'Já existe um registro igual na nuvem. Confira antes de tentar de novo.',
    };
  }
  if (code === '42501' || message.includes('row-level security') || status === 403) {
    return {
      kind: 'blocked',
      code: code || '42501',
      reason:
        'A nuvem recusou este registro por permissão (pode pertencer a outra conta). Ele fica guardado neste aparelho.',
    };
  }
  if (code === '23502' || code === '22P02' || status === 400 || status === 422) {
    return {
      kind: 'blocked',
      code: code || String(status),
      reason: 'A nuvem recusou os dados deste registro. Confira o cadastro e tente de novo.',
    };
  }
  if (
    status === 429 ||
    status >= 500 ||
    message.includes('network') ||
    message.includes('fetch') ||
    message.includes('timeout') ||
    message.includes('offline')
  ) {
    return {
      kind: 'retry',
      code: code || (status ? String(status) : 'network'),
      reason: 'Falha de conexão ou do servidor. Será tentado de novo na próxima sincronização.',
    };
  }
  return {
    kind: 'retry',
    code: code || 'unknown',
    reason: 'Não consegui enviar agora. Será tentado de novo na próxima sincronização.',
  };
}

// ---------------------------------------------------------------------------
// Ordem por dependência (pura, testável)
// ---------------------------------------------------------------------------

const ENTITY_RANK: Record<SyncEntity, number> = {
  cliente: 0,
  produto: 0,
  venda: 1,
  recebimento: 2,
  credito: 2,
  rota: 3,
  encomenda: 4,
};

export function sortOpsByDependency(ops: SyncOperation[]): SyncOperation[] {
  const rank = (op: SyncOperation) =>
    op.operation === 'excluir'
      ? 10 + (4 - ENTITY_RANK[op.entity]) // exclusões inversas, depois dos envios
      : ENTITY_RANK[op.entity];
  return [...ops].sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) return byRank;
    return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  });
}

// ---------------------------------------------------------------------------
// Planejamento da fila (puro, testável): quem envia, quem bloqueia e por quê
// ---------------------------------------------------------------------------

export type LocalDataSnapshot = {
  clients: Record<string, unknown>[];
  products: Record<string, unknown>[];
  sales: Record<string, unknown>[];
  receipts: Record<string, unknown>[];
  credits?: Record<string, unknown>[];
  routes: Record<string, unknown>[];
  orders: Record<string, unknown>[];
};

export type QueuePlan = {
  /** Operações prontas para enviar, já na ordem de dependência. */
  send: SyncOperation[];
  /** Operações que ficam bloqueadas, com motivo em pt-BR. */
  blocked: { op: SyncOperation; reason: string }[];
  /**
   * Cliente/produto que existe local mas não tem operação na fila:
   * enfileirar antes da venda/encomenda que depende dele (FK).
   */
  enqueueFirst: { entity: 'cliente' | 'produto'; entityId: string; label: string }[];
};

const RECORDS_BY_ENTITY = (
  data: LocalDataSnapshot
): Record<SyncEntity, Record<string, unknown>[]> => ({
  cliente: data.clients,
  produto: data.products,
  venda: data.sales,
  recebimento: data.receipts,
  credito: data.credits || [],
  rota: data.routes,
  encomenda: data.orders,
});

export function planQueueSync(
  queue: SyncOperation[],
  ownerId: string,
  data: LocalDataSnapshot
): QueuePlan {
  const send: SyncOperation[] = [];
  const blocked: { op: SyncOperation; reason: string }[] = [];
  const enqueueFirst: QueuePlan['enqueueFirst'] = [];
  const records = RECORDS_BY_ENTITY(data);
  const clientIds = new Set(data.clients.map((c) => String(c.id)));
  const productIds = new Set(data.products.map((p) => String(p.id)));
  const queuedEntityIds = new Set(
    queue
      .filter((op) => (op.ownerId ?? null) === ownerId && op.operation !== 'excluir')
      .map((op) => `${op.entity}:${op.entityId}`)
  );

  const needParent = (
    entity: 'cliente' | 'produto',
    entityId: string,
    list: Record<string, unknown>[]
  ) => {
    if (!entityId || queuedEntityIds.has(`${entity}:${entityId}`)) return;
    if (enqueueFirst.some((e) => e.entity === entity && e.entityId === entityId)) return;
    const record = list.find((r) => String(r.id) === entityId);
    enqueueFirst.push({
      entity,
      entityId,
      label: String(record?.name || ''),
    });
  };

  for (const op of queue) {
    // Dono: estrangeira ou sem dono em conta nunca envia.
    if ((op.ownerId ?? null) !== ownerId) {
      blocked.push({
        op,
        reason:
          op.ownerId === null || op.ownerId === undefined
            ? 'Esta operação foi criada sem conta (uso local/antigo) e não pode ser enviada por esta conta. Adote os dados ou remova a operação da fila.'
            : 'Esta operação pertence a outra conta e não pode ser enviada por esta. Ela continua guardada para a conta dona.',
      });
      continue;
    }
    if (op.status === 'bloqueada') {
      blocked.push({ op, reason: op.blockedReason || 'Operação bloqueada.' });
      continue;
    }
    if (op.operation === 'excluir') {
      send.push(op); // excluir registro ausente = sucesso (idempotente)
      continue;
    }
    const record = records[op.entity].find((r) => String(r.id) === op.entityId);
    if (!record) {
      blocked.push({
        op,
        reason:
          'O registro desta operação não existe mais neste aparelho. Nada foi enviado; você pode remover a operação da fila.',
      });
      continue;
    }
    // Pré-checagem de FK local.
    const clientId = typeof record.clientId === 'string' ? record.clientId : '';
    if (
      (op.entity === 'venda' || op.entity === 'recebimento' || op.entity === 'credito' || op.entity === 'encomenda') &&
      clientId &&
      !clientIds.has(clientId)
    ) {
      blocked.push({
        op,
        reason:
          'O cliente deste registro não existe nesta conta (pode ser de outra conta). Ele fica guardado neste aparelho, sem travar os outros registros.',
      });
      continue;
    }
    if (clientId && clientIds.has(clientId)) {
      needParent('cliente', clientId, data.clients);
    }
    const productId = typeof record.productId === 'string' ? record.productId : '';
    if (productId && (op.entity === 'venda' || op.entity === 'encomenda')) {
      if (!productIds.has(productId)) {
        blocked.push({
          op,
          reason: 'O produto deste registro não existe nesta conta.',
        });
        continue;
      }
      needParent('produto', productId, data.products);
    }
    if (op.entity === 'rota') {
      const visits = Array.isArray(record.visits)
        ? (record.visits as Record<string, unknown>[])
        : [];
      const missingVisit = visits.find(
        (v) => typeof v.clientId === 'string' && v.clientId && !clientIds.has(v.clientId)
      );
      if (missingVisit) {
        blocked.push({
          op,
          reason: 'Um cliente desta rota não existe nesta conta.',
        });
        continue;
      }
      for (const visit of visits) {
        if (typeof visit.clientId === 'string' && visit.clientId) {
          needParent('cliente', visit.clientId, data.clients);
        }
      }
    }
    send.push(op);
  }

  return { send: sortOpsByDependency(send), blocked, enqueueFirst };
}

/**
 * Depois da migração completa (uploadAll): só limpa operações cobertas
 * pelo envio e só quando nada falhou. Operação de outra conta, bloqueada
 * ou exclusão pendente nunca é limpa pela migração.
 */
export function queueAfterMigration(
  queue: SyncOperation[],
  ownerId: string,
  failed: number
): SyncOperation[] {
  if (failed > 0) return queue;
  return queue.filter(
    (op) =>
      (op.ownerId ?? null) !== ownerId ||
      op.status === 'bloqueada' ||
      op.operation === 'excluir'
  );
}


// ---------------------------------------------------------------------------
// Fila relida (v8.14.0, P0-1): confirmar/falhar uma operação mexe SÓ
// nela, sobre a fila recém-lida do armazenamento. Nunca regravar a
// cópia em memória do início do sync — era isso que apagava a
// operação nascida durante a sincronização. Funções puras, testáveis.
// ---------------------------------------------------------------------------

export function removeQueueOp(queue: SyncOperation[], opId: string): SyncOperation[] {
  return queue.filter((op) => op.id !== opId);
}

export function updateQueueOp(
  queue: SyncOperation[],
  opId: string,
  update: (op: SyncOperation) => SyncOperation
): SyncOperation[] {
  return queue.map((op) => (op.id === opId ? update(op) : op));
}

/**
 * A operação mudou depois do snapshot que o sync enviou? Edição nova
 * no mesmo registro coalesce e sobe `revision`; se subiu (ou a
 * operação sumiu/voltou), confirmar o envio antigo não pode removê-la.
 */
export function queueOpChangedSince(
  queue: SyncOperation[],
  snapshot: SyncOperation
): boolean {
  const current = queue.find((op) => op.id === snapshot.id);
  if (!current) return true;
  return (current.revision ?? 0) !== (snapshot.revision ?? 0);
}

/**
 * Operações pendentes do dono que nasceram ou foram editadas durante
 * a sincronização: pedem uma nova passagem ao terminar, para a edição
 * feita durante o sync subir sem esperar o próximo gatilho.
 */
export function pendingOpsArrivedDuringSync(
  initialQueue: SyncOperation[],
  currentQueue: SyncOperation[],
  ownerId: string
): SyncOperation[] {
  const initialById = new Map(initialQueue.map((op) => [op.id, op]));
  return currentQueue.filter((op) => {
    if ((op.ownerId ?? null) !== ownerId || op.status !== 'pendente') return false;
    const initial = initialById.get(op.id);
    return !initial || (op.revision ?? 0) !== (initial.revision ?? 0);
  });
}

// ---------------------------------------------------------------------------
// Download coerente entre aparelhos (v8.8): merge por updated_at,
// tombstones de exclusão e paginação — funções puras, testáveis.
// ---------------------------------------------------------------------------

export type SyncTombstone = {
  entity: SyncEntity;
  entityId: string;
  deletedAt: string;
};

export function recordUpdatedMs(record: Record<string, unknown>): number {
  const raw = record.updatedAt || record.updated_at || record.createdAt || record.created_at;
  const ms = typeof raw === 'string' ? new Date(raw).getTime() : NaN;
  return Number.isNaN(ms) ? 0 : ms;
}

export type MergeResult = {
  merged: Record<string, unknown>[];
  downloaded: number;
  updated: number;
  deleted: number;
  conflictsKeptLocal: number;
  /** Locais mais novos que a nuvem sem operação na fila: enfileirar. */
  enqueueIds: string[];
};

/**
 * Mescla uma lista local com a da nuvem (já convertida para o formato
 * local, com updatedAt). Regras, sem perda silenciosa:
 * - nuvem mais nova e sem edição local pendente -> atualiza o local;
 * - local mais novo -> mantém e enfileira para subir (autocura);
 * - edição local pendente na fila -> nunca é sobrescrita; conflito
 *   contado para a tela avisar;
 * - tombstone mais novo que o registro -> apaga o local (exclusão de
 *   outro aparelho); edição local mais nova que o tombstone -> mantém
 *   e enfileira (a edição vence a exclusão);
 * - registro só local, sem tombstone -> mantém E enfileira para subir
 *   (reconciliação v8.14.0, P0-1: cobre venda criada durante o sync
 *   cuja operação se perdeu, fila cheia recusada e fila corrompida;
 *   na dúvida, não apagar dado do usuário — ele sobe).
 */
export function mergeDownloadedRecords(options: {
  local: Record<string, unknown>[];
  cloud: Record<string, unknown>[];
  tombstones: SyncTombstone[];
  pendingIds: Set<string>;
}): MergeResult {
  const { local, cloud, tombstones, pendingIds } = options;
  const cloudById = new Map(cloud.map((r) => [String(r.id), r]));
  const tombstoneById = new Map(tombstones.map((t) => [t.entityId, t]));
  const merged: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let downloaded = 0;
  let updated = 0;
  let deleted = 0;
  let conflictsKeptLocal = 0;
  const enqueueIds: string[] = [];

  for (const record of local) {
    const id = String(record.id);
    seen.add(id);
    const localMs = recordUpdatedMs(record);
    const pending = pendingIds.has(id);
    const tombstone = tombstoneById.get(id);
    if (tombstone) {
      const deletedMs = new Date(tombstone.deletedAt).getTime();
      if (!pending && !Number.isNaN(deletedMs) && deletedMs >= localMs) {
        deleted += 1;
        continue;
      }
      // Edição local mais nova (ou pendente) vence a exclusão.
      conflictsKeptLocal += 1;
      if (!pending) enqueueIds.push(id);
      merged.push(record);
      continue;
    }
    const cloudRecord = cloudById.get(id);
    if (!cloudRecord) {
      // Só existe neste aparelho: mantém e, se não há operação na
      // fila, enfileira para subir (reconciliação, P0-1).
      if (!pending) enqueueIds.push(id);
      merged.push(record);
      continue;
    }
    const cloudMs = recordUpdatedMs(cloudRecord);
    if (cloudMs > localMs && !pending) {
      merged.push(cloudRecord);
      if (JSON.stringify(cloudRecord) !== JSON.stringify(record)) updated += 1;
    } else if (cloudMs > localMs && pending) {
      conflictsKeptLocal += 1;
      merged.push(record);
    } else if (localMs > cloudMs) {
      conflictsKeptLocal += 1;
      if (!pending) enqueueIds.push(id);
      merged.push(record);
    } else {
      // Mesmo instante: mantém o local; se o conteúdo difere, enfileira
      // para a nuvem convergir para esta versão (sem pingue-pongue de
      // download, porque o upload carimba o mesmo updated_at).
      if (JSON.stringify(cloudRecord) !== JSON.stringify(record)) {
        conflictsKeptLocal += 1;
        if (!pending) enqueueIds.push(id);
      }
      merged.push(record);
    }
  }

  for (const record of cloud) {
    const id = String(record.id);
    if (seen.has(id)) continue;
    const tombstone = tombstoneById.get(id);
    if (tombstone) {
      const deletedMs = new Date(tombstone.deletedAt).getTime();
      if (!Number.isNaN(deletedMs) && deletedMs >= recordUpdatedMs(record)) {
        continue; // excluído depois da última edição: não ressuscita
      }
    }
    merged.push(record);
    downloaded += 1;
  }

  return { merged, downloaded, updated, deleted, conflictsKeptLocal, enqueueIds };
}

/**
 * Busca todas as páginas de uma consulta (o PostgREST tem teto de
 * linhas por resposta; sem paginação o download truncava em silêncio).
 */
export async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => Promise<{ data: T[] | null; error: SyncErrorInfo | null }>,
  pageSize = 1000
): Promise<{ data: T[]; error: SyncErrorInfo | null }> {
  const all: T[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await fetchPage(from, from + pageSize - 1);
    if (error) return { data: all, error };
    const page = data || [];
    all.push(...page);
    if (page.length < pageSize) return { data: all, error: null };
    from += pageSize;
  }
}

/** Tabela de tombstones ainda não criada (migração v8.8 não aplicada). */
export function isMissingTombstoneTable(error: SyncErrorInfo): boolean {
  const code = String(error.code || '');
  const message = (error.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    message.includes('sync_tombstones') &&
      (message.includes('does not exist') ||
        message.includes('schema cache') ||
        message.includes('could not find'))
  );
}

// ---------------------------------------------------------------------------
// Envio
// ---------------------------------------------------------------------------

type SendResult = { ok: boolean; error?: SyncErrorInfo };

function toSyncError(error: { message: string; code?: string; status?: number }): SyncErrorInfo {
  return { message: error.message, code: error.code, status: error.status };
}

/**
 * Colunas novas da v8.8 que podem ainda não existir se o app for
 * atualizado antes da migração SQL: nesse caso reenvia sem elas em vez
 * de bloquear a fila (o vínculo encomenda->venda volta no próximo envio
 * depois da migração).
 */
const OPTIONAL_CLOUD_COLUMNS = ['sale_id'];

async function upsertRow(table: string, row: CloudRow): Promise<SendResult> {
  const supabase = getSupabase();
  if (!supabase) return { ok: false, error: { message: 'Supabase não configurado.' } };
  const { error } = await supabase.from(table).upsert(row, { onConflict: 'id' });
  if (!error) return { ok: true };
  const info = toSyncError(error as { message: string; code?: string; status?: number });
  const missingColumn =
    info.code === 'PGRST204' ||
    info.code === '42703' ||
    (info.message || '').toLowerCase().includes('schema cache');
  if (missingColumn && OPTIONAL_CLOUD_COLUMNS.some((col) => col in row)) {
    const reduced: CloudRow = { ...row };
    for (const col of OPTIONAL_CLOUD_COLUMNS) delete reduced[col];
    const retry = await supabase.from(table).upsert(reduced, { onConflict: 'id' });
    if (!retry.error) return { ok: true };
    return { ok: false, error: toSyncError(retry.error as { message: string; code?: string; status?: number }) };
  }
  return { ok: false, error: info };
}

async function deleteRow(table: string, id: string, ownerId: string): Promise<SendResult> {
  const supabase = getSupabase();
  if (!supabase) return { ok: false, error: { message: 'Supabase não configurado.' } };
  // owner_id na condição: nunca apaga registro de outra conta.
  const { error } = await supabase
    .from(table)
    .delete()
    .eq('id', id)
    .eq('owner_id', ownerId);
  if (error) {
    return { ok: false, error: toSyncError(error as { message: string; code?: string; status?: number }) };
  }
  return { ok: true };
}

/**
 * Grava o tombstone da exclusão ANTES de apagar a linha, para a
 * exclusão chegar aos outros aparelhos. Se a migração v8.8 ainda não
 * foi aplicada (tabela ausente), segue só com a exclusão da linha —
 * não trava a fila por causa da ordem de atualização.
 */
async function writeTombstone(op: SyncOperation, ownerId: string): Promise<SendResult> {
  const supabase = getSupabase();
  if (!supabase) return { ok: false, error: { message: 'Supabase não configurado.' } };
  const { error } = await supabase.from('sync_tombstones').upsert(
    {
      owner_id: ownerId,
      entity: op.entity,
      entity_id: op.entityId,
      deleted_at: op.createdAt,
    },
    { onConflict: 'owner_id,entity,entity_id' }
  );
  if (!error) return { ok: true };
  const info = toSyncError(error as { message: string; code?: string; status?: number });
  if (isMissingTombstoneTable(info)) return { ok: true };
  return { ok: false, error: info };
}

/**
 * Registro (re)enviado com updated_at igual/maior que o tombstone:
 * a edição venceu a exclusão, então o tombstone sai. Tombstone mais
 * novo que o registro fica (o download apaga a cópia local — a
 * exclusão mais recente vence, sem ressuscitar).
 */
async function clearTombstoneIfOlder(
  entity: SyncEntity,
  entityId: string,
  ownerId: string,
  recordUpdatedAt: string
): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) return;
  try {
    await supabase
      .from('sync_tombstones')
      .delete()
      .eq('owner_id', ownerId)
      .eq('entity', entity)
      .eq('entity_id', entityId)
      .lte('deleted_at', recordUpdatedAt);
  } catch {
    // Tabela ausente/erro aqui não falha o envio já confirmado.
  }
}

/** Envia uma operação da fila. Só quem remove da fila é quem confirma o sucesso. */
async function uploadOperation(op: SyncOperation, ownerId: string): Promise<SendResult> {
  const table = TABLE_BY_ENTITY[op.entity];
  if (op.operation === 'excluir') {
    const tombstone = await writeTombstone(op, ownerId);
    if (!tombstone.ok) return tombstone;
    return deleteRow(table, op.entityId, ownerId);
  }
  const record = findLocalRecord(op.entity, op.entityId);
  if (!record) {
    return {
      ok: false,
      error: { code: 'local_missing', message: 'Registro não existe mais neste aparelho.' },
    };
  }
  const row = TO_CLOUD[op.entity](record, ownerId);
  const result = await upsertRow(table, row);
  if (!result.ok) return result;
  await clearTombstoneIfOlder(
    op.entity,
    op.entityId,
    ownerId,
    typeof row.updated_at === 'string' ? row.updated_at : new Date().toISOString()
  );
  // Ao enviar um recebimento, envia também os créditos atuais daquele
  // cliente (o excedente virou crédito). A remoção de crédito consumido
  // vai pela entidade 'credito' da fila (efeitos financeiros, v8.8).
  if (op.entity === 'recebimento') {
    const clientId = String(record.clientId || '');
    if (clientId) {
      const credits = loadLocalRecords('nexora-credits').filter((c) => c.clientId === clientId);
      for (const credit of credits) {
        const creditResult = await upsertRow('credits', toCloudCredit(credit, ownerId));
        if (!creditResult.ok) return creditResult;
      }
    }
  }
  return { ok: true };
}

function localSnapshot(): LocalDataSnapshot {
  return {
    clients: loadLocalRecords('nexora-clients'),
    products: loadLocalRecords('nexora-products'),
    sales: loadLocalRecords('nexora-sales'),
    receipts: loadLocalRecords('nexora-receipts'),
    credits: loadLocalRecords('nexora-credits'),
    routes: loadLocalRecords('nexora-routes'),
    orders: loadLocalRecords('nexora-orders'),
  };
}

export type UploadFailure = {
  entity: string;
  entityId: string;
  label: string;
  error: string;
  code?: string;
};

/**
 * Envia TODOS os registros locais para a nuvem (migração / sincronização
 * completa), na ordem de dependência, com pré-checagem de órfãos:
 * registro de cliente/produto que não existe nesta conta não é enviado
 * e volta em `failures` detalhado. Só roda no escopo da própria conta.
 */
export async function uploadAllLocal(ownerId: string): Promise<{
  uploaded: number;
  failed: number;
  failures: UploadFailure[];
  error?: string;
}> {
  const supabase = getSupabase();
  if (!supabase) {
    return { uploaded: 0, failed: 0, failures: [], error: 'Supabase não configurado.' };
  }
  if (getActiveScope() !== scopeForUser(ownerId)) {
    return {
      uploaded: 0,
      failed: 0,
      failures: [],
      error: 'A conta ativa mudou. Entre de novo e tente a migração outra vez.',
    };
  }
  let uploaded = 0;
  const failures: UploadFailure[] = [];
  const data = localSnapshot();
  const clientIds = new Set(data.clients.map((c) => String(c.id)));
  const productIds = new Set(data.products.map((p) => String(p.id)));

  // Encomenda entra duas vezes: primeiro sem sale_id (a venda gerada
  // pode ainda não existir na nuvem e a FK composta recusaria), depois
  // completa, já com a venda enviada. Créditos têm passo próprio.
  const steps: { entity: SyncEntity; table: string; stripSaleId?: boolean; count?: boolean }[] = [
    { entity: 'cliente', table: 'clients' },
    { entity: 'produto', table: 'products' },
    { entity: 'encomenda', table: 'orders', stripSaleId: true, count: false },
    { entity: 'venda', table: 'sales' },
    { entity: 'recebimento', table: 'receipts' },
    { entity: 'credito', table: 'credits' },
    { entity: 'rota', table: 'routes' },
    { entity: 'encomenda', table: 'orders' },
  ];
  const records = RECORDS_BY_ENTITY(data);
  for (const step of steps) {
    for (const record of records[step.entity]) {
      if (getActiveScope() !== scopeForUser(ownerId)) {
        return {
          uploaded,
          failed: failures.length,
          failures,
          error: 'A conta ativa mudou durante o envio. Nada mais foi enviado.',
        };
      }
      const clientId = typeof record.clientId === 'string' ? record.clientId : '';
      const productId = typeof record.productId === 'string' ? record.productId : '';
      const label = String(record.name || record.description || record.clientName || '');
      if (
        (step.entity === 'venda' || step.entity === 'recebimento' || step.entity === 'credito' || step.entity === 'encomenda') &&
        clientId &&
        !clientIds.has(clientId)
      ) {
        if (step.count !== false) failures.push({
          entity: SYNC_ENTITY_LABELS[step.entity],
          entityId: String(record.id || ''),
          label,
          error: 'O cliente deste registro não existe nesta conta; não foi enviado.',
          code: 'orphan_client',
        });
        continue;
      }
      if (
        (step.entity === 'venda' || step.entity === 'encomenda') &&
        productId &&
        !productIds.has(productId)
      ) {
        if (step.count !== false) failures.push({
          entity: SYNC_ENTITY_LABELS[step.entity],
          entityId: String(record.id || ''),
          label,
          error: 'O produto deste registro não existe nesta conta; não foi enviado.',
          code: 'orphan_product',
        });
        continue;
      }
      const row = TO_CLOUD[step.entity](record, ownerId);
      if (step.stripSaleId) delete row.sale_id;
      const result = await upsertRow(step.table, row);
      if (result.ok) {
        if (step.count !== false) uploaded += 1;
      }
      else if (step.count !== false) {
        const classified = classifySyncError(result.error || {});
        failures.push({
          entity: SYNC_ENTITY_LABELS[step.entity],
          entityId: String(record.id || ''),
          label,
          error: classified.reason,
          code: classified.code,
        });
      }
    }
  }
  // Perfil + suporte (configuração do vendedor) na tabela profiles.
  // SEGURANÇA (v8.6, auditoria C1): NUNCA enviar coluna de cobrança daqui.
  // O plano é do servidor (webhook/worker via service_role); o cache
  // local não pode subir nem rebaixar plano pago. O banco também recusa:
  // authenticated só grava nome/suporte em profiles.
  try {
    const profile = readStorage<Record<string, unknown>>('nexora-profile', {});
    const support = readStorage<Record<string, unknown>>('nexora-support', {});
    await supabase.from('profiles').upsert(
      {
        id: ownerId,
        name: typeof profile.name === 'string' ? profile.name : undefined,
        support_phone: typeof support.phone === 'string' ? support.phone : undefined,
        support_message: typeof support.message === 'string' ? support.message : undefined,
      },
      { onConflict: 'id' }
    );
  } catch {
    // Perfil é secundário: não falha a migração por causa dele.
  }
  return {
    uploaded,
    failed: failures.length,
    failures,
    error: failures[0]?.error,
  };
}

export type DownloadResult = {
  downloaded: number;
  updated: number;
  deleted: number;
  conflictsKeptLocal: number;
  /** Operações de autocura enfileiradas (local mais novo que a nuvem). */
  enqueued: number;
  error?: string;
};

const emptyDownload = (error?: string): DownloadResult => ({
  downloaded: 0,
  updated: 0,
  deleted: 0,
  conflictsKeptLocal: 0,
  enqueued: 0,
  error,
});

/**
 * Baixa os dados da nuvem e mescla com os locais (só no escopo da conta).
 * v8.8: paginado, busca TUDO antes de gravar qualquer lista (falha no
 * meio não deixa download pela metade), atualiza registros existentes
 * pela versão mais nova (updated_at), aplica exclusões de outros
 * aparelhos (tombstones) e nunca sobrescreve edição local pendente.
 */
export async function downloadFromCloud(ownerId: string): Promise<DownloadResult> {
  const supabase = getSupabase();
  if (!supabase) return emptyDownload('Supabase não configurado.');
  if (getActiveScope() !== scopeForUser(ownerId)) {
    return emptyDownload('A conta ativa mudou. Entre de novo e tente outra vez.');
  }

  const fromCloud = {
    clients: (r: CloudRow): Record<string, unknown> => ({
      id: r.id, name: r.name, document: r.document, phone: r.phone,
      address: r.address, city: r.city, locality: r.locality,
      neighborhood: r.locality, notes: r.notes,
      createdAt: r.created_at, updatedAt: r.updated_at,
    }),
    products: (r: CloudRow): Record<string, unknown> => ({
      id: r.id, name: r.name, description: r.description,
      price: (Number(r.price_cents || 0) / 100),
      createdAt: r.created_at, updatedAt: r.updated_at,
    }),
    sales: (r: CloudRow): Record<string, unknown> => ({
      id: r.id, clientId: r.client_id, clientName: r.client_name,
      productId: r.product_id ?? undefined, description: r.description,
      quantity: r.quantity, unitPrice: Number(r.unit_price_cents || 0) / 100,
      total: Number(r.total_cents || 0) / 100,
      received: Number(r.received_cents || 0) / 100,
      balance: Number(r.balance_cents || 0) / 100,
      paymentMethod: r.payment_method, status: r.status,
      createdAt: r.created_at, updatedAt: r.updated_at,
    }),
    receipts: (r: CloudRow): Record<string, unknown> => ({
      id: r.id, clientId: r.client_id, clientName: r.client_name,
      amount: Number(r.amount_cents || 0) / 100, method: r.method, mode: r.mode,
      allocations: Array.isArray(r.allocations)
        ? (r.allocations as Record<string, unknown>[]).map((a) => ({
            saleId: a.saleId, description: a.description,
            amount: Number(a.amount_cents || 0) / 100,
          }))
        : [],
      createdAt: r.created_at, updatedAt: r.updated_at,
      originalAmount: r.original_amount_cents === null || r.original_amount_cents === undefined
        ? undefined : Number(r.original_amount_cents) / 100,
      originalAllocations: r.original_allocations ?? undefined,
      corrections: r.corrections ?? undefined,
      creditGenerated: r.credit_generated_cents === null || r.credit_generated_cents === undefined
        ? undefined : Number(r.credit_generated_cents) / 100,
    }),
    credits: (r: CloudRow): Record<string, unknown> => ({
      id: r.id, clientId: r.client_id, clientName: r.client_name,
      amount: Number(r.amount_cents || 0) / 100,
      originalAmount: Number(r.original_amount_cents || 0) / 100,
      source: r.source, createdAt: r.created_at, updatedAt: r.updated_at,
    }),
    routes: (r: CloudRow): Record<string, unknown> => ({
      id: r.id, name: r.name, city: r.city, locality: r.locality,
      date: r.route_date || '', visits: r.visits || [],
      createdAt: r.created_at, updatedAt: r.updated_at,
    }),
    orders: (r: CloudRow): Record<string, unknown> => ({
      id: r.id, clientId: r.client_id, clientName: r.client_name,
      productId: r.product_id ?? undefined, description: r.description,
      quantity: r.quantity, unitPrice: Number(r.unit_price_cents || 0) / 100,
      total: Number(r.total_cents || 0) / 100,
      orderDate: r.order_date || '', deliveryDate: r.delivery_date || '',
      status: r.status, notes: r.notes,
      saleId: typeof r.sale_id === 'string' && r.sale_id ? r.sale_id : undefined,
      createdAt: r.created_at, updatedAt: r.updated_at,
    }),
  } as const;

  const tables: {
    table: string;
    key: string;
    entity: SyncEntity;
    map: (r: CloudRow) => Record<string, unknown>;
  }[] = [
    { table: 'clients', key: 'nexora-clients', entity: 'cliente', map: fromCloud.clients },
    { table: 'products', key: 'nexora-products', entity: 'produto', map: fromCloud.products },
    { table: 'sales', key: 'nexora-sales', entity: 'venda', map: fromCloud.sales },
    { table: 'receipts', key: 'nexora-receipts', entity: 'recebimento', map: fromCloud.receipts },
    { table: 'credits', key: 'nexora-credits', entity: 'credito', map: fromCloud.credits },
    { table: 'routes', key: 'nexora-routes', entity: 'rota', map: fromCloud.routes },
    { table: 'orders', key: 'nexora-orders', entity: 'encomenda', map: fromCloud.orders },
  ];

  // 1) Busca tudo (paginado) antes de gravar qualquer coisa.
  const fetched = new Map<string, Record<string, unknown>[]>();
  for (const step of tables) {
    if (getActiveScope() !== scopeForUser(ownerId)) {
      return emptyDownload('A conta ativa mudou durante o download. Nada foi baixado.');
    }
    const { data, error } = await fetchAllPages<CloudRow>(async (from, to) => {
      const result = await supabase
        .from(step.table)
        .select('*')
        .eq('owner_id', ownerId)
        .order('id', { ascending: true })
        .range(from, to);
      return {
        data: (result.data as CloudRow[] | null) ?? null,
        error: result.error
          ? toSyncError(result.error as { message: string; code?: string; status?: number })
          : null,
      };
    });
    if (error) return emptyDownload(classifySyncError(error).reason);
    fetched.set(step.table, data.map(step.map));
  }

  // Tombstones (exclusões de outros aparelhos). Tabela ausente =
  // migração v8.8 ainda não aplicada: segue sem exclusões remotas.
  let tombstones: SyncTombstone[] = [];
  {
    const { data, error } = await fetchAllPages<CloudRow>(async (from, to) => {
      const result = await supabase
        .from('sync_tombstones')
        .select('entity, entity_id, deleted_at')
        .eq('owner_id', ownerId)
        .order('entity', { ascending: true })
        .order('entity_id', { ascending: true })
        .range(from, to);
      return {
        data: (result.data as CloudRow[] | null) ?? null,
        error: result.error
          ? toSyncError(result.error as { message: string; code?: string; status?: number })
          : null,
      };
    });
    if (error && !isMissingTombstoneTable(error)) {
      return emptyDownload(classifySyncError(error).reason);
    }
    if (!error) {
      tombstones = data
        .filter((r) => typeof r.entity === 'string' && typeof r.entity_id === 'string')
        .map((r) => ({
          entity: r.entity as SyncEntity,
          entityId: String(r.entity_id),
          deletedAt: String(r.deleted_at || ''),
        }));
    }
  }

  if (getActiveScope() !== scopeForUser(ownerId)) {
    return emptyDownload('A conta ativa mudou durante o download. Nada foi baixado.');
  }

  // 2) Mescla e grava. Edição local pendente (fila do dono) é intocável.
  // v8.14.0 (P0-1): se o usuário lançar algo DURANTE a mescla/gravação
  // (outra aba, ou a própria tela), a lista local muda depois da
  // leitura — remescla com a lista fresca em vez de gravar por cima e
  // apagar o lançamento novo. Entre reler e gravar não há espera, então
  // nada se interpõe nessa última conferência.
  const pendingIdsFor = (entity: SyncEntity): Set<string> => {
    const pending = new Set<string>();
    for (const op of loadSyncQueue()) {
      if ((op.ownerId ?? null) === ownerId && op.entity === entity) {
        pending.add(op.entityId);
      }
    }
    return pending;
  };

  const result: DownloadResult = {
    downloaded: 0, updated: 0, deleted: 0, conflictsKeptLocal: 0, enqueued: 0,
  };
  const selfHeal: { entity: SyncEntity; operation: 'editar'; entityId: string; label: string }[] = [];

  for (const step of tables) {
    let merge: MergeResult | null = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      const local = loadLocalRecords(step.key);
      merge = mergeDownloadedRecords({
        local,
        cloud: fetched.get(step.table) || [],
        tombstones: tombstones.filter((t) => t.entity === step.entity),
        pendingIds: pendingIdsFor(step.entity),
      });
      const fresh = loadLocalRecords(step.key);
      if (JSON.stringify(fresh) !== JSON.stringify(local)) {
        continue; // mudou durante a mescla: remescla com o fresco
      }
      if (JSON.stringify(merge.merged) !== JSON.stringify(local)) {
        if (!writeStorage(step.key, merge.merged)) {
          return {
            ...result,
            error:
              'Não consegui gravar os dados baixados neste aparelho (sem espaço ou dado corrompido). ' +
              'Veja o aviso no topo da tela; nada foi enviado de volta.',
          };
        }
      }
      break;
    }
    if (!merge) continue;
    result.downloaded += merge.downloaded;
    result.updated += merge.updated;
    result.deleted += merge.deleted;
    result.conflictsKeptLocal += merge.conflictsKeptLocal;
    for (const entityId of merge.enqueueIds) {
      const record = merge.merged.find((r) => String(r.id) === entityId);
      selfHeal.push({
        entity: step.entity,
        operation: 'editar',
        entityId,
        label: String(record?.name || record?.description || record?.clientName || ''),
      });
    }
  }

  if (selfHeal.length > 0) {
    enqueueSyncOperationsBulk(selfHeal);
    result.enqueued = selfHeal.length;
  }

  // P0-2 (v8.14.0): dado baixado muda o que a tela aberta mostra.
  // Avisa o App para remontar o conteúdo com a lista nova, em vez de
  // a tela velha regravar por cima no próximo lançamento.
  if (result.downloaded + result.updated + result.deleted > 0) {
    try {
      window.dispatchEvent(new Event(SYNC_DATA_CHANGED_EVENT));
    } catch {
      // Sem janela (testes): nada a remontar.
    }
  }

  // Perfil/suporte: baixa só para preencher vazio local (aparelho novo
  // recebe nome e WhatsApp de suporte já configurados). Valor local
  // existente nunca é sobrescrito por aqui; plano é do servidor e tem
  // fluxo próprio (syncPlanFromProfile). Falha aqui não falha o download.
  try {
    const { data: profileRow } = await supabase
      .from('profiles')
      .select('name, support_phone, support_message')
      .eq('id', ownerId)
      .maybeSingle();
    if (profileRow && getActiveScope() === scopeForUser(ownerId)) {
      const localProfile = readStorage<Record<string, unknown>>('nexora-profile', {});
      if (!localProfile.name && typeof profileRow.name === 'string' && profileRow.name) {
        writeStorage('nexora-profile', { ...localProfile, name: profileRow.name });
      }
      const localSupport = readStorage<Record<string, unknown> | null>('nexora-support', null);
      if (!localSupport && (profileRow.support_phone || profileRow.support_message)) {
        writeStorage('nexora-support', {
          phone: typeof profileRow.support_phone === 'string' ? profileRow.support_phone : '',
          message: typeof profileRow.support_message === 'string' ? profileRow.support_message : '',
          enabled: true,
        });
      }
    }
  } catch {
    // Secundário: download dos dados já concluído.
  }
  return result;
}

/**
 * Sincroniza agora: envia a fila da conta dona (na ordem de dependência,
 * só remove o que foi confirmado) e baixa as novidades. Bloqueadas ficam
 * visíveis e nunca contam como "Sincronizado". Se o escopo trocar no
 * meio, aborta sem gravar no escopo novo.
 */
/**
 * Trava de concorrência (v8.14.0, P0-1): uma sincronização por vez
 * nesta aba; chamada durante outra não roda junto — agenda uma nova
 * passagem ao terminar e devolve o resultado dela. Entre abas, a
 * trava é a Web Locks API quando o navegador oferece; sem ela, a
 * fila relida a cada confirmação continua protegendo as operações.
 */
let syncRunning: Promise<SyncResult> | null = null;
let syncRerunOwner: string | null = null;

export function syncNow(ownerId: string, depth = 0): Promise<SyncResult> {
  if (syncRunning) {
    syncRerunOwner = ownerId;
    return syncRunning;
  }
  const run = async (): Promise<SyncResult> => {
    let result = await syncNowOnce(ownerId, depth);
    while (syncRerunOwner) {
      const rerunOwner = syncRerunOwner;
      syncRerunOwner = null;
      result = await syncNowOnce(rerunOwner, 0);
    }
    return result;
  };
  const locks =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & {
          locks?: {
            request: <T>(name: string, callback: () => Promise<T>) => Promise<T>;
          };
        }).locks
      : undefined;
  const running: Promise<SyncResult> = locks
    ? locks.request<SyncResult>('nexora-sync', run)
    : run();
  syncRunning = running.finally(() => {
    syncRunning = null;
    syncRerunOwner = null;
  });
  return syncRunning;
}

async function syncNowOnce(ownerId: string, depth = 0): Promise<SyncResult> {
  const scope = getActiveScope();
  if (!isSupabaseConfigured()) {
    setState('not-configured', 'Supabase não configurado.');
    return { ok: false, uploaded: 0, failed: 0, blocked: 0, downloaded: 0, updated: 0, deleted: 0, conflictsKeptLocal: 0, error: 'Supabase não configurado.' };
  }
  if (scope !== scopeForUser(ownerId)) {
    // Sync só com usuário confirmado dono do escopo ativo.
    setState('not-logged-in', 'Entre na sua conta para sincronizar.');
    return { ok: false, uploaded: 0, failed: 0, blocked: 0, downloaded: 0, updated: 0, deleted: 0, conflictsKeptLocal: 0, error: 'Entre na sua conta para sincronizar.' };
  }
  if (!isOnline()) {
    setState('offline', 'Sem internet. Os dados continuam salvos neste aparelho.');
    return { ok: false, uploaded: 0, failed: 0, blocked: 0, downloaded: 0, updated: 0, deleted: 0, conflictsKeptLocal: 0, error: 'Sem internet.' };
  }
  setState('syncing');
  const capturedScope = scope;
  const scopeStillMine = () => getActiveScope() === capturedScope;

  // Fila do início: referência para saber o que nasceu/foi editado
  // DURANTE esta sincronização (nova passagem no fim, P0-1).
  const initialQueue = loadSyncQueue();
  let plan = planQueueSync(initialQueue, ownerId, localSnapshot());

  // Cliente/produto local sem operação: enfileira antes (FK) e replaneja.
  if (plan.enqueueFirst.length > 0) {
    for (const parent of plan.enqueueFirst) {
      enqueueSyncOperation(parent.entity, 'editar', parent.entityId, parent.label);
    }
    plan = planQueueSync(loadSyncQueue(), ownerId, localSnapshot());
  }

  // Marca bloqueadas na fila relida (visíveis, com motivo), sem apagar
  // operação que tenha nascido depois do planejamento.
  const blockedById = new Map(plan.blocked.map((b) => [b.op.id, b]));
  if (scopeStillMine() && blockedById.size > 0) {
    const freshQueue = loadSyncQueue();
    saveSyncQueue(
      freshQueue.map((op) => {
        const blocked = blockedById.get(op.id);
        // Editada depois do planejamento: não bloqueia a versão nova.
        if (!blocked || queueOpChangedSince(freshQueue, blocked.op)) return op;
        return { ...op, status: 'bloqueada' as const, blockedReason: blocked.reason };
      })
    );
  }
  const blockedCount = plan.blocked.length;

  let uploaded = 0;
  let failed = 0;
  let firstError = '';

  for (const op of plan.send) {
    if (!scopeStillMine()) {
      setState('error', 'A conta ativa mudou durante a sincronização.');
      return {
        ok: false, uploaded, failed, blocked: blockedCount,
        downloaded: 0, updated: 0, deleted: 0, conflictsKeptLocal: 0, aborted: true,
        error: 'A conta ativa mudou durante a sincronização. O restante continua na fila da conta anterior.',
      };
    }
    // Marca "enviando" na fila relida: criar+excluir durante o envio
    // não se cancelam (o criar pode já ter chegado à nuvem).
    saveSyncQueue(
      updateQueueOp(loadSyncQueue(), op.id, (current) => ({
        ...current,
        sendingAt: new Date().toISOString(),
      }))
    );
    const result = await uploadOperation(op, ownerId);
    if (!scopeStillMine()) {
      // Não grava nada no escopo novo.
      setState('error', 'A conta ativa mudou durante a sincronização.');
      return {
        ok: false, uploaded, failed, blocked: blockedCount,
        downloaded: 0, updated: 0, deleted: 0, conflictsKeptLocal: 0, aborted: true,
        error: 'A conta ativa mudou durante a sincronização. O restante continua na fila da conta anterior.',
      };
    }
    // P0-1: relê a fila e mexe só nesta operação. Operação nascida
    // durante o envio sobrevive; operação editada durante o próprio
    // envio (revisão maior) continua pendente para a nova passagem.
    const freshQueue = loadSyncQueue();
    const changedDuringSend = queueOpChangedSince(freshQueue, op);
    const now = new Date().toISOString();
    if (result.ok) {
      uploaded += 1;
      saveSyncQueue(
        changedDuringSend
          ? updateQueueOp(freshQueue, op.id, (current) => ({
              ...current,
              status: 'pendente' as const,
              sendingAt: undefined,
            }))
          : removeQueueOp(freshQueue, op.id)
      );
    } else if (changedDuringSend) {
      // Editada durante a tentativa que falhou: continua pendente com
      // o conteúdo novo, sem herdar o erro da versão antiga.
      saveSyncQueue(
        updateQueueOp(freshQueue, op.id, (current) => ({
          ...current,
          status: 'pendente' as const,
          sendingAt: undefined,
        }))
      );
    } else if (result.error?.code === 'local_missing') {
      failed += 1;
      const reason =
        'O registro desta operação não existe mais neste aparelho. Nada foi enviado; você pode remover a operação da fila.';
      if (!firstError) firstError = reason;
      saveSyncQueue(
        updateQueueOp(freshQueue, op.id, (current) => ({
          ...current,
          status: 'bloqueada' as const,
          blockedReason: reason,
          lastErrorCode: 'local_missing',
          lastAttemptAt: now,
          attempts: (current.attempts || 0) + 1,
          sendingAt: undefined,
        }))
      );
    } else {
      const classified = classifySyncError(result.error || {});
      failed += 1;
      if (!firstError) firstError = classified.reason;
      saveSyncQueue(
        updateQueueOp(freshQueue, op.id, (current) =>
          classified.kind === 'blocked'
            ? { ...current, status: 'bloqueada' as const, blockedReason: classified.reason, lastError: classified.reason, lastErrorCode: classified.code, lastAttemptAt: now, attempts: (current.attempts || 0) + 1, sendingAt: undefined }
            : { ...current, status: 'erro' as const, lastError: classified.reason, lastErrorCode: classified.code, lastAttemptAt: now, attempts: (current.attempts || 0) + 1, sendingAt: undefined }
        )
      );
    }
  }

  // Baixa a nuvem e mescla por updated_at/tombstones (v8.8).
  const download = await downloadFromCloud(ownerId);
  if (download.error) {
    failed += 1;
    if (!firstError) firstError = download.error;
  }

  // Nova passagem quando: a autocura/reconciliação enfileirou algo, ou
  // operação nasceu/foi editada durante esta sincronização (P0-1).
  // Teto de passagens evita laço; o que sobrar fica pendente visível.
  const arrivedDuring = pendingOpsArrivedDuringSync(
    initialQueue,
    loadSyncQueue(),
    ownerId
  );
  if ((download.enqueued > 0 || arrivedDuring.length > 0) && depth < 2 && scopeStillMine()) {
    const second = await syncNowOnce(ownerId, depth + 1);
    return {
      ...second,
      uploaded: uploaded + second.uploaded,
      failed: failed + second.failed,
      downloaded: download.downloaded + second.downloaded,
      updated: download.updated + second.updated,
      deleted: download.deleted + second.deleted,
      conflictsKeptLocal: download.conflictsKeptLocal + second.conflictsKeptLocal,
    };
  }

  const finalBlocked = loadSyncQueue().filter(
    (op) => op.status === 'bloqueada'
  ).length;

  if (failed === 0 && finalBlocked === 0 && scopeStillMine()) {
    writeRaw(capturedScope, LAST_SYNC_KEY, new Date().toISOString());
    setState('ok');
    return {
      ok: true, uploaded, failed: 0, blocked: 0,
      downloaded: download.downloaded,
      updated: download.updated,
      deleted: download.deleted,
      conflictsKeptLocal: download.conflictsKeptLocal,
    };
  }

  const message =
    finalBlocked > 0
      ? `${finalBlocked} operação(ões) bloqueada(s) precisam da sua atenção em Conta e nuvem. As demais foram sincronizadas.`
      : firstError || 'Algumas operações não foram enviadas e ficam na fila para a próxima tentativa.';
  setState('error', message);
  return {
    ok: false, uploaded, failed, blocked: finalBlocked,
    downloaded: download.downloaded,
    updated: download.updated,
    deleted: download.deleted,
    conflictsKeptLocal: download.conflictsKeptLocal,
    error: message,
  };
}

/** Marca a migração como feita NESTE escopo (depois do uploadAll sem falhas). */
export function markMigrated() {
  const scope = getActiveScope();
  if (!scope) return;
  try {
    writeRaw(scope, MIGRATED_KEY, '1');
  } catch {
    // Sem acesso ao armazenamento: nada a marcar.
  }
}

export { SYNC_ENTITY_LABELS };
export type { SyncOperationKind };
