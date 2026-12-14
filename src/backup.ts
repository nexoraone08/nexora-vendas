// Exportação e restauração de dados do NEXORA VENDAS (v2; v8.7 backup v7).
// O backup é um JSON com os dados do ESCOPO ativo (conta/local/legado),
// com ownerId e scopeKind para a restauração avisar quando o backup é de
// outra conta ou não tem dono. O plano nunca é restaurado do backup: a
// fonte da verdade do plano é o banco (profiles).

import {
  loadSyncDiscarded,
  loadSyncQueue,
  mergeSyncQueues,
  readStorage,
  type SyncDiscarded,
  type SyncOperation,
} from './nexoraData';
import {
  getActiveScope,
  ownerIdForScope,
  readRaw,
  readScoped,
  removeRaw,
  scopeKind,
  writeRaw,
  type ScopeId,
  type ScopeKind,
} from './accountScope';

export type BackupData = {
  app: string;
  version: number;
  exportedAt: string;
  /** Dono do escopo exportado (v7); null = local/legado/sem dono. */
  ownerId: string | null;
  /** Tipo do escopo exportado (v7). */
  scopeKind: ScopeKind;
  data: {
    clients: unknown[];
    sales: unknown[];
    receipts: unknown[];
    credits: unknown[];
    routes: unknown[];
    products: unknown[];
    orders: unknown[];
    syncQueue: unknown[];
    /** Tombstones de operações removidas da fila (v7). */
    syncDiscarded: unknown[];
    support: unknown;
    profile: unknown;
    /** Plano atual (v6). Ausente em backups antigos: o plano não muda. */
    plan?: string;
  };
};

export type BackupSummary = {
  clients: number;
  sales: number;
  receipts: number;
  credits: number;
  creditTotal: number;
  routes: number;
  products: number;
  orders: number;
  syncPending: number;
  syncDiscarded: number;
  plan?: string;
};

export function buildBackup(scope: ScopeId = getActiveScope() ?? 'local'): BackupData {
  const read = <T,>(key: string, fallback: T): T => readScoped<T>(scope, key, fallback);
  return {
    app: 'NEXORA VENDAS',
    version: 7,
    exportedAt: new Date().toISOString(),
    ownerId: ownerIdForScope(scope),
    scopeKind: scopeKind(scope),
    data: {
      clients: read<unknown[]>('nexora-clients', []),
      sales: read<unknown[]>('nexora-sales', []),
      receipts: read<unknown[]>('nexora-receipts', []),
      credits: read<unknown[]>('nexora-credits', []),
      routes: read<unknown[]>('nexora-routes', []),
      products: read<unknown[]>('nexora-products', []),
      orders: read<unknown[]>('nexora-orders', []),
      syncQueue: read<unknown[]>('nexora-sync-queue', []),
      syncDiscarded: read<unknown[]>('nexora-sync-discarded', []),
      support: read<unknown>('nexora-support', null),
      profile: read<unknown>('nexora-profile', null),
      // Informativo apenas: plano NUNCA é restaurado do backup.
      plan: read<string>('nexora-plan', 'gratuito'),
    },
  };
}

/** Exporta o arquivo congelado do legado sem trocar o escopo ativo. */
export function buildLegacyBackup(): BackupData {
  return buildBackup('legacy');
}

/**
 * Aviso de restauração quando o backup não é da conta ativa.
 * null = mesmo dono (ou backup local restaurando no local).
 */
export function backupOwnerWarning(
  backup: BackupData,
  activeScope: ScopeId
): string | null {
  const activeOwner = ownerIdForScope(activeScope);
  if (backup.ownerId && activeOwner && backup.ownerId !== activeOwner) {
    return 'Este backup é de OUTRA conta. Restaurar aqui coloca os dados dela nesta conta, e as operações pendentes serão recarimbadas para esta conta somente com a sua confirmação.';
  }
  if (!backup.ownerId && activeOwner) {
    return 'Este backup não tem dono identificado (uso local ou antigo). Restaurar aqui coloca os dados nesta conta, e as operações pendentes serão recarimbadas para esta conta somente com a sua confirmação.';
  }
  if (backup.ownerId && !activeOwner) {
    return 'Este backup é de uma conta, mas você está sem login (dados locais). Restaurar aqui deixa os dados visíveis sem conta; as operações pendentes ficam sem dono até serem adotadas por uma conta.';
  }
  return null;
}

