// Encomendas do NEXORA VENDAS (v4).
// Registro de pedidos com cliente, descrição, quantidade, preço/total,
// data do pedido, entrega prevista e andamento por status.
// "Registrar como venda" só abre a Nova venda já preenchida — não cria
// venda automaticamente e não muda o status da encomenda sozinho.

import { useEffect, useState } from 'react';
import {
  loadOrders,
  saveOrders,
  loadProducts,
  roundMoney,
  money,
  enqueueSyncOperation,
  ORDER_STATUSES,
  type Order,
  type OrderStatus,
  type Product,
} from './nexoraData';

type Client = {
  id: string;
  name: string;
  phone?: string;
};

const fieldStyle = {
  width: '100%',
  padding: 11,
  border: '1px solid #d5d9e2',
  borderRadius: 8,
  marginTop: 6,
  marginBottom: 14,
  boxSizing: 'border-box' as const,
};

const today = () => new Date().toISOString().slice(0, 10);

const statusColor: Record<OrderStatus, string> = {
  Pendente: '#b45309',
  'Em preparo': '#17699c',
  'Pronto para entrega': '#6d28d9',
  Entregue: '#16834a',
  Cancelado: '#64748b',
};

type OrdersProps = {
  onRegisterSale: (order: Order) => void;
};

