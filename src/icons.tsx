// Ícones próprios do NEXORA VENDAS — SVG inline, zero dependência.
// Traço 1.8px, tamanho 18–20px, currentColor (Etapa 0, Proposta Visual v1 §2.7).
// Aprovado pelo Ailton em 2026-12-11: sem lucide-react, sem pacotes novos.

import type { ReactNode } from 'react';

type IconProps = {
  size?: number;
  className?: string;
};

function Base({ size = 20, className, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function IconDashboard(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="3" y="3" width="7" height="9" rx="1.5" />
      <rect x="14" y="3" width="7" height="5" rx="1.5" />
      <rect x="14" y="12" width="7" height="9" rx="1.5" />
      <rect x="3" y="16" width="7" height="5" rx="1.5" />
    </Base>
  );
}

export function IconPlus(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M12 5v14M5 12h14" />
    </Base>
  );
}

export function IconSales(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M6 2h12v20l-3-2-3 2-3-2-3 2V2z" />
      <path d="M9 7h6M9 11h6" />
    </Base>
  );
}

export function IconClients(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5" />
      <path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M17.5 15.4c2 .6 3.5 2.1 4 4.6" />
    </Base>
  );
}

export function IconRoutes(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2z" />
      <path d="M9 4v14M15 6v14" />
    </Base>
  );
}

export function IconStatement(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6z" />
      <path d="M14 2v6h6M9 13h6M9 17h6" />
    </Base>
  );
}

export function IconProducts(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M21 8 12 3 3 8v8l9 5 9-5V8z" />
      <path d="M3 8l9 5 9-5M12 13v8" />
    </Base>
  );
}

export function IconOrders(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M16.5 9.4 7.55 4.24" />
      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
      <path d="M3.3 7 12 12l8.7-5M12 22V12" />
    </Base>
  );
}

export function IconReports(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M3 3v18h18" />
      <path d="M7 15v-4M12 15V7M17 15v-6" />
    </Base>
  );
}

export function IconFinance(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M21 12V7H5a2 2 0 0 1 0-4h14v4" />
      <path d="M3 5v14a2 2 0 0 0 2 2h16v-5" />
      <path d="M18 12a2 2 0 0 0 0 4h4v-4h-4z" />
    </Base>
  );
}

export function IconPlans(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M12 2.5 14.9 8.6 21.5 9.5 16.7 14.1 17.9 20.7 12 17.6 6.1 20.7 7.3 14.1 2.5 9.5 9.1 8.6 12 2.5z" />
    </Base>
  );
}

export function IconCloud(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M17.5 19a4.5 4.5 0 0 0 .4-8.98 6 6 0 0 0-11.7 1.62A4 4 0 0 0 7 19h10.5z" />
    </Base>
  );
}

export function IconSettings(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </Base>
  );
}

export function IconMore(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="5" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1" fill="currentColor" stroke="none" />
    </Base>
  );
}

export function IconCheck(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M20 6 9 17l-5-5" />
    </Base>
  );
}

export function IconAlert(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
      <path d="M12 9v4M12 17h.01" />
    </Base>
  );
}

export function IconX(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M18 6 6 18M6 6l12 12" />
    </Base>
  );
}

export function IconWhatsApp(props: IconProps) {
  return (
    <svg
      width={props.size ?? 20}
      height={props.size ?? 20}
      viewBox="0 0 32 32"
      fill="currentColor"
      className={props.className}
      aria-hidden="true"
    >
      <path d="M16 3C8.8 3 3 8.7 3 15.8c0 2.5.7 4.8 2 6.8L3.5 29l6.6-1.7c1.8 1 3.8 1.5 5.9 1.5 7.2 0 13-5.8 13-12.9C29 8.7 23.2 3 16 3zm0 23.5c-1.9 0-3.8-.5-5.4-1.5l-.4-.2-3.9 1 1-3.8-.3-.4a10.6 10.6 0 0 1-1.7-5.8C5.3 9.9 10.1 5.2 16 5.2s10.7 4.7 10.7 10.6S21.9 26.5 16 26.5zm5.9-7.9c-.3-.2-1.8-.9-2.1-1s-.5-.2-.7.2-.8 1-1 1.2-.4.2-.7.1c-.4-.2-1.4-.5-2.6-1.6-1-.8-1.6-1.8-1.8-2.1-.2-.3 0-.5.1-.7l.5-.6c.2-.2.2-.4.3-.6.1-.2 0-.4 0-.6s-.7-1.7-1-2.3c-.2-.6-.5-.5-.7-.5h-.6c-.2 0-.6.1-.9.4-.3.4-1.2 1.2-1.2 2.8s1.2 3.2 1.4 3.4c.2.2 2.4 3.7 5.8 5.1.8.3 1.4.5 1.9.6.8.2 1.5.2 2 .1.6-.1 1.8-.7 2.1-1.4.3-.7.3-1.3.2-1.4-.1-.2-.3-.3-.6-.5z" />
    </svg>
  );
}

export function IconMoney(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="2" y="6" width="20" height="12" rx="2" />
      <circle cx="12" cy="12" r="2.6" />
      <path d="M6 12h.01M18 12h.01" />
    </Base>
  );
}

export function IconBell(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.7 21a2 2 0 0 1-3.4 0" />
    </Base>
  );
}

