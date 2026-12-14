// Utilidades compartilhadas do NEXORA VENDAS (v2).
// Tudo aqui trabalha em centavos inteiros quando o assunto é dinheiro,
// para não gerar erro de centavos com números de vírgula.
// v8.7 (Etapa 2): toda leitura/escrita resolve o ESCOPO ATIVO
// (accountScope.ts): 'legacy' usa as chaves antigas intactas, 'local' e
// 'u:<userId>' usam nexora:v2:<escopo>:<chave>. Nenhuma tela acessa o
// LocalStorage direto — só estes helpers.

import {
  getActiveScope,
  ownerIdForScope,
  physicalKey,
  readRaw,
  removeRaw,
  writeRaw,
  type ScopeId,
} from './accountScope';

export type { ScopeId };
export { getActiveScope };

export const money = (value: number) =>
  Number(value || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });

export const cents = (value: number) => Math.round(Number(value || 0) * 100);

export const fromCents = (valueCents: number) => valueCents / 100;

export const roundMoney = (value: number) => cents(value) / 100;

function requireScope(): ScopeId {
  const scope = getActiveScope();
  if (!scope) {
    // Gate de boot (App): nenhuma tela de negócio lê/grava antes de o
    // escopo ser resolvido. Chegar aqui sem escopo é erro de programação,
    // não estado do usuário — melhor falhar alto do que gravar na conta
    // errada.
    throw new Error('Escopo de conta ainda não resolvido.');
  }
  return scope;
}

export function readStorage<T>(key: string, fallback: T): T {
  const scope = requireScope();
  try {
    const value = readRaw(scope, key);
    return value ? (JSON.parse(value) as T) : fallback;
  } catch (err) {
    if (err instanceof Error && err.message.includes('Escopo')) throw err;
    return fallback;
  }
}

export function writeStorage(key: string, value: unknown) {
  writeRaw(requireScope(), key, JSON.stringify(value));
}

export function removeStorage(key: string) {
  removeRaw(requireScope(), key);
}

/** Chave física da chave lógica no escopo ativo (diagnóstico/testes). */
export function activePhysicalKey(key: string): string {
  return physicalKey(requireScope(), key);
}

/** Dono do escopo ativo (null em local/legado). */
export function activeOwnerId(): string | null {
  return ownerIdForScope(requireScope());
}

// ---------------------------------------------------------------------------
// Crédito do cliente (documento mestre 5.6)
// ---------------------------------------------------------------------------

export type Credit = {
  id: string;
  clientId: string;
  clientName: string;
  /** Saldo restante do crédito, em reais. */
  amount: number;
  /** Valor original do crédito, em reais (não muda quando ele é usado). */
  originalAmount: number;
  source: string;
  createdAt: string;
};

export type SaleLike = {
  id: string;
  clientId: string;
  clientName?: string;
  description: string;
  total: number;
  received: number;
  balance: number;
  status: string;
  createdAt: string;
};

export type CreditAllocation = {
  saleId: string;
  description: string;
  amount: number;
};

export function loadCredits(): Credit[] {
  return readStorage<Credit[]>('nexora-credits', []);
}

export function saveCredits(credits: Credit[]) {
  writeStorage('nexora-credits', credits);
}

export function clientCreditTotal(credits: Credit[], clientId: string): number {
  return credits
    .filter((c) => c.clientId === clientId)
    .reduce((sum, c) => sum + Number(c.amount || 0), 0);
}

export function totalCreditAll(credits: Credit[]): number {
  return credits.reduce((sum, c) => sum + Number(c.amount || 0), 0);
}

/** Adiciona um crédito novo (valor em reais). Retorna a lista atualizada. */
export function addCredit(
  credits: Credit[],
  clientId: string,
  clientName: string,
  amount: number,
  source: string
): Credit[] {
  const value = roundMoney(amount);
  if (!Number.isFinite(value) || cents(value) <= 0) return credits;
  const credit: Credit = {
    id: crypto.randomUUID(),
    clientId,
    clientName,
    amount: value,
    originalAmount: value,
    source,
    createdAt: new Date().toISOString(),
  };
  return [...credits, credit];
}

