import { useState } from 'react';
import { enqueueSyncOperation } from './nexoraData';

type Sale = {
  id: string;
  clientId?: string;
  clientName: string;
  description: string;
  quantity: number;
  unitPrice: number;
  total: number;
  received: number;
  balance: number;
  paymentMethod: string;
  status: string;
  createdAt: string;
  cancelledAt?: string;
};

type Receipt = {
  allocations: {
    saleId: string;
    amount: number;
  }[];
};

function readStorage<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback;
  } catch {
    return fallback;
  }
}

const money = (value: number) =>
  Number(value || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });

function SalesHistory() {
  const [sales, setSales] = useState<Sale[]>(() =>
    readStorage('nexora-sales', [])
  );

  const receipts = readStorage<Receipt[]>('nexora-receipts', []);

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('Todas');
  const [period, setPeriod] = useState('Todos');
  const [expanded, setExpanded] = useState('');
  const [editing, setEditing] = useState('');
  const [description, setDescription] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unitPrice, setUnitPrice] = useState('');

  function hasReceipt(sale: Sale) {
    return Number(sale.received || 0) > 0 ||
      receipts.some(receipt =>
        receipt.allocations?.some(item =>
          item.saleId === sale.id && Number(item.amount) > 0
        )
      );
  }

  function saveSales(updated: Sale[]) {
    setSales(updated);
    localStorage.setItem('nexora-sales', JSON.stringify(updated));
  }

  function startEditing(sale: Sale) {
    if (sale.status === 'Cancelada' || hasReceipt(sale)) {
      alert('Esta venda possui recebimentos ou já foi cancelada. Não é possível editá-la.');
      return;
    }

    setEditing(sale.id);
    setDescription(sale.description);
    setQuantity(String(sale.quantity));
    setUnitPrice(String(sale.unitPrice));
  }

  function saveEdit(sale: Sale) {
    if (hasReceipt(sale) || sale.status === 'Cancelada') {
      alert('Esta venda não pode mais ser alterada.');
      setEditing('');
      return;
    }

    const qty = Number(quantity);
    const price = Number(unitPrice.replace(',', '.'));

    if (!description.trim() || !Number.isFinite(qty) || qty <= 0 ||
        !Number.isFinite(price) || price <= 0) {
      alert('Informe uma descrição, quantidade e preço válidos.');
      return;
    }

    const total = Math.round(qty * price * 100) / 100;
    // Saldo = total − recebido (nunca só o total): protege dados antigos
    // ou corrompidos que escapem da trava de edição com recebimento.
    const newBalance = Math.max(0, Math.round((total - Number(sale.received || 0)) * 100) / 100);

    const updated = sales.map(item =>
      item.id === sale.id
        ? {
            ...item,
            description: description.trim(),
            quantity: qty,
            unitPrice: Math.round(price * 100) / 100,
            total,
            balance: newBalance,
            status: newBalance === 0 ? 'Paga' : Number(sale.received || 0) > 0 ? 'Parcial' : 'Pendente',
          }
        : item
    );

    saveSales(updated);
    setEditing('');
    enqueueSyncOperation('venda', 'editar', sale.id, `${sale.clientName} — ${description.trim()}`);
    alert('Venda atualizada com sucesso!');
  }

  function cancelSale(sale: Sale) {
    if (hasReceipt(sale) || sale.status === 'Cancelada') {
      alert('Esta venda possui recebimentos ou já foi cancelada. Não é possível cancelá-la por aqui.');
      return;
    }

    const confirmed = window.confirm(
      'Deseja realmente cancelar esta venda? Ela continuará no histórico, mas será marcada como Cancelada.'
    );

    if (!confirmed) return;

    const updated = sales.map(item =>
      item.id === sale.id
        ? {
            ...item,
            status: 'Cancelada',
            cancelledAt: new Date().toISOString(),
            balance: 0,
          }
        : item
    );

    saveSales(updated);
    setExpanded('');
    enqueueSyncOperation('venda', 'editar', sale.id, `${sale.clientName} — ${sale.description} (cancelada)`);
    alert('Venda cancelada com sucesso!');
  }

  const filtered = sales.filter(sale => {
    const term = search.toLowerCase();

    const matchesSearch =
      (sale.clientName || '').toLowerCase().includes(term) ||
      (sale.description || '').toLowerCase().includes(term);

    const matchesStatus = status === 'Todas' || sale.status === status;

    const date = new Date(sale.createdAt);
    const now = new Date();

    const matchesPeriod =
      period === 'Todos' ||
      (period === 'Este mês' &&
        date.getMonth() === now.getMonth() &&
        date.getFullYear() === now.getFullYear()) ||
      (period === 'Hoje' &&
        date.toDateString() === now.toDateString());

    return matchesSearch && matchesStatus && matchesPeriod;
  });

  const ordered = [...filtered].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );

  return (
    <div>
      <header className="topbar">
        <div>
          <h1>Histórico de vendas</h1>
          <p>Consulte, edite e acompanhe suas vendas.</p>
        </div>
      </header>

      <section style={{
        background: '#fff',
        padding: 20,
        borderRadius: 12,
        marginBottom: 20
      }}>
        <label>Pesquisar cliente ou produto</label>
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Digite um nome ou descrição..."
          style={{
            width: '100%',
            padding: 12,
            margin: '8px 0 16px',
            border: '1px solid #d5d9e2',
            borderRadius: 8,
            boxSizing: 'border-box'
          }}
        />

        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 180px' }}>
            <label>Situação</label>
            <select
              value={status}
              onChange={e => setStatus(e.target.value)}
              style={{
                width: '100%',
                padding: 11,
                marginTop: 6,
                border: '1px solid #d5d9e2',
                borderRadius: 8
              }}
            >
              <option>Todas</option>
              <option>Paga</option>
              <option>Parcial</option>
              <option>Pendente</option>
              <option>Cancelada</option>
            </select>
          </div>

          <div style={{ flex: '1 1 180px' }}>
            <label>Período</label>
            <select
              value={period}
              onChange={e => setPeriod(e.target.value)}
              style={{
                width: '100%',
                padding: 11,
                marginTop: 6,
                border: '1px solid #d5d9e2',
                borderRadius: 8
              }}
            >
              <option>Todos</option>
              <option>Hoje</option>
              <option>Este mês</option>
            </select>
          </div>
        </div>
      </section>

      <div style={{ marginBottom: 12, color: '#64748b' }}>
        {ordered.length} venda(s) encontrada(s)
      </div>

      {ordered.length === 0 ? (
        <section style={{
          background: '#fff',
          padding: 28,
          borderRadius: 12,
          textAlign: 'center'
        }}>
          <h3>Nenhuma venda encontrada</h3>
          <p style={{ color: '#64748b' }}>
            Tente alterar a pesquisa ou os filtros.
          </p>
        </section>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {ordered.map(sale => (
            <section
              key={sale.id}
              style={{ background: '#fff', padding: 18, borderRadius: 12 }}
            >
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap'
              }}>
                <div>
                  <strong>{sale.clientName}</strong>
                  <p style={{ margin: '5px 0', color: '#64748b' }}>
                    {sale.description}
                  </p>
                  <small style={{ color: '#64748b' }}>
                    {new Date(sale.createdAt).toLocaleString('pt-BR')}
                  </small>
                </div>

                <div style={{ textAlign: 'right' }}>
                  <strong>{money(sale.total)}</strong>
                  <p style={{
                    margin: '5px 0',
                    fontSize: 13,
                    color: sale.status === 'Paga' ? '#16834a'
                      : sale.status === 'Cancelada' ? '#dc2626' : '#b45309'
                  }}>
                    {sale.status}
                  </p>
                </div>
              </div>

              <button
                onClick={() => setExpanded(expanded === sale.id ? '' : sale.id)}
                style={{
                  marginTop: 12,
                  padding: '9px 13px',
                  border: '1px solid #d5d9e2',
                  borderRadius: 8,
                  background: '#f8fafc',
                  cursor: 'pointer'
                }}
              >
                {expanded === sale.id ? 'Ocultar detalhes' : 'Ver detalhes'}
              </button>

              {expanded === sale.id && (
                <div style={{
                  marginTop: 16,
                  paddingTop: 14,
                  borderTop: '1px solid #e2e8f0',
                  display: 'grid',
                  gap: 9
                }}>
                  {editing === sale.id ? (
                    <>
                      <label>Descrição</label>
                      <input
                        value={description}
                        onChange={e => setDescription(e.target.value)}
                        style={{ padding: 10, border: '1px solid #d5d9e2', borderRadius: 8 }}
                      />

                      <label>Quantidade</label>
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={quantity}
                        onChange={e => setQuantity(e.target.value)}
                        style={{ padding: 10, border: '1px solid #d5d9e2', borderRadius: 8 }}
                      />

                      <label>Preço unitário (R$)</label>
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={unitPrice}
                        onChange={e => setUnitPrice(e.target.value)}
                        style={{ padding: 10, border: '1px solid #d5d9e2', borderRadius: 8 }}
                      />

                      <strong>
                        Novo total: {money(
                          Math.round(
                            Math.max(0, Number(quantity) || 0) *
                            Math.max(0, Number(unitPrice.replace(',', '.')) || 0) * 100
                          ) / 100
                        )}
                      </strong>

                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button onClick={() => saveEdit(sale)}>
                          Salvar alterações
                        </button>
                        <button onClick={() => setEditing('')}>
                          Desistir
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div>Quantidade: <strong>{sale.quantity}</strong></div>
                      <div>Preço unitário: <strong>{money(sale.unitPrice)}</strong></div>
                      <div>Forma de pagamento inicial: <strong>{sale.paymentMethod || 'Não informada'}</strong></div>
                      <div>Total da venda: <strong>{money(sale.total)}</strong></div>
                      <div>Total recebido: <strong>{money(sale.received)}</strong></div>
                      <div>Saldo pendente: <strong>{money(sale.balance)}</strong></div>

                      {sale.status === 'Cancelada' ? (
                        <p style={{ color: '#dc2626' }}>
                          Venda cancelada
                        </p>
                      ) : hasReceipt(sale) ? (
                        <p style={{ color: '#b45309' }}>
                          Esta venda possui recebimentos e está protegida contra edição e cancelamento.
                        </p>
                      ) : (
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          <button onClick={() => startEditing(sale)}>
                            Editar venda
                          </button>
                          <button
                            onClick={() => cancelSale(sale)}
                            style={{ color: '#dc2626' }}
                          >
                            Cancelar venda
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

export default SalesHistory;
