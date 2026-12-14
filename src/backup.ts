// Exportação e restauração de dados do NEXORA VENDAS (v2; v8.7 backup v7).
// O backup é um JSON com os dados do ESCOPO ativo (conta/local/legado),
// com ownerId e scopeKind para a restauração avisar quando o backup é de
// outra conta ou não tem dono. O plano nunca é restaurado do backup: a
// fonte da verdade do plano é o banco (profiles).

import { readStorage, type SyncOperation } from './nexoraData';
import {
  getActiveScope,
  ownerIdForScope,
  readScoped,
  scopeKind,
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

/** Valida um arquivo de backup antes de restaurar. Não grava nada. */
export function validateBackup(
  parsed: unknown
): { ok: true; backup: BackupData } | { ok: false; error: string } {
  if (!isRecord(parsed)) {
    return { ok: false, error: 'O arquivo não é um backup válido: o conteúdo não é um objeto.' };
  }
  if (parsed.app !== undefined && parsed.app !== 'NEXORA VENDAS') {
    return { ok: false, error: 'Este arquivo não é um backup do NEXORA VENDAS.' };
  }
  if (!isRecord(parsed.data)) {
    return { ok: false, error: 'O arquivo não é um backup válido: faltam os dados (campo "data").' };
  }
  const data = parsed.data;
  const lists: [string, unknown][] = [
    ['clientes', data.clients],
    ['vendas', data.sales],
    ['recebimentos', data.receipts],
    ['créditos', data.credits],
    ['rotas', data.routes],
    ['produtos', data.products],
    ['encomendas', data.orders],
    ['operações pendentes', data.syncQueue],
    ['operações descartadas', data.syncDiscarded],
  ];
  for (const [label, value] of lists) {
    // Listas ausentes são aceitas (backup antigo) e viram lista vazia.
    if (value === undefined) continue;
    if (!isArrayOfRecords(value)) {
      return { ok: false, error: `O arquivo não é um backup válido: a lista de ${label} está corrompida.` };
    }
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
      clients: (data.clients as unknown[]) || [],
      sales: (data.sales as unknown[]) || [],
      receipts: (data.receipts as unknown[]) || [],
      credits: (data.credits as unknown[]) || [],
      routes: (data.routes as unknown[]) || [],
      products: (data.products as unknown[]) || [],
      orders: (data.orders as unknown[]) || [],
      syncQueue: (data.syncQueue as unknown[]) || [],
      syncDiscarded: (data.syncDiscarded as unknown[]) || [],
      support: data.support ?? null,
      profile: data.profile ?? null,
      // Plano ausente em backups v1–v5: fica undefined e a restauração
      // mantém o plano atual (não sobrescreve sem confirmação).
      plan: typeof data.plan === 'string' ? data.plan : undefined,
    },
  };
  return { ok: true, backup };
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
  const text = value === null || value === undefined ? '' : String(value);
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
