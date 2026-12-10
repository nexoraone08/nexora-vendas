
import { useEffect, useState } from 'react';

type Client = {
  id: string;
  name: string;
};

type Sale = {
  id: string;
  clientId: string;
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

const money = (value: number) =>
  value.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });

function readStorage<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function Sales() {
  const [clients, setClients] = useState<Client[]>(() =>
    readStorage('nexora-clients', [])
  );

  const [showNewClient, setShowNewClient] = useState(false);
  const [newClientName, setNewClientName] = useState('');
  const [newClientPhone, setNewClientPhone] = useState('');

  const [sales, setSales] = useState<Sale[]>(() =>
    readStorage('nexora-sales', [])
  );

  const [clientId, setClientId] = useState('');
  const [description, setDescription] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unitPrice, setUnitPrice] = useState('');
  const [received, setReceived] = useState('0');
  const [paymentMethod, setPaymentMethod] = useState('Pix');

  useEffect(() => {
    localStorage.setItem('nexora-sales', JSON.stringify(sales));
  }, [sales]);

  const total = Math.max(0, Number(quantity) * Number(unitPrice));
  const balance = Math.max(0, total - Number(received));

  function saveNewClient() {
    if (!newClientName.trim()) {
      alert('Informe o nome do cliente.');
      return;
    }

    const client: Client & {
      document: string;
      phone: string;
      address: string;
      notes: string;
    } = {
      id: crypto.randomUUID(),
      name: newClientName.trim(),
      document: '',
      phone: newClientPhone.trim(),
      address: '',
      notes: '',
    };

    const updated = [...clients, client];
    setClients(updated);
    localStorage.setItem('nexora-clients', JSON.stringify(updated));

    setClientId(client.id);
    setNewClientName('');
    setNewClientPhone('');
    setShowNewClient(false);
  }

  function saveSale() {
    const client = clients.find(item => item.id === clientId);

    if (!client) {
      alert('Selecione um cliente cadastrado.');
      return;
    }

    if (!description.trim()) {
      alert('Informe o produto ou serviço.');
      return;
    }

    if (
      !Number.isFinite(total) ||
      Number(quantity) <= 0 ||
      Number(unitPrice) <= 0
    ) {
      alert('Informe uma quantidade e um preço válidos.');
      return;
    }

    const amountReceived = Number(received);

    if (
      !Number.isFinite(amountReceived) ||
      amountReceived < 0 ||
      amountReceived > total
    ) {
      alert('O valor recebido deve estar entre zero e o total da venda.');
      return;
    }

    const sale: Sale = {
      id: crypto.randomUUID(),
      clientId: client.id,
      clientName: client.name,
      description: description.trim(),
      quantity: Number(quantity),
      unitPrice: Number(unitPrice),
      total,
      received: amountReceived,
      balance,
      paymentMethod,
      status: balance === 0
        ? 'Paga'
        : amountReceived > 0
          ? 'Parcial'
          : 'Pendente',
      createdAt: new Date().toISOString(),
    };

    setSales(current => [sale, ...current]);

    setClientId('');
    setDescription('');
    setQuantity('1');
    setUnitPrice('');
    setReceived('0');
    setPaymentMethod('Pix');

    alert('Venda registrada com sucesso!');
  }

  const fieldStyle = {
    width: '100%',
    padding: 11,
    border: '1px solid #d5d9e2',
    borderRadius: 8,
    marginTop: 6,
    marginBottom: 14,
    boxSizing: 'border-box' as const,
  };

  return (
    <div>
      <section style={{
        background: '#fff',
        padding: 22,
        borderRadius: 12,
        marginBottom: 22
      }}>
        <h2>Registrar nova venda</h2>

        <label>Cliente *</label>
        <select
          style={fieldStyle}
          value={clientId}
          onChange={e => {
            if (e.target.value === '_new_') {
              setShowNewClient(true);
              setClientId('');
            } else {
              setShowNewClient(false);
              setClientId(e.target.value);
            }
          }}
        >
          <option value="">Selecione um cliente</option>
          <option value="_new_">+ Cadastrar novo cliente</option>
          {clients.map(client => (
            <option key={client.id} value={client.id}>
              {client.name}
            </option>
          ))}
        </select>

        {showNewClient && (
          <div style={{
            background: '#f3f6fa',
            padding: 16,
            borderRadius: 8,
            marginBottom: 18
          }}>
            <h3>Novo cliente</h3>
            <label>Nome *</label>
            <input
              style={fieldStyle}
              value={newClientName}
              onChange={e => setNewClientName(e.target.value)}
              placeholder="Nome do cliente"
            />
            <label>Telefone / WhatsApp</label>
            <input
              style={fieldStyle}
              value={newClientPhone}
              onChange={e => setNewClientPhone(e.target.value)}
              placeholder="(00) 00000-0000"
            />
            <button className="new-sale" onClick={saveNewClient}>
              Salvar e selecionar cliente
            </button>
            <button
              onClick={() => setShowNewClient(false)}
              style={{ marginLeft: 10, padding: 11 }}
            >
              Cancelar
            </button>
          </div>
        )}

        {clients.length === 0 && !showNewClient && (
          <p style={{ color: '#b45309', marginBottom: 14 }}>
            Cadastre um cliente para continuar a venda.
          </p>
        )}

        <label>Produto ou serviço *</label>
        <input
          style={fieldStyle}
          value={description}
          onChange={e => setDescription(e.target.value)}
          placeholder="Descrição do produto ou serviço"
        />

        <label>Quantidade</label>
        <input
          style={fieldStyle}
          type="number"
          min="1"
          step="1"
          value={quantity}
          onChange={e => setQuantity(e.target.value)}
        />

        <label>Preço unitário (R$)</label>
        <input
          style={fieldStyle}
          type="number"
          min="0.01"
          step="0.01"
          value={unitPrice}
          onChange={e => setUnitPrice(e.target.value)}
          placeholder="0,00"
        />

        <div style={{
          background: '#f3f6fa',
          padding: 15,
          borderRadius: 8,
          marginBottom: 18
        }}>
          <strong>Total da venda: {money(total)}</strong>
        </div>

        <label>Valor recebido agora (R$)</label>
        <input
          style={fieldStyle}
          type="number"
          min="0"
          step="0.01"
          value={received}
          onChange={e => setReceived(e.target.value)}
        />

        <label>Forma de pagamento</label>
        <select
          style={fieldStyle}
          value={paymentMethod}
          onChange={e => setPaymentMethod(e.target.value)}
        >
          <option>Pix</option>
          <option>Dinheiro</option>
          <option>Cartão</option>
          <option>Transferência</option>
          <option>A prazo</option>
        </select>

        <p style={{ marginBottom: 16 }}>
          <strong>Saldo pendente: {money(balance)}</strong>
        </p>

        <button
          className="new-sale"
          onClick={saveSale}
          disabled={clients.length === 0}
        >
          Registrar venda
        </button>
      </section>

      <section style={{
        background: '#fff',
        padding: 22,
        borderRadius: 12
      }}>
        <h2>Histórico de vendas ({sales.length})</h2>

        {sales.length === 0 ? (
          <p>Nenhuma venda registrada ainda.</p>
        ) : (
          sales.map(sale => (
            <div
              key={sale.id}
              style={{
                borderTop: '1px solid #e5e7eb',
                padding: '16px 0'
              }}
            >
              <strong>{sale.clientName}</strong>
              <p>{sale.description}</p>
              <p>
                {sale.quantity} × {money(sale.unitPrice)}
              </p>
              <p>Total: <strong>{money(sale.total)}</strong></p>
              <p>Recebido: {money(sale.received)}</p>
              <p>Saldo: {money(sale.balance)}</p>
              <p>Pagamento: {sale.paymentMethod}</p>
              <p>
                Situação: <strong>{sale.status}</strong>
              </p>
              <small>
                {new Date(sale.createdAt).toLocaleString('pt-BR')}
              </small>
            </div>
          ))
        )}
      </section>
    </div>
  );
}

export default Sales;
