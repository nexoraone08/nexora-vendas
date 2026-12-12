// Cartão padrão do NEXORA VENDAS (Etapa 0). Só aparência — nenhuma lógica.
import type { ReactNode } from 'react';

type CardProps = {
  children: ReactNode;
  title?: string;
  subtitle?: string;
  className?: string;
};

export default function Card({ children, title, subtitle, className }: CardProps) {
  return (
    <section className={className ? `nx-card ${className}` : 'nx-card'}>
      {title ? <h3>{title}</h3> : null}
      {subtitle ? <p className="nx-card-subtitle">{subtitle}</p> : null}
      {children}
    </section>
  );
}
