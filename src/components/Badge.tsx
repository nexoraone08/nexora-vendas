// Badge de status do NEXORA VENDAS (Etapa 0, proposta §2.5). Só aparência.
type BadgeTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

type BadgeProps = {
  tone?: BadgeTone;
  children: string;
};

const toneClass: Record<BadgeTone, string> = {
  success: 'nx-badge-success',
  warning: 'nx-badge-warning',
  danger: 'nx-badge-danger',
  info: 'nx-badge-info',
  neutral: 'nx-badge-neutral',
};

export default function Badge({ tone = 'neutral', children }: BadgeProps) {
  return <span className={`nx-badge ${toneClass[tone]}`}>{children}</span>;
}

/** Cor do badge para o status de uma venda (mesma regra de SalesHistory). */
export function saleBadgeTone(status: string): BadgeTone {
  if (status === 'Paga') return 'success';
  if (status === 'Cancelada') return 'danger';
  return 'warning';
}
