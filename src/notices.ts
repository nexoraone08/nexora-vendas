// Central de avisos + notificações no aparelho (v8.10.0).
// ---------------------------------------------------------------------------
// Etapa 1 (esta versão): avisos DENTRO do app, calculados só de dados
// reais já existentes — saldo em aberto de clientes, rotas/visitas do
// dia, assinatura Pix vencendo/atrasada (carência) e fim do teste
// grátis próximo. Nenhum número, data ou aviso fictício: sem dado
// real, sem aviso (a tela mostra o estado vazio honesto).
//
// Atenção (dado real): a venda do NEXORA hoje NÃO tem campo de data de
// vencimento. Por isso, sem `dueDate` na venda, o aviso de cliente é
// "saldo em aberto desde <data da venda mais antiga>" — nunca
// "atrasado". Se um dia a venda ganhar vencimento (dueDate
// AAAA-MM-DD), este módulo já trata "vence hoje" e "atrasada" a
// partir dessa data real, sem inventar prazo.
//
// Etapa 2 (esta versão, parcial): permissão de notificação do
// navegador (Notification API) pedida SÓ ao clicar em "Ativar
// notificações neste aparelho" (Configurações) e notificação LOCAL de
// teste via service worker existente (registration.showNotification).
//
// Etapa seguinte (NÃO está nesta versão): push com o app FECHADO.
// Isso exige servidor de push com chaves VAPID: guardar a inscrição
// (PushManager.subscribe) de cada aparelho no banco, uma Edge
// Function para enviar (web-push) nos horários certos e o handler
// 'push' do service worker (já preparado em src/service-worker.js).
// Sem esse servidor, nenhum aviso chega com o app fechado — a tela de
// Configurações diz isso com todas as letras.

import { cents, money, type PlanCache, type Route } from './nexoraData';

export type NoticeKind =
  | 'cobranca-cliente'
  | 'visita'
  | 'assinatura'
  | 'teste-gratis';

export type NoticeSeverity = 'urgente' | 'atencao' | 'info';

export type Notice = {
  id: string;
  kind: NoticeKind;
  severity: NoticeSeverity;
  title: string;
  body: string;
  /** Tela interna para onde o aviso leva ao tocar. */
  page: string;
  /** Rótulo do botão de ação. */
  actionLabel: string;
};

export type NoticeSale = {
  clientId: string;
  clientName?: string;
  balance: number;
  status: string;
  createdAt: string;
  /** Vencimento real da venda (AAAA-MM-DD), quando existir. */
  dueDate?: string | null;
};

export type NoticeClient = {
  id: string;
  name: string;
};

export type NoticesInput = {
  sales: NoticeSale[];
  routes: Route[];
  clients?: NoticeClient[];
  plan: Pick<
    PlanCache,
    'plan' | 'planStatus' | 'trialEndsAt' | 'nextDueDate' | 'graceEndsAt' | 'billingType'
  > | null;
  now?: Date;
};

/** Janela do aviso "teste grátis terminando" (dias). */
export const TRIAL_ENDING_WINDOW_DAYS = 5;
/** Janela do aviso "assinatura Pix vencendo" (dias). */
export const PIX_DUE_SOON_WINDOW_DAYS = 3;

// ---------------------------------------------------------------------------
// Datas (dia civil local do aparelho; datas AAAA-MM-DD sem fuso)
// ---------------------------------------------------------------------------

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function isDateOnly(value: string | null | undefined): value is string {
  return typeof value === 'string' && DATE_ONLY.test(value);
}