/**
 * Remove crédito do cliente, consumindo os créditos mais antigos primeiro.
 * Retorna null se o cliente não tiver crédito suficiente.
 */
export function removeCredit(
  credits: Credit[],
  clientId: string,
  amount: number
): Credit[] | null {
  let remaining = cents(amount);
  if (remaining <= 0) return credits;
  if (cents(clientCreditTotal(credits, clientId)) < remaining) return null;

  const updated: Credit[] = [];
  const ordered = [...credits].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
  const consumed = new Set<string>();
  const newAmounts = new Map<string, number>();

  for (const credit of ordered) {
    if (remaining <= 0) break;
    if (credit.clientId !== clientId) continue;
    const available = cents(credit.amount);
    const used = Math.min(remaining, available);
    newAmounts.set(credit.id, fromCents(available - used));
    if (available - used === 0) consumed.add(credit.id);
    remaining -= used;
  }

  for (const credit of credits) {
    if (consumed.has(credit.id)) continue;
    const next = newAmounts.get(credit.id);
    updated.push(next === undefined ? credit : { ...credit, amount: next });
  }
  return updated;
}

/**
 * Abate o crédito do cliente nas dívidas mais antigas primeiro (FIFO).
 * Atualiza vendas (recebido/saldo/situação) e consome os créditos.
 * Não cria lançamento financeiro novo: quem registra o abatimento é quem chama.
 */
export function applyCreditToSales(
  sales: SaleLike[],
  credits: Credit[],
  clientId: string
): {
  sales: SaleLike[];
  credits: Credit[];
  applied: number;
  allocations: CreditAllocation[];
} {
  let remaining = cents(clientCreditTotal(credits, clientId));
  if (remaining <= 0) return { sales, credits, applied: 0, allocations: [] };

  const pending = [...sales]
    .filter(
      (s) =>
        s.clientId === clientId &&
        s.status !== 'Cancelada' &&
        cents(s.balance) > 0
    )
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  const allocations: CreditAllocation[] = [];
  const updates = new Map<string, SaleLike>();

  for (const sale of pending) {
    if (remaining <= 0) break;
    const applied = Math.min(remaining, cents(sale.balance));
    if (applied <= 0) continue;
    const newReceived = cents(sale.received) + applied;
    const newBalance = Math.max(0, cents(sale.total) - newReceived);
    updates.set(sale.id, {
      ...sale,
      received: fromCents(newReceived),
      balance: fromCents(newBalance),
      status: newBalance === 0 ? 'Paga' : 'Parcial',
    });
    allocations.push({
      saleId: sale.id,
      description: sale.description,
      amount: fromCents(applied),
    });
    remaining -= applied;
  }

  const applied = allocations.reduce((sum, a) => sum + cents(a.amount), 0);
  if (applied <= 0) return { sales, credits, applied: 0, allocations: [] };

  const nextCredits = removeCredit(credits, clientId, fromCents(applied));
  if (!nextCredits) return { sales, credits, applied: 0, allocations: [] };

  return {
    sales: sales.map((s) => updates.get(s.id) ?? s),
    credits: nextCredits,
    applied: fromCents(applied),
    allocations,
  };
}

// ---------------------------------------------------------------------------
// Rotas e visitas (v3) — chave nova nexora-routes
// ---------------------------------------------------------------------------

export type RouteVisit = {
  clientId: string;
  /** pendente | realizada */
  status: 'pendente' | 'realizada';
  doneAt?: string;
};

export type Route = {
  id: string;
  name: string;
  city: string;
  locality: string;
  /** Data da rota (AAAA-MM-DD), opcional. */
  date: string;
  visits: RouteVisit[];
  createdAt: string;
  updatedAt: string;
};