/**
 * Recarimba a fila do backup para o dono ativo. Só deve ser chamado
 * DEPOIS da confirmação explícita do usuário na restauração.
 */
export function restampBackupQueue(
  queue: SyncOperation[],
  ownerId: string | null
): SyncOperation[] {
  return queue.map((op) => ({ ...op, ownerId }));
}

export function backupSummary(backup: BackupData): BackupSummary {
  const credits = (backup.data.credits || []) as { amount?: number }[];
  return {
    clients: (backup.data.clients || []).length,
    sales: (backup.data.sales || []).length,
    receipts: (backup.data.receipts || []).length,
    credits: credits.length,
    creditTotal: credits.reduce((s, c) => s + Number(c.amount || 0), 0),
    routes: (backup.data.routes || []).length,
    products: (backup.data.products || []).length,
    orders: (backup.data.orders || []).length,
    syncPending: (backup.data.syncQueue || []).length,
    syncDiscarded: (backup.data.syncDiscarded || []).length,
    plan: typeof backup.data.plan === 'string' ? backup.data.plan : undefined,
  };
}

export function currentSummary(): BackupSummary {
  return backupSummary(buildBackup());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isArrayOfRecords(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every((item) => isRecord(item));
}

/** Versão atual do formato de backup. Versão futura é recusada. */
export const CURRENT_BACKUP_VERSION = 7;

const SALE_STATUSES = ['Paga', 'Parcial', 'Pendente', 'Cancelada'];
const ORDER_STATUSES = ['Pendente', 'Em preparo', 'Pronto para entrega', 'Entregue', 'Cancelado'];
const SYNC_ENTITIES = ['cliente', 'venda', 'recebimento', 'credito', 'produto', 'rota', 'encomenda'];
const SYNC_OPERATIONS = ['criar', 'editar', 'excluir'];

function validDateString(value: unknown): boolean {
  return typeof value === 'string' && value !== '' && !Number.isNaN(new Date(value).getTime());
}

/**
 * Valida um arquivo de backup ANTES de restaurar (v8.8, validação
 * forte). Não grava nada. Recusa: versão futura/desconhecida, listas
 * corrompidas, registro sem id ou com id duplicado, valores negativos
 * ou não-numéricos em campos de dinheiro/quantidade, recebido maior
 * que o total da venda, status desconhecido, datas inválidas e fila
 * de sincronização malformada. Backup antigo (listas ausentes) continua
 * aceito: lista ausente vira lista vazia, como antes.
 */
export function validateBackup(
  parsed: unknown
): { ok: true; backup: BackupData } | { ok: false; error: string } {
  const fail = (detail: string) => ({
    ok: false as const,
    error: `O arquivo não é um backup válido: ${detail} Nada foi restaurado.`,
  });
  if (!isRecord(parsed)) {
    return fail('o conteúdo não é um objeto.');
  }
  if (parsed.app !== undefined && parsed.app !== 'NEXORA VENDAS') {
    return { ok: false, error: 'Este arquivo não é um backup do NEXORA VENDAS.' };
  }
  if (parsed.version !== undefined) {
    if (
      typeof parsed.version !== 'number' ||
      !Number.isInteger(parsed.version) ||
      parsed.version < 1
    ) {
      return fail('a versão do backup está corrompida.');
    }
    if (parsed.version > CURRENT_BACKUP_VERSION) {
      return {
        ok: false,
        error:
          `Este backup é de uma versão mais nova do aplicativo (versão ${parsed.version}) ` +
          'e não pode ser restaurado aqui sem risco de perder dados. ' +
          'Atualize o NEXORA VENDAS e tente de novo. Nada foi restaurado.',
      };
    }
  }
  if (parsed.exportedAt !== undefined && parsed.exportedAt !== '' && !validDateString(parsed.exportedAt)) {
    return fail('a data de exportação está corrompida.');
  }
  if (!isRecord(parsed.data)) {
    return fail('faltam os dados (campo "data").');
  }
  const data = parsed.data;
  const lists: [string, string, unknown][] = [
    ['clients', 'clientes', data.clients],
    ['sales', 'vendas', data.sales],
    ['receipts', 'recebimentos', data.receipts],
    ['credits', 'créditos', data.credits],
    ['routes', 'rotas', data.routes],
    ['products', 'produtos', data.products],
    ['orders', 'encomendas', data.orders],
    ['syncQueue', 'operações pendentes', data.syncQueue],
    ['syncDiscarded', 'operações descartadas', data.syncDiscarded],
  ];
  const byKey = new Map<string, Record<string, unknown>[]>();
  for (const [key, label, value] of lists) {
    // Listas ausentes são aceitas (backup antigo) e viram lista vazia.
    if (value === undefined) {
      byKey.set(key, []);
      continue;
    }
    if (!isArrayOfRecords(value)) {
      return fail(`a lista de ${label} está corrompida.`);
    }
    byKey.set(key, value);
  }

  // Ids presentes e únicos em cada lista de registros.
  for (const [key, label] of lists) {
    const seen = new Set<string>();
    for (const record of byKey.get(key) || []) {
      if (typeof record.id !== 'string' || record.id.trim() === '') {
        return fail(`há um registro de ${label} sem identificação (id).`);
      }
      if (seen.has(record.id)) {
        return fail(`há registros de ${label} com o mesmo id (${record.id}).`);
      }
      seen.add(record.id);
    }
  }

  const nonNegative = (
    label: string,
    record: Record<string, unknown>,
    fields: string[]
  ): string | null => {
    for (const field of fields) {
      const value = record[field];
      if (value === undefined || value === null) continue;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        return `há um valor inválido ou negativo em ${label} (campo ${field}).`;
      }
    }
    return null;
  };
  const dateFields = (
    label: string,
    record: Record<string, unknown>,
    fields: string[]
  ): string | null => {
    for (const field of fields) {
      const value = record[field];
      if (value === undefined || value === null || value === '') continue;
      if (!validDateString(value)) return `há uma data inválida em ${label} (campo ${field}).`;
    }
    return null;
  };

  for (const sale of byKey.get('sales') || []) {
    const bad =
      nonNegative('vendas', sale, ['unitPrice', 'total', 'received', 'balance']) ||
      dateFields('vendas', sale, ['createdAt', 'updatedAt', 'cancelledAt']);
    if (bad) return fail(bad);
    if (sale.quantity !== undefined &&
        (typeof sale.quantity !== 'number' || !Number.isFinite(sale.quantity) || sale.quantity <= 0)) {
      return fail('há uma venda com quantidade inválida.');
    }
    if (typeof sale.received === 'number' && typeof sale.total === 'number' &&
        sale.received > sale.total + 0.005) {
      return fail('há uma venda com recebido maior que o total.');
    }
    if (typeof sale.balance === 'number' && typeof sale.total === 'number' &&
        sale.balance > sale.total + 0.005) {
      return fail('há uma venda com saldo maior que o total.');
    }
    if (sale.status !== undefined && !SALE_STATUSES.includes(String(sale.status))) {
      return fail('há uma venda com situação desconhecida.');
    }
  }
  for (const receipt of byKey.get('receipts') || []) {
    const bad =
      nonNegative('recebimentos', receipt, ['amount', 'originalAmount', 'creditGenerated']) ||
      dateFields('recebimentos', receipt, ['createdAt', 'updatedAt']);
    if (bad) return fail(bad);
    if (receipt.allocations !== undefined) {
      if (!Array.isArray(receipt.allocations) ||
          receipt.allocations.some((a) => !isRecord(a))) {
        return fail('há um recebimento com abatimentos corrompidos.');
      }
      for (const allocation of receipt.allocations as Record<string, unknown>[]) {
        const badAlloc = nonNegative('abatimentos de recebimento', allocation, ['amount']);
        if (badAlloc) return fail(badAlloc);
      }
    }
  }
  for (const credit of byKey.get('credits') || []) {
    const bad =
      nonNegative('créditos', credit, ['amount', 'originalAmount']) ||
      dateFields('créditos', credit, ['createdAt', 'updatedAt']);
    if (bad) return fail(bad);
    if (typeof credit.amount === 'number' && typeof credit.originalAmount === 'number' &&
        credit.amount > credit.originalAmount + 0.005) {
      return fail('há um crédito com saldo maior que o valor original.');
    }
  }
  for (const product of byKey.get('products') || []) {
    const bad =
      nonNegative('produtos', product, ['price']) ||
      dateFields('produtos', product, ['createdAt', 'updatedAt']);
    if (bad) return fail(bad);
  }
  for (const order of byKey.get('orders') || []) {
    const bad =
      nonNegative('encomendas', order, ['unitPrice', 'total']) ||
      dateFields('encomendas', order, ['createdAt', 'updatedAt']);
    if (bad) return fail(bad);
    if (order.quantity !== undefined &&
        (typeof order.quantity !== 'number' || !Number.isFinite(order.quantity) || order.quantity <= 0)) {
      return fail('há uma encomenda com quantidade inválida.');
    }
    if (order.status !== undefined && !ORDER_STATUSES.includes(String(order.status))) {
      return fail('há uma encomenda com status desconhecido.');
    }
  }
  for (const client of byKey.get('clients') || []) {
    if (client.name !== undefined && typeof client.name !== 'string') {
      return fail('há um cliente com nome corrompido.');
    }
  }
  for (const route of byKey.get('routes') || []) {
    if (route.visits !== undefined &&
        (!Array.isArray(route.visits) || route.visits.some((v) => !isRecord(v)))) {
      return fail('há uma rota com visitas corrompidas.');
    }
  }
  for (const op of [...(byKey.get('syncQueue') || []), ...(byKey.get('syncDiscarded') || [])]) {
    if (op.entity !== undefined && !SYNC_ENTITIES.includes(String(op.entity))) {
      return fail('a fila de sincronização do backup está corrompida.');
    }
    if (op.operation !== undefined && !SYNC_OPERATIONS.includes(String(op.operation))) {
      return fail('a fila de sincronização do backup está corrompida.');
    }
    if (op.ownerId !== undefined && op.ownerId !== null && typeof op.ownerId !== 'string') {
      return fail('a fila de sincronização do backup está corrompida.');
    }
  }
  for (const [label, value] of [['suporte', data.support], ['perfil', data.profile]] as const) {
    if (value !== undefined && value !== null && !isRecord(value)) {
      return fail(`a configuração de ${label} está corrompida.`);
    }
  }
  if (data.plan !== undefined &&
      !['gratuito', 'profissional', 'premium'].includes(String(data.plan))) {
    return fail('o plano registrado no backup está corrompido.');
  }

  const backup: BackupData = {
    app: 'NEXORA VENDAS',
    version: typeof parsed.version === 'number' ? parsed.version : 1,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
    ownerId: typeof parsed.ownerId === 'string' ? parsed.ownerId : null,
    scopeKind:
      parsed.scopeKind === 'account' ||
      parsed.scopeKind === 'legacy' ||
      parsed.scopeKind === 'local'
        ? parsed.scopeKind
        : 'local',
    data: {
      clients: byKey.get('clients') || [],
      sales: byKey.get('sales') || [],
      receipts: byKey.get('receipts') || [],
      credits: byKey.get('credits') || [],
      routes: byKey.get('routes') || [],
      products: byKey.get('products') || [],
      orders: byKey.get('orders') || [],
      syncQueue: byKey.get('syncQueue') || [],
      syncDiscarded: byKey.get('syncDiscarded') || [],
      support: data.support ?? null,
      profile: data.profile ?? null,
      // Plano ausente em backups v1–v5: fica undefined e a restauração
      // mantém o plano atual (não sobrescreve sem confirmação).
      plan: typeof data.plan === 'string' ? data.plan : undefined,
    },
  };
  return { ok: true, backup };
}

