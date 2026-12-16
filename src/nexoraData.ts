// Utilidades compartilhadas do NEXORA VENDAS (v2).
// Tudo aqui trabalha em centavos inteiros quando o assunto é dinheiro,
// para não gerar erro de centavos com números de vírgula.
// v8.7 (Etapa 2): toda leitura/escrita resolve o ESCOPO ATIVO
// (accountScope.ts): 'legacy' usa as chaves antigas intactas, 'local' e
// 'u:<userId>' usam nexora:v2:<escopo>:<chave>. Nenhuma tela acessa o
// LocalStorage direto — só estes helpers.

import {
  BUSINESS_KEYS,
  getActiveScope,
  ownerIdForScope,
  physicalKey,
  readRaw,
  removeRaw,
  writeRaw,
  type ScopeId,
} from './accountScope';

import {
  normalizeProfileForSave,
  sanitizeProfileSettings,
  type ProfileSettings,
} from './profileSettings';

export type { ScopeId };
export { getActiveScope };
export type { ProfileSettings };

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

// ---------------------------------------------------------------------------
// Preço/valor digitado em pt-BR (auditoria A9)
// Campo numérico do navegador só aceita ponto ("19.90"); texto com
// vírgula ("19,90") virava NaN e quebrava venda/encomenda/produto.
// parseDecimalInput aceita vírgula, ponto e milhar pt-BR ("1.234,56");
// formatDecimalInput devolve o texto com vírgula para exibir no campo
// (que passa a ser type="text" inputMode="decimal", sem o navegador
// apagar o valor). Valor inválido = NaN (quem chama valida e avisa).
// ---------------------------------------------------------------------------

export function parseDecimalInput(value: string | number | null | undefined): number {
  if (typeof value === 'number') return value;
  if (value === null || value === undefined) return NaN;
  let text = String(value).trim().replace(/\s+/g, '').replace(/^R\$/i, '');
  if (!text) return NaN;
  const negative = text.startsWith('-');
  if (negative || text.startsWith('+')) text = text.slice(1);
  if (!/^[0-9.,]+$/.test(text)) return NaN;
  if (text.includes(',') && text.includes('.')) {
    // pt-BR: ponto é milhar, vírgula é decimal ("1.234,56").
    text = text.replace(/\./g, '').replace(',', '.');
  } else if (text.includes(',')) {
    if ((text.match(/,/g) || []).length > 1) return NaN;
    text = text.replace(',', '.');
  } else if ((text.match(/\./g) || []).length > 1) {
    // Vários pontos sem vírgula: milhar ("1.234.567") ou inválido.
    const parts = text.split('.');
    if (parts.slice(1).some((part) => part.length !== 3)) return NaN;
    text = parts.join('');
  }
  const parsed = Number(text);
  return Number.isFinite(parsed) ? (negative ? -parsed : parsed) : NaN;
}

/** Texto do campo de preço: 19.9 -> "19,90"; inteiro -> "20" (sem forçar casas). */
export function formatDecimalInput(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '';
  const rounded = roundMoney(Number(value));
  return Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(2).replace('.', ',');
}

// ---------------------------------------------------------------------------
// Proteção contra dado local corrompido e quota (auditoria A11)
// - JSON inválido ou formato errado NÃO é sobrescrito ao abrir a tela:
//   o conteúdo cru é preservado numa chave de quarentena do mesmo escopo
//   (<chave>:corrompido) e um aviso persistente aparece no App.
// - Gravação vazia ([]/{}/""/null) sobre chave corrompida é recusada
//   (é a gravação automática de montagem das telas). Gravação com dados
//   (ação do usuário) só acontece depois de preservar a quarentena.
// - Falha de gravação (quota/sem acesso) nunca finge sucesso: registra
//   o problema, avisa na tela (toast de erro + banner) e devolve false.
// ---------------------------------------------------------------------------

export type StorageIssue = {
  key: string;
  kind: 'corrompido' | 'gravacao';
  message: string;
  /** Chave lógica da cópia preservada, quando houve quarentena. */
  quarantineKey?: string;
  at: string;
};

export const STORAGE_HEALTH_EVENT = 'nexora-storage-health';

const storageIssues = new Map<string, StorageIssue>();

const STORAGE_KEY_LABELS: Record<string, string> = {
  'nexora-clients': 'clientes',
  'nexora-sales': 'vendas',
  'nexora-receipts': 'recebimentos',
  'nexora-credits': 'créditos',
  'nexora-routes': 'rotas',
  'nexora-products': 'produtos',
  'nexora-orders': 'encomendas',
  'nexora-sync-queue': 'fila de sincronização',
  'nexora-sync-discarded': 'operações descartadas',
  'nexora-support': 'configuração de suporte',
  'nexora-profile': 'perfil',
  'nexora-plan-cache': 'cache do plano',
  'nexora-plan': 'plano',
};

