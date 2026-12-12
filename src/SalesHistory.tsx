import { useState } from 'react';
import { enqueueSyncOperation } from './nexoraData';
import Card from './components/Card';
import Button from './components/Button';
import Badge, { saleBadgeTone } from './components/Badge';
import { showToast } from './components/Toast';
import { IconSales } from './icons';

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
      showToast('Esta venda possui recebimentos ou já foi cancelada. Não é possível editá-la.', 'error');
      return;
    }

    setEditing(sale.id);
    setDescription(sale.description);
    setQuantity(String(sale.quantity));
    setUnitPrice(String(sale.unitPrice));
  }

  function saveEdit(sale: Sale) {
    if (hasReceipt(sale) || sale.status === 'Cancelada') {
      showToast('Esta venda não pode mais ser alterada.', 'error');
      setEditing('');
      return;
    }

    const qty = Number(quantity);
    const price = Number(unitPrice.replace(',', '.'));

    if (!description.trim() || !Number.isFinite(qty) || qty <= 0 ||
        !Number.isFinite(price) || price <= 0) {
      showToast('Informe uma descrição, quantidade e preço válidos.', 'error');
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
    showToast('Venda atualizada com sucesso!', 'success');
  }

  function cancelSale(sale: Sale) {
    if (hasReceipt(sale) || sale.status === 'Cancelada') {
      showToast('Esta venda possui recebimentos ou já foi cancelada. Não é possível cancelá-la por aqui.', 'error');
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
    showToast('Venda cancelada com sucesso!', 'success');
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
    <div className="nx-page">
      <header className="topbar">
        <div>
          <h1>Histórico de vendas</h1>
          <p>Consulte, edite e acompanhe suas vendas.</p>
        </div>
      </header>

      <Card>
        <div className="nx-field">
          <label htmlFor="history-search">Pesquisar cliente ou produto</label>
          <input
            id="history-search"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Digite um nome ou descrição..."
          />
        </div>

        <div className="nx-form-grid">
          <div className="nx-field">
            <label htmlFor="history-status">Situação</label>
            <select id="history-status" value={status} onChange={e => setStatus(e.target.value)}>
              <option>Todas</option>
              <option>Paga</option>
              <option>Parcial</option>
              <option>Pendente</option>
              <option>Cancelada</option>
            </select>
          </div>
          <div className="nx-field">
            <label htmlFor="history-period">Período</label>
            <select id="history-period" value={period} onChange={e => setPeriod(e.target.value)}>
              <option>Todos</option>
              <option>Hoje</option>
              <option>Este mês</option>
            </select>
          </div>
        </div>
      </Card>

      <div className="nx-result-count">
        {ordered.length} venda(s) encontrada(s)
      </div>

      {ordered.length === 0 ? (
        <Card>
          <div className="nx-empty">
            <IconSales size={28} />
            <strong>Nenhuma venda encontrada</strong>
            <p>Tente alterar a pesquisa ou os filtros.</p>
          </div>
        </Card>
      ) : (
        <div className="nx-list">
          {ordered.map(sale => (
            <section key={sale.id} className="nx-card">
              <div className="nx-list-item" style={{ border: 'none', boxShadow: 'none', padding: 0 }}>
                <div className="nx-avatar" aria-hidden="true">
                  {(sale.clientName || '?').trim().charAt(0).toUpperCase()}
                </div>
                <div className="nx-list-main">
                  <div className="nx-list-title">
                    <strong>{sale.clientName}</strong>
                    <Badge tone={saleBadgeTone(sale.status)}>{sale.status}</Badge>
                  </div>
                  <p>{sale.description}</p>
                  <small>{new Date(sale.createdAt).toLocaleString('pt-BR')}</small>
                </div>
                <div className="nx-list-right">
                  <span className="nx-list-value">{money(sale.total)}</span>
                  <span className="nx-result-count">Saldo: {money(sale.balance)}</span>
                </div>
              </div>

              <div className="nx-actions" style={{ marginTop: 14 }}>
                <Button variant="secondary" size="small" onClick={() => setExpanded(expanded === sale.id ? '' : sale.id)}>
                  {expanded === sale.id ? 'Ocultar detalhes' : 'Ver detalhes'}
                </Button>
              </div>

              {expanded === sale.id && (
                editing === sale.id ? (
                  <div className="nx-detail-grid" style={{ display: 'block' }}>
                    <div className="nx-form-grid">
                      <div className="nx-field nx-field-wide">
                        <label htmlFor={`edit-desc-${sale.id}`}>Descrição</label>
                        <input id={`edit-desc-${sale.id}`} value={description} onChange={e => setDescription(e.target.value)} />
                      </div>
                      <div className="nx-field">
                        <label htmlFor={`edit-qty-${sale.id}`}>Quantidade</label>
                        <input id={`edit-qty-${sale.id}`} type="number" min="0.01" step="0.01" value={quantity} onChange={e => setQuantity(e.target.value)} />
                      </div>
                      <div className="nx-field">
                        <label htmlFor={`edit-price-${sale.id}`}>Preço unitário (R$)</label>
                        <input id={`edit-price-${sale.id}`} type="number" min="0.01" step="0.01" value={unitPrice} onChange={e => setUnitPrice(e.target.value)} />
                      </div>
                    </div>
                    <div className="nx-summary-box">
                      <span>Novo total</span>
                      <strong>
                        {money(
                          Math.round(
                            Math.max(0, Number(quantity) || 0) *
                            Math.max(0, Number(unitPrice.replace(',', '.')) || 0) * 100
                          ) / 100
                        )}
                      </strong>
                    </div>
                    <div className="nx-actions">
                      <Button variant="primary" size="small" onClick={() => saveEdit(sale)}>Salvar alterações</Button>
                      <Button variant="secondary" size="small" onClick={() => setEditing('')}>Desistir</Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="nx-detail-grid">
                      <div>Quantidade: <strong>{sale.quantity}</strong></div>
                      <div>Preço unitário: <strong>{money(sale.unitPrice)}</strong></div>
                      <div>Forma de pagamento inicial: <strong>{sale.paymentMethod || 'Não informada'}</strong></div>
                      <div>Total da venda: <strong>{money(sale.total)}</strong></div>
                      <div>Total recebido: <strong>{money(sale.received)}</strong></div>
                      <div>Saldo pendente: <strong>{money(sale.balance)}</strong></div>
                    </div>

                    {sale.status === 'Cancelada' ? (
                      <div className="nx-info-box nx-info-warning" style={{ marginTop: 14, marginBottom: 0 }}>
                        Venda cancelada
                      </div>
                    ) : hasReceipt(sale) ? (
                      <div className="nx-info-box nx-info-warning" style={{ marginTop: 14, marginBottom: 0 }}>
                        Esta venda possui recebimentos e está protegida contra edição e cancelamento.
                      </div>
                    ) : (
                      <div className="nx-actions" style={{ marginTop: 14 }}>
                        <Button variant="secondary" size="small" onClick={() => startEditing(sale)}>Editar venda</Button>
                        <Button variant="danger" size="small" onClick={() => cancelSale(sale)}>Cancelar venda</Button>
                      </div>
                    )}
                  </>
                )
              )}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

export default SalesHistory;
