// Suporte oficial por e-mail (v8.12.3): contato@nexoravendas.app.br,
// igual para todos, sem número pessoal e sem variável de ambiente.
// A antiga VITE_SUPPORT_WHATSAPP não é mais lida pelo código.
// O clique abre a janelinha do app (copiar / Gmail / aplicativo),
// porque o mailto direto abria tela em branco sem app de e-mail.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SUPPORT_EMAIL,
  SUPPORT_MESSAGE,
  SUPPORT_SUBJECT,
  officialSupportLink,
  supportEmailLink,
  supportGmailLink,
} from '../src/support.ts';

let passed = 0;
let failed = 0;
function check(label: string, cond: boolean) {
  if (cond) { passed++; } else { failed++; console.error('FALHOU:', label); }
}

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const supportSrc = read('src/support.ts');
const app = read('src/App.tsx');
const salesPage = read('src/SalesPage.tsx');
const dialog = read('src/SupportDialog.tsx');
const account = read('src/Account.tsx');
const styles = read('src/styles.css');
const legal = read('src/legal.tsx');
const envExample = read('.env.example');

check('e-mail oficial de suporte', SUPPORT_EMAIL === 'contato@nexoravendas.app.br');
check('assunto pre-preenchido', SUPPORT_SUBJECT === 'Suporte NEXORA VENDAS');

const link = supportEmailLink();
check('link mailto para o e-mail oficial',
  link.startsWith('mailto:contato@nexoravendas.app.br?'));
check('assunto no link',
  decodeURIComponent(link.split('subject=')[1].split('&')[0]) === SUPPORT_SUBJECT);
check('mensagem inicial no corpo do link',
  decodeURIComponent(link.split('&body=')[1]) === SUPPORT_MESSAGE);
check('link oficial e o link de e-mail', officialSupportLink() === link);

const gmail = supportGmailLink();
check('link do Gmail para escrever no navegador',
  gmail.startsWith('https://mail.google.com/mail/?view=cm&fs=1'));
check('Gmail com destinatario oficial',
  decodeURIComponent(gmail.split('&to=')[1].split('&')[0]) === SUPPORT_EMAIL);
check('Gmail com assunto pre-preenchido',
  decodeURIComponent(gmail.split('&su=')[1].split('&')[0]) === SUPPORT_SUBJECT);
check('Gmail com mensagem inicial',
  decodeURIComponent(gmail.split('&body=')[1]) === SUPPORT_MESSAGE);

check('janelinha mostra o e-mail oficial',
  dialog.includes('SUPPORT_EMAIL') && dialog.includes('nx-support-dialog-email'));
check('janelinha tem Copiar e-mail com confirmacao',
  dialog.includes('Copiar e-mail') && dialog.includes('E-mail copiado!') &&
    dialog.includes('navigator.clipboard'));
check('janelinha tem Abrir no Gmail em nova aba',
  dialog.includes('Abrir no Gmail') && dialog.includes('supportGmailLink()') &&
    dialog.includes('target="_blank"'));
check('janelinha mantem abrir no aplicativo de e-mail (mailto)',
  dialog.includes('Abrir no meu aplicativo de e-mail') &&
    dialog.includes('supportEmailLink()'));
check('janelinha fecha no fundo, no X e no Esc',
  dialog.includes('onClick={props.onClose}') &&
    dialog.includes("event.key === 'Escape'") &&
    dialog.includes('aria-label="Fechar"'));
check('estilos da janelinha no CSS',
  styles.includes('.nx-support-overlay') && styles.includes('.nx-support-dialog'));
check('sem wa.me no suporte oficial', !link.includes('wa.me') && !supportSrc.includes('wa.me'));
check('suporte nao le variavel de ambiente',
  !supportSrc.includes('import.meta') && !supportSrc.includes('readEnv'));
check('sem numero de telefone no suporte oficial',
  !/normalizeSupportPhone|supportWhatsAppLink/.test(supportSrc));

check('barra de opcoes: Ajuda -> Suporte por e-mail abre a janelinha',
  app.includes('<div className="nav-group">Ajuda</div>') &&
    app.includes('Suporte por e-mail') &&
    app.includes('className="nx-support-nav"') &&
    app.includes('onClick={() => setShowSupportDialog(true)}') &&
    app.includes('<SupportDialog') &&
    !app.includes('href={supportLink}'));
check('menu Mais e Configuracoes abrem a janelinha de suporte',
  app.includes('className="nx-more-support"') &&
    app.includes('setShowMore(false);') &&
    app.includes('Ajuda e suporte') &&
    app.includes('SUPPORT_EMAIL'));
check('app sem suporte WhatsApp',
  !app.includes('Suporte WhatsApp') && !app.includes('Suporte pelo WhatsApp'));
check('pagina de venda abre a janelinha de suporte',
  salesPage.includes('Suporte por e-mail') &&
    salesPage.includes('SUPPORT_EMAIL') &&
    salesPage.includes('<SupportDialog') &&
    salesPage.includes('onClick={() => setShowSupportDialog(true)}') &&
    !salesPage.includes('officialSupportLink') &&
    !salesPage.includes('WhatsApp oficial'));
check('conta e nuvem abre a janelinha em vez de mailto direto',
  account.includes('<SupportDialog') &&
    !account.includes('officialSupportLink'));
check('termos/privacidade com e-mail profissional, sem WhatsApp de suporte',
  legal.includes('contato@nexoravendas.app.br') &&
    !legal.includes('suporte oficial no WhatsApp') &&
    !legal.includes('Suporte oficial: WhatsApp') &&
    !/@gmail\.com/.test(legal));
check('.env.example sem a variavel antiga ativa',
  !/^VITE_SUPPORT_WHATSAPP=/m.test(envExample));

console.log(`support: ${passed} passaram, ${failed} falharam`);
if (failed > 0) throw new Error(`${failed} teste(s) de suporte falharam`);
