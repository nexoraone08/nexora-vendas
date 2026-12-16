// Testes das notificações v8.10.0 — lógica pura dos avisos (só dados
// reais) + verificações estáticas do fluxo (permissão só no clique,
// service worker, rota do sino). Sem rede, sem navegador real.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildNotices,
  diffDateOnlyDays,
  formatDateOnly,
  localDateOnly,
  notificationSupportHint,
  type Notice,
} from '../src/notices';
import { emptyPlanCache, type PlanCache, type Route } from '../src/nexoraData';
import { hashForPage, pageFromHash } from '../src/routing';

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const app = read('src/App.tsx');
const screen = read('src/Notifications.tsx');
const logic = read('src/notices.ts');
const sw = read('src/service-worker.js');

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean) {
  if (condition) {
    passed += 1;
    console.log('  ok - ' + name);
  } else {
    failed += 1;
    console.log('  FALHOU - ' + name);
  }
}

// "Hoje" fixo: 16/12/2026 ao meio-dia local.
const now = new Date(2026, 11, 16, 12, 0, 0);
const plan = (patch: Partial<PlanCache>): PlanCache => ({
  ...emptyPlanCache(),
  ...patch,
});
const route = (patch: Partial<Route>): Route => ({
  id: 'rota-1',
  name: 'Centro',
  city: '',
  locality: '',
  date: '2026-12-16',
  visits: [{ clientId: 'c1', status: 'pendente' }],
  createdAt: '2026-12-10T12:00:00',
  updatedAt: '2026-12-10T12:00:00',
  ...patch,
});
const byId = (notices: Notice[], id: string) =>
  notices.find((notice) => notice.id === id);

console.log('1) Datas');
check('localDateOnly', localDateOnly(now) === '2026-12-16');
check('diffDateOnlyDays futuro', diffDateOnlyDays('2026-12-16', '2026-12-19') === 3);
check('diffDateOnlyDays passado', diffDateOnlyDays('2026-12-16', '2026-12-10') === -6);
check('diff inválida é null', diffDateOnlyDays('16/12/2026', '2026-12-16') === null);
check('formatDateOnly', formatDateOnly('2026-12-16') === '16/12/2026');

console.log('2) Sem dados reais, sem aviso');
check(
  'tudo vazio = nenhum aviso',
  buildNotices({ sales: [], routes: [], clients: [], plan: plan({}), now }).length === 0
);
check(
  'venda paga/cancelada não avisa',
  buildNotices({
    sales: [
      { clientId: 'c1', clientName: 'Ana', balance: 0, status: 'Paga', createdAt: '2026-12-01T12:00:00' },
      { clientId: 'c1', clientName: 'Ana', balance: 50, status: 'Cancelada', createdAt: '2026-12-01T12:00:00' },
    ],
    routes: [],
    plan: plan({}),
    now,
  }).length === 0
);

console.log('3) Saldo em aberto de cliente (sem vencimento cadastrado)');
const openNotices = buildNotices({
  sales: [
    { clientId: 'c1', clientName: 'Ana', balance: 30, status: 'Parcial', createdAt: '2026-12-06T12:00:00' },
    { clientId: 'c1', clientName: 'Ana', balance: 20.5, status: 'Pendente', createdAt: '2026-12-14T12:00:00' },
    { clientId: 'c2', clientName: 'Beto', balance: 10, status: 'Pendente', createdAt: '2026-12-16T09:00:00' },
  ],
  routes: [],
  clients: [
    { id: 'c1', name: 'Ana' },
    { id: 'c2', name: 'Beto' },
  ],
  plan: plan({}),
  now,
});
check('um aviso por cliente devedor', openNotices.length === 2);
const ana = byId(openNotices, 'cobranca-cliente:c1');
check('título é saldo em aberto (não inventa atraso)', ana?.title === 'Saldo em aberto — Ana');
check('soma real do saldo', Boolean(ana?.body.includes('50,50')));
check('idade real da venda mais antiga', Boolean(ana?.body.includes('há 10 dias')));
check('não chama de atrasada sem vencimento', !ana?.body.toLowerCase().includes('atrasad'));
check('leva para Rotas e Cobranças', ana?.page === 'Rotas e Cobranças');