export function loadRoutes(): Route[] {
  const saved = readStorage<Route[]>('nexora-routes', []);
  if (!Array.isArray(saved)) return [];
  // Normaliza rotas antigas/incompletas sem apagar nada.
  return saved
    .filter((r) => r && typeof r.id === 'string')
    .map((r) => ({
      id: r.id,
      name: typeof r.name === 'string' ? r.name : 'Rota sem nome',
      city: typeof r.city === 'string' ? r.city : '',
      locality: typeof r.locality === 'string' ? r.locality : '',
      date: typeof r.date === 'string' ? r.date : '',
      visits: Array.isArray(r.visits)
        ? r.visits
            .filter((v) => v && typeof v.clientId === 'string')
            .map((v) => ({
              clientId: v.clientId,
              status: v.status === 'realizada' ? 'realizada' as const : 'pendente' as const,
              doneAt: typeof v.doneAt === 'string' ? v.doneAt : undefined,
            }))
        : [],
      createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date().toISOString(),
      updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : new Date().toISOString(),
    }));
}

export function saveRoutes(routes: Route[]) {
  writeStorage('nexora-routes', routes);
}

// ---------------------------------------------------------------------------
// WhatsApp — cobrança e recibo (v3, só link wa.me, sem API paga)
// ---------------------------------------------------------------------------

/** Só dígitos do telefone (com código do país e DDD). */
export function cleanPhone(phone?: string): string {
  return (phone || '').replace(/\D/g, '');
}

/** Link wa.me pronto para abrir; vazio se não houver telefone. */
export function whatsappUrl(phone: string | undefined, message: string): string {
  const digits = cleanPhone(phone);
  if (!digits) return '';
  return 'https://wa.me/' + digits + '?text=' + encodeURIComponent(message);
}

export function billingMessage(clientName: string, balance: number): string {
  return (
    `Olá, ${clientName}! Aqui é da NEXORA Vendas. ` +
    `Você tem um saldo em aberto de ${money(balance)}. ` +
    `Pode me confirmar o pagamento? Obrigado!`
  );
}

export function receiptMessage(
  clientName: string,
  amount: number,
  method: string,
  date: string,
  remainingBalance: number
): string {
  return (
    `Recibo NEXORA Vendas\n` +
    `Cliente: ${clientName}\n` +
    `Recebemos ${money(amount)} (${method}) em ${date}.\n` +
    `Saldo restante: ${money(remainingBalance)}.\n` +
    `Obrigado pela confiança!`
  );
}

// ---------------------------------------------------------------------------
// Produtos (v4) — chave nova nexora-products. Sem estoque nesta versão.
// ---------------------------------------------------------------------------

export type Product = {
  id: string;
  name: string;
  description: string;
  /** Preço de venda, em reais. */
  price: number;
  createdAt: string;
};

export function loadProducts(): Product[] {
  const saved = readStorage<Product[]>('nexora-products', []);
  if (!Array.isArray(saved)) return [];
  return saved
    .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
    .map((p) => ({
      id: p.id,
      name: p.name,
      description: typeof p.description === 'string' ? p.description : '',
      price: roundMoney(Number(p.price || 0)),
      createdAt: typeof p.createdAt === 'string' ? p.createdAt : new Date().toISOString(),
    }));
}

export function saveProducts(products: Product[]) {
  writeStorage('nexora-products', products);
}

// ---------------------------------------------------------------------------
// Encomendas (v4) — chave nova nexora-orders
// ---------------------------------------------------------------------------

export type OrderStatus =
  | 'Pendente'
  | 'Em preparo'
  | 'Pronto para entrega'
  | 'Entregue'
  | 'Cancelado';

export const ORDER_STATUSES: OrderStatus[] = [
  'Pendente',
  'Em preparo',
  'Pronto para entrega',
  'Entregue',
  'Cancelado',
];

export type Order = {
  id: string;
  clientId: string;
  clientName: string;
  /** Produto (id) usado, se a encomenda veio de um produto cadastrado. */
  productId?: string;
  description: string;
  quantity: number;
  unitPrice: number;
  /** Total em reais (quantidade × preço, arredondado). */
  total: number;
  /** Data do pedido (AAAA-MM-DD). */
  orderDate: string;
  /** Data prevista de entrega (AAAA-MM-DD), opcional. */
  deliveryDate: string;
  status: OrderStatus;
  notes: string;
  createdAt: string;
  updatedAt: string;
};

