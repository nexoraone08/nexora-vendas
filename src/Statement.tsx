
import { useState } from 'react';
import { loadCredits, clientCreditTotal, billingMessage, whatsappUrl, type Credit } from './nexoraData';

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
      alert(`${selectedClient.name} não tem saldo em aberto.`);
      return;
    }
    const url = whatsappUrl(selectedClient.phone, billingMessage(selectedClient.name, totalPending));
    if (!url) {
      alert(`${selectedClient.name} não tem telefone cadastrado. Cadastre o telefone em Clientes para cobrar pelo WhatsApp.`);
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
    <div>
      <header style={{ marginBottom: 22 }}>
        <h2>Extrato do cliente</h2>
        <p>Consulte compras, pagamentos e dívidas de cada cliente.</p>
      </header>

      <section style={{
        background: '#fff',
        padding: 20,
        borderRadius: 12,
        marginBottom: 20,
        maxWidth: 650
      }}>
        <label>Buscar cliente pelo nome ou telefone</label>
        <input
          value={search}
          onChange={e => {
            setSearch(e.target.value);
            setClientId('');
          }}
          placeholder="Digite o nome do cliente..."
          style={{
            display: 'block',
            width: '100%',
            padding: 12,
            margin: '8px 0 14px',
            border: '1px solid #d5d9e2',
            borderRadius: 8,
            boxSizing: 'border-box',
          }}
        />

        <label>Selecionar cliente</label>
        <select
          value={clientId}
          onChange={e => setClientId(e.target.value)}
          style={{
            display: 'block',
            width: '100%',
            padding: 12,
            marginTop: 8,
            border: '1px solid #d5d9e2',
            borderRadius: 8,
          }}
        >
          <option value="">Selecione um cliente</option>
          {filteredClients.map(client => (
            <option key={client.id} value={client.id}>
              {client.name}
            </option>
          ))}
        </select>
      </section>

      {selectedClient && (
        <>
          <section style={{
            background: '#fff',
            padding: 20,
            borderRadius: 12,
            marginBottom: 20
          }}>
            <h3>{selectedClient.name}</h3>
            {selectedClient.phone && <p>{selectedClient.phone}</p>}
            {((selectedClient.locality || selectedClient.neighborhood || '') || selectedClient.city) && (
              <p>{[(selectedClient.locality || selectedClient.neighborhood || ''), selectedClient.city].filter(Boolean).join(' · ')}</p>
            )}

            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))',
              gap: 12,
              marginTop: 18
            }}>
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
                style={{
                  marginTop: 18,
                  padding: '12px 18px',
                  cursor: 'pointer',
                  borderRadius: 9,
                  border: 'none',
                  background: '#25D366',
                  color: '#fff',
                  fontWeight: 600,
                }}
              >
                Cobrar no WhatsApp — {money(totalPending)}
              </button>
            )}
          </section>

          {clientCredits.length > 0 && (
            <section style={{
              background: '#fff',
              padding: 20,
              borderRadius: 12,
              marginBottom: 20
            }}>
              <h3>Créditos do cliente</h3>
              <p style={{ color: '#64748b', marginBottom: 12 }}>
                O crédito é abatido automaticamente das dívidas mais antigas
                na próxima venda ou recebimento.
              </p>
              {clientCredits.map((credit) => (
                <div key={credit.id} style={{ borderTop: '1px solid #e5e7eb', padding: '12px 0' }}>
                  <strong>{money(credit.amount)} disponível</strong>
                  <p style={{ margin: '4px 0' }}>{credit.source}</p>
                  <small style={{ color: '#687386' }}>
                    Crédito original: {money(credit.originalAmount)} ·{' '}
                    {new Date(credit.createdAt).toLocaleString('pt-BR')}
                  </small>
                </div>
              ))}
            </section>
          )}

          <section style={{
            background: '#fff',
            padding: 20,
            borderRadius: 12
          }}>
            <h3>Histórico de movimentações</h3>

            {movements.length === 0 ? (
              <p>Nenhuma movimentação registrada para este cliente.</p>
            ) : (
              movements.map(movement => (
                <article key={movement.type + "-" + movement.id} style={{
                  borderTop: '1px solid #e5e7eb',
                  padding: '17px 0'
                }}>
                  <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 8
                  }}>
                    <strong>{movement.title}</strong>
                    <strong style={{
                      color: movement.type === 'receipt' ? '#16834a' : '#26364d'
                    }}>
                      {movement.type === 'receipt' ? '+ ' : ''}
                      {money(movement.amount)}
                    </strong>
                  </div>

                  <small style={{ color: '#687386' }}>
                    {movement.date
                      ? new Date(movement.date).toLocaleString('pt-BR')
                      : 'Data não informada'}
                  </small>

                  <div style={{ marginTop: 9 }}>
                    {movement.details.map((detail, index) => (
                      <p key={index} style={{ margin: '4px 0' }}>
                        {detail}
                      </p>
                    ))}
                  </div>

                  <span style={{
                    display: 'inline-block',
                    marginTop: 8,
                    padding: '4px 9px',
                    borderRadius: 20,
                    background: movement.type === 'receipt' ? '#e8f7ee' : '#edf2f8',
                    color: movement.type === 'receipt' ? '#16834a' : '#43546b',
                    fontSize: 12
                  }}>
                    {movement.type === 'receipt' ? 'Recebimento' : 'Venda'}
                  </span>
                </article>
              ))
            )}
          </section>
        </>
      )}

      {!selectedClient && (
        <section style={{
          background: '#fff',
          padding: 24,
          borderRadius: 12
        }}>
          <p>Selecione um cliente para visualizar seu extrato completo.</p>
        </section>
      )}
    </div>
  );
}

export default Statement;
