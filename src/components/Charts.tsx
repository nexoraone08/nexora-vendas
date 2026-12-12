// Gráficos SVG nativos do NEXORA VENDAS (Etapa 0, proposta §2.6).
// Zero dependência. Só desenham os dados que o App já calcula.

import { IconReports } from '../icons';

export type DayPoint = {
  /** Rótulo curto do dia (ex.: "05/12"). */
  label: string;
  /** Valor em R$ do dia. */
  value: number;
  /** true quando é o dia de hoje (barra em destaque). */
  isToday: boolean;
};

type BarChartProps = {
  days: DayPoint[];
  emptyText?: string;
};

/** Gráfico de barras de vendas por dia (últimos 14 dias). */
export function SalesBarChart({ days, emptyText = 'Sem vendas nos últimos 14 dias.' }: BarChartProps) {
  const max = Math.max(0, ...days.map((day) => day.value));
  const total = days.reduce((sum, day) => sum + day.value, 0);

  if (days.length === 0 || total === 0) {
    return (
      <div className="nx-chart-empty">
        <IconReports size={28} />
        <strong>Sem movimento no período</strong>
        <p>{emptyText}</p>
      </div>
    );
  }

  return (
    <div>
      <div className="nx-chart-bars" role="img" aria-label={`Vendas por dia nos últimos 14 dias. Total: ${total.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`}>
        {days.map((day) => {
          const height = max > 0 ? Math.max(2, Math.round((day.value / max) * 140)) : 2;
          return (
            <div key={day.label} className="nx-chart-bar-wrap" title={`${day.label}: ${day.value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`}>
              <div
                className={day.isToday ? 'nx-chart-bar nx-chart-bar-today' : 'nx-chart-bar'}
                style={{ height }}
              />
              <span className="nx-chart-day">{day.label}</span>
            </div>
          );
        })}
      </div>
      <p className="nx-chart-total" style={{ marginTop: 12 }}>
        Total nos últimos 14 dias: <strong>{total.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</strong>
      </p>
    </div>
  );
}

export type DebtorPoint = {
  id: string;
  name: string;
  value: number;
};

/** Barras horizontais de maiores devedores (só apresentação). */
export function DebtorsBarList({ debtors, maxValue }: { debtors: DebtorPoint[]; maxValue: number }) {
  if (debtors.length === 0) return null;
  return (
    <div>
      {debtors.map((debtor) => (
        <div key={debtor.id} className="nx-debtor">
          <div className="nx-debtor-info">
            <div className="nx-debtor-name">{debtor.name}</div>
            <div className="nx-debtor-bar">
              <div
                className="nx-debtor-bar-fill"
                style={{ width: `${maxValue > 0 ? Math.max(4, Math.round((debtor.value / maxValue) * 100)) : 0}%` }}
              />
            </div>
          </div>
          <span className="nx-debtor-value">
            {debtor.value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
          </span>
        </div>
      ))}
    </div>
  );
}
