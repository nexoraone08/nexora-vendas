// Encomendas do NEXORA VENDAS (v4).
// Registro de pedidos com cliente, descrição, quantidade, preço/total,
// data do pedido, entrega prevista e andamento por status.
// "Registrar como venda" só abre a Nova venda já preenchida — não cria
// venda automaticamente. Ao registrar, a venda vincula a encomenda
// (saleId) e marca Entregue, para não gerar venda duplicada (v8.8).

import { useEffect, useState } from 'react';
import {
  loadOrders,
  saveOrders,
  loadProducts,
  roundMoney,
  parseDecimalInput,
  formatDecimalInput,
  money,
  enqueueSyncOperation,
  ORDER_STATUSES,
  readStorage,
  type Order,
  type OrderStatus,
  type Product,
} from './nexoraData';
import { showToast } from './components/Toast';

type Client = {
  id: string;
  name: string;
  phone?: string;
};

const today = () => new Date().toISOString().slice(0, 10);

const statusBadge: Record<OrderStatus, string> = {
  Pendente: 'nx-badge nx-badge--warning',
  'Em preparo': 'nx-badge nx-badge--info',
  'Pronto para entrega': 'nx-badge nx-badge--info',
  Entregue: 'nx-badge nx-badge--success',
  Cancelado: 'nx-badge nx-badge--neutral',
};

type OrdersProps = {
  onRegisterSale: (order: Order) => void;
};

