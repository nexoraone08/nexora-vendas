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

export function IconMail(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="2.5" y="5" width="19" height="14" rx="2" />
      <path d="m3.5 7 8.5 6 8.5-6" />
    </Base>
  );
}

export function IconCamera(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M4 8h2.5l1.8-2.5h7.4L17.5 8H20a1.5 1.5 0 0 1 1.5 1.5V18A1.5 1.5 0 0 1 20 19.5H4A1.5 1.5 0 0 1 2.5 18V9.5A1.5 1.5 0 0 1 4 8Z" />
      <circle cx="12" cy="13.5" r="3.5" />
    </Base>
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

export function IconEye(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="3" />
    </Base>
  );
}

export function IconEyeOff(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M4 4l16 16" />
      <path d="M10.6 6.1A9.8 9.8 0 0 1 12 6c6 0 9.5 6 9.5 6a17.6 17.6 0 0 1-2.7 3.2M6.6 8A16.9 16.9 0 0 0 2.5 12S6 18 12 18c1.2 0 2.3-.2 3.3-.6" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </Base>
  );
}

export function IconChevronRight(props: IconProps) {
  return (
    <Base {...props}>
      <path d="m9 5 7 7-7 7" />
    </Base>
  );
}

/* ---------- v8.11.0: assistente de IA ---------- */

export function IconAssistant(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 21l2-5.6A8.5 8.5 0 1 1 21 11.5z" />
      <path d="M12 7l.9 2.1L15 10l-2.1.9L12 13l-.9-2.1L9 10l2.1-.9L12 7z" />
    </Base>
  );
}

export function IconMic(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="9" y="2.5" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" />
    </Base>
  );
}

export function IconSend(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M21 3 10.5 13.5M21 3l-6.8 18-3.7-7.5L3 9.8 21 3z" />
    </Base>
  );
}

export function IconStop(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </Base>
  );
}

/**
 * Identidade NEXORA VENDAS (v8.5, aprovada pelo Ailton em 2026-12-14):
 * símbolo N grosso tecnológico com facetas em degradê ciano → azul
 * elétrico e anel orbital de movimento envolvendo o N. Recriado em
 * SVG próprio a partir da referência dele (sem usar a imagem como
 * fotografia); fundo transparente, legível em tamanho de menu.
 * Arquivos de marca: public/nexora-icon.svg (ícone do app) e
 * logo-nexora/ (escuro/claro/símbolo) entregues junto da versão.
 */
export function IconLogoN({ size = 56 }: { size?: number }) {
  const height = Math.round((size * 200) / 224);
  return (
    <svg width={size} height={height} viewBox="0 0 224 200" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="nx85-left" x1="0" y1="0" x2="0.35" y2="1">
          <stop offset="0" stopColor="#cffafe" /><stop offset="0.3" stopColor="#67e8f9" />
          <stop offset="0.7" stopColor="#0ea5e9" /><stop offset="1" stopColor="#0269cd" />
        </linearGradient>
        <linearGradient id="nx85-diag" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#a5f3fc" /><stop offset="0.35" stopColor="#22d3ee" />
          <stop offset="0.75" stopColor="#0ea5e9" /><stop offset="1" stopColor="#1d4ed8" />
        </linearGradient>
        <linearGradient id="nx85-right" x1="0" y1="0" x2="0.3" y2="1">
          <stop offset="0" stopColor="#38bdf8" /><stop offset="0.45" stopColor="#0284c7" />
          <stop offset="1" stopColor="#082fa0" />
        </linearGradient>
        <linearGradient id="nx85-ring" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#0ea5e9" /><stop offset="0.4" stopColor="#22d3ee" />
          <stop offset="0.75" stopColor="#a5f3fc" /><stop offset="1" stopColor="#e0feff" />
        </linearGradient>
        <filter id="nx85-glow" x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="3.2" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
        <clipPath id="nx85-clip">
          <polygon points="38,168 58,32 94,32 141,104 153,32 188,32 168,168 131,168 83,94 73,168" />
        </clipPath>
      </defs>
      {/* Anel orbital atrás do N */}
      <path d="M9.8 125.1 A108 37 -18 0 1 208.3 60.7" fill="none" stroke="url(#nx85-ring)" strokeWidth="5" strokeLinecap="round" opacity="0.9" />
      <polygon points="38,168 58,32 94,32 141,104 153,32 188,32 168,168 131,168 83,94 73,168" fill="#04143e" opacity="0.35" transform="translate(3 5)" />
      <g clipPath="url(#nx85-clip)">
        <polygon points="131,168 153,32 188,32 168,168" fill="url(#nx85-right)" />
        <polygon points="58,32 94,32 168,168 131,168" fill="url(#nx85-diag)" />
        <polygon points="38,168 58,32 94,32 73,168" fill="url(#nx85-left)" />
        <polygon points="58,32 94,32 92,43 56,43" fill="#ffffff" opacity="0.55" />
        <polygon points="153,32 188,32 186,43 151,43" fill="#ffffff" opacity="0.4" />
        <line x1="94" y1="32" x2="168" y2="168" stroke="#e0feff" strokeWidth="2.2" opacity="0.65" />
        <line x1="58" y1="32" x2="131" y2="168" stroke="#023c8c" strokeWidth="2.6" opacity="0.45" />
        <polygon points="58,32 72,32 52,168 38,168" fill="#ffffff" opacity="0.2" />
      </g>
      <polygon points="38,168 58,32 94,32 141,104 153,32 188,32 168,168 131,168 83,94 73,168" fill="none" stroke="#a5f3fc" strokeWidth="1.6" opacity="0.8" strokeLinejoin="round" />
      {/* Anel orbital na frente, com brilho */}
      <g filter="url(#nx85-glow)">
        <path d="M9.8 125.1 A108 37 -18 0 0 208.3 60.7" fill="none" stroke="url(#nx85-ring)" strokeWidth="7" strokeLinecap="round" />
        <path d="M9.8 125.1 A108 37 -18 0 0 208.3 60.7" fill="none" stroke="#f5ffff" strokeWidth="2.2" strokeLinecap="round" opacity="0.75" />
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

/** Celular com seta para baixo: instalar o aplicativo (v8.13.0). */
export function IconInstall(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
      <path d="M12 7v6M9.5 10.5 12 13l2.5-2.5" />
      <path d="M10.5 18.5h3" />
    </Base>
  );
}
