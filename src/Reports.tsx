// Relatórios do NEXORA VENDAS (v4).
// Tudo calculado a partir dos dados reais do LocalStorage — nunca fictício.
// Exportação em CSV por relatório; PDF é feito pela impressão do navegador
// (botão "Imprimir / salvar em PDF"), sem dependência nova.

import { useState } from 'react';
import {
  money,
  loadCredits,
  clientCreditTotal,
  createReceivedCalculator,
  readStorage,
  type Credit,
} from './nexoraData';
import { toCsv, brMoney, brDate, downloadTextFile } from './backup';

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

type Receipt = {
  id: string;
  clientId: string;
  clientName: string;
  amount: number;
  method: string;
  mode?: string;
  allocations?: { saleId: string; description: string; amount: number }[];
  createdAt: string;
};

type Client = {
  id: string;
  name: string;
};

type Preset = 'Hoje' | 'Este mês' | 'Últimos 30 dias' | 'Todos';

function periodRange(preset: Preset, from: string, to: string): { start: Date | null; end: Date | null } {
  if (from || to) {
    const start = from ? new Date(from + 'T00:00:00') : null;
    const end = to ? new Date(to + 'T23:59:59') : null;
    return { start, end };
  }
  const now = new Date();
  if (preset === 'Hoje') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return { start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
  }
  if (preset === 'Este mês') {
    return { start: new Date(now.getFullYear(), now.getMonth(), 1), end: null };
  }
  if (preset === 'Últimos 30 dias') {
    const start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    return { start, end: null };
  }
  return { start: null, end: null };
}

function inRange(dateStr: string, start: Date | null, end: Date | null): boolean {
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return false;
  if (start && date < start) return false;
  if (end && date > end) return false;
  return true;
}

const presetLabel = (preset: Preset, from: string, to: string) =>
  from || to
    ? `de ${from || 'início'} até ${to || 'hoje'}`
    : preset === 'Todos'
      ? 'todo o período'
      : preset.toLowerCase();