export function loadOrders(): Order[] {
  const saved = readStorage<Order[]>('nexora-orders', []);
  if (!Array.isArray(saved)) return [];
  return saved
    .filter((o) => o && typeof o.id === 'string')
    .map((o) => ({
      id: o.id,
      clientId: typeof o.clientId === 'string' ? o.clientId : '',
      clientName: typeof o.clientName === 'string' ? o.clientName : '',
      productId: typeof o.productId === 'string' ? o.productId : undefined,
      description: typeof o.description === 'string' ? o.description : '',
      quantity: Number(o.quantity || 1) > 0 ? Number(o.quantity) : 1,
      unitPrice: roundMoney(Number(o.unitPrice || 0)),
      total: roundMoney(Number(o.total || 0)),
      orderDate: typeof o.orderDate === 'string' ? o.orderDate : '',
      deliveryDate: typeof o.deliveryDate === 'string' ? o.deliveryDate : '',
      status: ORDER_STATUSES.includes(o.status as OrderStatus)
        ? (o.status as OrderStatus)
        : 'Pendente',
      notes: typeof o.notes === 'string' ? o.notes : '',
      createdAt: typeof o.createdAt === 'string' ? o.createdAt : new Date().toISOString(),
      updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : new Date().toISOString(),
    }));
}

export function saveOrders(orders: Order[]) {
  writeStorage('nexora-orders', orders);
}

// ---------------------------------------------------------------------------
// Fila de sincronização local (v5a — preparação comercial, sem nuvem real)
// ---------------------------------------------------------------------------
// Cada mudança feita no app entra nesta fila como "pendente". Quando a nuvem
// estiver ligada (v5b), o app vai enviar essas operações na ordem, usando o
// id (UUID) para não duplicar. Hoje a fila só registra e mostra o status:
// nada é enviado para lugar nenhum, porque não há backend configurado.

export type SyncEntity =
  | 'cliente'
  | 'venda'
  | 'recebimento'
  | 'produto'
  | 'rota'
  | 'encomenda';

export const SYNC_ENTITY_LABELS: Record<SyncEntity, string> = {
  cliente: 'Cliente',
  venda: 'Venda',
  recebimento: 'Recebimento',
  produto: 'Produto',
  rota: 'Rota',
  encomenda: 'Encomenda',
};

export type SyncOperationKind = 'criar' | 'editar' | 'excluir';

export type SyncOperationStatus = 'pendente' | 'erro' | 'bloqueada';

export type SyncOperation = {
  /** UUID da operação (idempotência: enviar duas vezes não duplica). */
  id: string;
  entity: SyncEntity;
  /** Id do registro alterado (cliente, venda, etc.). */
  entityId: string;
  /** Texto curto para mostrar na tela, ex.: "Maria Silva". */
  label: string;
  operation: SyncOperationKind;
  createdAt: string;
  status: SyncOperationStatus;
  /** Quantas vezes o envio desta operação já falhou. */
  attempts: number;
  /** Última mensagem de erro do envio, se houver. */
  lastError?: string;
  /**
   * Dono da operação (v8.7): userId da conta onde ela nasceu; null em
   * uso local/legado. Operação só é enviada pela conta dona — operação
   * de outra conta (ou sem dono em escopo de conta) nunca é enviada e
   * fica visível como bloqueada.
   */
  ownerId: string | null;
  /** Motivo em pt-BR quando status = 'bloqueada' (sem retry automático). */
  blockedReason?: string;
  /** Código do último erro (ex.: 23503, 42501, network). */
  lastErrorCode?: string;
  /** Última tentativa de envio (ISO), se houve. */
  lastAttemptAt?: string;
};

/** Tombstone de operação removida da fila pelo usuário (nunca apaga o registro). */
export type SyncDiscarded = {
  /** Id da operação removida. */
  id: string;
  entity: SyncEntity;
  entityId: string;
  label: string;
  operation: SyncOperationKind;
  ownerId: string | null;
  discardedAt: string;
  reason?: string;
};

export const SYNC_DISCARDED_KEY = 'nexora-sync-discarded';

export function loadSyncDiscarded(): SyncDiscarded[] {
  const saved = readStorage<SyncDiscarded[]>(SYNC_DISCARDED_KEY, []);
  if (!Array.isArray(saved)) return [];
  return saved.filter((d) => d && typeof d.id === 'string');
}

