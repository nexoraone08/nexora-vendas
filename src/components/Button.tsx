// Botão padrão do NEXORA VENDAS (Etapa 0). Variantes aprovadas na proposta §2.4.
// Só aparência — nenhuma lógica de negócio.
import type { ButtonHTMLAttributes, ReactNode } from 'react';

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'whatsapp';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: 'normal' | 'small';
  children: ReactNode;
};

const variantClass: Record<ButtonVariant, string> = {
  primary: 'nx-btn-primary',
  secondary: 'nx-btn-secondary',
  ghost: 'nx-btn-ghost',
  danger: 'nx-btn-danger',
  whatsapp: 'nx-btn-whatsapp',
};

export default function Button({ variant = 'primary', size = 'normal', children, className, ...rest }: ButtonProps) {
  const classes = ['nx-btn', variantClass[variant], size === 'small' ? 'nx-btn-sm' : '', className ?? '']
    .filter(Boolean)
    .join(' ');
  return (
    <button type="button" className={classes} {...rest}>
      {children}
    </button>
  );
}
