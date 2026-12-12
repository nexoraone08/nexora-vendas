
import { useState } from 'react';
import { loadCredits, clientCreditTotal, billingMessage, whatsappUrl, type Credit } from './nexoraData';
import { showToast } from './components/Toast';

type Client = {
  id: string;
  name: string;
  phone?: string;
  city?: string;
  locality?: string;
  neighborhood?: string;
};

type Sale = {
  id: string;
  clientId: string;
  clientName: string;
  description: string;
  quantity?: number;
  unitPrice?: number;
  total: number;
  received: number;
  balance: number;
  status: string;
  createdAt: string;
};

type Allocation = {
  saleId: string;
  description: string;
  amount: number;
};

type Receipt = {
  id: string;
  clientId: string;
  clientName: string;
  amount: number;
  method: string;
  mode: string;
  allocations: Allocation[];
  createdAt: string;
};

function readStorage<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

const money = (value: number) =>
  Number(value || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });

type Movement = {
  id: string;
  date: string;
  type: 'sale' | 'receipt';
  title: string;
  amount: number;
  details: string[];
};

function Statement() {
  const [clients] = useState<Client[]>(() =>
    readStorage('nexora-clients', [])
  );

  const [sales] = useState<Sale[]>(() =>
    readStorage('nexora-sales', [])
  );

  const [receipts] = useState<Receipt[]>(() =>
    readStorage('nexora-receipts', [])
  );

  const [credits] = useState<Credit[]>(() => loadCredits());

  const [search, setSearch] = useState('');
  // Cliente pré-selecionado quando se vem de Rotas ("Ver extrato").
  const [clientId, setClientId] = useState(() => {
    try {
      const pending = localStorage.getItem('nexora-statement-client');
      if (pending) {
        localStorage.removeItem('nexora-statement-client');
        return pending;
      }
    } catch {
      // Sem acesso ao armazenamento: abre sem pré-seleção.
    }
    return '';
  });

  const filteredClients = clients.filter(client =>
    client.name.toLowerCase().includes(search.toLowerCase()) ||
    (client.phone || '').includes(search)
  );

  const selectedClient = clients.find(client => client.id === clientId);

  const clientSales = sales.filter(
    sale => sale.clientId === clientId
  );

  const clientReceipts = receipts.filter(
    receipt => receipt.clientId === clientId
  );

  const activeClientSales = clientSales.filter(sale => sale.status !== 'Cancelada');

  const totalSales = activeClientSales.reduce(
    (sum, sale) => sum + Number(sale.total || 0), 0
  );

  const totalReceived = activeClientSales.reduce(
    (sum, sale) => sum + Number(sale.received || 0), 0
  );

  const totalPending = activeClientSales.reduce(
    (sum, sale) => sum + Number(sale.balance || 0), 0
  );

  const clientCredit = clientCreditTotal(credits, clientId);
  const clientCredits = credits.filter((c) => c.clientId === clientId);

  function chargeClient() {
    if (!selectedClient) return;
    if (totalPending <= 0) {
      showToast(`${selectedClient.name} não tem saldo em aberto.`, 'info');
      return;
    }
    const url = whatsappUrl(selectedClient.phone, billingMessage(selectedClient.name, totalPending));
    if (!url) {
      showToast(`${selectedClient.name} não tem telefone cadastrado. Cadastre o telefone em Clientes para cobrar pelo WhatsApp.`, 'error');
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  const movements: Movement[] = [
    ...clientSales.map(sale => {
      if (sale.status === 'Cancelada') {
        return {
          id: sale.id,
          date: sale.createdAt,
          type: 'sale' as const,
          title: 'Venda cancelada: ' + sale.description,
          amount: 0,
          details: ['Esta venda foi cancelada e não compõe os valores financeiros.'],
        };
      }

      const laterPayments = clientReceipts.reduce(
        (sum, receipt) =>
          sum + receipt.allocations
            .filter(item => item.saleId === sale.id)
            .reduce((subtotal, item) => subtotal + Number(item.amount || 0), 0),
        0
      );

      const initialPayment = Math.max(
        0,
        Number(sale.received || 0) - laterPayments
      );

      return {
        id: sale.id,
        date: sale.createdAt,
        type: 'sale' as const,
          title: 'Venda: ' + sale.description,
        amount: Number(sale.total || 0),
        details: [
          'Valor da venda: ' + money(sale.total),
          ...(initialPayment > 0
            ? ['Entrada na venda: ' + money(initialPayment)]
            : []),
          'Saldo atual desta venda: ' + money(sale.balance),
        ],
      };
    }),

    ...clientReceipts.map(receipt => ({
      id: receipt.id,
      date: receipt.createdAt,
      type: 'receipt' as const,
      title: receipt.method === 'Crédito' ? 'Crédito abatido' : 'Pagamento recebido',
      amount: Number(receipt.amount || 0),
      details: [
        'Forma de pagamento: ' + receipt.method,
        'Abatimentos:',
        ...receipt.allocations.map(
          item => item.description + ': ' + money(item.amount)
        ),
      ],
    })),
  ].sort(
    (a, b) =>
      new Date(b.date).getTime() - new Date(a.date).getTime()
  );

  return (
    <div className="nx-page">
      <header>
        <h2 className="nx-page-title">Extrato do cliente</h2>
        <p className="nx-page-sub">Consulte compras, pagamentos e dívidas de cada cliente.</p>
      </header>

      <section className="nx-section">
        <div className="nx-form-grid">
        <div>
        <label className="nx-label">Buscar cliente pelo nome ou telefone</label>
        <input
          value={search}
          onChange={e => {
            setSearch(e.target.value);
            setClientId('');
          }}
          placeholder="Digite o nome do cliente..."
          className="nx-input"
        />
        </div>
        <div>
        <label className="nx-label">Selecionar cliente</label>
        <select
          value={clientId}
          onChange={e => setClientId(e.target.value)}
          className="nx-input"
        >
          <option value="">Selecione um cliente</option>
          {filteredClients.map(client => (
            <option key={client.id} value={client.id}>
              {client.name}
            </option>
          ))}
        </select>
        </div>
        </div>
      </section>

      {selectedClient && (
        <>
          <section className="nx-section">
            <h3 className="nx-section-title">{selectedClient.name}</h3>
            {selectedClient.phone && <p className="nx-muted">{selectedClient.phone}</p>}
            {((selectedClient.locality || selectedClient.neighborhood || '') || selectedClient.city) && (
              <p className="nx-muted">{[(selectedClient.locality || selectedClient.neighborhood || ''), selectedClient.city].filter(Boolean).join(' · ')}</p>
            )}

            <div className="nx-form-grid">
              {[
                ['Total em vendas', money(totalSales)],
                ['Total recebido', money(totalReceived)],
                ['Ainda deve', money(totalPending)],
                ['Crédito disponível', money(clientCredit)],
              ].map(([label, value]) => (
                <div key={label} className="stat-card">
                  <span>{label}</span>
                  <strong>{value}</strong>
                </div>
              ))}
            </div>

            {totalPending > 0 && (
              <button
                type="button"
                onClick={chargeClient}
                className="nx-btn nx-btn-whatsapp"
              >
                Cobrar no WhatsApp — {money(totalPending)}
              </button>
            )}
          </section>

          {clientCredits.length > 0 && (
            <section className="nx-section">
              <h3 className="nx-section-title">Créditos do cliente</h3>
              <p className="nx-muted">
                O crédito é abatido automaticamente das dívidas mais antigas
                na próxima venda ou recebimento.
              </p>
              <div className="nx-list">
              {clientCredits.map((credit) => (
                <div key={credit.id} className="nx-list-item">
                  <strong className="nx-strong">{money(credit.amount)} disponível</strong>
                  <p>{credit.source}</p>
                  <small className="nx-muted">
                    Crédito original: {money(credit.originalAmount)} ·{' '}
                    {new Date(credit.createdAt).toLocaleString('pt-BR')}
                  </small>
                </div>
              ))}
              </div>
            </section>
          )}

          <section className="nx-section">
            <h3 className="nx-section-title">Histórico de movimentações</h3>

            {movements.length === 0 ? (
              <p className="nx-muted">Nenhuma movimentação registrada para este cliente.</p>
            ) : (
              <div className="nx-list">
              {movements.map(movement => (
                <article key={movement.type + "-" + movement.id} className="nx-list-item">
                  <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 8
                  }}>
                    <strong className="nx-strong">{movement.title}</strong>
                    <strong className={movement.type === 'receipt' ? 'nx-badge nx-badge--success' : 'nx-strong'}>
                      {movement.type === 'receipt' ? '+ ' : ''}
                      {money(movement.amount)}
                    </strong>
                  </div>

                  <small className="nx-muted">
                    {movement.date
                      ? new Date(movement.date).toLocaleString('pt-BR')
                      : 'Data não informada'}
                  </small>

                  <div>
                    {movement.details.map((detail, index) => (
                      <p key={index}>
                        {detail}
                      </p>
                    ))}
                  </div>

                  <span className={movement.type === 'receipt' ? 'nx-badge nx-badge--success' : 'nx-badge nx-badge--info'}>
                    {movement.type === 'receipt' ? 'Recebimento' : 'Venda'}
                  </span>
                </article>
              ))}
              </div>
            )}
          </section>
        </>
      )}

      {!selectedClient && (
        <section className="nx-section">
          <p className="nx-muted">Selecione um cliente para visualizar seu extrato completo.</p>
        </section>
      )}
    </div>
  );
}

export default Statement;