export function saveSyncDiscarded(list: SyncDiscarded[]) {
  writeStorage(SYNC_DISCARDED_KEY, list);
}

export const SYNC_QUEUE_KEY = 'nexora-sync-queue';
/**
 * Limites da fila (v6 — correção do descarte silencioso da v5b):
 * - Aviso a partir de 500 operações pendentes.
 * - Teto de 5000: ao atingir o teto, NENHUMA operação antiga é descartada.
 *   Novas operações são recusadas com aviso explícito (a fila fica marcada
 *   como bloqueada) e os dados continuam salvos no aparelho. A sincronização
 *   completa (uploadAll) cobre qualquer operação recusada, porque envia
 *   todos os registros locais — por isso nada se perde.
 */
export const SYNC_QUEUE_WARN = 500;
export const SYNC_QUEUE_MAX = 5000;
export const SYNC_QUEUE_BLOCKED_KEY = 'nexora-sync-queue-blocked';

export function loadSyncQueue(): SyncOperation[] {
  const saved = readStorage<SyncOperation[]>(SYNC_QUEUE_KEY, []);
  if (!Array.isArray(saved)) return [];
  return saved
    .filter((op) => op && typeof op.id === 'string' && typeof op.entityId === 'string')
    .map((op) => ({
      id: op.id,
      entity: SYNC_ENTITY_LABELS[op.entity as SyncEntity] ? (op.entity as SyncEntity) : 'venda',
      entityId: op.entityId,
      label: typeof op.label === 'string' ? op.label : '',
      operation: (op.operation === 'criar' || op.operation === 'excluir' ? op.operation : 'editar') as SyncOperationKind,
      createdAt: typeof op.createdAt === 'string' ? op.createdAt : new Date().toISOString(),
      status: (op.status === 'erro' || op.status === 'bloqueada'
        ? op.status
        : 'pendente') as SyncOperationStatus,
      attempts: Number(op.attempts || 0),
      lastError: typeof op.lastError === 'string' ? op.lastError : undefined,
      ownerId: typeof op.ownerId === 'string' ? op.ownerId : null,
      blockedReason:
        typeof op.blockedReason === 'string' ? op.blockedReason : undefined,
      lastErrorCode:
        typeof op.lastErrorCode === 'string' ? op.lastErrorCode : undefined,
      lastAttemptAt:
        typeof op.lastAttemptAt === 'string' ? op.lastAttemptAt : undefined,
    }));
}

export function saveSyncQueue(queue: SyncOperation[]) {
  writeStorage(SYNC_QUEUE_KEY, queue);
  // Abaixo do teto, a fila não está mais bloqueada.
  if (queue.length < SYNC_QUEUE_MAX) {
    try {
      removeRaw(requireScope(), SYNC_QUEUE_BLOCKED_KEY);
    } catch {
      // Sem acesso ao armazenamento: o aviso continua até a próxima leitura.
    }
  }
  notifySyncChanged();
}

/** A fila atingiu o teto e novas operações estão sendo recusadas (com aviso). */
export function isSyncQueueBlocked(): boolean {
  try {
    return readRaw(requireScope(), SYNC_QUEUE_BLOCKED_KEY) === '1';
  } catch {
    return false;
  }
}

function markSyncQueueBlocked(blocked: boolean) {
  try {
    if (blocked) writeRaw(requireScope(), SYNC_QUEUE_BLOCKED_KEY, '1');
    else removeRaw(requireScope(), SYNC_QUEUE_BLOCKED_KEY);
  } catch {
    // Sem acesso ao armazenamento: nada a marcar.
  }
}

/** Aviso quando a fila está cheia ou perto de cheia (500+ operações). */
export function syncQueueWarning(queue: SyncOperation[] = loadSyncQueue()): string {
  if (queue.length >= SYNC_QUEUE_MAX || isSyncQueueBlocked()) {
    return (
      'Fila de sincronização cheia (' + queue.length + ' operações). ' +
      'Nenhuma operação foi descartada, mas novas mudanças não entram na fila ' +
      'até sincronizar ou fazer backup. Sincronize agora ou faça backup em Configurações → Backup e dados.'
    );
  }
  if (queue.length >= SYNC_QUEUE_WARN) {
    return (
      'Fila de sincronização com muitas operações pendentes (' + queue.length + '). ' +
      'Sincronize quando tiver internet ou faça backup em Configurações → Backup e dados.'
    );
  }
  return '';
}

