
import { useEffect, useState } from 'react';
import {
  loadCredits,
  saveCredits,
  clientCreditTotal,
  totalCreditAll,
  addCredit,
  removeCredit,
  applyCreditToSales,
  loadAuthorName,
  roundMoney,
  parseDecimalInput,
  formatDecimalInput,
  enqueueRecordChanges,
  receiptMessage,
  whatsappUrl,
  enqueueSyncOperation,
  readStorage,
  writeStorage,
  type Credit,
} from './nexoraData';
import { showToast } from './components/Toast';

type Client = {
  id: string;
  name: string;
  phone?: string;
};

type Sale = {
  id: string;
  clientId: string;
  clientName: string;
  description: string;
  total: number;
  received: number;
  balance: number;
  status: string;
  createdAt: string;
  updatedAt?: string;
};

type Allocation = {
  saleId: string;
  description: string;
  amount: number;
};

type ReceiptCorrection = {
  previousAmount: number;
  correctedAmount: number;
  reason: string;
  correctedAt: string;
  correctedBy: string;
  previousAllocations: Allocation[];
  correctedAllocations: Allocation[];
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
  originalAmount?: number;
  originalAllocations?: Allocation[];
  corrections?: ReceiptCorrection[];
  /** Excedente deste recebimento que virou crédito do cliente (R$). */
  creditGenerated?: number;
  updatedAt?: string;
};

const money = (value: number) =>
  value.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });

const cents = (value: number) => Math.round(value * 100);

