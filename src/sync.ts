// Sincronização real do NEXORA VENDAS (v6) — LocalStorage ↔ Supabase.
// Regras de segurança e de dados (não mudam sem aprovação):
// - Tudo grava LOCAL primeiro; a sincronização nunca bloqueia o uso.
// - Só remove uma operação da fila DEPOIS de confirmar o sucesso no Supabase.
// - Idempotência por UUID: upsert por id — enviar duas vezes não duplica.
// - Conflito: última escrita vence por updated_at. Registros locais não
//   têm updated_at (só createdAt, exceto rotas/encomendas); no download,
//   o registro local vence quando já existe no aparelho — a versão da
//   nuvem só entra quando o id não existe localmente. A migração completa
//   (uploadAll) é o caminho que unifica os dados na primeira ligação.
// - Falha de conexão: a operação fica na fila com status "erro" e número
//   de tentativas, e é tentada de novo na próxima sincronização.
// - Sem Supabase configurado ou sem login: nada é enviado; o app segue local.
//
// ATENÇÃO: a sincronização real contra um projeto Supabase de
// desenvolvimento ainda NÃO foi testada ao vivo nesta entrega, porque
// nenhum projeto foi criado. Não considere a sincronização pronta sem
// os testes reais do checklist (NEXORA_Configurar_Supabase.md).

import { getSupabase, isSupabaseConfigured } from './supabase';
import {
  loadSyncQueue,
  saveSyncQueue,
  readStorage,
  writeStorage,
  SYNC_ENTITY_LABELS,
  type SyncEntity,
  type SyncOperation,
  type SyncOperationKind,
} from './nexoraData';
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
  downloaded: number;
  conflictsKeptLocal: number;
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

export function getLastSyncAt(): string {
  try {
    return localStorage.getItem(LAST_SYNC_KEY) || '';
  } catch {
    return '';
  }
}