/**
 * Mescla duas filas sem duplicar e sem perder nada: a fila atual vem
 * primeiro, depois as operações do backup que ainda não estão nela
 * (comparadas pelo id). Usada na restauração de backup (v6).
 */
export function mergeSyncQueues(
  current: SyncOperation[],
  incoming: SyncOperation[]
): SyncOperation[] {
  const seen = new Set(current.map((op) => op.id));
  const merged = [...current];
  const sortedIncoming = [...incoming].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
  for (const op of sortedIncoming) {
    if (!op || typeof op.id !== 'string') continue;
    if (seen.has(op.id)) continue;
    seen.add(op.id);
    merged.push({
      ...op,
      // Dono e estado preservados na mesclagem (v8.7): operação de outra
      // conta continua de outra conta; bloqueada continua bloqueada.
      ownerId: typeof op.ownerId === 'string' ? op.ownerId : null,
      status: (op.status === 'erro' || op.status === 'bloqueada'
        ? op.status
        : 'pendente') as SyncOperationStatus,
      attempts: Number(op.attempts || 0),
    });
  }
  if (merged.length >= SYNC_QUEUE_MAX) markSyncQueueBlocked(true);
  return merged;
}

export function pendingSyncCount(queue: SyncOperation[] = loadSyncQueue()): number {
  // Bloqueada também é pendência: nunca mostrar "Sincronizado" com ela.
  return queue.filter(
    (op) => op.status === 'pendente' || op.status === 'erro' || op.status === 'bloqueada'
  ).length;
}

export function blockedSyncCount(queue: SyncOperation[] = loadSyncQueue()): number {
  return queue.filter((op) => op.status === 'bloqueada').length;
}

/**
 * Remove UMA operação da fila a pedido do usuário, gravando tombstone
 * (nexora-sync-discarded, no escopo). O REGISTRO nunca é apagado — só a
 * operação sai da fila, e o tombstone impede que ela volte por backup.
 */
export function discardSyncOperation(opId: string, reason?: string): SyncOperation[] {
  const queue = loadSyncQueue();
  const op = queue.find((q) => q.id === opId);
  if (!op) return queue;
  const discarded = loadSyncDiscarded();
  if (!discarded.some((d) => d.id === op.id)) {
    saveSyncDiscarded([
      ...discarded,
      {
        id: op.id,
        entity: op.entity,
        entityId: op.entityId,
        label: op.label,
        operation: op.operation,
        ownerId: op.ownerId ?? null,
        discardedAt: new Date().toISOString(),
        reason,
      },
    ]);
  }
  const next = queue.filter((q) => q.id !== opId);
  saveSyncQueue(next);
  return next;
}

/** "Tentar de novo" numa bloqueada: volta a pendente (dono não muda). */
export function retrySyncOperation(opId: string): SyncOperation[] {
  const queue = loadSyncQueue().map((op) =>
    op.id === opId
      ? { ...op, status: 'pendente' as const, blockedReason: undefined, lastError: undefined }
      : op
  );
  saveSyncQueue(queue);
  return queue;
}

function notifySyncChanged() {
  try {
    window.dispatchEvent(new Event('nexora-sync-changed'));
  } catch {
    // Sem janela (testes): a fila continua salva no LocalStorage.
  }
}

/**
 * Registra uma mudança na fila de sincronização.
 * Operações do mesmo registro são combinadas, para a fila não crescer
 * sem necessidade: criar + editar continua "criar"; criar + excluir
 * se cancelam (o registro nunca chegou à nuvem); editar + excluir vira
 * "excluir".
 *
 * Correção v6 (risco da v5b): a fila NUNCA descarta operações antigas em
 * silêncio. Se a fila já estiver no teto (5000) e a operação for nova,
 * ela é recusada com aviso explícito (a fila fica marcada como bloqueada)
 * e os dados continuam salvos no aparelho — a sincronização completa
 * (upload de todos os registros) cobre a mudança recusada.
 */
