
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
    localStorage.setItem('nexora-sales', JSON.stringify(sales));
  }, [sales]);

  useEffect(() => {
    localStorage.setItem('nexora-receipts', JSON.stringify(receipts));
  }, [receipts]);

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
    (sum, value) => sum + (Number(value) || 0), 0
  );

  function saveReceipt() {
    const value = Number(amount);

    if (!client) {
      alert('Selecione um cliente.');
      return;
    }

    if (!Number.isFinite(value) || value <= 0) {
      alert('Informe um valor válido para o recebimento.');
      return;
    }

    if (cents(value) > cents(debtTotal)) {
      alert('O recebimento não pode ultrapassar a dívida do cliente.');
      return;
    }

    let allocations: Allocation[] = [];

    if (mode === 'saldo') {
      let remaining = cents(value);

      for (const sale of pendingSales) {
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

      if (remaining > 0) {
        alert('Não foi possível distribuir todo o recebimento.');
        return;
      }
    }

    if (mode === 'specific') {
      const sale = pendingSales.find(item => item.id === saleId);

      if (!sale) {
        alert('Selecione uma venda pendente.');
        return;
      }

      if (cents(value) > cents(sale.balance)) {
        alert('O valor ultrapassa o saldo desta venda.');
        return;
      }

      allocations = [{
        saleId: sale.id,
        description: sale.description,
        amount: value,
      }];
    }

    if (mode === 'split') {
      allocations = pendingSales
        .filter(sale => cents(Number(splitAmounts[sale.id]) || 0) > 0)
        .map(sale => ({
          saleId: sale.id,
          description: sale.description,
          amount: cents(Number(splitAmounts[sale.id])) / 100,
        }));

      const allocated = allocations.reduce(
        (sum, item) => sum + cents(item.amount), 0
      );

      if (allocated !== cents(value)) {
        alert('A soma das divisões deve ser exatamente igual ao recebimento.');
        return;
      }

      const exceeds = allocations.some(item => {
        const sale = pendingSales.find(s => s.id === item.saleId);
        return !sale || cents(item.amount) > cents(sale.balance);
      });

      if (exceeds) {
        alert('Uma das divisões ultrapassa o saldo da venda.');
        return;
      }
    }

    if (allocations.length === 0) {
      alert('Não há dívidas para receber.');
      return;
    }

    const updatedSales = sales.map(sale => {
      const applied = allocations
        .filter(item => item.saleId === sale.id)
        .reduce((sum, item) => sum + cents(item.amount), 0);

      if (!applied) return sale;

      const newReceived = cents(Number(sale.received || 0)) + applied;
      const newBalance = Math.max(0, cents(sale.total) - newReceived);

      return {
        ...sale,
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
      amount: value,
      method,
      mode,
      allocations,
      createdAt: new Date().toISOString(),
    };

    setSales(updatedSales);
    setReceipts(current => [receipt, ...current]);

    localStorage.setItem('nexora-sales', JSON.stringify(updatedSales));
    localStorage.setItem(
      'nexora-receipts',
      JSON.stringify([receipt, ...receipts])
    );

    setAmount('');
    setSaleId('');
    setSplitAmounts({});

    alert('Recebimento registrado com sucesso!');
  }

  function startCorrection(receipt: Receipt) {
    setEditingReceiptId(receipt.id);
    setCorrectionAmount(String(receipt.amount));
    setCorrectionReason('');
  }

  function saveCorrection(receipt: Receipt) {
    const value = Number(correctionAmount);
    const target = cents(value);

    if (!Number.isFinite(value) || target <= 0) {
      alert('Informe um valor corrigido válido.');
      return;
    }

    if (!correctionReason.trim()) {
      alert('Informe o motivo da correção.');
      return;
    }

    const previousAllocations = receipt.allocations || [];
    const previousTotal = previousAllocations.reduce(
      (sum, item) => sum + cents(item.amount), 0
    );

    if (previousTotal !== cents(receipt.amount)) {
      alert('As alocações deste recebimento não conferem com o valor registrado. A correção foi cancelada para proteger os saldos.');
      return;
    }

    let remaining = target;
    const correctedAllocations: Allocation[] = [];

    for (const allocation of previousAllocations) {
      const sale = sales.find(item => item.id === allocation.saleId);

      if (!sale || sale.status === 'Cancelada') {
        alert('Uma venda vinculada não foi encontrada ou está cancelada. A correção foi cancelada.');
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

    if (remaining > 0) {
      alert('O valor corrigido ultrapassa o saldo disponível nas vendas vinculadas. Nenhuma alteração foi feita.');
      return;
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
      correctedBy: 'Usuário deste dispositivo',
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
            corrections: [...(item.corrections || []), correction],
          }
        : item
    );

    setSales(updatedSales);
    setReceipts(updatedReceipts);

    localStorage.setItem('nexora-sales', JSON.stringify(updatedSales));
    localStorage.setItem('nexora-receipts', JSON.stringify(updatedReceipts));

    setEditingReceiptId('');
    setCorrectionAmount('');
    setCorrectionReason('');

    alert('Recebimento corrigido. O lançamento original foi preservado no histórico.');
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
      <h2 style={{ marginBottom: 18 }}>Financeiro</h2>

      <section style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))',
        gap: 12,
        marginBottom: 22
      }}>
        {[
          ['Vendas', money(totalSales)],
          ['Recebido', money(totalReceived)],
          ['A receber', money(totalPending)],
        ].map(([label, value]) => (
          <div key={label} className="stat-card">
            <span>{label}</span>
            <strong>{value}</strong>
          </div>
        ))}
      </section>

      <section style={{
        background: '#fff',
        padding: 22,
        borderRadius: 12,
        marginBottom: 22
      }}>
        <h3>Registrar recebimento</h3>

        <label>Cliente *</label>
        <select
          style={fieldStyle}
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
          <div style={{
            background: '#f3f6fa',
            padding: 14,
            borderRadius: 8,
            marginBottom: 16
          }}>
            <strong>Saldo devedor: {money(debtTotal)}</strong>
            <p>{pendingSales.length} venda(s) pendente(s)</p>
          </div>
        )}

        <label>Forma de pagamento</label>
        <select
          style={fieldStyle}
          value={method}
          onChange={e => setMethod(e.target.value)}
        >
          <option>Pix</option>
          <option>Dinheiro</option>
          <option>Cartão</option>
          <option>Transferência</option>
        </select>

        <label>Como deseja abater o pagamento?</label>
        <select
          style={fieldStyle}
          value={mode}
          onChange={e => setMode(e.target.value)}
        >
          <option value="saldo">Abater do saldo total (mais antigas primeiro)</option>
          <option value="specific">Pagar uma venda específica</option>
          <option value="split">Dividir entre várias vendas</option>
        </select>

        {mode === 'specific' && (
          <>
            <label>Escolha a venda</label>
            <select
              style={fieldStyle}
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
          <div style={{
            background: '#f3f6fa',
            padding: 14,
            borderRadius: 8,
            marginBottom: 14
          }}>
            <strong>Distribua o pagamento entre as vendas</strong>
            {pendingSales.map(sale => (
              <div key={sale.id} style={{ marginTop: 12 }}>
                <label>
                  {sale.description} — saldo {money(sale.balance)}
                </label>
                <input
                  style={fieldStyle}
                  type="number"
                  min="0"
                  max={sale.balance}
                  step="0.01"
                  placeholder="Quanto será abatido?"
                  value={splitAmounts[sale.id] || ''}
                  onChange={e => setSplitAmounts(current => ({
                    ...current,
                    [sale.id]: e.target.value,
                  }))}
                />
              </div>
            ))}
            <p>Distribuído: <strong>{money(splitTotal)}</strong></p>
          </div>
        )}

        <label>Valor recebido (R$) *</label>
        <input
          style={fieldStyle}
          type="number"
          min="0.01"
          step="0.01"
          value={amount}
          onChange={e => setAmount(e.target.value)}
          placeholder="0,00"
        />

        {mode === 'split' && (
          <p style={{ marginBottom: 14 }}>
            A divisão precisa somar exatamente {money(Number(amount) || 0)}.
          </p>
        )}

        <button
          className="new-sale"
          onClick={saveReceipt}
          disabled={!client || pendingSales.length === 0}
        >
          Confirmar recebimento
        </button>

        {client && pendingSales.length === 0 && (
          <p style={{ marginTop: 12 }}>
            Este cliente não possui dívidas pendentes.
          </p>
        )}
      </section>

      <section style={{
        background: '#fff',
        padding: 22,
        borderRadius: 12
      }}>
        <h3>Histórico de recebimentos ({receipts.length})</h3>

        {receipts.length === 0 ? (
          <p>Nenhum recebimento registrado.</p>
        ) : (
          receipts.map(receipt => (
            <div key={receipt.id} style={{
              borderTop: '1px solid #e5e7eb',
              padding: '16px 0'
            }}>
              <strong>{receipt.clientName}</strong>
              <p>Valor: {money(receipt.amount)}</p>
              <p>Pagamento: {receipt.method}</p>
              <p>
                Modalidade: {
                  receipt.mode === 'saldo'
                    ? 'Saldo total'
                    : receipt.mode === 'specific'
                      ? 'Venda específica'
                      : 'Dividido entre vendas'
                }
              </p>
              <p>Abatimentos:</p>
              {receipt.allocations.map((item, index) => (
                <p key={index}>
                  • {item.description}: {money(item.amount)}
                </p>
              ))}
              <small>
                {new Date(receipt.createdAt).toLocaleString('pt-BR')}
              </small>

              {receipt.corrections && receipt.corrections.length > 0 && (
                <div style={{
                  background: '#fff8e6',
                  padding: 12,
                  borderRadius: 8,
                  marginTop: 12
                }}>
                  <strong>Histórico de correções ({receipt.corrections.length})</strong>
                  {receipt.corrections.map((correction, index) => (
                    <div key={index} style={{ marginTop: 8 }}>
                      <p>
                        {money(correction.previousAmount)} → {money(correction.correctedAmount)}
                      </p>
                      <p>Motivo: {correction.reason}</p>
                      <small>
                        {new Date(correction.correctedAt).toLocaleString('pt-BR')}
                        {' — '}{correction.correctedBy}
                      </small>
                    </div>
                  ))}
                </div>
              )}

              {editingReceiptId === receipt.id ? (
                <div style={{
                  background: '#f3f6fa',
                  padding: 14,
                  borderRadius: 8,
                  marginTop: 12
                }}>
                  <strong>Corrigir recebimento</strong>
                  <label>Valor correto (R$)</label>
                  <input
                    style={fieldStyle}
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={correctionAmount}
                    onChange={e => setCorrectionAmount(e.target.value)}
                  />
                  <label>Motivo da correção *</label>
                  <textarea
                    style={{ ...fieldStyle, minHeight: 75 }}
                    value={correctionReason}
                    onChange={e => setCorrectionReason(e.target.value)}
                    placeholder="Explique o motivo da correção"
                  />
                  <button
                    type="button"
                    onClick={() => saveCorrection(receipt)}
                  >
                    Salvar correção
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingReceiptId('')}
                    style={{ marginLeft: 8 }}
                  >
                    Cancelar
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => startCorrection(receipt)}
                  style={{ marginTop: 12 }}
                >
                  Corrigir recebimento
                </button>
              )}
            </div>
          ))
        )}
      </section>
    </div>
  );
}

export default Finance;