function Reports() {
  const sales = readStorage<Sale[]>('nexora-sales', []);
  const receipts = readStorage<Receipt[]>('nexora-receipts', []);
  const clients = readStorage<Client[]>('nexora-clients', []);
  const credits = loadCredits();

  const [preset, setPreset] = useState<Preset>('Este mês');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const { start, end } = periodRange(preset, from, to);

  const activeSales = sales.filter((s) => s.status !== 'Cancelada');
  const periodSales = activeSales.filter((s) => inRange(s.createdAt, start, end));
  const periodReceipts = receipts.filter((r) => inRange(r.createdAt, start, end));

  const totalSold = periodSales.reduce((sum, s) => sum + Number(s.total || 0), 0);
  // "Recebido no período": MESMA regra do Dashboard (v8.8) — dinheiro
  // que entrou no período (recebimentos em dinheiro + entrada no ato
  // da venda), sem contar abatimento de crédito como dinheiro novo.
  const totalReceivedPeriod = createReceivedCalculator(activeSales, receipts)(start, end);
  const cashReceipts = periodReceipts.filter((r) => r.method !== 'Crédito');
  const creditReceipts = periodReceipts.filter((r) => r.method === 'Crédito');
  const totalCash = cashReceipts.reduce((sum, r) => sum + Number(r.amount || 0), 0);
  const totalCreditApplied = creditReceipts.reduce((sum, r) => sum + Number(r.amount || 0), 0);
  const ticketMedio = periodSales.length > 0 ? totalSold / periodSales.length : 0;
  const clientesAtendidos = new Set(periodSales.map((s) => s.clientId)).size;

  // Por forma de pagamento (vendas do período).
  const byMethod = new Map<string, { count: number; total: number }>();
  for (const sale of periodSales) {
    const key = sale.paymentMethod || 'Não informado';
    const current = byMethod.get(key) || { count: 0, total: 0 };
    current.count += 1;
    current.total += Number(sale.total || 0);
    byMethod.set(key, current);
  }

  // Dívidas: saldo em aberto de todas as vendas ativas (não só do período).
  const debtByClient = new Map<string, { name: string; sales: number; balance: number }>();
  for (const sale of activeSales) {
    if (Number(sale.balance || 0) <= 0) continue;
    const current = debtByClient.get(sale.clientId) || {
      name: sale.clientName,
      sales: 0,
      balance: 0,
    };
    current.sales += 1;
    current.balance += Number(sale.balance || 0);
    debtByClient.set(sale.clientId, current);
  }
  const debts = [...debtByClient.entries()]
    .map(([clientId, data]) => ({
      clientId,
      name: data.name,
      sales: data.sales,
      balance: data.balance,
      credit: clientCreditTotal(credits, clientId),
    }))
    .sort((a, b) => b.balance - a.balance);
  const totalDebt = debts.reduce((sum, d) => sum + d.balance, 0);
  const totalCreditOpen: number = (credits as Credit[]).reduce(
    (sum, c) => sum + Number(c.amount || 0),
    0
  );

  function exportCsv(filename: string, csv: string) {
    downloadTextFile(filename, csv, 'text/csv;charset=utf-8');
  }

  const salesCsv = () =>
    toCsv(
      ['Data', 'Cliente', 'Descrição', 'Total (R$)', 'Recebido (R$)', 'Saldo (R$)', 'Situação', 'Forma de pagamento'],
      periodSales.map((s) => [
        brDate(s.createdAt),
        s.clientName,
        s.description,
        brMoney(s.total),
        brMoney(s.received),
        brMoney(s.balance),
        s.status,
        s.paymentMethod,
      ])
    );

  const receiptsCsvFiltered = () =>
    toCsv(
      ['Data', 'Cliente', 'Valor (R$)', 'Forma de pagamento', 'Modalidade'],
      periodReceipts.map((r) => [
        brDate(r.createdAt),
        r.clientName,
        brMoney(r.amount),
        r.method,
        r.mode || '',
      ])
    );

  const debtsCsv = () =>
    toCsv(
      ['Cliente', 'Vendas em aberto', 'Total a receber (R$)', 'Crédito disponível (R$)'],
      debts.map((d) => [d.name, d.sales, brMoney(d.balance), brMoney(d.credit)])
    );

  return (
    <div className="nx-page">
      <section className="nx-section">
        <h2 className="nx-page-title">Relatórios</h2>
        <p className="nx-page-sub">
          Dados reais do aplicativo, {presetLabel(preset, from, to)}. Use os
          filtros para mudar o período e exporte cada relatório em CSV.
        </p>

        <div className="report-actions nx-form-grid">
          <div className="nx-field">
            <label className="nx-label">
              Período
              <select
                className="nx-input"
                value={preset}
                onChange={(e) => setPreset(e.target.value as Preset)}
              >
                <option value="Hoje">Hoje</option>
                <option value="Este mês">Este mês</option>
                <option value="Últimos 30 dias">Últimos 30 dias</option>
                <option value="Todos">Todos</option>
              </select>
            </label>
          </div>
          <div className="nx-field">
            <label className="nx-label">
              De
              <input
                className="nx-input"
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </label>
          </div>
          <div className="nx-field">
            <label className="nx-label">
              Até
              <input
                className="nx-input"
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </label>
          </div>
          {(from || to) && (
            <button
              className="nx-btn nx-btn-ghost"
              onClick={() => {
                setFrom('');
                setTo('');
              }}
            >
              Limpar datas
            </button>
          )}
          <button className="nx-btn nx-btn-primary" onClick={() => window.print()}>
            Imprimir / salvar em PDF
          </button>
        </div>
      </section>

      <h3 className="nx-section-title">Desempenho comercial — {presetLabel(preset, from, to)}</h3>
      <section className="stats">
        <div className="stat-card">
          <span>Total vendido</span>
          <strong>{money(totalSold)}</strong>
          <small>{periodSales.length} venda(s)</small>
        </div>
        <div className="stat-card">
          <span>Total recebido no período</span>
          <strong>{money(totalReceivedPeriod)}</strong>
          <small>Mesma conta do Dashboard: entrada nas vendas + recebimentos em dinheiro</small>
        </div>
        <div className="stat-card">
          <span>Recebimentos em dinheiro</span>
          <strong>{money(totalCash)}</strong>
          <small>{cashReceipts.length} recebimento(s) · crédito abatido: {money(totalCreditApplied)}</small>
        </div>
        <div className="stat-card">
          <span>Ticket médio</span>
          <strong>{money(ticketMedio)}</strong>
          <small>{clientesAtendidos} cliente(s) atendido(s)</small>
        </div>
      </section>

      <section className="nx-section">
        <h3 className="nx-section-title">Vendas por forma de pagamento</h3>
        {byMethod.size === 0 ? (
          <p className="nx-muted">Nenhuma venda neste período.</p>
        ) : (
          <table className="report-table">
            <thead>
              <tr>
                <th>Forma de pagamento</th>
                <th>Qtd.</th>
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {[...byMethod.entries()].map(([method, data]) => (
                <tr key={method}>
                  <td>{method}</td>
                  <td>{data.count}</td>
                  <td>{money(data.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="report-actions nx-actions">
          <button className="nx-btn nx-btn-ghost" onClick={() => exportCsv('nexora-relatorio-vendas.csv', salesCsv())}>
            Exportar vendas (CSV)
          </button>
        </div>
      </section>

      <section className="nx-section">
        <h3 className="nx-section-title">Recebimentos — {presetLabel(preset, from, to)}</h3>
        <p>
          Total em dinheiro: <strong className="nx-strong">{money(totalCash)}</strong> · Crédito
          abatido: <strong className="nx-strong">{money(totalCreditApplied)}</strong>
        </p>
        {periodReceipts.length === 0 ? (
          <p className="nx-muted">Nenhum recebimento neste período.</p>
        ) : (
          <table className="report-table">
            <thead>
              <tr>
                <th>Data</th>
                <th>Cliente</th>
                <th>Valor</th>
                <th>Forma</th>
              </tr>
            </thead>
            <tbody>
              {[...periodReceipts]
                .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
                .map((r) => (
                  <tr key={r.id}>
                    <td>{new Date(r.createdAt).toLocaleDateString('pt-BR')}</td>
                    <td>{r.clientName}</td>
                    <td>{money(Number(r.amount || 0))}</td>
                    <td>{r.method}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
        <div className="report-actions nx-actions">
          <button className="nx-btn nx-btn-ghost" onClick={() => exportCsv('nexora-relatorio-recebimentos.csv', receiptsCsvFiltered())}>
            Exportar recebimentos (CSV)
          </button>
        </div>
      </section>

      <section className="nx-section">
        <h3 className="nx-section-title">Dívidas e inadimplentes</h3>
        <p>
          Total a receber: <strong className="nx-strong">{money(totalDebt)}</strong> ·{' '}
          {debts.length} cliente(s) devendo · Crédito disponível no total:{' '}
          <strong className="nx-strong">{money(totalCreditOpen)}</strong>
        </p>
        {debts.length === 0 ? (
          <p className="nx-muted">Nenhum cliente com saldo em aberto. Clientes sem dívida não aparecem aqui.</p>
        ) : (
          <table className="report-table">
            <thead>
              <tr>
                <th>Cliente</th>
                <th>Vendas em aberto</th>
                <th>A receber</th>
                <th>Crédito</th>
              </tr>
            </thead>
            <tbody>
              {debts.map((d) => (
                <tr key={d.clientId}>
                  <td>{d.name}</td>
                  <td>{d.sales}</td>
                  <td>{money(d.balance)}</td>
                  <td>{money(d.credit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="report-actions nx-actions">
          <button className="nx-btn nx-btn-ghost" onClick={() => exportCsv('nexora-relatorio-dividas.csv', debtsCsv())}>
            Exportar dívidas (CSV)
          </button>
        </div>
      </section>

      <section className="nx-section">
        <h3 className="nx-section-title">Histórico financeiro — {presetLabel(preset, from, to)}</h3>
        <p className="nx-muted">
          {periodReceipts.length} recebimento(s) no período. Os abatimentos de
          crédito aparecem como “Crédito” na forma de pagamento.
        </p>
        {periodReceipts.length === 0 ? (
          <p className="nx-muted">Nenhum lançamento neste período.</p>
        ) : (
          <table className="report-table">
            <thead>
              <tr>
                <th>Data</th>
                <th>Cliente</th>
                <th>Valor</th>
                <th>Forma</th>
                <th>Modalidade</th>
              </tr>
            </thead>
            <tbody>
              {[...periodReceipts]
                .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
                .map((r) => (
                  <tr key={r.id}>
                    <td>{new Date(r.createdAt).toLocaleString('pt-BR')}</td>
                    <td>{r.clientName}</td>
                    <td>{money(Number(r.amount || 0))}</td>
                    <td>{r.method}</td>
                    <td>{r.mode || '—'}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
        <div className="report-actions nx-actions">
          <button className="nx-btn nx-btn-ghost" onClick={() => exportCsv('nexora-relatorio-historico-financeiro.csv', receiptsCsvFiltered())}>
            Exportar histórico (CSV)
          </button>
        </div>
      </section>

      <p className="nx-muted">
        {clients.length} cliente(s) cadastrado(s) no total. Vendas canceladas
        não entram nos totais.
      </p>
    </div>
  );
}

export default Reports;