function Orders({ onRegisterSale }: OrdersProps) {
  const [orders, setOrders] = useState<Order[]>(() => loadOrders());
  const [clients] = useState<Client[]>(() => {
    try {
      return readStorage('nexora-clients', []);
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

  const total = roundMoney(Math.max(0, (parseDecimalInput(quantity) || 0) * (parseDecimalInput(unitPrice) || 0)));

  function chooseProduct(id: string) {
    setProductId(id);
    const product = products.find((p) => p.id === id);
    if (product) {
      setDescription(product.name);
      setUnitPrice(formatDecimalInput(product.price));
    }
  }

  function saveOrder() {
    const client = clients.find((c) => c.id === clientId);
    if (!client) {
      showToast('Selecione um cliente.', 'error');
      return;
    }
    if (!description.trim()) {
      showToast('Informe a descrição da encomenda.', 'error');
      return;
    }
    if (!Number.isFinite(total) || !(parseDecimalInput(quantity) > 0) || !(parseDecimalInput(unitPrice) > 0)) {
      showToast('Informe uma quantidade e um preço válidos.', 'error');
      return;
    }
    if (!orderDate) {
      showToast('Informe a data do pedido.', 'error');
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
              quantity: parseDecimalInput(quantity),
              unitPrice: roundMoney(parseDecimalInput(unitPrice)),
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
      showToast('Encomenda atualizada.', 'success');
    } else {
      const order: Order = {
        id: crypto.randomUUID(),
        clientId: client.id,
        clientName: client.name,
        productId: productId || undefined,
        description: description.trim(),
        quantity: parseDecimalInput(quantity),
        unitPrice: roundMoney(parseDecimalInput(unitPrice)),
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
      showToast('Encomenda registrada com status Pendente.', 'success');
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
    setUnitPrice(formatDecimalInput(order.unitPrice));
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
    <div className="nx-page">
      <h2 className="nx-page-title">Encomendas</h2>
      <p className="nx-page-sub">
        Registre o pedido do cliente e acompanhe o andamento. A encomenda
        não vira venda sozinha: quando entregar, use “Registrar como venda”.
      </p>

      <section className="nx-section">
        <h3 className="nx-section-title">{editingId ? 'Editar encomenda' : 'Registrar encomenda'}</h3>

        <div className="nx-form-grid">
          <div>
            <label className="nx-label" htmlFor="order-client">Cliente *</label>
            <select
              id="order-client"
              className="nx-input"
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
          </div>

          {products.length > 0 && (
            <div>
              <label className="nx-label" htmlFor="order-product">Produto cadastrado (opcional)</label>
              <select
                id="order-product"
                className="nx-input"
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
            </div>
          )}

          <div>
            <label className="nx-label" htmlFor="order-description">Descrição da encomenda *</label>
            <input
              id="order-description"
              className="nx-input"
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
                setProductId('');
              }}
              placeholder="Ex.: 2 camisas polo tamanho G"
            />
          </div>

          <div>
            <label className="nx-label" htmlFor="order-quantity">Quantidade</label>
            <input
              id="order-quantity"
              className="nx-input"
              type="number"
              min="1"
              step="1"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
          </div>

          <div>
            <label className="nx-label" htmlFor="order-unit-price">Preço unitário (R$)</label>
            <input
              id="order-unit-price"
              className="nx-input"
              type="text"
              inputMode="decimal"
              value={unitPrice}
              onChange={(e) => setUnitPrice(e.target.value)}
              placeholder="0,00"
            />
          </div>

          <div>
            <label className="nx-label" htmlFor="order-date">Data do pedido</label>
            <input
              id="order-date"
              className="nx-input"
              type="date"
              value={orderDate}
              onChange={(e) => setOrderDate(e.target.value)}
            />
          </div>

          <div>
            <label className="nx-label" htmlFor="order-delivery-date">Data prevista de entrega (opcional)</label>
            <input
              id="order-delivery-date"
              className="nx-input"
              type="date"
              value={deliveryDate}
              onChange={(e) => setDeliveryDate(e.target.value)}
            />
          </div>

          <div>
            <label className="nx-label" htmlFor="order-notes">Observações</label>
            <textarea
              id="order-notes"
              className="nx-input"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Detalhes do pedido (opcional)"
            />
          </div>
        </div>

        <div className="nx-info-box">
          <span className="nx-strong">Total da encomenda: {money(total)}</span>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button className="nx-btn nx-btn-primary" onClick={saveOrder}>
            {editingId ? 'Salvar alterações' : 'Registrar encomenda'}
          </button>
          {editingId && (
            <button className="nx-btn nx-btn-ghost" onClick={cancelEditing}>
              Cancelar
            </button>
          )}
        </div>
      </section>

      <section className="nx-section">
        <h3 className="nx-section-title">Encomendas ({orders.length})</h3>
        <p className="nx-muted">
          Em aberto: <span className="nx-strong">{openCount}</span> encomenda(s), total de{' '}
          <span className="nx-strong">{money(openTotal)}</span>.
        </p>

        <div className="nx-form-grid">
          <div>
            <label className="nx-label" htmlFor="order-status-filter">Status</label>
            <select
              id="order-status-filter"
              className="nx-input"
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
          </div>
          <div>
            <label className="nx-label" htmlFor="order-client-filter">Cliente</label>
            <select
              id="order-client-filter"
              className="nx-input"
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
        </div>

        {filtered.length === 0 ? (
          <p className="nx-muted">Nenhuma encomenda neste filtro.</p>
        ) : (
          <div className="nx-list">
            {filtered.map((order) => (
              <div key={order.id} className="nx-list-item">
                <div style={{ flex: 1, minWidth: 220 }}>
                  <strong>{order.clientName}</strong>{' '}
                  <span className={statusBadge[order.status]}>{order.status}</span>
                  <p>{order.description}</p>
                  <p>
                    {order.quantity} × {money(order.unitPrice)} — Total:{' '}
                    <span className="nx-strong">{money(order.total)}</span>
                  </p>
                  <p className="nx-muted">
                    Pedido em {order.orderDate ? new Date(order.orderDate + 'T12:00:00').toLocaleDateString('pt-BR') : '—'}
                    {order.deliveryDate
                      ? ` · Entrega prevista: ${new Date(order.deliveryDate + 'T12:00:00').toLocaleDateString('pt-BR')}`
                      : ''}
                  </p>
                  {order.notes && <p className="nx-muted">{order.notes}</p>}

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <label className="nx-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      Status:
                      <select
                        className="nx-input"
                        value={order.status}
                        onChange={(e) => changeStatus(order, e.target.value as OrderStatus)}
                      >
                        {ORDER_STATUSES.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </label>
                    {order.status !== 'Cancelado' && !order.saleId && (
                      <button className="nx-btn nx-btn-primary nx-btn-sm" onClick={() => onRegisterSale(order)}>
                        Registrar como venda
                      </button>
                    )}
                    {order.saleId && (
                      <span className="nx-badge nx-badge--success">Venda já registrada</span>
                    )}
                    <button className="nx-btn nx-btn-ghost nx-btn-sm" onClick={() => startEditing(order)}>Editar</button>
                    <button className="nx-btn nx-btn-danger nx-btn-sm" onClick={() => deleteOrder(order)}>Excluir</button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export default Orders;
