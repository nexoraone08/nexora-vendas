
import { useEffect, useState } from 'react';
import {
  loadCredits,
  saveCredits,
  clientCreditTotal,
  addCredit,
  applyCreditToSales,
  loadProducts,
  loadOrders,
  saveOrders,
  roundMoney,
  parseDecimalInput,
  formatDecimalInput,
  enqueueSyncOperation,
  enqueueRecordChanges,
  readStorage,
  writeStorage,
  removeStorage,
  type Credit,
  type Product,
} from './nexoraData';
import Card from './components/Card';
import Button from './components/Button';
import Badge, { saleBadgeTone } from './components/Badge';
import { showToast } from './components/Toast';
import { IconSales } from './icons';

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
  updatedAt?: string;
  /** Encomenda que gerou esta venda, quando veio de Encomendas (v8.8). */
  orderId?: string;
};

type SalePrefill = {
  clientId?: string;
  description?: string;
  quantity?: number;
  unitPrice?: number;
  productId?: string;
  /** Encomenda de origem: impede gerar a venda duas vezes (v8.8). */
  orderId?: string;
};

function readPrefill(): SalePrefill | null {
  // Transitória com escopo (v8.7): pré-preenchimento é da conta ativa.
  const parsed = readStorage<SalePrefill | null>('nexora-sale-prefill', null);
  return parsed && typeof parsed === 'object' ? parsed : null;
}