function Finance() {
  const [clients] = useState<Client[]>(() =>
    readStorage('nexora-clients', [])
  );

  const [sales, setSales] = useState<Sale[]>(() =>
    readStorage('nexora-sales', [])
  );

  const [receipts, setReceipts] = useState<Receipt[]>(() =>
    readStorage('nexora-receipts', [])
  );

  const [credits, setCredits] = useState<Credit[]>(() => loadCredits());

  const [clientId, setClientId] = useState('');
  const [mode, setMode] = useState('saldo');
  const [saleId, setSaleId] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('Pix');
  const [splitAmounts, setSplitAmounts] = useState<Record<string, string>>({});
  const [editingReceiptId, setEditingReceiptId] = useState('');
  const [correctionAmount, setCorrectionAmount] = useState('');
  const [correctionReason, setCorrectionReason] = useState('');

  useEffect(() => {
    writeStorage('nexora-sales', sales);
  }, [sales]);

  useEffect(() => {
    writeStorage('nexora-receipts', receipts);
  }, [receipts]);

  useEffect(() => {
    saveCredits(credits);
  }, [credits]);

  const allCreditsTotal = totalCreditAll(credits);

  const pendingSales = sales
    .filter(sale =>
      sale.clientId === clientId &&
      sale.status !== 'Cancelada' &&
      Number(sale.balance) > 0
    )
    .sort((a, b) =>
      new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );

  const client = clients.find(item => item.id === clientId);

  const clientCredit = client ? clientCreditTotal(credits, client.id) : 0;

  const debtTotal = pendingSales.reduce(
    (sum, sale) => sum + Number(sale.balance), 0
  );

  const activeSales = sales.filter(sale => sale.status !== 'Cancelada');

  const totalSales = activeSales.reduce(
    (sum, sale) => sum + Number(sale.total || 0), 0
  );

  const totalReceived = activeSales.reduce(
    (sum, sale) => sum + Number(sale.received || 0), 0
  );

  const totalPending = activeSales.reduce(
    (sum, sale) => sum + Number(sale.balance || 0), 0
  );

  const splitTotal = Object.values(splitAmounts).reduce(
    (sum, value) => sum + (parseDecimalInput(value) || 0), 0
  );

  function saveReceipt() {
    const value = parseDecimalInput(amount);

    if (!client) {
      showToast('Selecione um cliente.', 'error');
      return;
    }

    if (!Number.isFinite(value) || value <= 0) {
      showToast('Informe um valor válido para o recebimento.', 'error');
      return;
    }

    // Cópias de trabalho: o crédito do cliente é abatido primeiro,
    // automaticamente, e só depois entra o dinheiro novo.
    let workingSales: Sale[] = [...sales];
    let workingCredits: Credit[] = [...credits];
    let workingReceipts: Receipt[] = [...receipts];

    const creditAvailable = clientCreditTotal(workingCredits, client.id);
    if (creditAvailable > 0) {
      const applied = applyCreditToSales(workingSales, workingCredits, client.id);
      if (applied.applied > 0) {
        workingSales = applied.sales as Sale[];
        workingCredits = applied.credits;
        workingReceipts = [
          {
            id: crypto.randomUUID(),
            clientId: client.id,
            clientName: client.name,
            amount: applied.applied,
            method: 'Crédito',
            mode: 'credito',
            allocations: applied.allocations,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          ...workingReceipts,
        ];
      }
    }

    const workingPending = workingSales
      .filter(sale =>
        sale.clientId === client.id &&
        sale.status !== 'Cancelada' &&
        Number(sale.balance) > 0
      )
      .sort((a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
      );
    const workingDebt = workingPending.reduce(
      (sum, sale) => sum + Number(sale.balance), 0
    );

    let allocations: Allocation[] = [];
    // Parte do valor que abate dívidas; o restante vira crédito.
    let debtPortionCents = 0;

    if (mode === 'saldo') {
      let remaining = Math.min(cents(value), cents(workingDebt));

      for (const sale of workingPending) {
        if (remaining <= 0) break;
        const available = cents(sale.balance);
        const applied = Math.min(remaining, available);
        if (applied > 0) {
          allocations.push({
            saleId: sale.id,
            description: sale.description,
            amount: applied / 100,
          });
          remaining -= applied;
        }
      }
      debtPortionCents = allocations.reduce((s, a) => s + cents(a.amount), 0);
    }

    if (mode === 'specific') {
      const sale = workingPending.find(item => item.id === saleId);

      if (workingPending.length > 0 && !sale) {
        showToast('Selecione uma venda pendente.', 'error');
        return;
      }

      if (sale) {
        // Se o valor passar do saldo desta venda, abate só o saldo
        // e o excedente vira crédito (não é mais recusado).
        const applied = Math.min(cents(value), cents(sale.balance));
        allocations = [{
          saleId: sale.id,
          description: sale.description,
          amount: applied / 100,
        }];
        debtPortionCents = applied;
      }
    }

    if (mode === 'split') {
      allocations = workingPending
        .filter(sale => cents(parseDecimalInput(splitAmounts[sale.id]) || 0) > 0)
        .map(sale => ({
          saleId: sale.id,
          description: sale.description,
          amount: cents(parseDecimalInput(splitAmounts[sale.id])) / 100,
        }));

      const allocated = allocations.reduce(
        (sum, item) => sum + cents(item.amount), 0
      );

      if (allocated > cents(value)) {
        showToast('A soma das divisões não pode ser maior que o recebimento.', 'error');
        return;
      }

      const exceeds = allocations.some(item => {
        const sale = workingPending.find(s => s.id === item.saleId);
        return !sale || cents(item.amount) > cents(sale.balance);
      });

      if (exceeds) {
        showToast('Uma das divisões ultrapassa o saldo da venda.', 'error');
        return;
      }
      debtPortionCents = allocated;
    }

    if (workingPending.length > 0 && allocations.length === 0) {
      showToast('Não foi possível distribuir o recebimento entre as dívidas.', 'error');
      return;
    }

    // Excedente: valor pago além da dívida vira crédito do cliente.
    const excessCents = cents(value) - debtPortionCents;
    const excess = excessCents > 0 ? excessCents / 100 : 0;
    if (excess > 0) {
      workingCredits = addCredit(
        workingCredits,
        client.id,
        client.name,
        excess,
        `Pagamento excedente: ${money(value)} recebido, ${money(debtPortionCents / 100)} abatido`
      );
    }

    const updatedSales = workingSales.map(sale => {
      const applied = allocations
        .filter(item => item.saleId === sale.id)
        .reduce((sum, item) => sum + cents(item.amount), 0);

      if (!applied) return sale;

      const newReceived = cents(Number(sale.received || 0)) + applied;
      const newBalance = Math.max(0, cents(sale.total) - newReceived);

      return {
        ...sale,
        updatedAt: new Date().toISOString(),
        received: newReceived / 100,
        balance: newBalance / 100,
        status: newBalance === 0
          ? 'Paga'
          : 'Parcial',
      };
    });

    const receipt: Receipt = {
      id: crypto.randomUUID(),
      clientId: client.id,
      clientName: client.name,
      amount: roundMoney(value),
      method,
      mode,
      allocations,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      creditGenerated: excess > 0 ? excess : undefined,
    };

    const finalSales = updatedSales;
    const finalReceipts = [receipt, ...workingReceipts];

    setSales(finalSales);
    setReceipts(finalReceipts);
    setCredits(workingCredits);

    writeStorage('nexora-sales', finalSales);
    writeStorage('nexora-receipts', finalReceipts);
    saveCredits(workingCredits);
    enqueueSyncOperation('recebimento', 'criar', receipt.id, `${client.name} — ${money(receipt.amount)}`);
    // Efeitos colaterais (v8.8): vendas abatidas (crédito + dinheiro),
    // recebimento de crédito gerado no caminho e créditos
    // criados/consumidos também sincronizam — saldo da nuvem não fica velho.
    enqueueRecordChanges(
      'venda',
      sales as unknown as ({ id: string } & Record<string, unknown>)[],
      finalSales as unknown as ({ id: string } & Record<string, unknown>)[],
      (record) => `${String(record.clientName || client.name)} — ${String(record.description || '')}`
    );
    enqueueRecordChanges(
      'recebimento',
      receipts as unknown as ({ id: string } & Record<string, unknown>)[],
      finalReceipts.filter((item) => item.id !== receipt.id) as unknown as ({ id: string } & Record<string, unknown>)[],
      (record) => `${String(record.clientName || client.name)} — crédito`
    );
    enqueueRecordChanges(
      'credito',
      credits as unknown as ({ id: string } & Record<string, unknown>)[],
      workingCredits as unknown as ({ id: string } & Record<string, unknown>)[],
      (record) => `${String(record.clientName || client.name)} — crédito`
    );

    setAmount('');
    setSaleId('');
    setSplitAmounts({});

    const notes: string[] = ['Recebimento registrado com sucesso!'];
    if (excess > 0) {
      notes.push(`O valor passou da dívida em ${money(excess)} e virou crédito de ${client.name}.`);
    }
    showToast(notes.join('\n'), 'success');
  }

  /** Abate o crédito do cliente nas dívidas mais antigas (FIFO), sem dinheiro novo. */
  function useCredit() {
    if (!client) {
      showToast('Selecione um cliente.', 'error');
      return;
    }
    const applied = applyCreditToSales(sales, credits, client.id);
    if (applied.applied <= 0) {
      showToast('Não há crédito para abater ou não há dívidas pendentes.', 'error');
      return;
    }
    const creditReceipt: Receipt = {
      id: crypto.randomUUID(),
      clientId: client.id,
      clientName: client.name,
      amount: applied.applied,
      method: 'Crédito',
      mode: 'credito',
      allocations: applied.allocations,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const updatedSales = applied.sales as Sale[];
    const updatedReceipts = [creditReceipt, ...receipts];
    setSales(updatedSales);
    setReceipts(updatedReceipts);
    setCredits(applied.credits);
    writeStorage('nexora-sales', updatedSales);
    writeStorage('nexora-receipts', updatedReceipts);
    saveCredits(applied.credits);
    enqueueSyncOperation('recebimento', 'criar', creditReceipt.id, `${client.name} — crédito ${money(applied.applied)}`);
    enqueueRecordChanges(
      'venda',
      sales as unknown as ({ id: string } & Record<string, unknown>)[],
      updatedSales as unknown as ({ id: string } & Record<string, unknown>)[],
      (record) => `${String(record.clientName || client.name)} — ${String(record.description || '')}`
    );
    enqueueRecordChanges(
      'credito',
      credits as unknown as ({ id: string } & Record<string, unknown>)[],
      applied.credits as unknown as ({ id: string } & Record<string, unknown>)[],
      (record) => `${String(record.clientName || client.name)} — crédito`
    );
    showToast(`Crédito de ${money(applied.applied)} abatido das dívidas mais antigas de ${client.name}.`, 'success');
  }

  /** Abre o WhatsApp com o recibo deste recebimento, pronto para enviar. */
  function shareReceipt(receipt: Receipt) {
    const receiptClient = clients.find((item) => item.id === receipt.clientId);
    const phone = receiptClient?.phone;
    if (!phone?.trim()) {
      showToast(`${receipt.clientName} não tem telefone cadastrado. Cadastre o telefone em Clientes para enviar o recibo pelo WhatsApp.`, 'error');
      return;
    }
    const remaining = sales
      .filter((sale) => sale.clientId === receipt.clientId && sale.status !== 'Cancelada')
      .reduce((sum, sale) => sum + Number(sale.balance || 0), 0);
    const url = whatsappUrl(
      phone,
      receiptMessage(
        receipt.clientName,
        receipt.amount,
        receipt.method,
        new Date(receipt.createdAt).toLocaleString('pt-BR'),
        remaining
      )
    );
    if (!url) {
      showToast('Não foi possível abrir o WhatsApp: telefone inválido.', 'error');
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  function startCorrection(receipt: Receipt) {
    // Recebimentos de crédito são gerados automaticamente ao abater crédito;
    // corrigir o recebimento original (o pagamento excedente) em vez deste.
    if (receipt.method === 'Crédito' || receipt.mode === 'credito') {
      showToast('Este lançamento é um abatimento automático de crédito. Para corrigir, corrija o recebimento original que gerou o crédito.', 'info');
      return;
    }
    setEditingReceiptId(receipt.id);
    setCorrectionAmount(formatDecimalInput(receipt.amount));
    setCorrectionReason('');
  }

  function saveCorrection(receipt: Receipt) {
    const value = parseDecimalInput(correctionAmount);
    const target = cents(value);

    if (!Number.isFinite(value) || target <= 0) {
      showToast('Informe um valor corrigido válido.', 'error');
      return;
    }

    if (!correctionReason.trim()) {
      showToast('Informe o motivo da correção.', 'error');
      return;
    }

    const previousAllocations = receipt.allocations || [];
    const previousTotal = previousAllocations.reduce(
      (sum, item) => sum + cents(item.amount), 0
    );

    // Alocações podem somar menos que o valor: a diferença é o excedente
    // que virou crédito do cliente. Só é erro se somarem mais que o valor.
    if (previousTotal > cents(receipt.amount)) {
      showToast('As alocações deste recebimento não conferem com o valor registrado. A correção foi cancelada para proteger os saldos.', 'error');
      return;
    }
    const previousExcess = cents(receipt.amount) - previousTotal;

    let remaining = target;
    const correctedAllocations: Allocation[] = [];

    for (const allocation of previousAllocations) {
      const sale = sales.find(item => item.id === allocation.saleId);

      if (!sale || sale.status === 'Cancelada') {
        showToast('Uma venda vinculada não foi encontrada ou está cancelada. A correção foi cancelada.', 'error');
        return;
      }

      const previousForSale = previousAllocations
        .filter(item => item.saleId === sale.id)
        .reduce((sum, item) => sum + cents(item.amount), 0);

      const receivedWithoutThisReceipt =
        cents(Number(sale.received || 0)) - previousForSale;

      const capacity = Math.max(
        0,
        cents(sale.total) - receivedWithoutThisReceipt
      );

      const alreadyAllocated = correctedAllocations
        .filter(item => item.saleId === sale.id)
        .reduce((sum, item) => sum + cents(item.amount), 0);

      const available = Math.max(0, capacity - alreadyAllocated);
      const applied = Math.min(remaining, available);

      if (applied > 0) {
        const existing = correctedAllocations.find(
          item => item.saleId === sale.id
        );

        if (existing) {
          existing.amount = cents(existing.amount * 100 + applied) / 10000;
        } else {
          correctedAllocations.push({
            saleId: sale.id,
            description: sale.description,
            amount: applied / 100,
          });
        }

        remaining -= applied;
      }

      if (remaining <= 0) break;
    }

    // O que sobrar depois de redistribuir entre as vendas vinculadas
    // é o novo excedente, que vira (ou deixa de ser) crédito do cliente.
    const newExcess = remaining;
    const excessDelta = newExcess - previousExcess;
    let updatedCredits = credits;
    if (excessDelta > 0) {
      updatedCredits = addCredit(
        credits,
        receipt.clientId,
        receipt.clientName,
        excessDelta / 100,
        `Correção de recebimento: valor corrigido para ${money(target / 100)}`
      );
    } else if (excessDelta < 0) {
      const reduced = removeCredit(credits, receipt.clientId, -excessDelta / 100);
      if (!reduced) {
        showToast('Não foi possível corrigir: parte do crédito gerado por este recebimento já foi usada. A correção foi cancelada.', 'error');
        return;
      }
      updatedCredits = reduced;
    }

    const updatedSales = sales.map(sale => {
      const oldValue = previousAllocations
        .filter(item => item.saleId === sale.id)
        .reduce((sum, item) => sum + cents(item.amount), 0);

      const newValue = correctedAllocations
        .filter(item => item.saleId === sale.id)
        .reduce((sum, item) => sum + cents(item.amount), 0);

      if (oldValue === newValue) return sale;

      const newReceived = cents(Number(sale.received || 0)) - oldValue + newValue;
      const newBalance = Math.max(0, cents(sale.total) - newReceived);

      return {
        ...sale,
        updatedAt: new Date().toISOString(),
        received: newReceived / 100,
        balance: newBalance / 100,
        status: newBalance === 0 ? 'Paga' : newReceived > 0 ? 'Parcial' : 'Pendente',
      };
    });

    const correction: ReceiptCorrection = {
      previousAmount: receipt.amount,
      correctedAmount: target / 100,
      reason: correctionReason.trim(),
      correctedAt: new Date().toISOString(),
      correctedBy: loadAuthorName(),
      previousAllocations: previousAllocations.map(item => ({ ...item })),
      correctedAllocations: correctedAllocations.map(item => ({ ...item })),
    };

    const updatedReceipts = receipts.map(item =>
      item.id === receipt.id
        ? {
            ...item,
            originalAmount: item.originalAmount ?? item.amount,
            originalAllocations: item.originalAllocations ?? item.allocations,
            amount: target / 100,
            allocations: correctedAllocations,
            creditGenerated: newExcess > 0 ? newExcess / 100 : undefined,
            updatedAt: new Date().toISOString(),
            corrections: [...(item.corrections || []), correction],
          }
        : item
    );

    setSales(updatedSales);
    setReceipts(updatedReceipts);
    setCredits(updatedCredits);

    writeStorage('nexora-sales', updatedSales);
    writeStorage('nexora-receipts', updatedReceipts);
    saveCredits(updatedCredits);
    enqueueSyncOperation('recebimento', 'editar', receipt.id, `${receipt.clientName} — correção para ${money(target / 100)}`);
    enqueueRecordChanges(
      'venda',
      sales as unknown as ({ id: string } & Record<string, unknown>)[],
      updatedSales as unknown as ({ id: string } & Record<string, unknown>)[],
      (record) => `${String(record.clientName || receipt.clientName)} — ${String(record.description || '')}`
    );
    enqueueRecordChanges(
      'credito',
      credits as unknown as ({ id: string } & Record<string, unknown>)[],
      updatedCredits as unknown as ({ id: string } & Record<string, unknown>)[],
      (record) => `${String(record.clientName || receipt.clientName)} — crédito`
    );

    setEditingReceiptId('');
    setCorrectionAmount('');
    setCorrectionReason('');

    showToast('Recebimento corrigido. O lançamento original foi preservado no histórico.', 'success');
  }

  return (
    <div className="nx-page">
      <h2 className="nx-page-title">Financeiro</h2>

      <section className="nx-form-grid">
        {[
          ['Vendas', money(totalSales)],
          ['Recebido', money(totalReceived)],
          ['A receber', money(totalPending)],
          ['Créditos de clientes', money(allCreditsTotal)],
        ].map(([label, value]) => (
          <div key={label} className="stat-card">
            <span>{label}</span>
            <strong>{value}</strong>
          </div>
        ))}
      </section>

      <section className="nx-section">
        <h3 className="nx-section-title">Registrar recebimento</h3>

        <label className="nx-label">Cliente *</label>
        <select
          className="nx-input"
          value={clientId}
          onChange={e => {
            setClientId(e.target.value);
            setSaleId('');
            setSplitAmounts({});
          }}
        >
          <option value="">Selecione o cliente</option>
          {clients.map(item => (
            <option key={item.id} value={item.id}>{item.name}</option>
          ))}
        </select>

        {client && (
          <div className="nx-info-box">
            <strong className="nx-strong">Saldo devedor: {money(debtTotal)}</strong>
            <p>{pendingSales.length} venda(s) pendente(s)</p>
            <p>
              Crédito disponível: <strong className="nx-strong">{money(clientCredit)}</strong>
              {clientCredit > 0 && ' — o crédito é abatido automaticamente das dívidas mais antigas ao registrar um recebimento ou uma nova venda.'}
            </p>
            {clientCredit > 0 && pendingSales.length > 0 && (
              <button
                type="button"
                onClick={useCredit}
                className="nx-btn nx-btn-ghost"
              >
                Usar crédito de {money(clientCredit)} para abater dívidas
              </button>
            )}
          </div>
        )}

        <label className="nx-label">Forma de pagamento</label>
        <select
          className="nx-input"
          value={method}
          onChange={e => setMethod(e.target.value)}
        >
          <option>Pix</option>
          <option>Dinheiro</option>
          <option>Cartão</option>
          <option>Transferência</option>
        </select>

        <label className="nx-label">Como deseja abater o pagamento?</label>
        <select
          className="nx-input"
          value={mode}
          onChange={e => setMode(e.target.value)}
        >
          <option value="saldo">Abater do saldo total (mais antigas primeiro)</option>
          <option value="specific">Pagar uma venda específica</option>
          <option value="split">Dividir entre várias vendas</option>
        </select>

        {mode === 'specific' && (
          <>
            <label className="nx-label">Escolha a venda</label>
            <select
              className="nx-input"
              value={saleId}
              onChange={e => setSaleId(e.target.value)}
            >
              <option value="">Selecione uma venda</option>
              {pendingSales.map(sale => (
                <option key={sale.id} value={sale.id}>
                  {sale.description} — saldo {money(sale.balance)}
                </option>
              ))}
            </select>
          </>
        )}

        {mode === 'split' && (
          <div className="nx-info-box">
            <strong className="nx-strong">Distribua o pagamento entre as vendas</strong>
            {pendingSales.map(sale => (
              <div key={sale.id}>
                <label className="nx-label">
                  {sale.description} — saldo {money(sale.balance)}
                </label>
                <input
                  className="nx-input"
                  type="text"
                  inputMode="decimal"
                  placeholder="Quanto será abatido?"
                  value={splitAmounts[sale.id] || ''}
                  onChange={e => setSplitAmounts(current => ({
                    ...current,
                    [sale.id]: e.target.value,
                  }))}
                />
              </div>
            ))}
            <p>Distribuído: <strong className="nx-strong">{money(splitTotal)}</strong></p>
          </div>
        )}

        <label className="nx-label">Valor recebido (R$) *</label>
        <input
          className="nx-input"
          type="text"
          inputMode="decimal"
          value={amount}
          onChange={e => setAmount(e.target.value)}
          placeholder="0,00"
        />

        {mode === 'split' && (
          <p className="nx-muted">
            A divisão precisa somar no máximo {money(parseDecimalInput(amount) || 0)}.
            O que sobrar vira crédito do cliente.
          </p>
        )}

        <button
          className="nx-btn nx-btn-primary"
          onClick={saveReceipt}
          disabled={!client}
        >
          Confirmar recebimento
        </button>

        {client && pendingSales.length === 0 && (
          <p className="nx-alert-box nx-alert-box--warning">
            Este cliente não possui dívidas pendentes.
            Se registrar um recebimento agora, o valor inteiro vira crédito dele.
          </p>
        )}

        {client && (
          <p className="nx-muted">
            Se o valor passar da dívida, o excedente vira crédito do cliente
            e é abatido automaticamente da dívida mais antiga na próxima venda ou recebimento.
          </p>
        )}
      </section>

      <section className="nx-section">
        <h3 className="nx-section-title">Histórico de recebimentos ({receipts.length})</h3>

        {receipts.length === 0 ? (
          <p className="nx-muted">Nenhum recebimento registrado.</p>
        ) : (
          <div className="nx-list">
          {receipts.map(receipt => (
            <div key={receipt.id} className="nx-list-item">
              <strong className="nx-strong">{receipt.clientName}</strong>
              <p>Valor: {money(receipt.amount)}</p>
              <p>Pagamento: {receipt.method}</p>
              <p>
                Modalidade: {
                  receipt.mode === 'saldo'
                    ? 'Saldo total'
                    : receipt.mode === 'specific'
                      ? 'Venda específica'
                      : receipt.mode === 'credito'
                        ? 'Abatimento de crédito'
                        : 'Dividido entre vendas'
                }
              </p>
              {receipt.creditGenerated ? (
                <p>
                  <span className="nx-badge nx-badge--success">Crédito gerado: {money(receipt.creditGenerated)}</span>
                </p>
              ) : null}
              <p>Abatimentos:</p>
              {receipt.allocations.map((item, index) => (
                <p key={index}>
                  • {item.description}: {money(item.amount)}
                </p>
              ))}
              <small className="nx-muted">
                {new Date(receipt.createdAt).toLocaleString('pt-BR')}
              </small>

              {receipt.corrections && receipt.corrections.length > 0 && (
                <div className="nx-alert-box nx-alert-box--warning">
                  <strong className="nx-strong">Histórico de correções ({receipt.corrections.length})</strong>
                  {receipt.corrections.map((correction, index) => (
                    <div key={index}>
                      <p>
                        {money(correction.previousAmount)} → {money(correction.correctedAmount)}
                      </p>
                      <p>Motivo: {correction.reason}</p>
                      <small className="nx-muted">
                        {new Date(correction.correctedAt).toLocaleString('pt-BR')}
                        {' — '}{correction.correctedBy}
                      </small>
                    </div>
                  ))}
                </div>
              )}

              {editingReceiptId === receipt.id ? (
                <div className="nx-info-box">
                  <strong className="nx-strong">Corrigir recebimento</strong>
                  <label className="nx-label">Valor correto (R$)</label>
                  <input
                    className="nx-input"
                    type="text"
                    inputMode="decimal"
                    value={correctionAmount}
                    onChange={e => setCorrectionAmount(e.target.value)}
                  />
                  <label className="nx-label">Motivo da correção *</label>
                  <textarea
                    className="nx-input"
                    value={correctionReason}
                    onChange={e => setCorrectionReason(e.target.value)}
                    placeholder="Explique o motivo da correção"
                  />
                  <button
                    type="button"
                    className="nx-btn nx-btn-primary"
                    onClick={() => saveCorrection(receipt)}
                  >
                    Salvar correção
                  </button>
                  <button
                    type="button"
                    className="nx-btn nx-btn-ghost"
                    onClick={() => setEditingReceiptId('')}
                  >
                    Cancelar
                  </button>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => shareReceipt(receipt)}
                    className="nx-btn nx-btn-whatsapp"
                  >
                    Enviar recibo no WhatsApp
                  </button>
                  <button
                    type="button"
                    className="nx-btn nx-btn-ghost"
                    onClick={() => startCorrection(receipt)}
                  >
                    Corrigir recebimento
                  </button>
                </>
              )}
            </div>
          ))}
          </div>
        )}
      </section>
    </div>
  );
}

export default Finance;