/** Dia civil local de um instante, como AAAA-MM-DD. */
export function localDateOnly(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Diferença em dias de calendário: b - a (ambos AAAA-MM-DD). */
export function diffDateOnlyDays(a: string, b: string): number | null {
  if (!isDateOnly(a) || !isDateOnly(b)) return null;
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  const start = Date.UTC(ay, am - 1, ad);
  const end = Date.UTC(by, bm - 1, bd);
  return Math.round((end - start) / (24 * 60 * 60 * 1000));
}

/** AAAA-MM-DD -> DD/MM/AAAA (sem passar por fuso). */
export function formatDateOnly(value: string | null | undefined): string {
  if (!isDateOnly(value)) return '';
  const [y, m, d] = value.split('-');
  return `${d}/${m}/${y}`;
}

/** Instante ISO -> DD/MM/AAAA no fuso do aparelho; '' se inválido. */
export function formatInstantDate(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('pt-BR');
}

function daysLabel(days: number): string {
  return days === 1 ? '1 dia' : `${days} dias`;
}

// ---------------------------------------------------------------------------
// Construção dos avisos (pura e testável; só dados reais)
// ---------------------------------------------------------------------------

const SEVERITY_ORDER: Record<NoticeSeverity, number> = {
  urgente: 0,
  atencao: 1,
  info: 2,
};

function clientDebtNotices(
  sales: NoticeSale[],
  clients: NoticeClient[],
  today: string
): Notice[] {
  const nameById = new Map(clients.map((client) => [client.id, client.name]));
  type Group = {
    clientId: string;
    name: string;
    balanceCents: number;
    saleCount: number;
    oldestCreatedAt: string;
    earliestDueDate: string | null;
    hasSaleWithoutDueDate: boolean;
  };
  const groups = new Map<string, Group>();

  for (const sale of sales) {
    if (!sale || sale.status === 'Cancelada') continue;
    const balanceCents = cents(Number(sale.balance || 0));
    if (balanceCents <= 0) continue;
    const group = groups.get(sale.clientId) ?? {
      clientId: sale.clientId,
      name: (sale.clientName || nameById.get(sale.clientId) || 'Cliente').trim() || 'Cliente',
      balanceCents: 0,
      saleCount: 0,
      oldestCreatedAt: sale.createdAt,
      earliestDueDate: null,
      hasSaleWithoutDueDate: false,
    };
    group.balanceCents += balanceCents;
    group.saleCount += 1;
    if (
      sale.createdAt &&
      (!group.oldestCreatedAt ||
        new Date(sale.createdAt).getTime() < new Date(group.oldestCreatedAt).getTime())
    ) {
      group.oldestCreatedAt = sale.createdAt;
    }
    if (isDateOnly(sale.dueDate)) {
      if (!group.earliestDueDate || sale.dueDate < group.earliestDueDate) {
        group.earliestDueDate = sale.dueDate;
      }
    } else {
      group.hasSaleWithoutDueDate = true;
    }
    groups.set(sale.clientId, group);
  }

  const notices: Notice[] = [];
  for (const group of groups.values()) {
    const amount = money(group.balanceCents / 100);
    const salesLabel =
      group.saleCount === 1 ? '1 venda em aberto' : `${group.saleCount} vendas em aberto`;
    const base = {
      id: `cobranca-cliente:${group.clientId}`,
      kind: 'cobranca-cliente' as const,
      page: 'Rotas e Cobranças',
      actionLabel: 'Ver cobranças',
    };

    // Com vencimento real cadastrado: vence hoje / atrasada.
    // Vencimento futuro (e nenhuma venda sem vencimento): ainda não
    // venceu, então nenhum aviso — nada de antecipar cobrança.
    if (group.earliestDueDate && !group.hasSaleWithoutDueDate) {
      const diff = diffDateOnlyDays(today, group.earliestDueDate);
      if (diff === null || diff > 0) continue;
      if (diff === 0) {
        notices.push({
          ...base,
          severity: 'atencao',
          title: `Cobrança vence hoje — ${group.name}`,
          body: `${amount} em aberto (${salesLabel}). Vencimento hoje, ${formatDateOnly(group.earliestDueDate)}.`,
        });
      } else {
        notices.push({
          ...base,
          severity: 'urgente',
          title: `Cobrança atrasada — ${group.name}`,
          body:
            `${amount} em aberto (${salesLabel}). ` +
            `Venceu em ${formatDateOnly(group.earliestDueDate)}, há ${daysLabel(-diff)}.`,
        });
      }
      continue;
    }

    // Sem vencimento cadastrado (caso atual do app): saldo em aberto
    // com a idade real da venda mais antiga. Nunca chamar de atraso.
    const oldestDate = formatInstantDate(group.oldestCreatedAt);
    const oldestLocal = group.oldestCreatedAt
      ? localDateOnly(new Date(group.oldestCreatedAt))
      : '';
    const ageDays = oldestLocal ? diffDateOnlyDays(oldestLocal, today) : null;
    const ageText =
      ageDays !== null && ageDays > 0
        ? ` Venda mais antiga em ${oldestDate}, há ${daysLabel(ageDays)}.`
        : oldestDate
          ? ` Venda mais antiga em ${oldestDate}.`
          : '';
    notices.push({
      ...base,
      severity: 'atencao',
      title: `Saldo em aberto — ${group.name}`,
      body: `${amount} em aberto (${salesLabel}).${ageText}`,
    });
  }

  // Maior saldo primeiro dentro da mesma gravidade (ordenação final
  // estável mantém esta ordem).
  return notices.sort((a, b) => {
    const bySeverity = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    return bySeverity;
  });
}

function routeNotices(
  routes: Route[],
  clients: NoticeClient[],
  today: string
): Notice[] {
  const nameById = new Map(clients.map((client) => [client.id, client.name]));
  const notices: Notice[] = [];

  for (const route of routes) {
    if (!route || !isDateOnly(route.date)) continue;
    const pending = (route.visits || []).filter(
      (visit) => visit.status !== 'realizada'
    );
    if (pending.length === 0) continue;
    const diff = diffDateOnlyDays(today, route.date);
    if (diff === null || diff > 0) continue;

    const names = pending
      .map((visit) => nameById.get(visit.clientId))
      .filter((name): name is string => Boolean(name && name.trim()));
    const namesText =
      names.length > 0
        ? ` Clientes: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` e mais ${names.length - 3}` : ''}.`
        : '';
    const visitsLabel =
      pending.length === 1
        ? '1 visita pendente'
        : `${pending.length} visitas pendentes`;
    const routeName = route.name?.trim() || 'Rota sem nome';

    if (diff === 0) {
      notices.push({
        id: `visita-hoje:${route.id}`,
        kind: 'visita',
        severity: 'atencao',
        title: `Visitas de hoje — ${routeName}`,
        body: `${visitsLabel} nesta rota de hoje.${namesText}`,
        page: 'Rotas e Cobranças',
        actionLabel: 'Ver rota',
      });
    } else {
      notices.push({
        id: `visita-pendente:${route.id}`,
        kind: 'visita',
        severity: 'atencao',
        title: `Rota com visitas pendentes — ${routeName}`,
        body:
          `${visitsLabel} da rota de ${formatDateOnly(route.date)} ` +
          `(há ${daysLabel(-diff)}).${namesText}`,
        page: 'Rotas e Cobranças',
        actionLabel: 'Ver rota',
      });
    }
  }
  return notices;
}

function subscriptionNotices(
  plan: NoticesInput['plan'],
  today: string
): Notice[] {
  if (!plan) return [];
  const notices: Notice[] = [];
  const isPix = String(plan.billingType || '').toUpperCase() === 'PIX';

  if (plan.planStatus === 'em_carencia') {
    const graceDate = formatInstantDate(plan.graceEndsAt);
    notices.push({
      id: 'assinatura:carencia',
      kind: 'assinatura',
      severity: 'urgente',
      title: isPix
        ? 'Assinatura Pix atrasada (em carência)'
        : 'Pagamento da assinatura atrasado (em carência)',
      body:
        'Há uma cobrança aberta da sua assinatura. ' +
        (graceDate
          ? `Você mantém o plano até ${graceDate}; pague a cobrança aberta para não perder o plano.`
          : 'Pague a cobrança aberta em Planos para não perder o plano.'),
      page: 'Planos e assinatura',
      actionLabel: 'Pagar agora',
    });
    return notices;
  }

  if (plan.planStatus === 'inadimplente') {
    notices.push({
      id: 'assinatura:inadimplente',
      kind: 'assinatura',
      severity: 'urgente',
      title: 'Pagamento da assinatura não confirmado',
      body: 'Sua conta voltou para o Gratuito. Se houver cobrança aberta, pague em Planos para reativar; seus dados continuam intactos.',
      page: 'Planos e assinatura',
      actionLabel: 'Ver planos',
    });
    return notices;
  }

  // Pix é manual todo mês: avisar quando o próximo vencimento real
  // (nextDueDate vindo da Asaas) está perto ou já passou.
  if (isPix && plan.planStatus === 'ativo' && isDateOnly(plan.nextDueDate)) {
    const diff = diffDateOnlyDays(today, plan.nextDueDate);
    if (diff !== null && diff <= PIX_DUE_SOON_WINDOW_DAYS) {
      const when =
        diff < 0
          ? `venceu em ${formatDateOnly(plan.nextDueDate)}, há ${daysLabel(-diff)}`
          : diff === 0
            ? `vence hoje, ${formatDateOnly(plan.nextDueDate)}`
            : `vence em ${formatDateOnly(plan.nextDueDate)} (em ${daysLabel(diff)})`;
      notices.push({
        id: 'assinatura:pix-vencendo',
        kind: 'assinatura',
        severity: diff < 0 ? 'urgente' : 'atencao',
        title: diff < 0 ? 'Assinatura Pix vencida' : 'Assinatura Pix vencendo',
        body:
          `A próxima cobrança Pix ${when}. ` +
          'O Pix não é débito automático: pague o QR da cobrança em Planos para manter o plano.',
        page: 'Planos e assinatura',
        actionLabel: 'Ver planos',
      });
    }
  }
  return notices;
}

function trialNotices(plan: NoticesInput['plan'], now: Date): Notice[] {
  if (!plan || plan.planStatus !== 'trial' || !plan.trialEndsAt) return [];
  const ends = new Date(plan.trialEndsAt);
  if (Number.isNaN(ends.getTime())) return [];
  const today = localDateOnly(now);
  const endDay = localDateOnly(ends);
  const diff = diffDateOnlyDays(today, endDay);
  if (diff === null || diff > TRIAL_ENDING_WINDOW_DAYS) return [];

  if (diff < 0) {
    return [
      {
        id: 'teste-gratis:terminou',
        kind: 'teste-gratis',
        severity: 'info',
        title: 'Teste grátis terminou',
        body:
          `Seu teste grátis terminou em ${formatInstantDate(plan.trialEndsAt)}. ` +
          'Nada foi cobrado automaticamente; assine em Planos se quiser continuar com o Profissional.',
        page: 'Planos e assinatura',
        actionLabel: 'Ver planos',
      },
    ];
  }
  return [
    {
      id: 'teste-gratis:terminando',
      kind: 'teste-gratis',
      severity: 'atencao',
      title: 'Teste grátis terminando',
      body:
        `Seu teste grátis termina em ${formatInstantDate(plan.trialEndsAt)}` +
        (diff === 0 ? ' (hoje)' : ` (em ${daysLabel(diff)})`) +
        '. Nada será cobrado automaticamente; depois você volta para o Gratuito se não assinar.',
      page: 'Planos e assinatura',
      actionLabel: 'Ver planos',
    },
  ];
}

/**
 * Todos os avisos atuais, do mais urgente para o menos urgente.
 * Só entra aviso com dado real por trás.
 */
export function buildNotices(input: NoticesInput): Notice[] {
  const now = input.now ?? new Date();
  const today = localDateOnly(now);
  const clients = input.clients ?? [];
  const notices = [
    ...subscriptionNotices(input.plan, today),
    ...trialNotices(input.plan, now),
    ...routeNotices(input.routes ?? [], clients, today),
    ...clientDebtNotices(input.sales ?? [], clients, today),
  ];
  // Ordenação estável por gravidade: dentro da mesma gravidade vale a
  // ordem de construção (assinatura, teste, rotas, clientes).
  return notices
    .map((notice, index) => ({ notice, index }))
    .sort(
      (a, b) =>
        SEVERITY_ORDER[a.notice.severity] - SEVERITY_ORDER[b.notice.severity] ||
        a.index - b.index
    )
    .map(({ notice }) => notice);
}

// ---------------------------------------------------------------------------
// Notificação no aparelho (Notification API + service worker)
// ---------------------------------------------------------------------------

export type NotificationPermissionState =
  | 'unsupported'
  | 'default'
  | 'granted'
  | 'denied';

export function notificationPermission(): NotificationPermissionState {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  const permission = window.Notification.permission;
  return permission === 'granted' || permission === 'denied'
    ? permission
    : 'default';
}

/**
 * Pede a permissão. SÓ deve ser chamada a partir do clique do usuário
 * no botão "Ativar notificações neste aparelho" — nunca ao abrir o app.
 */
export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    const result = await window.Notification.requestPermission();
    return result === 'granted' || result === 'denied' ? result : 'default';
  } catch {
    return notificationPermission();
  }
}