const money = (value: number) =>
  value.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });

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
  const [productId, setProductId] = useState(prefill?.productId || '');

  const [clientId, setClientId] = useState(prefill?.clientId || '');
  const [description, setDescription] = useState(prefill?.description || '');
  const [quantity, setQuantity] = useState(String(prefill?.quantity || 1));
  const [unitPrice, setUnitPrice] = useState(
    prefill?.unitPrice !== undefined ? formatDecimalInput(prefill.unitPrice) : ''
  );
  const [received, setReceived] = useState('0');
  const [paymentMethod, setPaymentMethod] = useState('Pix');

  useEffect(() => {
    if (prefill) removeStorage('nexora-sale-prefill');
  }, [prefill]);

  useEffect(() => {
    writeStorage('nexora-sales', sales);
  }, [sales]);

  // Total em centavos inteiros: evita erro de centavos (ex.: 0,1 + 0,2).
  const total = roundMoney(Math.max(0, (parseDecimalInput(quantity) || 0) * (parseDecimalInput(unitPrice) || 0)));
  const receivedCapped = Math.min(parseDecimalInput(received) || 0, total);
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
      setUnitPrice(formatDecimalInput(product.price));
    }
  }

  function saveNewClient() {
    if (!newClientName.trim()) {
      showToast('Informe o nome do cliente.', 'error');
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
      createdAt: string;
      updatedAt: string;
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
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const updated = [...clients, client];
    setClients(updated);
    writeStorage('nexora-clients', updated);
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
      showToast('Selecione um cliente cadastrado.', 'error');
      return;
    }

    if (!description.trim()) {
      showToast('Informe o produto ou serviço.', 'error');
      return;
    }

    // Encomenda já virada venda não gera outra (v8.8).
    if (prefill?.orderId) {
      const originOrder = loadOrders().find((o) => o.id === prefill.orderId);
      const alreadySold =
        Boolean(originOrder?.saleId) ||
        sales.some((item) => item.orderId === prefill.orderId);
      if (alreadySold) {
        showToast('Esta encomenda já foi registrada como venda. Para vender de novo, crie uma nova venda sem usar a encomenda.', 'error');
        return;
      }
    }

    if (
      !Number.isFinite(total) ||
      !(parseDecimalInput(quantity) > 0) ||
      !(parseDecimalInput(unitPrice) > 0)
    ) {
      showToast('Informe uma quantidade e um preço válidos.', 'error');
      return;
    }

    const amountReceived = parseDecimalInput(received);

    if (!Number.isFinite(amountReceived) || amountReceived < 0) {
      showToast('O valor recebido não pode ser negativo.', 'error');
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
      quantity: parseDecimalInput(quantity),
      unitPrice: roundMoney(parseDecimalInput(unitPrice)),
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
      updatedAt: new Date().toISOString(),
      orderId: prefill?.orderId,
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
        updatedAt: new Date().toISOString(),
      };
      const receipts = readStorage<Record<string, unknown>[]>('nexora-receipts', []);
      writeStorage('nexora-receipts', [creditReceipt, ...receipts]);
      enqueueSyncOperation('recebimento', 'criar', creditReceipt.id, `${client.name} — crédito ${money(creditApplied)}`);
    }

    setSales(updatedSales);
    setCredits(updatedCredits);
    writeStorage('nexora-sales', updatedSales);
    saveCredits(updatedCredits);
    enqueueSyncOperation('venda', 'criar', sale.id, `${client.name} — ${sale.description}`);
    // Efeitos colaterais (v8.8): vendas antigas abatidas pelo crédito e
    // créditos criados/consumidos também sincronizam.
    enqueueRecordChanges(
      'venda',
      sales as unknown as ({ id: string } & Record<string, unknown>)[],
      updatedSales.filter((item) => item.id !== sale.id) as unknown as ({ id: string } & Record<string, unknown>)[],
      (record) => `${String(record.clientName || client.name)} — ${String(record.description || '')}`
    );
    enqueueRecordChanges(
      'credito',
      credits as unknown as ({ id: string } & Record<string, unknown>)[],
      updatedCredits as unknown as ({ id: string } & Record<string, unknown>)[],
      (record) => `${String(record.clientName || client.name)} — crédito`
    );
    // Marca a encomenda de origem como entregue e vinculada a esta
    // venda, para não gerar venda duplicada depois (v8.8).
    if (prefill?.orderId) {
      const orders = loadOrders();
      const origin = orders.find((o) => o.id === prefill.orderId);
      if (origin && !origin.saleId) {
        saveOrders(
          orders.map((o) =>
            o.id === origin.id
              ? { ...o, status: 'Entregue' as const, saleId: sale.id, updatedAt: new Date().toISOString() }
              : o
          )
        );
        enqueueSyncOperation('encomenda', 'editar', origin.id, `${origin.clientName} — ${origin.description}`);
      }
    }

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
    showToast(notes.join(' '), 'success');
  }

  return (
    <div className="nx-page">
      <header className="topbar">
        <div>
          <h1>Nova venda</h1>
          <p>Registre a venda e o valor recebido agora.</p>
        </div>
      </header>

      <Card title="Registrar nova venda">
        <div className="nx-form-grid">
          <div className="nx-field nx-field-wide">
            <label htmlFor="sale-client">Cliente *</label>
            <select
              id="sale-client"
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
                <option key={client.id} value={client.id}>{client.name}</option>
              ))}
            </select>
          </div>
        </div>

        {showNewClient && (
          <div className="nx-subpanel">
            <h3>Novo cliente</h3>
            <div className="nx-form-grid">
              <div className="nx-field nx-field-wide">
                <label htmlFor="new-client-name">Nome *</label>
                <input id="new-client-name" value={newClientName} onChange={e => setNewClientName(e.target.value)} placeholder="Nome do cliente" />
              </div>
              <div className="nx-field">
                <label htmlFor="new-client-phone">Telefone / WhatsApp</label>
                <input id="new-client-phone" value={newClientPhone} onChange={e => setNewClientPhone(e.target.value)} placeholder="(00) 00000-0000" />
              </div>
              <div className="nx-field">
                <label htmlFor="new-client-city">Cidade</label>
                <input id="new-client-city" value={newClientCity} onChange={e => setNewClientCity(e.target.value)} placeholder="Cidade" />
              </div>
              <div className="nx-field nx-field-wide">
                <label htmlFor="new-client-locality">Bairro / localidade</label>
                <input id="new-client-locality" value={newClientLocality} onChange={e => setNewClientLocality(e.target.value)} placeholder="Bairro ou comunidade" />
              </div>
            </div>
            <div className="nx-actions">
              <Button variant="primary" onClick={saveNewClient}>Salvar e selecionar cliente</Button>
              <Button variant="secondary" onClick={() => setShowNewClient(false)}>Cancelar</Button>
            </div>
          </div>
        )}

        {clients.length === 0 && !showNewClient && (
          <div className="nx-info-box nx-info-warning">Cadastre um cliente para continuar a venda.</div>
        )}

        {selectedClient && selectedCredit > 0 && (
          <div className="nx-info-box nx-info-success">
            {selectedClient.name} tem <strong>{money(selectedCredit)} de crédito</strong>.{' '}
            O crédito será abatido automaticamente das dívidas mais antigas ao registrar a venda.
          </div>
        )}

        {prefill && (
          <div className="nx-info-box nx-info-success">
            Venda iniciada a partir de uma encomenda: confira os dados e registre. A encomenda continua como está até você mudar o status dela.
          </div>
        )}

        <div className="nx-form-grid">
          {products.length > 0 && (
            <div className="nx-field nx-field-wide">
              <label htmlFor="sale-product">Produto cadastrado (opcional)</label>
              <select id="sale-product" value={productId} onChange={(e) => chooseProduct(e.target.value)}>
                <option value="">— Escrever descrição livre —</option>
                {products.map((product) => (
                  <option key={product.id} value={product.id}>{product.name} — {money(product.price)}</option>
                ))}
              </select>
            </div>
          )}

          <div className="nx-field nx-field-wide">
            <label htmlFor="sale-description">Produto ou serviço *</label>
            <input
              id="sale-description"
              value={description}
              onChange={e => { setDescription(e.target.value); setProductId(''); }}
              placeholder="Descrição do produto ou serviço"
            />
          </div>

          <div className="nx-field">
            <label htmlFor="sale-quantity">Quantidade</label>
            <input id="sale-quantity" type="number" min="1" step="1" value={quantity} onChange={e => setQuantity(e.target.value)} />
          </div>

          <div className="nx-field">
            <label htmlFor="sale-unit-price">Preço unitário (R$)</label>
            <input id="sale-unit-price" type="text" inputMode="decimal" value={unitPrice} onChange={e => setUnitPrice(e.target.value)} placeholder="0,00" />
          </div>
        </div>

        <div className="nx-summary-box">
          <span>Total da venda</span>
          <strong>{money(total)}</strong>
        </div>

        <div className="nx-form-grid">
          <div className="nx-field">
            <label htmlFor="sale-received">Valor recebido agora (R$)</label>
            <input id="sale-received" type="text" inputMode="decimal" value={received} onChange={e => setReceived(e.target.value)} />
          </div>
          <div className="nx-field">
            <label htmlFor="sale-method">Forma de pagamento</label>
            <select id="sale-method" value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}>
              <option>Pix</option>
              <option>Dinheiro</option>
              <option>Cartão</option>
              <option>Transferência</option>
              <option>A prazo</option>
            </select>
          </div>
        </div>

        <div className="nx-info-box nx-info-neutral">
          Se o valor passar do total da venda, o excedente vira crédito do cliente.{' '}
          <strong>Saldo pendente: {money(balance)}</strong>
        </div>

        <Button variant="primary" onClick={saveSale} disabled={clients.length === 0}>
          Registrar venda
        </Button>
      </Card>

      <Card title={`Histórico de vendas (${sales.length})`}>
        {sales.length === 0 ? (
          <div className="nx-empty">
            <IconSales size={28} />
            <strong>Nenhuma venda registrada ainda</strong>
            <p>Suas vendas aparecerão aqui depois do primeiro registro.</p>
          </div>
        ) : (
          <div className="nx-list">
            {sales.map(sale => (
              <div key={sale.id} className="nx-list-item">
                <div className="nx-avatar" aria-hidden="true">
                  {(sale.clientName || '?').trim().charAt(0).toUpperCase()}
                </div>
                <div className="nx-list-main">
                  <div className="nx-list-title">
                    <strong>{sale.clientName}</strong>
                    <Badge tone={saleBadgeTone(sale.status)}>{sale.status}</Badge>
                  </div>
                  <p>{sale.description} · {sale.quantity} × {money(sale.unitPrice)} · {sale.paymentMethod}</p>
                  <p>Recebido: {money(sale.received)} · Saldo: {money(sale.balance)}</p>
                  <small>{new Date(sale.createdAt).toLocaleString('pt-BR')}</small>
                </div>
                <div className="nx-list-right">
                  <span className="nx-list-value">{money(sale.total)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

export default Sales;
