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
// - Conflito no download: registro local vence quando já existe no
//   aparelho; a nuvem só entra quando o id não existe localmente.
// - Sem Supabase configurado ou sem login: nada é enviado; app segue local.
// - Se o escopo trocar no meio da sincronização, ela aborta sem gravar
//   nada no escopo novo.

import { getSupabase, isSupabaseConfigured } from './supabase';
import {
  loadSyncQueue,
  saveSyncQueue,
  readStorage,
  writeStorage,
  enqueueSyncOperation,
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
  conflictsKeptLocal: number;
  /** Escopo trocou no meio: sincronização abortada sem contaminar. */
  aborted?: boolean;
  error?: string;
};

const TABLE_BY_ENTITY: Record<SyncEntity, string> = {
  cliente: 'clients',
  venda: 'sales',
  recebimento: 'receipts',
  produto: 'products',
  rota: 'routes',
  encomenda: 'orders',
};

const LOCAL_KEY_BY_ENTITY: Record<SyncEntity, string> = {
  cliente: 'nexora-clients',
  venda: 'nexora-sales',
  recebimento: 'nexora-receipts',
  produto: 'nexora-products',
  rota: 'nexora-routes',
  encomenda: 'nexora-orders',
};

const TO_CLOUD: Record<SyncEntity, (r: Record<string, unknown>, ownerId: string) => CloudRow> = {
  cliente: toCloudClient,
  venda: toCloudSale,
  recebimento: toCloudReceipt,
  produto: toCloudProduct,
  rota: toCloudRoute,
  encomenda: toCloudOrder,
};

const LAST_SYNC_KEY = 'nexora-last-sync';
const MIGRATED_KEY = 'nexora-cloud-migrated';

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
      (op.entity === 'venda' || op.entity === 'recebimento' || op.entity === 'encomenda') &&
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
// Envio
// ---------------------------------------------------------------------------

type SendResult = { ok: boolean; error?: SyncErrorInfo };

async function upsertRow(table: string, row: CloudRow): Promise<SendResult> {
  const supabase = getSupabase();
  if (!supabase) return { ok: false, error: { message: 'Supabase não configurado.' } };
  const { error } = await supabase.from(table).upsert(row, { onConflict: 'id' });
  if (error) {
    return {
      ok: false,
      error: {
        message: error.message,
        code: (error as { code?: string }).code,
        status: (error as { status?: number }).status,
      },
    };
  }
  return { ok: true };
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
    return {
      ok: false,
      error: {
        message: error.message,
        code: (error as { code?: string }).code,
        status: (error as { status?: number }).status,
      },
    };
  }
  return { ok: true };
}