export function enqueueSyncOperation(
  entity: SyncEntity,
  operation: SyncOperationKind,
  entityId: string,
  label: string
): SyncOperation[] {
  if (!entityId) return loadSyncQueue();
  const ownerId = activeOwnerId();
  const queue = loadSyncQueue();
  // Coalescing só com operação do MESMO dono (v8.7): operação de outra
  // conta na mesma fila nunca é reaproveitada nem recarimbada.
  const existingIndex = queue.findIndex(
    (op) =>
      op.entity === entity &&
      op.entityId === entityId &&
      (op.ownerId ?? null) === ownerId &&
      (op.status === 'pendente' || op.status === 'erro' || op.status === 'bloqueada')
  );

  if (existingIndex >= 0) {
    const existing = queue[existingIndex];
    if (existing.operation === 'criar' && operation === 'excluir') {
      // Criado e excluído antes de sincronizar: nada para enviar.
      queue.splice(existingIndex, 1);
    } else if (existing.operation === 'criar' && operation === 'editar') {
      queue[existingIndex] = { ...existing, label, status: 'pendente', lastError: undefined, blockedReason: undefined };
    } else {
      queue[existingIndex] = { ...existing, operation, label, status: 'pendente', lastError: undefined, blockedReason: undefined };
    }
  } else if (queue.length >= SYNC_QUEUE_MAX) {
    // Teto atingido: não descartar nada em silêncio. Recusa explícita.
    markSyncQueueBlocked(true);
    notifySyncChanged();
    return queue;
  } else {
    queue.push({
      id: crypto.randomUUID(),
      entity,
      entityId,
      label: label || '',
      operation,
      createdAt: new Date().toISOString(),
      status: 'pendente',
      attempts: 0,
      ownerId,
    });
  }

  saveSyncQueue(queue);
  return queue;
}

// ---------------------------------------------------------------------------
// Plano atual (v5a — só local, sem cobrança real; v7.1 — cache do banco)
// ---------------------------------------------------------------------------
// Fonte da verdade do plano é o Postgres (profiles), nunca o LocalStorage.
// O LocalStorage guarda só a ÚLTIMA CÓPIA conhecida do banco, para o app
// funcionar offline. Quem escreve o plano é o webhook/worker/rotina
// agendada (servidor); o app só lê (syncPlanFromProfile) e guarda o cache.
// Regra de leitura (§5.3 do plano v7.1): plano pago ou trial com a data já
// vencida vale como Gratuito até reconfirmar no servidor.

export type PlanId = 'gratuito' | 'profissional' | 'premium';

export type PlanStatus =
  | 'gratuito'
  | 'trial'
  | 'ativo'
  | 'em_carencia'
  | 'inadimplente'
  | 'cancelado'
  | 'cancelado_programado';

export type PlanCache = {
  plan: PlanId;
  planStatus: PlanStatus;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  nextDueDate: string | null;
  cancelAtPeriodEnd: boolean;
  cancelScheduledAt: string | null;
  graceEndsAt: string | null;
  pendingPlan: PlanId | null;
  /** Último pagamento confirmado (profiles.last_payment_at). */
  lastPaymentAt: string | null;
  /** Início do período pago atual (profiles.current_period_start). */
  currentPeriodStart: string | null;
};

export const PLAN_CACHE_KEY = 'nexora-plan-cache';

export function emptyPlanCache(): PlanCache {
  return {
    plan: 'gratuito',
    planStatus: 'gratuito',
    trialStartedAt: null,
    trialEndsAt: null,
    currentPeriodEnd: null,
    nextDueDate: null,
    cancelAtPeriodEnd: false,
    cancelScheduledAt: null,
    graceEndsAt: null,
    pendingPlan: null,
    lastPaymentAt: null,
    currentPeriodStart: null,
  };
}