export function wasMigrated(): boolean {
  try {
    return localStorage.getItem(MIGRATED_KEY) === '1';
  } catch {
    return false;
  }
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

async function upsertRow(table: string, row: CloudRow): Promise<{ ok: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { ok: false, error: 'Supabase não configurado.' };
  const { error } = await supabase.from(table).upsert(row, { onConflict: 'id' });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

async function deleteRow(table: string, id: string): Promise<{ ok: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) return { ok: false, error: 'Supabase não configurado.' };
  const { error } = await supabase.from(table).delete().eq('id', id);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/** Envia uma operação da fila. Só quem remove da fila é quem confirma o sucesso. */
async function uploadOperation(
  op: SyncOperation,
  ownerId: string
): Promise<{ ok: boolean; error?: string }> {
  const table = TABLE_BY_ENTITY[op.entity];
  if (op.operation === 'excluir') {
    return deleteRow(table, op.entityId);
  }
  const record = findLocalRecord(op.entity, op.entityId);
  if (!record) {
    // O registro não existe mais no aparelho (foi apagado sem passar pela
    // fila ou a fila é de um backup antigo): nada para enviar, não trava a fila.
    return { ok: true };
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

/**
 * Envia TODOS os registros locais para a nuvem (migração / sincronização
 * completa). Ordem importa: clientes e produtos antes de vendas,
 * recebimentos e créditos (chaves estrangeiras). Retorna contagens.
 */
export async function uploadAllLocal(ownerId: string): Promise<{
  uploaded: number;
  failed: number;
  error?: string;
}> {
  const supabase = getSupabase();
  if (!supabase) return { uploaded: 0, failed: 0, error: 'Supabase não configurado.' };
  let uploaded = 0;
  let failed = 0;
  let firstError = '';

  const steps: { entity: SyncEntity; table: string }[] = [
    { entity: 'cliente', table: 'clients' },
    { entity: 'produto', table: 'products' },
    { entity: 'venda', table: 'sales' },
    { entity: 'recebimento', table: 'receipts' },
    { entity: 'rota', table: 'routes' },
    { entity: 'encomenda', table: 'orders' },
  ];
  for (const step of steps) {
    const records = loadLocalRecords(LOCAL_KEY_BY_ENTITY[step.entity]);
    for (const record of records) {
      const row = TO_CLOUD[step.entity](record, ownerId);
      const result = await upsertRow(step.table, row);
      if (result.ok) uploaded += 1;
      else {
        failed += 1;
        if (!firstError) firstError = result.error || 'Erro ao enviar.';
      }
    }
  }
  // Créditos (sem entidade na fila, mas com tabela própria).
  for (const credit of loadLocalRecords('nexora-credits')) {
    const result = await upsertRow('credits', toCloudCredit(credit, ownerId));
    if (result.ok) uploaded += 1;
    else {
      failed += 1;
      if (!firstError) firstError = result.error || 'Erro ao enviar.';
    }
  }
  // Perfil + suporte (configuração do vendedor) na tabela profiles.
  // SEGURANÇA (v8.6, auditoria C1): NUNCA enviar `plan` nem qualquer
  // coluna de cobrança daqui. O plano é do servidor (webhook/worker via
  // service_role); o cache local não pode subir nem rebaixar plano pago.
  // O banco também recusa: authenticated só grava nome/suporte em profiles
  // (docs/migracao-seguranca-plano.sql).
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
  return { uploaded, failed, error: firstError || undefined };
}

/**
 * Baixa os dados da nuvem e mescla com os locais.
 * Regra de conflito (documentada): o registro LOCAL vence quando o id já
 * existe no aparelho — a versão da nuvem só entra quando o id não existe
 * localmente. Assim, o download nunca apaga nem sobrescreve o trabalho
 * feito offline. A unificação completa é feita pelo uploadAllLocal.
 */
export async function downloadFromCloud(ownerId: string): Promise<{
  downloaded: number;
  conflictsKeptLocal: number;
  error?: string;
}> {
  const supabase = getSupabase();
  if (!supabase) return { downloaded: 0, conflictsKeptLocal: 0, error: 'Supabase não configurado.' };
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
    const { data, error } = await supabase
      .from(step.table)
      .select('*')
      .eq('owner_id', ownerId);
    if (error) return { downloaded, conflictsKeptLocal, error: error.message };
    const local = loadLocalRecords(step.key);
    const localIds = new Set(local.map((r) => String(r.id)));
    const merged = [...local];
    for (const row of (data || []) as CloudRow[]) {
      if (localIds.has(String(row.id))) {
        conflictsKeptLocal += 1;
        continue; // Local vence: não sobrescreve o trabalho offline.
      }
      merged.push(step.map(row));
      downloaded += 1;
    }
    writeStorage(step.key, merged);
  }
  return { downloaded, conflictsKeptLocal };
}

/**
 * Sincroniza agora: envia a fila (só remove o que foi confirmado) e baixa
 * as novidades da nuvem. Nunca bloqueia o uso do app.
 */
export async function syncNow(ownerId: string): Promise<SyncResult> {
  if (!isSupabaseConfigured()) {
    setState('not-configured', 'Supabase não configurado.');
    return { ok: false, uploaded: 0, failed: 0, downloaded: 0, conflictsKeptLocal: 0, error: 'Supabase não configurado.' };
  }
  if (!isOnline()) {
    setState('offline', 'Sem internet. Os dados continuam salvos neste aparelho.');
    return { ok: false, uploaded: 0, failed: 0, downloaded: 0, conflictsKeptLocal: 0, error: 'Sem internet.' };
  }
  setState('syncing');
  let queue = loadSyncQueue();
  let uploaded = 0;
  let failed = 0;
  let firstError = '';

  // Envia a fila na ordem, uma operação por vez.
  for (const op of [...queue]) {
    const result = await uploadOperation(op, ownerId);
    if (result.ok) {
      uploaded += 1;
      queue = queue.filter((q) => q.id !== op.id);
      saveSyncQueue(queue);
    } else {
      failed += 1;
      if (!firstError) firstError = result.error || 'Erro ao sincronizar.';
      queue = queue.map((q) =>
        q.id === op.id
          ? { ...q, status: 'erro' as const, attempts: (q.attempts || 0) + 1, lastError: result.error || 'Erro ao sincronizar.' }
          : q
      );
      saveSyncQueue(queue);
    }
  }

  // Baixa as novidades da nuvem (só soma o que não existe localmente).
  const download = await downloadFromCloud(ownerId);
  if (download.error) {
    failed += 1;
    if (!firstError) firstError = download.error;
  }

  try {
    localStorage.setItem(LAST_SYNC_KEY, new Date().toISOString());
  } catch {
    // Sem acesso ao armazenamento: só não registra a hora.
  }

  if (failed > 0) {
    setState('error', firstError || 'Algumas operações não foram enviadas e ficam na fila para a próxima tentativa.');
    return { ok: false, uploaded, failed, downloaded: download.downloaded, conflictsKeptLocal: download.conflictsKeptLocal, error: firstError };
  }
  setState('ok');
  return { ok: true, uploaded, failed: 0, downloaded: download.downloaded, conflictsKeptLocal: download.conflictsKeptLocal };
}

/** Marca a migração como feita (depois do uploadAll com sucesso). */
export function markMigrated() {
  try {
    localStorage.setItem(MIGRATED_KEY, '1');
  } catch {
    // Sem acesso ao armazenamento: nada a marcar.
  }
}

export { SYNC_ENTITY_LABELS };
export type { SyncOperationKind };