/**
 * Mostra uma notificação local agora (app aberto ou em segundo plano
 * neste aparelho). Prefere o service worker
 * (registration.showNotification), que é o caminho que também
 * funciona com o app instalado; sem service worker ativo, usa a
 * Notification API direto. Devolve false se não deu para mostrar
 * (sem permissão/suporte) — nunca finge que enviou.
 */
export async function showLocalNotification(
  title: string,
  body: string,
  targetHash = '#/avisos'
): Promise<boolean> {
  if (notificationPermission() !== 'granted') return false;
  const options: NotificationOptions & { data?: { url: string } } = {
    body,
    icon: '/nexora-icon.png',
    badge: '/nexora-icon.png',
    tag: 'nexora-aviso',
    lang: 'pt-BR',
    data: { url: '/' + targetHash },
  };
  try {
    if ('serviceWorker' in navigator) {
      const registration = await navigator.serviceWorker.getRegistration('/');
      if (registration) {
        await registration.showNotification(title, options);
        return true;
      }
    }
  } catch {
    // Cai para a Notification API abaixo.
  }
  try {
    new window.Notification(title, options);
    return true;
  } catch {
    return false;
  }
}

export type NotificationSupportInfo = {
  hasNotification: boolean;
  hasServiceWorker: boolean;
  isSecureContext: boolean;
  userAgent: string;
  standalone: boolean;
};