export function loadPlanCache(): PlanCache {
  const saved = readStorage<Partial<PlanCache>>(PLAN_CACHE_KEY, {});
  const base = emptyPlanCache();
  const plan =
    saved.plan === 'profissional' || saved.plan === 'premium' ? saved.plan : 'gratuito';
  const statusValues: PlanStatus[] = [
    'gratuito',
    'trial',
    'ativo',
    'em_carencia',
    'inadimplente',
    'cancelado',
    'cancelado_programado',
  ];
  return {
    ...base,
    ...saved,
    plan,
    planStatus: statusValues.includes(saved.planStatus as PlanStatus)
      ? (saved.planStatus as PlanStatus)
      : 'gratuito',
    pendingPlan:
      saved.pendingPlan === 'profissional' || saved.pendingPlan === 'premium'
        ? saved.pendingPlan
        : null,
    lastPaymentAt:
      typeof saved.lastPaymentAt === 'string' ? saved.lastPaymentAt : null,
    currentPeriodStart:
      typeof saved.currentPeriodStart === 'string'
        ? saved.currentPeriodStart
        : null,
  };
}

export function savePlanCache(cache: Partial<PlanCache>) {
  const merged = { ...loadPlanCache(), ...cache };
  writeStorage(PLAN_CACHE_KEY, merged);
  // Mantém a chave antiga 'nexora-plan' sincronizada (backup e telas antigas).
  writeStorage('nexora-plan', effectivePlanIdFromCache(merged));
}

/** Plano efetivo do cache: data vencida = Gratuito até reconfirmar. */
export function effectivePlanIdFromCache(
  cache: PlanCache,
  now: Date = new Date()
): PlanId {
  const nowMs = now.getTime();
  if (cache.planStatus === 'trial') {
    const ends = cache.trialEndsAt ? new Date(cache.trialEndsAt).getTime() : null;
    if (ends !== null && nowMs >= ends) return 'gratuito';
    return cache.plan;
  }
  if (cache.planStatus === 'em_carencia') {
    // Carência: o acesso pago é mantido até graceEndsAt (7 dias), mesmo
    // que o período pago já tenha vencido. Sem graceEndsAt conhecido,
    // mantém o plano até reconfirmar no servidor.
    const grace = cache.graceEndsAt ? new Date(cache.graceEndsAt).getTime() : null;
    if (grace !== null && nowMs >= grace) return 'gratuito';
    return cache.plan;
  }
  if (
    cache.planStatus === 'ativo' ||
    cache.planStatus === 'cancelado_programado'
  ) {
    const ends = cache.currentPeriodEnd
      ? new Date(cache.currentPeriodEnd).getTime()
      : null;
    if (ends !== null && nowMs >= ends) return 'gratuito';
    return cache.plan;
  }
  return cache.plan;
}

export function loadPlanId(): PlanId {
  // Cache antigo (só 'nexora-plan'): migra para o cache novo na leitura.
  const cached = readStorage<Partial<PlanCache> | null>(PLAN_CACHE_KEY, null);
  if (cached) return effectivePlanIdFromCache(loadPlanCache());
  const saved = readStorage<string>('nexora-plan', 'gratuito');
  return saved === 'profissional' || saved === 'premium' ? saved : 'gratuito';
}

/**
 * Guarda o plano atual.
 * v7.1: isto só atualiza o CACHE LOCAL. O plano no servidor (banco) não
 * muda por aqui — quem muda é o webhook/worker/rotina agendada. Por isso
 * a restauração de backup (Backup.tsx) não usa mais esta função para
 * trocar o plano: o plano do servidor sempre vence o do backup.
 */
export function savePlanId(plan: PlanId) {
  savePlanCache({ plan, planStatus: plan === 'gratuito' ? 'gratuito' : loadPlanCache().planStatus });
}

/** Perfil / autor das correções
 */
export type ProfileSettings = {
  name: string;
};

export const DEFAULT_AUTHOR = 'Usuário deste dispositivo';

export function loadProfile(): ProfileSettings {
  const saved = readStorage<Partial<ProfileSettings>>('nexora-profile', {});
  return { name: typeof saved.name === 'string' ? saved.name : '' };
}

/** Nome configurado em Configurações; se não houver, o texto antigo. */
export function loadAuthorName(): string {
  const name = loadProfile().name.trim();
  return name || DEFAULT_AUTHOR;
}