/**
 * Restauração atômica (v8.8): valida tudo antes (validateBackup, fora
 * daqui), fotografa as chaves atuais do escopo, grava todas, confere
 * relendo e, se qualquer gravação falhar (quota, dado corrompido),
 * volta tudo ao estado anterior (rollback) — nunca fica metade
 * restaurada. A fila atual é somada à do backup (sem duplicar) e o
 * recarimbo de dono só acontece com o dono informado pelo chamador,
 * depois da confirmação explícita do usuário. O plano nunca é tocado.
 */
export function restoreBackupAtomically(
  backup: BackupData,
  options: { restampOwnerId: string | null }
): { ok: boolean; error?: string; rolledBack?: boolean; queueLength: number } {
  const scope = getActiveScope() ?? 'local';
  const currentQueue = loadSyncQueue();
  const backupQueue = restampBackupQueue(
    backup.data.syncQueue as SyncOperation[],
    options.restampOwnerId
  );
  const mergedQueue = mergeSyncQueues(currentQueue, backupQueue);
  const currentDiscarded = loadSyncDiscarded();
  const discardedIds = new Set(currentDiscarded.map((d) => d.id));
  const mergedDiscarded = [
    ...currentDiscarded,
    ...(backup.data.syncDiscarded as SyncDiscarded[]).filter(
      (d) => d && typeof d.id === 'string' && !discardedIds.has(d.id)
    ),
  ];

  const writes: [string, unknown][] = [
    ['nexora-clients', backup.data.clients],
    ['nexora-sales', backup.data.sales],
    ['nexora-receipts', backup.data.receipts],
    ['nexora-credits', backup.data.credits],
    ['nexora-routes', backup.data.routes],
    ['nexora-products', backup.data.products],
    ['nexora-orders', backup.data.orders],
    ['nexora-sync-queue', mergedQueue],
    ['nexora-sync-discarded', mergedDiscarded],
  ];
  if (backup.data.support !== null && backup.data.support !== undefined) {
    writes.push(['nexora-support', backup.data.support]);
  }
  if (backup.data.profile !== null && backup.data.profile !== undefined) {
    writes.push(['nexora-profile', backup.data.profile]);
  }

  const snapshot = new Map<string, string | null>();
  for (const [key] of writes) snapshot.set(key, readRaw(scope, key));

  const rollback = (): boolean => {
    let ok = true;
    for (const [key, raw] of snapshot.entries()) {
      try {
        if (raw === null) removeRaw(scope, key);
        else writeRaw(scope, key, raw);
      } catch {
        ok = false;
      }
    }
    return ok;
  };

  try {
    for (const [key, value] of writes) {
      // Restauração é ação explícita e confirmada: pode substituir até
      // chave corrompida, mas só depois de preservar a cópia em
      // quarentena (readStorage registra/preserva) e com snapshot para
      // rollback. Por isso grava direto, sem a recusa de montagem.
      readStorage(key, Array.isArray(value) ? [] : {});
      writeRaw(scope, key, JSON.stringify(value));
    }
    // Verificação: o que ficou gravado é exatamente o backup validado.
    for (const [key, value] of writes) {
      if (readRaw(scope, key) !== JSON.stringify(value)) {
        throw new Error(`verificação falhou em ${key}`);
      }
    }
  } catch {
    const rolledBack = rollback();
    return {
      ok: false,
      rolledBack,
      queueLength: currentQueue.length,
      error: rolledBack
        ? 'Não consegui concluir a restauração (sem espaço neste aparelho ou dado atual corrompido). ' +
          'Nada foi alterado: seus dados continuam como estavam.'
        : 'Não consegui concluir a restauração e a volta ao estado anterior também falhou. ' +
          'Use a cópia de segurança baixada antes da restauração para recuperar seus dados.',
    };
  }
  return { ok: true, queueLength: mergedQueue.length };
}