/**
 * Explicação honesta quando a notificação não está disponível neste
 * aparelho/navegador. '' quando está tudo certo para pedir permissão.
 */
export function notificationSupportHint(info: NotificationSupportInfo): string {
  const ua = info.userAgent || '';
  const isIos = /iphone|ipad|ipod/i.test(ua);
  if (isIos && !info.standalone) {
    return 'No iPhone/iPad, a notificação só funciona com o NEXORA instalado na tela de início: toque em Compartilhar, depois em "Adicionar à Tela de Início", abra pelo ícone e ative aqui.';
  }
  if (!info.isSecureContext) {
    return 'Notificações só funcionam no endereço seguro do site (https). Abra o NEXORA pelo endereço oficial e tente de novo.';
  }
  if (!info.hasNotification) {
    return 'Este navegador não suporta notificações. Use o Chrome/Edge atualizado no Android ou computador, ou instale o app na tela de início.';
  }
  if (!info.hasServiceWorker) {
    return 'Este navegador não suporta o recurso do app instalado (service worker). Os avisos dentro do app continuam funcionando normalmente.';
  }
  return '';
}

/** Lê o suporte real do aparelho atual. */
export function currentNotificationSupport(): NotificationSupportInfo {
  const standalone =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(display-mode: standalone)').matches ||
      (window.navigator as { standalone?: boolean }).standalone === true);
  return {
    hasNotification: typeof window !== 'undefined' && 'Notification' in window,
    hasServiceWorker:
      typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
    isSecureContext:
      typeof window !== 'undefined' ? window.isSecureContext !== false : false,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
    standalone: Boolean(standalone),
  };
}
