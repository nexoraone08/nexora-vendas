import { useState } from 'react';

type Sale = {
  id: string;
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
};

function readSales(): Sale[] {
  try {
    return JSON.parse(localStorage.getItem('nexora-sales') || '[]');
  } catch {
    return [];
  }
}

const money = (value: number) =>
  Number(value || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });

function SalesHistory() {
  const [sales] = useState<Sale[]>(readSales);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('Todas');
  const [period, setPeriod] = useState('Todos');
  const [expanded, setExpanded] = useState('');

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
          <p>Consulte e acompanhe todas as vendas registradas.</p>
        </div>
      </header>

      <section style={{ background: '#fff', padding: 20, borderRadius: 12, marginBottom: 20 }}>
        <label>Pesquisar cliente ou produto</label>
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Digite um nome ou descrição..."
          style={{ width: '100%', padding: 12, margin: '8px 0 16px', border: '1px solid #d5d9e2', borderRadius: 8, boxSizing: 'border-box' }}
        />

        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 180px' }}>
            <label>Situação</label>
            <select value={status} onChange={e => setStatus(e.target.value)}
              style={{ width: '100%', padding: 11, marginTop: 6, border: '1px solid #d5d9e2', borderRadius: 8 }}>
              <option>Todas</option>
              <option>Paga</option>
              <option>Parcial</option>
              <option>Pendente</option>
            </select>
          </div>

          <div style={{ flex: '1 1 180px' }}>
            <label>Período</label>
            <select value={period} onChange={e => setPeriod(e.target.value)}
              style={{ width: '100%', padding: 11, marginTop: 6, border: '1px solid #d5d9e2', borderRadius: 8 }}>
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
        <section style={{ background: '#fff', padding: 28, borderRadius: 12, textAlign: 'center' }}>
          <h3>Nenhuma venda encontrada</h3>
          <p style={{ color: '#64748b' }}>Tente alterar a pesquisa ou os filtros.</p>
        </section>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {ordered.map(sale => (
            <section key={sale.id} style={{ background: '#fff', padding: 18, borderRadius: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div>
                  <strong>{sale.clientName}</strong>
                  <p style={{ margin: '5px 0', color: '#64748b' }}>{sale.description}</p>
                  <small style={{ color: '#64748b' }}>
                    {new Date(sale.createdAt).toLocaleString('pt-BR')}
                  </small>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <strong>{money(sale.total)}</strong>
                  <p style={{ margin: '5px 0', fontSize: 13, color: sale.status === 'Paga' ? '#16834a' : '#b45309' }}>
                    {sale.status}
                  </p>
                </div>
              </div>

              <button
                onClick={() => setExpanded(expanded === sale.id ? '' : sale.id)}
                style={{ marginTop: 12, padding: '9px 13px', border: '1px solid #d5d9e2', borderRadius: 8, background: '#f8fafc', cursor: 'pointer' }}
              >
                {expanded === sale.id ? 'Ocultar detalhes' : 'Ver detalhes'}
              </button>

              {expanded === sale.id && (
                <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid #e2e8f0', display: 'grid', gap: 9 }}>
                  <div>Quantidade: <strong>{sale.quantity}</strong></div>
                  <div>Preço unitário: <strong>{money(sale.unitPrice)}</strong></div>
                  <div>Forma de pagamento inicial: <strong>{sale.paymentMethod || 'Não informada'}</strong></div>
                  <div>Total da venda: <strong>{money(sale.total)}</strong></div>
                  <div>Total recebido: <strong>{money(sale.received)}</strong></div>
                  <div>Saldo pendente: <strong>{money(sale.balance)}</strong></div>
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