console.log('4) Cobrança com vencimento real (dueDate)');
const dueNotices = buildNotices({
  sales: [
    { clientId: 'c1', clientName: 'Ana', balance: 40, status: 'Pendente', createdAt: '2026-12-01T12:00:00', dueDate: '2026-12-16' },
    { clientId: 'c2', clientName: 'Beto', balance: 40, status: 'Pendente', createdAt: '2026-12-01T12:00:00', dueDate: '2026-12-13' },
    { clientId: 'c3', clientName: 'Cida', balance: 40, status: 'Pendente', createdAt: '2026-12-01T12:00:00', dueDate: '2026-12-20' },
  ],
  routes: [],
  plan: plan({}),
  now,
});
check('vencimento futuro não avisa ainda', !byId(dueNotices, 'cobranca-cliente:c3'));
check('vence hoje', byId(dueNotices, 'cobranca-cliente:c1')?.title.startsWith('Cobrança vence hoje') === true);
const overdue = byId(dueNotices, 'cobranca-cliente:c2');
check('atrasada é urgente', overdue?.severity === 'urgente');
check('atraso real em dias', Boolean(overdue?.body.includes('há 3 dias')));

console.log('5) Rotas e visitas do dia');
const routeNotices = buildNotices({
  sales: [],
  routes: [
    route({ id: 'hoje', date: '2026-12-16', visits: [
      { clientId: 'c1', status: 'pendente' },
      { clientId: 'c2', status: 'realizada' },
    ] }),
    route({ id: 'feita', date: '2026-12-16', visits: [{ clientId: 'c1', status: 'realizada' }] }),
    route({ id: 'amanha', date: '2026-12-17' }),
    route({ id: 'velha', name: 'Interior', date: '2026-12-14' }),
    route({ id: 'sem-data', date: '' }),
  ],
  clients: [
    { id: 'c1', name: 'Ana' },
    { id: 'c2', name: 'Beto' },
  ],
  plan: plan({}),
  now,
});
check('rota de hoje com pendente avisa', Boolean(byId(routeNotices, 'visita-hoje:hoje')));
check('conta só pendentes', Boolean(byId(routeNotices, 'visita-hoje:hoje')?.body.includes('1 visita pendente')));
check('nome real do cliente', Boolean(byId(routeNotices, 'visita-hoje:hoje')?.body.includes('Ana')));
check('rota toda feita não avisa', !byId(routeNotices, 'visita-hoje:feita'));
check('rota de amanhã não avisa hoje', !byId(routeNotices, 'visita-hoje:amanha'));
check('rota passada pendente avisa', Boolean(byId(routeNotices, 'visita-pendente:velha')));
check('rota sem data não avisa', routeNotices.length === 2);

console.log('6) Assinatura Pix e carência');
const pixSoon = buildNotices({
  sales: [],
  routes: [],
  plan: plan({ plan: 'profissional', planStatus: 'ativo', billingType: 'PIX', nextDueDate: '2026-12-18' }),
  now,
});
check('Pix vencendo em 2 dias avisa', byId(pixSoon, 'assinatura:pix-vencendo')?.title === 'Assinatura Pix vencendo');
check('avisa que Pix não é débito automático', Boolean(byId(pixSoon, 'assinatura:pix-vencendo')?.body.includes('não é débito automático')));
const pixFar = buildNotices({
  sales: [],
  routes: [],
  plan: plan({ plan: 'profissional', planStatus: 'ativo', billingType: 'PIX', nextDueDate: '2027-01-16' }),
  now,
});
check('Pix longe do vencimento não avisa', pixFar.length === 0);
const cardSoon = buildNotices({
  sales: [],
  routes: [],
  plan: plan({ plan: 'profissional', planStatus: 'ativo', billingType: 'CREDIT_CARD', nextDueDate: '2026-12-17' }),
  now,
});
check('cartão vencendo não gera aviso Pix', cardSoon.length === 0);
const grace = buildNotices({
  sales: [],
  routes: [],
  plan: plan({
    plan: 'profissional',
    planStatus: 'em_carencia',
    billingType: 'PIX',
    // Meio-dia -03: a data exibida é 22/12 em qualquer fuso do teste.
    graceEndsAt: '2026-12-22T12:00:00-03:00',
  }),
  now,
});
check('carência Pix é urgente', byId(grace, 'assinatura:carencia')?.severity === 'urgente');
check('carência mostra a data real do fim', Boolean(byId(grace, 'assinatura:carencia')?.body.includes('22/12/2026')));
check('carência leva para Planos', byId(grace, 'assinatura:carencia')?.page === 'Planos e assinatura');

