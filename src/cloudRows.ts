// Conversão entre o modelo local (LocalStorage, reais) e o modelo da nuvem
// (Supabase/Postgres, centavos inteiros). Funções puras, sem rede e sem
// acesso ao Supabase — por isso dá para testar sem projeto na nuvem.
//
// Regras:
// - Dinheiro: reais × 100, arredondado (R$ 10,33 = 1033 centavos).
// - O id é o mesmo UUID gerado no aparelho: enviar duas vezes não duplica.
// - updated_at: usa o updatedAt local quando existe; senão, o createdAt.
// - owner_id: id do vendedor logado; sem ele, o registro não vai para a nuvem.

export type CloudRow = Record<string, unknown>;

const toStr = (v: unknown, fallback = ''): string =>
  typeof v === 'string' ? v : v === null || v === undefined ? fallback : String(v);

const toNum = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export const toCents = (reais: unknown): number => Math.round(toNum(reais) * 100);

const updatedAtOf = (r: Record<string, unknown>): string => {
  const v = r.updatedAt || r.updated_at || r.createdAt || r.created_at;
  return typeof v === 'string' && v ? v : new Date().toISOString();
};

const createdAtOf = (r: Record<string, unknown>): string => {
  const v = r.createdAt || r.created_at;
  return typeof v === 'string' && v ? v : new Date().toISOString();
};

export function toCloudClient(r: Record<string, unknown>, ownerId: string): CloudRow {
  return {
    id: toStr(r.id),
    owner_id: ownerId,
    name: toStr(r.name),
    document: toStr(r.document),
    phone: toStr(r.phone),
    address: toStr(r.address),
    city: toStr(r.city),
    locality: toStr(r.locality ?? r.neighborhood),
    notes: toStr(r.notes),
    created_at: createdAtOf(r),
    updated_at: updatedAtOf(r),
  };
}

export function toCloudProduct(r: Record<string, unknown>, ownerId: string): CloudRow {
  return {
    id: toStr(r.id),
    owner_id: ownerId,
    name: toStr(r.name),
    description: toStr(r.description),
    price_cents: toCents(r.price),
    created_at: createdAtOf(r),
    updated_at: updatedAtOf(r),
  };
}

export function toCloudSale(r: Record<string, unknown>, ownerId: string): CloudRow {
  return {
    id: toStr(r.id),
    owner_id: ownerId,
    client_id: toStr(r.clientId),
    client_name: toStr(r.clientName),
    product_id: toStr(r.productId) || null,
    description: toStr(r.description),
    quantity: toNum(r.quantity, 1),
    unit_price_cents: toCents(r.unitPrice),
    total_cents: toCents(r.total),
    received_cents: toCents(r.received),
    balance_cents: toCents(r.balance),
    payment_method: toStr(r.paymentMethod),
    status: toStr(r.status, 'Pendente'),
    created_at: createdAtOf(r),
    updated_at: updatedAtOf(r),
  };
}

export function toCloudReceipt(r: Record<string, unknown>, ownerId: string): CloudRow {
  const allocations = Array.isArray(r.allocations)
    ? (r.allocations as Record<string, unknown>[]).map((a) => ({
        saleId: toStr(a.saleId),
        description: toStr(a.description),
        amount_cents: toCents(a.amount),
      }))
    : [];
  const corrections = Array.isArray(r.corrections) ? r.corrections : [];
  return {
    id: toStr(r.id),
    owner_id: ownerId,
    client_id: toStr(r.clientId),
    client_name: toStr(r.clientName),
    amount_cents: toCents(r.amount),
    method: toStr(r.method),
    mode: toStr(r.mode),
    allocations,
    original_amount_cents:
      r.originalAmount === undefined || r.originalAmount === null
        ? null
        : toCents(r.originalAmount),
    original_allocations: Array.isArray(r.originalAllocations) ? r.originalAllocations : null,
    credit_generated_cents:
      r.creditGenerated === undefined || r.creditGenerated === null
        ? null
        : toCents(r.creditGenerated),
    corrections,
    created_at: createdAtOf(r),
    updated_at: updatedAtOf(r),
  };
}

export function toCloudCredit(r: Record<string, unknown>, ownerId: string): CloudRow {
  return {
    id: toStr(r.id),
    owner_id: ownerId,
    client_id: toStr(r.clientId),
    client_name: toStr(r.clientName),
    amount_cents: toCents(r.amount),
    original_amount_cents: toCents(r.originalAmount ?? r.amount),
    source: toStr(r.source),
    created_at: createdAtOf(r),
    updated_at: updatedAtOf(r),
  };
}

export function toCloudRoute(r: Record<string, unknown>, ownerId: string): CloudRow {
  return {
    id: toStr(r.id),
    owner_id: ownerId,
    name: toStr(r.name),
    city: toStr(r.city),
    locality: toStr(r.locality),
    route_date: toStr(r.date) || null,
    visits: Array.isArray(r.visits) ? r.visits : [],
    created_at: createdAtOf(r),
    updated_at: updatedAtOf(r),
  };
}

export function toCloudOrder(r: Record<string, unknown>, ownerId: string): CloudRow {
  return {
    id: toStr(r.id),
    owner_id: ownerId,
    client_id: toStr(r.clientId),
    client_name: toStr(r.clientName),
    product_id: toStr(r.productId) || null,
    description: toStr(r.description),
    quantity: toNum(r.quantity, 1),
    unit_price_cents: toCents(r.unitPrice),
    total_cents: toCents(r.total),
    order_date: toStr(r.orderDate) || null,
    delivery_date: toStr(r.deliveryDate) || null,
    status: toStr(r.status, 'Pendente'),
    notes: toStr(r.notes),
    // Venda gerada pela encomenda (v8.8): impede venda duplicada e
    // sincroniza o vínculo entre aparelhos.
    sale_id: toStr(r.saleId) || null,
    created_at: createdAtOf(r),
    updated_at: updatedAtOf(r),
  };
}