export function downloadTextFile(
  filename: string,
  content: string,
  mime: string
) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function stamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `-${pad(date.getHours())}h${pad(date.getMinutes())}`
  );
}

export function downloadJsonBackup(backup: BackupData, prefix = 'nexora-backup') {
  downloadTextFile(
    `${prefix}-${stamp()}.json`,
    JSON.stringify(backup, null, 2),
    'application/json'
  );
}

// ---------------------------------------------------------------------------
// CSV (separador ; e vírgula decimal, padrão do Excel em pt-BR)
// ---------------------------------------------------------------------------

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  // Injeção de fórmula em planilha: célula começando com = + - @ vira
  // texto (aspas simples na frente), exceto número negativo de verdade.
  if (/^[=+\-@\t\r]/.test(text) && !/^-\d+([.,]\d+)?$/.test(text)) {
    text = "'" + text;
  }
  if (/[;"\n\r]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
  return text;
}

export function toCsv(headers: string[], rows: (unknown[] | string[])[]): string {
  const lines = [headers, ...rows].map((row) =>
    row.map((cell) => csvCell(cell)).join(';')
  );
  return '﻿' + lines.join('\r\n');
}

export const brMoney = (value: unknown) =>
  Number(value || 0)
    .toFixed(2)
    .replace('.', ',');

export const brDate = (value: unknown) => {
  if (!value) return '';
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('pt-BR');
};

export function clientsCsv(): string {
  const clients = readStorage<Record<string, unknown>[]>('nexora-clients', []);
  return toCsv(
    ['Nome', 'Documento', 'Telefone', 'Endereço', 'Cidade', 'Bairro / Localidade', 'Observações'],
    clients.map((c) => [
      c.name,
      c.document,
      c.phone,
      c.address,
      c.city,
      c.locality ?? c.neighborhood,
      c.notes,
    ])
  );
}

export function salesCsv(): string {
  const sales = readStorage<Record<string, unknown>[]>('nexora-sales', []);
  return toCsv(
    ['Data', 'Cliente', 'Descrição', 'Quantidade', 'Preço unitário (R$)', 'Total (R$)', 'Recebido (R$)', 'Saldo (R$)', 'Situação', 'Forma de pagamento'],
    sales.map((s) => [
      brDate(s.createdAt),
      s.clientName,
      s.description,
      s.quantity,
      brMoney(s.unitPrice),
      brMoney(s.total),
      brMoney(s.received),
      brMoney(s.balance),
      s.status,
      s.paymentMethod,
    ])
  );
}

export function receiptsCsv(): string {
  const receipts = readStorage<Record<string, unknown>[]>('nexora-receipts', []);
  return toCsv(
    ['Data', 'Cliente', 'Valor (R$)', 'Forma de pagamento', 'Modalidade', 'Abatimentos'],
    receipts.map((r) => {
      const allocations = Array.isArray(r.allocations)
        ? (r.allocations as Record<string, unknown>[])
            .map((a) => `${a.description}: ${brMoney(a.amount)}`)
            .join(' | ')
        : '';
      return [
        brDate(r.createdAt),
        r.clientName,
        brMoney(r.amount),
        r.method,
        r.mode,
        allocations,
      ];
    })
  );
}

export function productsCsv(): string {
  const products = readStorage<Record<string, unknown>[]>('nexora-products', []);
  return toCsv(
    ['Nome', 'Descrição', 'Preço de venda (R$)'],
    products.map((p) => [p.name, p.description, brMoney(p.price)])
  );
}

export function ordersCsv(): string {
  const orders = readStorage<Record<string, unknown>[]>('nexora-orders', []);
  return toCsv(
    ['Data do pedido', 'Cliente', 'Descrição', 'Quantidade', 'Preço unitário (R$)', 'Total (R$)', 'Entrega prevista', 'Status', 'Observações'],
    orders.map((o) => [
      brDate(o.orderDate || o.createdAt),
      o.clientName,
      o.description,
      o.quantity,
      brMoney(o.unitPrice),
      brMoney(o.total),
      o.deliveryDate ? brDate(String(o.deliveryDate) + 'T12:00:00') : '',
      o.status,
      o.notes,
    ])
  );
}
