
import { useEffect, useState } from 'react';
import {
  loadCredits,
  saveCredits,
  clientCreditTotal,
  addCredit,
  applyCreditToSales,
  loadProducts,
  roundMoney,
  enqueueSyncOperation,
  type Credit,
  type Product,
} from './nexoraData';

type Client = {
  id: string;
  name: string;
};

type Sale = {
  id: string;
  clientId: string;
  clientName: string;
  /** Produto cadastrado usado, quando a venda veio de um produto (v4). */
  productId?: string;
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

type SalePrefill = {
  clientId?: string;
  description?: string;
  quantity?: number;
  unitPrice?: number;
};

function readPrefill(): SalePrefill | null {
  try {
    const raw = localStorage.getItem('nexora-sale-prefill');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SalePrefill;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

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
  const [newClientCity, setNewClientCity] = useState('');
  const [newClientLocality, setNewClientLocality] = useState('');

  const [sales, setSales] = useState<Sale[]>(() =>
    readStorage('nexora-sales', [])
  );

  const [credits, setCredits] = useState<Credit[]>(() => loadCredits());

  // Pré-preenchimento vindo de Encomendas ("Registrar como venda").
  // Lido uma vez ao abrir a tela e apagado em seguida.
  const [prefill] = useState<SalePrefill | null>(() => readPrefill());
  const [products] = useState<Product[]>(() => loadProducts());
  const [productId, setProductId] = useState('');

  const [clientId, setClientId] = useState(prefill?.clientId || '');
  const [description, setDescription] = useState(prefill?.description || '');
  const [quantity, setQuantity] = useState(String(prefill?.quantity || 1));
  const [unitPrice, setUnitPrice] = useState(
    prefill?.unitPrice !== undefined ? String(prefill.unitPrice).replace('.', ',') : ''
  );
  const [received, setReceived] = useState('0');
  const [paymentMethod, setPaymentMethod] = useState('Pix');

  useEffect(() => {
    if (prefill) localStorage.removeItem('nexora-sale-prefill');
  }, [prefill]);

  useEffect(() => {
    localStorage.setItem('nexora-sales', JSON.stringify(sales));
  }, [sales]);

  // Total em centavos inteiros: evita erro de centavos (ex.: 0,1 + 0,2).
  const total = roundMoney(Math.max(0, Number(quantity) * Number(unitPrice)));
  const receivedCapped = Math.min(Number(received) || 0, total);
  const balance = Math.max(0, roundMoney(total - receivedCapped));
  const selectedClient = clients.find((item) => item.id === clientId);
  const selectedCredit = selectedClient
    ? clientCreditTotal(credits, selectedClient.id)
    : 0;

  function chooseProduct(id: string) {
    setProductId(id);
    const product = products.find((p) => p.id === id);
    if (product) {
      setDescription(product.name);
      setUnitPrice(String(product.price).replace('.', ','));
    }
  }

  function saveNewClient() {
    if (!newClientName.trim()) {
      alert('Informe o nome do cliente.');
      return;
    }

    const client: Client & {
      document: string;
      phone: string;
      address: string;
      city: string;
      locality: string;
      neighborhood: string;
      notes: string;
    } = {
      id: crypto.randomUUID(),
      name: newClientName.trim(),
      document: '',
      phone: newClientPhone.trim(),
      address: '',
      city: newClientCity.trim(),
      locality: newClientLocality.trim(),
      neighborhood: newClientLocality.trim(),
      notes: '',
    };

    const updated = [...clients, client];
    setClients(updated);
    localStorage.setItem('nexora-clients', JSON.stringify(updated));
    enqueueSyncOperation('cliente', 'criar', client.id, client.name);

    setClientId(client.id);
    setNewClientName('');
    setNewClientPhone('');
    setNewClientCity('');
    setNewClientLocality('');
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

    if (!Number.isFinite(amountReceived) || amountReceived < 0) {
      alert('O valor recebido não pode ser negativo.');
      return;
    }

    // Valor recebido na hora, limitado ao total da venda.
    // O que passar do total não é perdido: vira crédito do cliente.
    const paidNow = Math.min(amountReceived, total);
    const excess = roundMoney(amountReceived - paidNow);

    const sale: Sale = {
      id: crypto.randomUUID(),
      clientId: client.id,
      clientName: client.name,
      productId: productId || undefined,
      description: description.trim(),
      quantity: Number(quantity),
      unitPrice: roundMoney(Number(unitPrice)),
      total,
      received: paidNow,
      balance: roundMoney(total - paidNow),
      paymentMethod,
      status: balance === 0
        ? 'Paga'
        : paidNow > 0
          ? 'Parcial'
          : 'Pendente',
      createdAt: new Date().toISOString(),
    };

    let updatedSales = [sale, ...sales];

    // Crédito gerado pelo pagamento excedente nesta venda.
    let updatedCredits = credits;
    if (excess > 0) {
      updatedCredits = addCredit(
        updatedCredits,
        client.id,
        client.name,
        excess,
        `Pagamento excedente na venda: ${sale.description}`
      );
    }

    // Crédito antigo do cliente abate automaticamente as dívidas mais
    // antigas primeiro (FIFO), incluindo esta venda se sobrar crédito.
    let creditApplied = 0;
    let creditAllocations: { saleId: string; description: string; amount: number }[] = [];
    if (clientCreditTotal(updatedCredits, client.id) > 0) {
      const applied = applyCreditToSales(updatedSales, updatedCredits, client.id);
      updatedSales = applied.sales as Sale[];
      updatedCredits = applied.credits;
      creditApplied = applied.applied;
      creditAllocations = applied.allocations;
    }

    // Registra o abatimento do crédito no histórico de recebimentos,
    // para o Extrato mostrar de onde saiu o abatimento.
    if (creditApplied > 0) {
      const creditReceipt = {
        id: crypto.randomUUID(),
        clientId: client.id,
        clientName: client.name,
        amount: creditApplied,
        method: 'Crédito',
        mode: 'credito',
        allocations: creditAllocations,
        createdAt: new Date().toISOString(),
      };
      const receipts = readStorage<Record<string, unknown>[]>('nexora-receipts', []);
      localStorage.setItem(
        'nexora-receipts',
        JSON.stringify([creditReceipt, ...receipts])
      );
    }

    setSales(updatedSales);
    setCredits(updatedCredits);
    localStorage.setItem('nexora-sales', JSON.stringify(updatedSales));
    saveCredits(updatedCredits);
    enqueueSyncOperation('venda', 'criar', sale.id, `${client.name} — ${sale.description}`);

    setClientId('');
    setProductId('');
    setDescription('');
    setQuantity('1');
    setUnitPrice('');
    setReceived('0');
    setPaymentMethod('Pix');

    const notes: string[] = ['Venda registrada com sucesso!'];
    if (excess > 0) {
      notes.push(`O valor pago passou do total em ${money(excess)} e virou crédito de ${client.name}.`);
    }
    if (creditApplied > 0) {
      notes.push(`Crédito de ${money(creditApplied)} abatido automaticamente das dívidas mais antigas.`);
    }
    alert(notes.join('\n'));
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
            <label>Cidade</label>
            <input
              style={fieldStyle}
              value={newClientCity}
              onChange={e => setNewClientCity(e.target.value)}
              placeholder="Cidade"
            />
            <label>Bairro / localidade</label>
            <input
              style={fieldStyle}
              value={newClientLocality}
              onChange={e => setNewClientLocality(e.target.value)}
              placeholder="Bairro ou comunidade"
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

        {selectedClient && selectedCredit > 0 && (
          <p style={{ color: '#16834a', marginBottom: 14 }}>
            {selectedClient.name} tem <strong>{money(selectedCredit)} de crédito</strong>.
            O crédito será abatido automaticamente das dívidas mais antigas ao registrar a venda.
          </p>
        )}

        {prefill && (
          <p style={{ color: '#16834a', marginBottom: 14 }}>
            Venda iniciada a partir de uma encomenda: confira os dados e
            registre. A encomenda continua como está até você mudar o status dela.
          </p>
        )}

        {products.length > 0 && (
          <>
            <label>Produto cadastrado (opcional)</label>
            <select
              style={fieldStyle}
              value={productId}
              onChange={(e) => chooseProduct(e.target.value)}
            >
              <option value="">— Escrever descrição livre —</option>
              {products.map((product) => (
                <option key={product.id} value={product.id}>
                  {product.name} — {money(product.price)}
                </option>
              ))}
            </select>
          </>
        )}

        <label>Produto ou serviço *</label>
        <input
          style={fieldStyle}
          value={description}
          onChange={e => {
            setDescription(e.target.value);
            setProductId('');
          }}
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
        <p style={{ color: '#64748b', marginBottom: 14 }}>
          Se o valor passar do total da venda, o excedente vira crédito do cliente.
        </p>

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