export function storageKeyLabel(key: string): string {
  return STORAGE_KEY_LABELS[key] || key;
}

function notifyStorageHealth() {
  try {
    window.dispatchEvent(new Event(STORAGE_HEALTH_EVENT));
  } catch {
    // Sem janela (testes): o registro fica só na memória.
  }
}

function notifyStorageToast(message: string) {
  try {
    window.dispatchEvent(
      new CustomEvent('nexora-toast', { detail: { message, tone: 'error' } })
    );
  } catch {
    // Sem janela (testes).
  }
}

export function getStorageIssues(): StorageIssue[] {
  return [...storageIssues.values()];
}

/** Usuário viu o aviso: sai do banner; a cópia em quarentena permanece. */
export function acknowledgeStorageIssue(key: string) {
  if (storageIssues.delete(key)) notifyStorageHealth();
}

/** Conteúdo cru preservado em quarentena para uma chave (exportação). */
export function getQuarantinedRaw(key: string): string | null {
  const scope = getActiveScope();
  if (!scope) return null;
  return readRaw(scope, `${key}:corrompido`);
}

function quarantineRaw(scope: ScopeId, key: string, raw: string): string | undefined {
  const quarantineKey = `${key}:corrompido`;
  try {
    const existing = readRaw(scope, quarantineKey);
    if (existing === raw) return quarantineKey;
    if (existing !== null) {
      // Já há outra cópia preservada: guarda esta também, sem apagar a 1ª.
      const extraKey = `${key}:corrompido:${new Date().toISOString()}`;
      writeRaw(scope, extraKey, raw);
      return extraKey;
    }
    writeRaw(scope, quarantineKey, raw);
    return quarantineKey;
  } catch {
    return undefined;
  }
}

function registerCorrupted(scope: ScopeId, key: string, raw: string) {
  const quarantineKey = quarantineRaw(scope, key, raw);
  const label = storageKeyLabel(key);
  const already = storageIssues.get(key);
  storageIssues.set(key, {
    key,
    kind: 'corrompido',
    message:
      `Os dados de ${label} guardados neste aparelho estão corrompidos e ` +
      'não foram apagados: uma cópia foi preservada para recuperação. ' +
      'A tela mostra a lista vazia só para você conseguir continuar; ' +
      'restaure um backup ou baixe a cópia preservada antes de cadastrar ' +
      'novos registros por cima.',
    quarantineKey,
    at: already?.at || new Date().toISOString(),
  });
  notifyStorageHealth();
  if (!already) {
    notifyStorageToast(
      `Atenção: os dados de ${label} neste aparelho estão corrompidos. ` +
        'Nada foi apagado; veja o aviso no topo da tela.'
    );
  }
}

/**
 * O conteúdo cru é utilizável para o formato esperado (fallback)?
 * Lista esperada exige lista de registros; objeto exige objeto.
 */
export function classifyStoredRaw(
  raw: string,
  fallback: unknown
): { ok: true; value: unknown } | { ok: false } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false };
  }
  if (Array.isArray(fallback)) {
    if (!Array.isArray(parsed)) return { ok: false };
    if (parsed.some((item) => typeof item !== 'object' || item === null || Array.isArray(item))) {
      return { ok: false };
    }
    return { ok: true, value: parsed };
  }
  if (fallback !== null && typeof fallback === 'object') {
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { ok: false };
    }
    return { ok: true, value: parsed };
  }
  if (typeof fallback === 'string' && typeof parsed !== 'string') return { ok: false };
  if (typeof fallback === 'number' && typeof parsed !== 'number') return { ok: false };
  return { ok: true, value: parsed };
}

function isEmptyOverwrite(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value as object).length === 0;
  return false;
}

/**
 * Varre as chaves de negócio do escopo ativo e registra as corrompidas
 * (para o banner aparecer já na abertura, antes de qualquer tela gravar).
 */
