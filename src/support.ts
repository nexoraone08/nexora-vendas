// Suporte oficial do NEXORA VENDAS (v8.8.4).
//
// O suporte é do produto, não de cada cliente: o número oficial é
// configurado UMA vez por quem publica o app, na variável de ambiente
// VITE_SUPPORT_WHATSAPP (na Vercel: Settings → Environment Variables),
// e vale igual para todos os usuários. Nenhum número fica no código e
// o cliente não edita suporte em Configurações.
//
// Sem a variável (ou com valor inválido), o botão/cartão de suporte
// simplesmente não aparece — nunca usamos número fictício.

/** Mensagem inicial fixa do suporte oficial. */
export const SUPPORT_MESSAGE = 'Olá! Preciso de suporte com o NEXORA VENDAS.';

/**
 * Normaliza o número configurado: só dígitos, com código do país + DDD.
 * Retorna '' quando ausente ou inválido (menos de 12 ou mais de 15 dígitos).
 */
export function normalizeSupportPhone(raw: string | undefined | null): string {
  const digits = (raw || '').replace(/\D/g, '');
  if (digits.length < 12 || digits.length > 15) return '';
  return digits;
}

/** Link wa.me do suporte para o número informado, ou null se inválido. */
export function supportWhatsAppLink(raw: string | undefined | null): string | null {
  const phone = normalizeSupportPhone(raw);
  if (!phone) return null;
  return 'https://wa.me/' + phone + '?text=' + encodeURIComponent(SUPPORT_MESSAGE);
}

function readEnv(name: string): string {
  try {
    const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    return (env?.[name] || '').trim();
  } catch {
    return '';
  }
}

/**
 * Link do suporte oficial configurado no ambiente de publicação
 * (VITE_SUPPORT_WHATSAPP). Null quando não configurado: sem botão.
 */
export function officialSupportLink(): string | null {
  return supportWhatsAppLink(readEnv('VITE_SUPPORT_WHATSAPP'));
}