function Orders({ onRegisterSale }: OrdersProps) {
  const [orders, setOrders] = useState<Order[]>(() => loadOrders());
  const [clients] = useState<Client[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('nexora-clients') || '[]');
    } catch {
      return [];
    }
  });
  const [products] = useState<Product[]>(() => loadProducts());

  const [clientId, setClientId] = useState('');
  const [productId, setProductId] = useState('');
  const [description, setDescription] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unitPrice, setUnitPrice] = useState('');
  const [orderDate, setOrderDate] = useState(today());
  const [deliveryDate, setDeliveryDate] = useState('');
  const [notes, setNotes] = useState('');
  const [editingId, setEditingId] = useState('');

  const [statusFilter, setStatusFilter] = useState('Todas');
  const [clientFilter, setClientFilter] = useState('');

  useEffect(() => {
    saveOrders(orders);
  }, [orders]);

  const total = roundMoney(Math.max(0, Number(quantity) * Number(unitPrice)));

  function chooseProduct(id: string) {
    setProductId(id);
    const product = products.find((p) => p.id === id);
    if (product) {
      setDescription(product.name);
      setUnitPrice(String(product.price).replace('.', ','));
    }
  }

  function saveOrder() {
    const client = clients.find((c) => c.id === clientId);
    if (!client) {
      alert('Selecione um cliente.');
      return;
    }
    if (!description.trim()) {
      alert('Informe a descrição da encomenda.');
      return;
    }
    if (!Number.isFinite(total) || Number(quantity) <= 0 || Number(unitPrice) <= 0) {
      alert('Informe uma quantidade e um preço válidos.');
      return;
    }
    if (!orderDate) {
      alert('Informe a data do pedido.');
      return;
    }

    const now = new Date().toISOString();
    if (editingId) {
      const updated = orders.map((o) =>
        o.id === editingId
          ? {
              ...o,
              clientId: client.id,
              clientName: client.name,
              productId: productId || undefined,
              description: description.trim(),
              quantity: Number(quantity),
              unitPrice: roundMoney(Number(unitPrice)),
              total,
              orderDate,
              deliveryDate,
              notes: notes.trim(),
              updatedAt: now,
            }
          : o
      );
      setOrders(updated);
      enqueueSyncOperation('encomenda', 'editar', editingId, `${client.name} — ${description.trim()}`);
      alert('Encomenda atualizada.');
    } else {
      const order: Order = {
        id: crypto.randomUUID(),
        clientId: client.id,
        clientName: client.name,
        productId: productId || undefined,
        description: description.trim(),
        quantity: Number(quantity),
        unitPrice: roundMoney(Number(unitPrice)),
        total,
        orderDate,
        deliveryDate,
        status: 'Pendente',
        notes: notes.trim(),
        createdAt: now,
        updatedAt: now,
      };
      setOrders([order, ...orders]);
      enqueueSyncOperation('encomenda', 'criar', order.id, `${client.name} — ${description.trim()}`);
      alert('Encomenda registrada com status Pendente.');
    }

    setClientId('');
    setProductId('');
    setDescription('');
    setQuantity('1');
    setUnitPrice('');
    setOrderDate(today());
    setDeliveryDate('');
    setNotes('');
    setEditingId('');
  }

  function startEditing(order: Order) {
    setEditingId(order.id);
    setClientId(order.clientId);
    setProductId(order.productId || '');
    setDescription(order.description);
    setQuantity(String(order.quantity));
    setUnitPrice(String(order.unitPrice).replace('.', ','));
    setOrderDate(order.orderDate || today());
    setDeliveryDate(order.deliveryDate || '');
    setNotes(order.notes || '');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function cancelEditing() {
    setEditingId('');
    setClientId('');
    setProductId('');
    setDescription('');
    setQuantity('1');
    setUnitPrice('');
    setOrderDate(today());
    setDeliveryDate('');
    setNotes('');
  }

  function changeStatus(order: Order, status: OrderStatus) {
    setOrders(
      orders.map((o) =>
        o.id === order.id ? { ...o, status, updatedAt: new Date().toISOString() } : o
      )
    );
    enqueueSyncOperation('encomenda', 'editar', order.id, `${order.clientName} — ${order.description}`);
  }

  function deleteOrder(order: Order) {
    if (
      confirm(
        `Deseja realmente excluir a encomenda de ${order.clientName} — "${order.description}"?`
      )
    ) {
      setOrders(orders.filter((o) => o.id !== order.id));
      enqueueSyncOperation('encomenda', 'excluir', order.id, `${order.clientName} — ${order.description}`);
      if (editingId === order.id) cancelEditing();
    }
  }

  const filtered = orders.filter((o) => {
    if (statusFilter !== 'Todas' && o.status !== statusFilter) return false;
    if (clientFilter && o.clientId !== clientFilter) return false;
    return true;
  });

  const openCount = orders.filter((o) => o.status !== 'Entregue' && o.status !== 'Cancelado').length;
  const openTotal = orders
    .filter((o) => o.status !== 'Entregue' && o.status !== 'Cancelado')
    .reduce((sum, o) => sum + Number(o.total || 0), 0);

  return (
    <div>
      <section style={{ background: '#fff', padding: 22, borderRadius: 12, marginBottom: 22 }}>
        <h2>{editingId ? 'Editar encomenda' : 'Registrar encomenda'}</h2>
        <p style={{ color: '#64748b', marginBottom: 16 }}>
          Registre o pedido do cliente e acompanhe o andamento. A encomenda
          não vira venda sozinha: quando entregar, use “Registrar como venda”.
        </p>

        <label>Cliente *</label>
        <select
          style={fieldStyle}
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
        >
          <option value="">Selecione um cliente</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>

        {products.length > 0 && (
          <>
            <label>Produto cadastrado (opcional)</label>
            <select
              style={fieldStyle}
              value={productId}
              onChange={(e) => chooseProduct(e.target.value)}
            >
              <option value="">— Escrever descrição livre —</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} — {money(p.price)}
                </option>
              ))}
            </select>
          </>
        )}

        <label>Descrição da encomenda *</label>
        <input
          style={fieldStyle}
          value={description}
          onChange={(e) => {
            setDescription(e.target.value);
            setProductId('');
          }}
          placeholder="Ex.: 2 camisas polo tamanho G"
        />

        <label>Quantidade</label>
        <input
          style={fieldStyle}
          type="number"
          min="1"
          step="1"
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
        />

        <label>Preço unitário (R$)</label>
        <input
          style={fieldStyle}
          type="number"
          min="0.01"
          step="0.01"
          value={unitPrice}
          onChange={(e) => setUnitPrice(e.target.value)}
          placeholder="0,00"
        />

        <div style={{ background: '#f3f6fa', padding: 15, borderRadius: 8, marginBottom: 18 }}>
          <strong>Total da encomenda: {money(total)}</strong>
        </div>

        <label>Data do pedido</label>
        <input
          style={fieldStyle}
          type="date"
          value={orderDate}
          onChange={(e) => setOrderDate(e.target.value)}
        />

        <label>Data prevista de entrega (opcional)</label>
        <input
          style={fieldStyle}
          type="date"
          value={deliveryDate}
          onChange={(e) => setDeliveryDate(e.target.value)}
        />

        <label>Observações</label>
        <textarea
          style={fieldStyle}
          rows={2}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Detalhes do pedido (opcional)"
        />

        <button className="new-sale" onClick={saveOrder}>
          {editingId ? 'Salvar alterações' : 'Registrar encomenda'}
        </button>
        {editingId && (
          <button onClick={cancelEditing} style={{ marginLeft: 10, padding: 11, cursor: 'pointer' }}>
            Cancelar
          </button>
        )}
      </section>

      <section style={{ background: '#fff', padding: 22, borderRadius: 12 }}>
        <h2>Encomendas ({orders.length})</h2>
        <p style={{ color: '#64748b', marginBottom: 16 }}>
          Em aberto: <strong>{openCount}</strong> encomenda(s), total de{' '}
          <strong>{money(openTotal)}</strong>.
        </p>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
          <select
            style={{ padding: 11, border: '1px solid #d5d9e2', borderRadius: 8 }}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="Todas">Todos os status</option>
            {ORDER_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select
            style={{ padding: 11, border: '1px solid #d5d9e2', borderRadius: 8 }}
            value={clientFilter}
            onChange={(e) => setClientFilter(e.target.value)}
          >
            <option value="">Todos os clientes</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        {filtered.length === 0 ? (
          <p>Nenhuma encomenda neste filtro.</p>
        ) : (
          filtered.map((order) => (
            <div
              key={order.id}
              style={{ borderTop: '1px solid #e5e7eb', padding: '16px 0' }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div>
                  <strong>{order.clientName}</strong>
                  <p>{order.description}</p>
                  <p>
                    {order.quantity} × {money(order.unitPrice)} — Total:{' '}
                    <strong>{money(order.total)}</strong>
                  </p>
                  <p style={{ color: '#64748b' }}>
                    Pedido em {order.orderDate ? new Date(order.orderDate + 'T12:00:00').toLocaleDateString('pt-BR') : '—'}
                    {order.deliveryDate
                      ? ` · Entrega prevista: ${new Date(order.deliveryDate + 'T12:00:00').toLocaleDateString('pt-BR')}`
                      : ''}
                  </p>
                  {order.notes && <p style={{ color: '#64748b' }}>{order.notes}</p>}
                </div>
                <strong style={{ color: statusColor[order.status] }}>{order.status}</strong>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  Status:
                  <select
                    value={order.status}
                    onChange={(e) => changeStatus(order, e.target.value as OrderStatus)}
                    style={{ padding: 8, border: '1px solid #d5d9e2', borderRadius: 8 }}
                  >
                    {ORDER_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </label>
                {order.status !== 'Cancelado' && (
                  <button onClick={() => onRegisterSale(order)}>
                    Registrar como venda
                  </button>
                )}
                <button onClick={() => startEditing(order)}>Editar</button>
                <button onClick={() => deleteOrder(order)}>Excluir</button>
              </div>
            </div>
          ))
        )}
      </section>
    </div>
  );
}

export default Orders;