/** Envia uma operação da fila. Só quem remove da fila é quem confirma o sucesso. */
async function uploadOperation(op: SyncOperation, ownerId: string): Promise<SendResult> {
  const table = TABLE_BY_ENTITY[op.entity];
  if (op.operation === 'excluir') {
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
  // Créditos não têm entidade própria na fila: ao enviar um recebimento,
  // envia também os créditos daquele cliente (o excedente virou crédito).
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

  const steps: { entity: SyncEntity; table: string }[] = [
    { entity: 'cliente', table: 'clients' },
    { entity: 'produto', table: 'products' },
    { entity: 'venda', table: 'sales' },
    { entity: 'recebimento', table: 'receipts' },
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
        (step.entity === 'venda' || step.entity === 'recebimento' || step.entity === 'encomenda') &&
        clientId &&
        !clientIds.has(clientId)
      ) {
        failures.push({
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
        failures.push({
          entity: SYNC_ENTITY_LABELS[step.entity],
          entityId: String(record.id || ''),
          label,
          error: 'O produto deste registro não existe nesta conta; não foi enviado.',
          code: 'orphan_product',
        });
        continue;
      }
      const row = TO_CLOUD[step.entity](record, ownerId);
      const result = await upsertRow(step.table, row);
      if (result.ok) uploaded += 1;
      else {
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
  // Créditos (sem entidade na fila, mas com tabela própria).
  for (const credit of loadLocalRecords('nexora-credits')) {
    const clientId = typeof credit.clientId === 'string' ? credit.clientId : '';
    if (clientId && !clientIds.has(clientId)) {
      failures.push({
        entity: 'Crédito',
        entityId: String(credit.id || ''),
        label: String(credit.clientName || ''),
        error: 'O cliente deste crédito não existe nesta conta; não foi enviado.',
        code: 'orphan_client',
      });
      continue;
    }
    const result = await upsertRow('credits', toCloudCredit(credit, ownerId));
    if (result.ok) uploaded += 1;
    else {
      const classified = classifySyncError(result.error || {});
      failures.push({
        entity: 'Crédito',
        entityId: String(credit.id || ''),
        label: String(credit.clientName || ''),
        error: classified.reason,
        code: classified.code,
      });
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

/**
 * Baixa os dados da nuvem e mescla com os locais (só no escopo da conta).
 * Regra de conflito: o registro LOCAL vence quando o id já existe no
 * aparelho — a nuvem só entra quando o id não existe localmente.
 */
export async function downloadFromCloud(ownerId: string): Promise<{
  downloaded: number;
  conflictsKeptLocal: number;
  error?: string;
}> {
  const supabase = getSupabase();
  if (!supabase) return { downloaded: 0, conflictsKeptLocal: 0, error: 'Supabase não configurado.' };
  if (getActiveScope() !== scopeForUser(ownerId)) {
    return {
      downloaded: 0,
      conflictsKeptLocal: 0,
      error: 'A conta ativa mudou. Entre de novo e tente outra vez.',
    };
  }
  let downloaded = 0;
  let conflictsKeptLocal = 0;

  const fromCloud = {
    clients: (r: CloudRow): Record<string, unknown> => ({
      id: r.id, name: r.name, document: r.document, phone: r.phone,
      address: r.address, city: r.city, locality: r.locality,
      neighborhood: r.locality, notes: r.notes,
    }),
    products: (r: CloudRow): Record<string, unknown> => ({
      id: r.id, name: r.name, description: r.description,
      price: (Number(r.price_cents || 0) / 100),
      createdAt: r.created_at,
    }),
    sales: (r: CloudRow): Record<string, unknown> => ({
      id: r.id, clientId: r.client_id, clientName: r.client_name,
      productId: r.product_id ?? undefined, description: r.description,
      quantity: r.quantity, unitPrice: Number(r.unit_price_cents || 0) / 100,
      total: Number(r.total_cents || 0) / 100,
      received: Number(r.received_cents || 0) / 100,
      balance: Number(r.balance_cents || 0) / 100,
      paymentMethod: r.payment_method, status: r.status, createdAt: r.created_at,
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
      createdAt: r.created_at,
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
      source: r.source, createdAt: r.created_at,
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
      status: r.status, notes: r.notes, createdAt: r.created_at, updatedAt: r.updated_at,
    }),
  } as const;

  const tables: { table: string; key: string; map: (r: CloudRow) => Record<string, unknown> }[] = [
    { table: 'clients', key: 'nexora-clients', map: fromCloud.clients },
    { table: 'products', key: 'nexora-products', map: fromCloud.products },
    { table: 'sales', key: 'nexora-sales', map: fromCloud.sales },
    { table: 'receipts', key: 'nexora-receipts', map: fromCloud.receipts },
    { table: 'credits', key: 'nexora-credits', map: fromCloud.credits },
    { table: 'routes', key: 'nexora-routes', map: fromCloud.routes },
    { table: 'orders', key: 'nexora-orders', map: fromCloud.orders },
  ];

  for (const step of tables) {
    if (getActiveScope() !== scopeForUser(ownerId)) {
      return {
        downloaded,
        conflictsKeptLocal,
        error: 'A conta ativa mudou durante o download. Nada mais foi baixado.',
      };
    }
    const { data, error } = await supabase
      .from(step.table)
      .select('*')
      .eq('owner_id', ownerId);
    if (error) {
      return {
        downloaded,
        conflictsKeptLocal,
        error: classifySyncError({
          message: error.message,
          code: (error as { code?: string }).code,
        }).reason,
      };
    }
    if (getActiveScope() !== scopeForUser(ownerId)) {
      return {
        downloaded,
        conflictsKeptLocal,
        error: 'A conta ativa mudou durante o download. Nada mais foi baixado.',
      };
    }
    const local = loadLocalRecords(step.key);
    const localIds = new Set(local.map((r) => String(r.id)));
    const merged = [...local];
    for (const row of (data || []) as CloudRow[]) {
      if (localIds.has(String(row.id))) {
        conflictsKeptLocal += 1;
        continue;
      }
      merged.push(step.map(row));
      downloaded += 1;
    }
    writeStorage(step.key, merged);
  }
  return { downloaded, conflictsKeptLocal };
}

/**
 * Sincroniza agora: envia a fila da conta dona (na ordem de dependência,
 * só remove o que foi confirmado) e baixa as novidades. Bloqueadas ficam
 * visíveis e nunca contam como "Sincronizado". Se o escopo trocar no
 * meio, aborta sem gravar no escopo novo.
 */
export async function syncNow(ownerId: string): Promise<SyncResult> {
  const scope = getActiveScope();
  if (!isSupabaseConfigured()) {
    setState('not-configured', 'Supabase não configurado.');
    return { ok: false, uploaded: 0, failed: 0, blocked: 0, downloaded: 0, conflictsKeptLocal: 0, error: 'Supabase não configurado.' };
  }
  if (scope !== scopeForUser(ownerId)) {
    // Sync só com usuário confirmado dono do escopo ativo.
    setState('not-logged-in', 'Entre na sua conta para sincronizar.');
    return { ok: false, uploaded: 0, failed: 0, blocked: 0, downloaded: 0, conflictsKeptLocal: 0, error: 'Entre na sua conta para sincronizar.' };
  }
  if (!isOnline()) {
    setState('offline', 'Sem internet. Os dados continuam salvos neste aparelho.');
    return { ok: false, uploaded: 0, failed: 0, blocked: 0, downloaded: 0, conflictsKeptLocal: 0, error: 'Sem internet.' };
  }
  setState('syncing');
  const capturedScope = scope;
  const scopeStillMine = () => getActiveScope() === capturedScope;

  let queue = loadSyncQueue();
  let plan = planQueueSync(queue, ownerId, localSnapshot());

  // Cliente/produto local sem operação: enfileira antes (FK) e replaneja.
  if (plan.enqueueFirst.length > 0) {
    for (const parent of plan.enqueueFirst) {
      enqueueSyncOperation(parent.entity, 'editar', parent.entityId, parent.label);
    }
    queue = loadSyncQueue();
    plan = planQueueSync(queue, ownerId, localSnapshot());
  }

  // Marca bloqueadas na fila (visíveis, com motivo) sem apagar nada.
  const blockedReasons = new Map(plan.blocked.map((b) => [b.op.id, b.reason]));
  queue = queue.map((op) =>
    blockedReasons.has(op.id)
      ? { ...op, status: 'bloqueada' as const, blockedReason: blockedReasons.get(op.id) }
      : op
  );
  if (scopeStillMine()) saveSyncQueue(queue);
  const blockedCount = plan.blocked.length;

  let uploaded = 0;
  let failed = 0;
  let firstError = '';

  for (const op of plan.send) {
    if (!scopeStillMine()) {
      setState('error', 'A conta ativa mudou durante a sincronização.');
      return {
        ok: false, uploaded, failed, blocked: blockedCount,
        downloaded: 0, conflictsKeptLocal: 0, aborted: true,
        error: 'A conta ativa mudou durante a sincronização. O restante continua na fila da conta anterior.',
      };
    }
    const result = await uploadOperation(op, ownerId);
    if (!scopeStillMine()) {
      // Não grava a fila antiga no escopo novo.
      setState('error', 'A conta ativa mudou durante a sincronização.');
      return {
        ok: false, uploaded, failed, blocked: blockedCount,
        downloaded: 0, conflictsKeptLocal: 0, aborted: true,
        error: 'A conta ativa mudou durante a sincronização. O restante continua na fila da conta anterior.',
      };
    }
    const now = new Date().toISOString();
    if (result.ok) {
      uploaded += 1;
      queue = queue.filter((q) => q.id !== op.id);
    } else if (result.error?.code === 'local_missing') {
      failed += 1;
      const reason =
        'O registro desta operação não existe mais neste aparelho. Nada foi enviado; você pode remover a operação da fila.';
      if (!firstError) firstError = reason;
      queue = queue.map((q) =>
        q.id === op.id
          ? { ...q, status: 'bloqueada' as const, blockedReason: reason, lastErrorCode: 'local_missing', lastAttemptAt: now, attempts: (q.attempts || 0) + 1 }
          : q
      );
    } else {
      const classified = classifySyncError(result.error || {});
      failed += 1;
      if (!firstError) firstError = classified.reason;
      queue = queue.map((q) =>
        q.id === op.id
          ? classified.kind === 'blocked'
            ? { ...q, status: 'bloqueada' as const, blockedReason: classified.reason, lastError: classified.reason, lastErrorCode: classified.code, lastAttemptAt: now, attempts: (q.attempts || 0) + 1 }
            : { ...q, status: 'erro' as const, lastError: classified.reason, lastErrorCode: classified.code, lastAttemptAt: now, attempts: (q.attempts || 0) + 1 }
          : q
      );
    }
    saveSyncQueue(queue);
  }

  const finalBlocked = queue.filter((op) => op.status === 'bloqueada').length;

  // Baixa as novidades da nuvem (só soma o que não existe localmente).
  const download = await downloadFromCloud(ownerId);
  if (download.error) {
    failed += 1;
    if (!firstError) firstError = download.error;
  }

  if (failed === 0 && finalBlocked === 0 && scopeStillMine()) {
    writeRaw(capturedScope, LAST_SYNC_KEY, new Date().toISOString());
    setState('ok');
    return {
      ok: true, uploaded, failed: 0, blocked: 0,
      downloaded: download.downloaded,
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