export function IconCalendar(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18" />
    </Base>
  );
}

/* ---------- v8.3: ícones da referência visual do Ailton ---------- */

export function IconHome(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V21h14V9.5" />
      <path d="M9.5 21v-6h5v6" />
    </Base>
  );
}

export function IconCart(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="9" cy="20" r="1.6" />
      <circle cx="17" cy="20" r="1.6" />
      <path d="M2.5 3h2l2.6 12.5a2 2 0 0 0 2 1.5h8.7a2 2 0 0 0 2-1.6L21.5 7H6" />
    </Base>
  );
}

export function IconPin(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11z" />
      <circle cx="12" cy="10" r="2.8" />
    </Base>
  );
}

export function IconClock(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3.5 2" />
    </Base>
  );
}

export function IconCheckCircle(props: IconProps) {
  return (
    <svg
      width={props.size ?? 20}
      height={props.size ?? 20}
      viewBox="0 0 24 24"
      fill="currentColor"
      className={props.className}
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" />
      <path
        d="m8 12.5 2.7 2.7L16.5 9"
        fill="none"
        stroke="#fff"
        strokeWidth={2.4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconChevronRight(props: IconProps) {
  return (
    <Base {...props}>
      <path d="m9 5 7 7-7 7" />
    </Base>
  );
}

/**
 * Logo "N" premium do NEXORA VENDAS (v8.4): N geométrico inclinado,
 * traços fortes, degradê ciano → azul elétrico, faceta luminosa na
 * diagonal e cortes de velocidade (máscara) que dão sensação de
 * movimento. SVG próprio, nítido em qualquer tamanho, sem caixa.
 */
export function IconLogoN({ size = 44 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 60 48" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="nx-logo-grad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#4fd8f7" />
          <stop offset="45%" stopColor="#1d9bf0" />
          <stop offset="100%" stopColor="#0b5fd0" />
        </linearGradient>
        <linearGradient id="nx-logo-facet" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
        <mask id="nx-logo-cuts">
          <rect x="0" y="0" width="60" height="48" fill="#fff" />
          {/* Cortes de velocidade: fendas inclinadas atravessando a marca */}
          <path d="M-2 15 L30 11 L30 14.5 L-2 18.5 Z" fill="#000" />
          <path d="M22 33 L62 29 L62 32.5 L22 36.5 Z" fill="#000" />
        </mask>
      </defs>
      <g transform="skewX(-7) translate(4 0)" mask="url(#nx-logo-cuts)">
        {/* Haste esquerda */}
        <path d="M4 46 V2 h11.5 V46 Z" fill="url(#nx-logo-grad)" />
        {/* Diagonal forte */}
        <path d="M4 2 h11.5 L46 34.5 V46 H34.5 L4 13.5 Z" fill="url(#nx-logo-grad)" />
        {/* Haste direita com topo em ponta (seta de avanço) */}
        <path d="M40.5 46 V9 L46 2 h6.5 V46 Z" fill="url(#nx-logo-grad)" />
        {/* Faceta luminosa sobre a diagonal */}
        <path d="M4 2 h11.5 L46 34.5 V40 L10 8.5 Z" fill="url(#nx-logo-facet)" />
      </g>
    </svg>
  );
}

/** Avatar de pessoa: círculo claro, silhueta azul-marinho, ponto verde. */
export function IconPersonAvatar({ size = 56 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 56 56" aria-hidden="true">
      <circle cx="28" cy="28" r="27" fill="#d9e6f5" />
      <circle cx="28" cy="21" r="9" fill="#163a5c" />
      <path d="M9 48c3.5-8.5 10.5-13 19-13s15.5 4.5 19 13c-5 4.4-11.6 7-19 7S14 52.4 9 48z" fill="#163a5c" />
      <circle cx="45" cy="44" r="6" fill="#22c55e" stroke="#fff" strokeWidth="2.5" />
    </svg>
  );
}

/** Carteira grande preenchida em azul elétrico, com cartão saindo. */
export function IconWalletBig({ size = 92 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" aria-hidden="true">
      <defs>
        <linearGradient id="nx-wallet-grad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#2ea8f2" />
          <stop offset="100%" stopColor="#0b6fd6" />
        </linearGradient>
        <linearGradient id="nx-card-grad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#7dd3f8" />
          <stop offset="100%" stopColor="#1d7fe0" />
        </linearGradient>
      </defs>
      <rect x="18" y="14" width="58" height="38" rx="7" fill="url(#nx-card-grad)" transform="rotate(-7 47 33)" />
      <rect x="18" y="22" width="58" height="9" fill="rgba(11,31,58,0.35)" transform="rotate(-7 47 33)" />
      <path
        d="M10 38a8 8 0 0 1 8-8h60a8 8 0 0 1 8 8v34a8 8 0 0 1-8 8H18a8 8 0 0 1-8-8V38z"
        fill="url(#nx-wallet-grad)"
      />
      <path d="M10 44h76v6H10z" fill="rgba(255,255,255,0.18)" />
      <path
        d="M62 54h24v18H62a9 9 0 0 1 0-18z"
        fill="#0b4f9e"
      />
      <circle cx="72" cy="63" r="4" fill="#fff" />
    </svg>
  );
}
