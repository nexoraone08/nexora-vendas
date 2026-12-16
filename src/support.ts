// Suporte oficial do NEXORA VENDAS (v8.12.3).
//
// O suporte oficial é por e-mail profissional, igual para todos os
// usuários: contato@nexoravendas.app.br. Nenhum número pessoal de
// telefone/WhatsApp é usado ou exposto no app, e o cliente não edita
// o canal de suporte em Configurações.
//
// Desde a v8.12.3, tocar em "Suporte por e-mail" abre uma janelinha
// do próprio app (SupportDialog): copiar o e-mail, abrir no Gmail ou
// abrir no aplicativo de e-mail (mailto). Só o mailto abria tela em
// branco em aparelho sem aplicativo de e-mail configurado.
//
// Desde a v8.12.2 o suporte NÃO depende de variável de ambiente:
// a antiga VITE_SUPPORT_WHATSAPP não é mais lida pelo código e pode
// ser apagada da Vercel (Settings → Environment Variables) depois de
// publicar esta versão.

/** E-mail oficial de suporte/contato do produto. */
export const SUPPORT_EMAIL = 'contato@nexoravendas.app.br';

/** Assunto pré-preenchido ao abrir o e-mail de suporte. */
export const SUPPORT_SUBJECT = 'Suporte NEXORA VENDAS';

/** Mensagem inicial pré-preenchida no corpo do e-mail de suporte. */
export const SUPPORT_MESSAGE = 'Olá! Preciso de suporte com o NEXORA VENDAS.';

/**
 * Link mailto do suporte oficial, com assunto e mensagem
 * pré-preenchidos. Sempre disponível: não depende de configuração.
 */
export function supportEmailLink(): string {
  return (
    'mailto:' +
    SUPPORT_EMAIL +
    '?subject=' +
    encodeURIComponent(SUPPORT_SUBJECT) +
    '&body=' +
    encodeURIComponent(SUPPORT_MESSAGE)
  );
}

/** Link do suporte oficial (e-mail). Mantido o nome usado pelas telas. */
export function officialSupportLink(): string {
  return supportEmailLink();
}

/**
 * Link para escrever pelo Gmail no navegador, já com destinatário,
 * assunto e mensagem inicial. Funciona mesmo sem aplicativo de
 * e-mail configurado no aparelho.
 */
export function supportGmailLink(): string {
  return (
    'https://mail.google.com/mail/?view=cm&fs=1' +
    '&to=' +
    encodeURIComponent(SUPPORT_EMAIL) +
    '&su=' +
    encodeURIComponent(SUPPORT_SUBJECT) +
    '&body=' +
    encodeURIComponent(SUPPORT_MESSAGE)
  );
}