export function scanStorageHealth(): StorageIssue[] {
  const scope = getActiveScope();
  if (!scope) return getStorageIssues();
  const listKeys = new Set([
    'nexora-clients', 'nexora-sales', 'nexora-receipts', 'nexora-credits',
    'nexora-routes', 'nexora-products', 'nexora-orders',
    'nexora-sync-queue', 'nexora-sync-discarded',
  ]);
  for (const key of BUSINESS_KEYS) {
    if (key === 'nexora-cloud-migrated' || key === 'nexora-last-sync' ||
        key === 'nexora-sync-queue-blocked') {
      continue; // valores simples, não JSON de negócio
    }
    const raw = readRaw(scope, key);
    if (raw === null || raw === '') continue;
    const fallback = listKeys.has(key) ? [] : key === 'nexora-plan' ? '' : {};
    if (!classifyStoredRaw(raw, fallback).ok) registerCorrupted(scope, key, raw);
  }
  return getStorageIssues();
}

export function readStorage<T>(key: string, fallback: T): T {
  const scope = requireScope();
  const raw = readRaw(scope, key);
  if (raw === null || raw === '') return fallback;
  const classified = classifyStoredRaw(raw, fallback);
  if (!classified.ok) {
    registerCorrupted(scope, key, raw);
    return fallback;
  }
  return classified.value as T;
}

/**
 * Grava no escopo ativo. Devolve false (sem fingir sucesso) quando a
 * gravação é recusada para proteger dado corrompido ou quando o
 * navegador recusa (quota/sem acesso) — nos dois casos o usuário é
 * avisado na tela.
 */
