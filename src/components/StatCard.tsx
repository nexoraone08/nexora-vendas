// KPI do Dashboard (Etapa 0, proposta §3.2). Só apresentação do valor
// que o App já calcula — nenhum cálculo vive aqui.
import type { ReactNode } from 'react';

type StatCardProps = {
  label: string;
  value: string;
  hint: string;
  icon: ReactNode;
};

export default function StatCard({ label, value, hint, icon }: StatCardProps) {
  return (
    <div className="nx-stat">
      <div className="nx-stat-top">
        {icon}
        <span>{label}</span>
      </div>
      <strong className="nx-stat-value">{value}</strong>
      <small>{hint}</small>
    </div>
  );
}