console.log('7) Fim do teste grátis');
const trialSoon = buildNotices({
  sales: [],
  routes: [],
  plan: plan({ plan: 'profissional', planStatus: 'trial', trialEndsAt: '2026-12-19T12:00:00' }),
  now,
});
check('teste terminando avisa', Boolean(byId(trialSoon, 'teste-gratis:terminando')));
check('sem cobrança automática no texto', Boolean(byId(trialSoon, 'teste-gratis:terminando')?.body.includes('Nada será cobrado automaticamente')));
const trialFar = buildNotices({
  sales: [],
  routes: [],
  plan: plan({ plan: 'profissional', planStatus: 'trial', trialEndsAt: '2027-01-14T12:00:00' }),
  now,
});
check('teste longe do fim não avisa', trialFar.length === 0);

console.log('8) Ordenação por gravidade');
const mixed = buildNotices({
  sales: [
    { clientId: 'c1', clientName: 'Ana', balance: 10, status: 'Pendente', createdAt: '2026-12-15T12:00:00' },
  ],
  routes: [],
  plan: plan({ plan: 'profissional', planStatus: 'em_carencia', billingType: 'PIX', graceEndsAt: null }),
  now,
});
check('urgente vem primeiro', mixed[0]?.id === 'assinatura:carencia');

console.log('9) Suporte honesto por aparelho');
check(
  'iPhone sem instalar explica a tela de início',
  notificationSupportHint({
    hasNotification: false,
    hasServiceWorker: true,
    isSecureContext: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
    standalone: false,
  }).includes('Tela de Início')
);
check(
  'Android Chrome com suporte não mostra trava',
  notificationSupportHint({
    hasNotification: true,
    hasServiceWorker: true,
    isSecureContext: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/120',
    standalone: false,
  }) === ''
);
check(
  'sem https explica',
  notificationSupportHint({
    hasNotification: true,
    hasServiceWorker: true,
    isSecureContext: false,
    userAgent: 'Chrome',
    standalone: false,
  }).includes('https')
);

console.log('10) Fluxo na tela e no service worker (estático)');
check('rota #/avisos existe', hashForPage('Avisos') === '#/avisos' && pageFromHash('#/avisos') === 'Avisos');
check('sino abre a central de avisos', app.includes("navigate('Avisos')") && app.includes('nx-bell-badge'));
check('contador vem dos avisos reais', app.includes('const notices = buildNotices(') && app.includes('noticeCount'));
check('tela de avisos ligada', app.includes('<NoticesScreen notices={notices}'));
check('configurações tem a seção de notificações', app.includes('<NotificationSettings />'));
check(
  'botão com o texto aprovado',
  screen.includes('Ativar notificações neste aparelho')
);
check(
  'permissão só é pedida no clique (activate)',
  screen.includes('requestNotificationPermission()') &&
    !app.includes('requestNotificationPermission') &&
    !screen.includes('useEffect')
);
check('notificação de teste existe', screen.includes('Enviar notificação de teste'));
check(
  'texto honesto sobre app fechado/VAPID',
  screen.includes('servidor de push') && logic.includes('VAPID')
);
check(
  'showNotification via service worker',
  logic.includes('registration.showNotification')
);
check('SW trata clique na notificação', sw.includes("addEventListener('notificationclick'"));
check('SW abre nos avisos', sw.includes('/#/avisos'));
check('SW tem handler push preparado', sw.includes("addEventListener('push'"));
check(
  'SW continua sem cachear API',
  sw.includes("path.startsWith('/rest/')") && sw.includes("return 'bypass'")
);

console.log(`\nNotificações: ${passed} passaram, ${failed} falharam.`);
if (failed > 0) process.exit(1);