export function writeStorage(key: string, value: unknown): boolean {
  const scope = requireScope();
  const existingRaw = readRaw(scope, key);
  if (existingRaw !== null && existingRaw !== '') {
    const fallback = Array.isArray(value)
      ? []
      : typeof value === 'string'
        ? ''
        : typeof value === 'number'
          ? 0
          : {};
    if (!classifyStoredRaw(existingRaw, fallback).ok) {
      registerCorrupted(scope, key, existingRaw);
      if (isEmptyOverwrite(value)) {
        // Gravação automática de montagem: nunca apaga o dado corrompido.
        return false;
      }
      // Ação com dados novos: só grava porque a cópia já foi preservada.
    }
  }
  try {
    writeRaw(scope, key, JSON.stringify(value));
  } catch (err) {
    const quota =
      err instanceof Error && /quota|exceeded|space|storage/i.test(err.name + ' ' + err.message);
    const label = storageKeyLabel(key);
    storageIssues.set(key, {
      key,
      kind: 'gravacao',
      message: quota
        ? `Sem espaço no armazenamento deste aparelho para salvar ${label}. ` +
          'A última alteração NÃO foi salva. Faça backup, libere espaço e tente de novo.'
        : `Não consegui salvar ${label} neste aparelho. ` +
          'A última alteração NÃO foi salva; tente de novo.',
      at: new Date().toISOString(),
    });
    notifyStorageHealth();
    notifyStorageToast(
      quota
        ? 'Sem espaço neste aparelho: a alteração NÃO foi salva. Faça backup e libere espaço.'
        : 'Não consegui salvar neste aparelho: a alteração NÃO foi salva.'
    );
    return false;
  }
  const issue = storageIssues.get(key);
  if (issue?.kind === 'gravacao') {
    storageIssues.delete(key);
    notifyStorageHealth();
  }
  return true;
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
  /** Última alteração (sync entre aparelhos, v8.8). */
  updatedAt?: string;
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
  updatedAt?: string;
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
    updatedAt: new Date().toISOString(),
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
    updated.push(next === undefined ? credit : { ...credit, amount: next, updatedAt: new Date().toISOString() });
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
      updatedAt: new Date().toISOString(),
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
  updatedAt?: string;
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
      updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : undefined,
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
  /**
   * Venda gerada por esta encomenda (v8.8): preenchido ao registrar a
   * venda, impede gerar venda duplicada da mesma encomenda.
   */
  saleId?: string;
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
      saleId: typeof o.saleId === 'string' && o.saleId ? o.saleId : undefined,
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
  | 'credito'
  | 'produto'
  | 'rota'
  | 'encomenda';

export const SYNC_ENTITY_LABELS: Record<SyncEntity, string> = {
  cliente: 'Cliente',
  venda: 'Venda',
  recebimento: 'Recebimento',
  credito: 'Crédito',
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
  /**
   * Revisão da operação (v8.14.0, P0-1): sobe a cada coalescing
   * (edição nova no mesmo registro). O sync compara com o snapshot que
   * enviou: se mudou durante o envio, a operação NÃO sai da fila ao
   * confirmar — a edição nova ainda precisa subir.
   */
  revision?: number;
  /**
   * Envio em andamento desde (ISO), marcado pelo sync antes de enviar
   * (v8.14.0, P0-1). Com ele, criar+excluir não se cancelam: o criar
   * pode já ter chegado à nuvem, então vira exclusão de verdade.
   */
  sendingAt?: string;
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
      revision: Number(op.revision || 0),
      sendingAt: typeof op.sendingAt === 'string' ? op.sendingAt : undefined,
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
    // v8.14.0 (P0-1): toda edição nova sobe a revisão, para o sync em
    // andamento perceber que a operação mudou depois do snapshot.
    const revision = (existing.revision ?? 0) + 1;
    if (
      existing.operation === 'criar' &&
      operation === 'excluir' &&
      !existing.sendingAt &&
      (existing.attempts || 0) === 0
    ) {
      // Criado e excluído antes de qualquer envio: nada para enviar.
      // Se já está enviando ou já foi tentado, o criar pode ter
      // chegado à nuvem: vira exclusão de verdade (senão ressuscita).
      queue.splice(existingIndex, 1);
    } else if (existing.operation === 'criar' && operation === 'editar') {
      queue[existingIndex] = { ...existing, label, revision, status: 'pendente', lastError: undefined, blockedReason: undefined };
    } else {
      queue[existingIndex] = { ...existing, operation, label, revision, status: 'pendente', lastError: undefined, blockedReason: undefined };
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

/**
 * Enfileira várias operações de uma vez (efeitos financeiros, restauração):
 * carrega e grava a fila uma única vez, com o mesmo coalescing e o mesmo
 * teto sem descarte silencioso de enqueueSyncOperation.
 */
export function enqueueSyncOperationsBulk(
  ops: { entity: SyncEntity; operation: SyncOperationKind; entityId: string; label: string }[]
): SyncOperation[] {
  if (ops.length === 0) return loadSyncQueue();
  const ownerId = activeOwnerId();
  const queue = loadSyncQueue();
  const indexByKey = new Map<string, number>();
  queue.forEach((op, index) => {
    if ((op.ownerId ?? null) === ownerId) {
      indexByKey.set(`${op.entity}:${op.entityId}`, index);
    }
  });
  let refused = false;
  for (const item of ops) {
    if (!item.entityId) continue;
    const key = `${item.entity}:${item.entityId}`;
    const existingIndex = indexByKey.get(key);
    if (existingIndex !== undefined && queue[existingIndex]) {
      const existing = queue[existingIndex];
      const revision = (existing.revision ?? 0) + 1;
      if (
        existing.operation === 'criar' &&
        item.operation === 'excluir' &&
        !existing.sendingAt &&
        (existing.attempts || 0) === 0
      ) {
        queue.splice(existingIndex, 1);
        indexByKey.clear();
        queue.forEach((op, index) => {
          if ((op.ownerId ?? null) === ownerId) {
            indexByKey.set(`${op.entity}:${op.entityId}`, index);
          }
        });
      } else if (existing.operation === 'criar' && item.operation === 'editar') {
        queue[existingIndex] = { ...existing, label: item.label, revision, status: 'pendente', lastError: undefined, blockedReason: undefined };
      } else {
        queue[existingIndex] = { ...existing, operation: item.operation, label: item.label, revision, status: 'pendente', lastError: undefined, blockedReason: undefined };
      }
    } else if (queue.length >= SYNC_QUEUE_MAX) {
      refused = true;
    } else {
      indexByKey.set(key, queue.length);
      queue.push({
        id: crypto.randomUUID(),
        entity: item.entity,
        entityId: item.entityId,
        label: item.label || '',
        operation: item.operation,
        createdAt: new Date().toISOString(),
        status: 'pendente',
        attempts: 0,
        ownerId,
      });
    }
  }
  if (refused) markSyncQueueBlocked(true);
  saveSyncQueue(queue);
  return queue;
}

type IdentifiedRecord = { id: string } & Record<string, unknown>;

/**
 * Efeitos colaterais financeiros (auditoria A3): compara a lista antes e
 * depois de uma operação (recebimento, crédito, correção, venda com
 * crédito) e enfileira TODAS as vendas/créditos alterados, criados ou
 * removidos — não só o registro principal. Sem isso a nuvem ficava com
 * saldos velhos e crédito consumido ressuscitava no outro aparelho.
 */
export function enqueueRecordChanges<T extends IdentifiedRecord>(
  entity: SyncEntity,
  before: T[],
  after: T[],
  labelOf: (record: T) => string
): number {
  const beforeById = new Map(before.map((r) => [r.id, r]));
  const afterIds = new Set(after.map((r) => r.id));
  const ops: { entity: SyncEntity; operation: SyncOperationKind; entityId: string; label: string }[] = [];
  for (const record of after) {
    const previous = beforeById.get(record.id);
    if (!previous) {
      ops.push({ entity, operation: 'criar', entityId: record.id, label: labelOf(record) });
    } else if (JSON.stringify(previous) !== JSON.stringify(record)) {
      ops.push({ entity, operation: 'editar', entityId: record.id, label: labelOf(record) });
    }
  }
  for (const record of before) {
    if (!afterIds.has(record.id)) {
      ops.push({ entity, operation: 'excluir', entityId: record.id, label: labelOf(record) });
    }
  }
  if (ops.length > 0) enqueueSyncOperationsBulk(ops);
  return ops.length;
}

// ---------------------------------------------------------------------------
// "Recebido no período": regra ÚNICA do Dashboard e de Relatórios
// (auditoria: os dois divergiam). Dinheiro que entrou no período =
// recebimentos em dinheiro registrados no período (método "Crédito" é
// abatimento de crédito antigo, não é dinheiro novo) + entrada no ato
// da venda das vendas criadas no período (sale.received menos o que os
// recebimentos alocaram na venda, nunca abaixo de zero). Tudo em
// centavos inteiros. O calculador pré-computa as alocações uma vez e
// responde vários períodos sem varrer tudo de novo (desempenho).
// ---------------------------------------------------------------------------

export type ReceivedSaleLike = {
  id: string;
  received?: number;
  status?: string;
  createdAt: string;
};

export type ReceivedReceiptLike = {
  amount?: number;
  method?: string;
  allocations?: { saleId: string; amount: number }[];
  createdAt: string;
};

export function createReceivedCalculator(
  sales: ReceivedSaleLike[],
  receipts: ReceivedReceiptLike[]
): (start: Date | null, end: Date | null) => number {
  const allocatedBySale = new Map<string, number>();
  const cashReceipts: { at: number; cents: number }[] = [];
  for (const receipt of receipts) {
    for (const allocation of receipt.allocations ?? []) {
      allocatedBySale.set(
        allocation.saleId,
        (allocatedBySale.get(allocation.saleId) ?? 0) + cents(Number(allocation.amount || 0))
      );
    }
    if (receipt.method !== 'Crédito') {
      const at = new Date(receipt.createdAt).getTime();
      if (!Number.isNaN(at)) cashReceipts.push({ at, cents: cents(Number(receipt.amount || 0)) });
    }
  }
  const paidAtSale: { at: number; cents: number }[] = [];
  for (const sale of sales) {
    if (sale.status === 'Cancelada') continue;
    const entry = cents(Number(sale.received || 0)) - (allocatedBySale.get(sale.id) ?? 0);
    if (entry <= 0) continue;
    const at = new Date(sale.createdAt).getTime();
    if (!Number.isNaN(at)) paidAtSale.push({ at, cents: entry });
  }
  return (start, end) => {
    const from = start ? start.getTime() : -Infinity;
    const to = end ? end.getTime() : Infinity;
    let totalCents = 0;
    for (const item of cashReceipts) {
      if (item.at >= from && item.at <= to) totalCents += item.cents;
    }
    for (const item of paidAtSale) {
      if (item.at >= from && item.at <= to) totalCents += item.cents;
    }
    return fromCents(totalCents);
  };
}

export function receivedInPeriod(
  sales: ReceivedSaleLike[],
  receipts: ReceivedReceiptLike[],
  start: Date | null,
  end: Date | null
): number {
  return createReceivedCalculator(sales, receipts)(start, end);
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
  /** Meio da assinatura (profiles.billing_type): PIX ou CREDIT_CARD. */
  billingType: string | null;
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
    billingType: null,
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
    billingType: typeof saved.billingType === 'string' ? saved.billingType : null,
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

/** Perfil / autor das correções (v8.12.0: + empresa e foto local).
 * O formato e a validação moram em profileSettings.ts; aqui só a
 * leitura/gravação na chave com escopo da conta (`nexora-profile`).
 */
export const DEFAULT_AUTHOR = 'Usuário deste dispositivo';

export function loadProfile(): ProfileSettings {
  return sanitizeProfileSettings(readStorage<unknown>('nexora-profile', {}));
}

/**
 * Grava o perfil no escopo ativo. Só é chamado pelo botão
 * "Salvar informações" — digitar não salva mais sozinho (v8.12.0).
 * Devolve false sem fingir sucesso quando o navegador recusa.
 */
export function saveProfile(profile: ProfileSettings): boolean {
  return writeStorage('nexora-profile', normalizeProfileForSave(profile));
}

/** Nome configurado em Configurações; se não houver, o texto antigo. */
export function loadAuthorName(): string {
  const name = loadProfile().name.trim();
  return name || DEFAULT_AUTHOR;
}
