import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from 'react';
import './styles.css';
import Clients from './Clients';
import Sales from './Sales';
import SalesHistory from './SalesHistory';
import Finance from './Finance';
import Statement from './Statement';
import Routes from './Routes';
import Backup from './Backup';
import Products from './Products';
import Orders from './Orders';
import Reports from './Reports';
import Plans from './Plans';
import Account from './Account';
import { LegalLinks, PoliticaDePrivacidade, TermosDeUso } from './legal';
import SalesPage from './SalesPage';
import SyncStatus from './SyncStatus';
import { NotificationSettings, NoticesScreen } from './Notifications';
import Assistant from './Assistant';
import SettingsProfile from './SettingsProfile';
import InstallApp from './InstallApp';
import {
  normalizeProfileForSave,
  processProfilePhotoFile,
  profileDisplayName,
  profileInitial,
  profileSubtitle,
} from './profileSettings';
import { buildNotices } from './notices';
import {
  onAuthChange,
  signOut,
  ensureProfile,
  syncPlanFromProfile,
  updatePassword,
  resetPassword,
  validateNewPassword,
  getAuthReturnSnapshot,
  clearAuthHash,
  getRecoveryFlag,
  setRecoveryFlag,
  clearRecoveryFlag,
  resolveBootGateView,
  isRecoveryPending,
  BOOT_TIMEOUT_MS,
  type AuthUser,
  type AuthEvent,
} from './auth';
import { syncNow, SYNC_DATA_CHANGED_EVENT } from './sync';
import { isSupabaseConfigured } from './supabase';
import {
  acknowledgeStorageIssue,
  createReceivedCalculator,
  getQuarantinedRaw,
  getStorageIssues,
  loadPlanCache,
  loadProfile,
  loadRoutes,
  loadSyncQueue,
  pendingSyncCount,
  readStorage,
  saveProfile,
  scanStorageHealth,
  STORAGE_HEALTH_EVENT,
  storageKeyLabel,
  writeStorage,
  whatsappUrl,
  type ProfileSettings,
  type Order,
  type StorageIssue,
} from './nexoraData';
import {
  adoptScopeData,
  clearTransient,
  describeSummary,
  getActiveScope,
  hasPersistedSupabaseSession,
  isRecordListStorageKey,
  legacySummary,
  loadMeta,
  resolveBootScope,
  scopeForUser,
  scopeKind,
  setActiveScope,
  summarizeScope,
  updateMeta,
  META_KEY,
  type ScopeId,
} from './accountScope';
import { buildBackup, downloadJsonBackup, downloadTextFile } from './backup';
import { applyServiceWorkerUpdate, SW_UPDATE_EVENT } from './pwa';
import {
  DEFAULT_PAGE,
  SALES_PAGE,
  hashForPage,
  isAuthHash,
  isKnownPage,
  pageFromHash,
  resolveEntryPage,
  resolveInitialPage,
  urlForPage,
} from './routing';
import {
  IconAssistant,
  IconBell,
  IconCalendar,
  IconCart,
  IconCheck,
  IconCheckCircle,
  IconChevronRight,
  IconClock,
  IconClients,
  IconCloud,
  IconFinance,
  IconHome,
  IconLogoN,
  IconMail,
  IconMore,
  IconOrders,
  IconPersonAvatar,
  IconPin,
  IconPlans,
  IconPlus,
  IconProducts,
  IconReports,
  IconSales,
  IconSettings,
  IconStatement,
  IconWalletBig,
  IconWhatsApp,
} from './icons';
import Card from './components/Card';
import PasswordField from './components/PasswordField';
import Button from './components/Button';
import Badge, { saleBadgeTone } from './components/Badge';
import { ToastProvider, showToast } from './components/Toast';
import { SUPPORT_EMAIL } from './support';
import SupportDialog from './SupportDialog';

type DashboardSale = {
  id: string;
  clientId: string;
  clientName: string;
  description: string;
  total: number;
  received: number;
  balance: number;
  status: string;
  createdAt: string;
  /** Vencimento real da venda, quando existir (v8.10.0, avisos). */
  dueDate?: string | null;
};

// Leitura do Dashboard sempre pelo helper com escopo (v8.7).
const dashboardRead = readStorage;

const dashboardMoney = (value: number) =>
  value.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });

type DashboardReceipt = {
  amount: number;
  method: string;
  allocations?: { saleId: string; amount: number }[];
  createdAt: string;
};

// --- Dashboard v2: leituras por período dos mesmos dados reais ---
// Nenhum cálculo financeiro existente muda: são as mesmas somas de
// sempre, filtradas pela data de criação (sale.createdAt /
// receipt.createdAt), como "Vendido neste mês" já fazia.
// dashboard-periods:start
function periodSales(
  sales: DashboardSale[],
  start: Date,
  end: Date
): { total: number; count: number } {
  let total = 0;
  let count = 0;
  for (const sale of sales) {
    const date = new Date(sale.createdAt);
    if (Number.isNaN(date.getTime()) || date < start || date > end) continue;
    total += Number(sale.total || 0);
    count += 1;
  }
  return { total, count };
}

/** Semana do calendário aprovada pelo Ailton: segunda a domingo. */
function calendarWeekRange(now: Date): { start: Date; end: Date } {
  const day = now.getDay(); // 0 = domingo
  const daysSinceMonday = (day + 6) % 7;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysSinceMonday);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6, 23, 59, 59, 999);
  return { start, end };
}

// "Recebido no período": regra única em nexoraData
// (createReceivedCalculator), a mesma de Relatórios — Dashboard e
// Relatórios não divergem mais (v8.8).

/**
 * Variação percentual contra o período anterior equivalente.
 * Sem base real de comparação (período anterior zerado), devolve null
 * e a tela omite o percentual — nunca inventa número.
 */
function percentChange(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return null;
  return ((current - previous) / previous) * 100;
}
// dashboard-periods:end

type AppContentProps = {
  user: AuthUser | null;
  /** Escopo local (sem conta): entrada deslogada cai na página de venda. */
  localScope: boolean;
  initialPage: string;
  // Pouso explícito do fluxo de conta (confirmação, recuperação,
  // logout): manda na primeira montagem. Nas remontagens (troca de
  // escopo/adoção), quem manda é a rota atual no hash (v8.8.2).
  initialPageExplicit: boolean;
  onInitialPageConsumed: () => void;
  ensureError: string;
  emailMismatch: boolean;
  notice: string;
  onRetryEnsure: () => void;
  onLogoutRequest: () => Promise<void>;
};

function AppContent(props: AppContentProps) {
  const [page, setPage] = useState(() => {
    if (props.initialPageExplicit) {
      return isKnownPage(props.initialPage) ? props.initialPage : DEFAULT_PAGE;
    }
    return typeof window !== 'undefined'
      ? resolveEntryPage(window.location.hash, window.location.search, {
          signedIn: props.user !== null,
          localScope: props.localScope,
        })
      : DEFAULT_PAGE;
  });
  // Modo inicial de Conta e nuvem vindo dos botões da página de
  // venda (Entrar / Criar conta). Menu sempre abre em Entrar.
  const [accountInitialMode, setAccountInitialMode] = useState<
    'login' | 'signup'
  >('login');

  // Rota no hash (v8.8.2): a tela atual fica no endereço (#/clientes),
  // então F5 reabre na mesma tela e voltar/avançar troca de tela.
  // Parâmetros existentes (?checkout=...) são preservados; hash de
  // retorno de auth nunca é sobrescrito pela navegação.
  function navigate(item: string) {
    const target = isKnownPage(item) ? item : DEFAULT_PAGE;
    setPage(target);
    try {
      const url = urlForPage(target, window.location.pathname, window.location.search);
      if (window.location.hash !== hashForPage(target)) {
        window.history.pushState(null, '', url);
      }
    } catch {
      // Sem janela: a troca de tela em memória já aconteceu.
    }
  }

  useEffect(() => {
    // Ao abrir: registra a rota da tela inicial no endereço (sem
    // criar entrada nova no histórico), para F5 e voltar funcionarem.
    // Hash de auth é do gate de boot: não tocar.
    try {
      if (!isAuthHash(window.location.hash)) {
        const url = urlForPage(page, window.location.pathname, window.location.search);
        window.history.replaceState(null, '', url);
      }
    } catch {
      // Sem janela: nada a registrar.
    }
    props.onInitialPageConsumed();
    function onHashChange() {
      if (isAuthHash(window.location.hash)) return;
      setPage(pageFromHash(window.location.hash) || DEFAULT_PAGE);
    }
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
    // Só na montagem: a tela inicial já veio resolvida do boot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Perfil (v8.12.0): digitar NÃO salva mais sozinho. `profile` é o
  // salvo (o que menu/saudação usam); `profileDraft` é o rascunho de
  // Configurações e vive aqui para não se perder ao trocar de tela.
  // Só o botão "Salvar informações" grava, com confirmação visual.
  const [profile, setProfile] = useState<ProfileSettings>(() => loadProfile());
  const [profileDraft, setProfileDraft] = useState<ProfileSettings>(profile);
  const [profileJustSaved, setProfileJustSaved] = useState(false);
  const profilePhotoInputRef = useRef<HTMLInputElement>(null);
  const [processingProfilePhoto, setProcessingProfilePhoto] = useState(false);

  function changeProfileDraft(draft: ProfileSettings) {
    setProfileDraft(draft);
    setProfileJustSaved(false);
  }

  function saveProfileDraft(): boolean {
    const normalized = normalizeProfileForSave(profileDraft);
    if (!saveProfile(normalized)) {
      showToast(
        'Não consegui salvar suas informações neste aparelho. Veja o aviso de armazenamento e tente de novo.',
        'error'
      );
      return false;
    }
    setProfile(normalized);
    setProfileDraft(normalized);
    setProfileJustSaved(true);
    showToast('Informações salvas.');
    return true;
  }

  // Clicar na foto/inicial (saudação ou menu lateral) abre direto a
  // escolha da imagem (v8.12.3). Reaproveita o fluxo de Configurações:
  // mesmo recorte/redução, a foto entra no rascunho e a prévia +
  // "Salvar informações" acontecem em Configurações — nada grava
  // antes de salvar, igual ao caminho normal.
  async function onChooseProfilePhotoFromAvatar(
    event: ChangeEvent<HTMLInputElement>
  ) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setProcessingProfilePhoto(true);
    try {
      const photoDataUrl = await processProfilePhotoFile(file);
      changeProfileDraft({ ...profileDraft, photoDataUrl });
      navigate('Configurações');
      showToast('Foto preparada. Confira a prévia e toque em Salvar informações.');
    } catch (error) {
      showToast(
        error instanceof Error
          ? error.message
          : 'Não consegui preparar essa foto. Tente outra.',
        'error'
      );
    } finally {
      setProcessingProfilePhoto(false);
    }
  }

  const displayName = profileDisplayName(profile);

  const dashboardSales = dashboardRead<DashboardSale[]>('nexora-sales', []);
  const activeDashboardSales = dashboardSales.filter(sale => sale.status !== 'Cancelada');
  const dashboardClients = dashboardRead<{ id: string }[]>('nexora-clients', []);

  // "A receber": mesma soma de sempre (saldo das vendas ativas).
  const totalPending = activeDashboardSales.reduce((sum, sale) => sum + Number(sale.balance || 0), 0);
  const debtorCount = new Set(
    activeDashboardSales.filter(sale => Number(sale.balance || 0) > 0).map(sale => sale.clientId)
  ).size;

  const now = new Date();

  // Dashboard v2 (aprovado em 2026-12-12): desempenho por período, sem
  // duplicidade. Saíram "Valores a receber" (mesmo valor do herói),
  // "Faturamento" (total sem período; continua em Relatórios) e
  // "Vendas realizadas" de todos os tempos (a contagem vai em cada
  // card de período). "Total recebido" virou "Recebido no mês".
  const todayRange = {
    start: new Date(now.getFullYear(), now.getMonth(), now.getDate()),
    end: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999),
  };
  const weekRange = calendarWeekRange(now);
  const monthRange = {
    start: new Date(now.getFullYear(), now.getMonth(), 1),
    end: new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999),
  };
  const salesToday = periodSales(activeDashboardSales, todayRange.start, todayRange.end);
  const salesWeek = periodSales(activeDashboardSales, weekRange.start, weekRange.end);
  const salesMonth = periodSales(activeDashboardSales, monthRange.start, monthRange.end);
  const dashboardReceipts = dashboardRead<DashboardReceipt[]>('nexora-receipts', []);
  const receivedCalculator = createReceivedCalculator(activeDashboardSales, dashboardReceipts);
  const receivedMonth = receivedCalculator(monthRange.start, monthRange.end);

  // Períodos anteriores equivalentes, só para o percentual real dos
  // cards. Sem base (anterior zerado), percentChange devolve null e
  // o percentual é omitido na tela.
  const dayMs = 24 * 60 * 60 * 1000;
  const yesterday = periodSales(
    activeDashboardSales,
    new Date(todayRange.start.getTime() - dayMs),
    new Date(todayRange.end.getTime() - dayMs)
  );
  const lastWeek = periodSales(
    activeDashboardSales,
    new Date(weekRange.start.getTime() - 7 * dayMs),
    new Date(weekRange.end.getTime() - 7 * dayMs)
  );
  const lastMonthRange = {
    start: new Date(now.getFullYear(), now.getMonth() - 1, 1),
    end: new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999),
  };
  const salesLastMonth = periodSales(activeDashboardSales, lastMonthRange.start, lastMonthRange.end);
  const receivedLastMonth = receivedCalculator(
    lastMonthRange.start,
    lastMonthRange.end
  );

  // Mini-barras dos cards: séries reais do período de cada card.
  const dailyTotals = (start: Date, days: number) =>
    Array.from({ length: days }, (_, i) => {
      const dayStart = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      const dayEnd = new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate(), 23, 59, 59, 999);
      return periodSales(activeDashboardSales, dayStart, dayEnd).total;
    });
  const miniToday = dailyTotals(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6), 7);
  const miniWeek = dailyTotals(weekRange.start, 7);
  const monthWeekBuckets = [1, 8, 15, 22].map((firstDay) => {
    const bucketStart = new Date(now.getFullYear(), now.getMonth(), firstDay);
    const bucketEnd =
      firstDay === 22
        ? monthRange.end
        : new Date(now.getFullYear(), now.getMonth(), firstDay + 6, 23, 59, 59, 999);
    return { start: bucketStart, end: bucketEnd };
  });
  const miniMonth = monthWeekBuckets.map(
    (bucket) => periodSales(activeDashboardSales, bucket.start, bucket.end).total
  );
  const miniReceived = monthWeekBuckets.map((bucket) =>
    receivedCalculator(bucket.start, bucket.end)
  );

  // Gráfico "Desempenho das Vendas" (linha SVG nativa): alternância
  // Mês/Semana/Dia com agregação real das vendas ativas.
  const [chartMode, setChartMode] = useState<'Mês' | 'Semana' | 'Dia'>('Mês');
  const chartSeries: { label: string; value: number }[] =
    chartMode === 'Dia'
      ? [0, 4, 8, 12, 16, 20].map((hour) => {
          const bucketStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour);
          const bucketEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour + 3, 59, 59, 999);
          return {
            label: `${String(hour).padStart(2, '0')}h`,
            value: periodSales(activeDashboardSales, bucketStart, bucketEnd).total,
          };
        })
      : chartMode === 'Semana'
        ? ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'].map((label, i) => ({
            label,
            value: miniWeek[i] ?? 0,
          }))
        : dailyTotals(monthRange.start, now.getDate()).map((value, i) => ({
            label: String(i + 1),
            value,
          }));

  // Saudação: primeiro nome de Configurações → Seu nome (nexora-profile),
  // o mesmo nome do menu lateral. Em branco, saudação genérica + aviso.
  const firstName = profile.name.trim().split(/\s+/)[0] ?? '';
  const greeting = firstName ? `Olá, ${firstName}!` : 'Olá!';
  // Data curta da referência: 11/12/2026 + Sex-feira embaixo.
  const todayShort = now.toLocaleDateString('pt-BR');
  const weekdayShort = ['Domingo', 'Seg-feira', 'Ter-feira', 'Qua-feira', 'Qui-feira', 'Sex-feira', 'Sábado'][now.getDay()];

  const recentSales = [...activeDashboardSales]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 5);

  // Dados só para apresentação do Dashboard novo (Etapa 0). Nenhum cálculo
  // existente mudou: as somas abaixo reutilizam os mesmos totais de cima.
  const dashboardClientsFull = dashboardRead<{ id: string; name: string; phone?: string }[]>('nexora-clients', []);
  const clientPhoneById = new Map(dashboardClientsFull.map((client) => [client.id, client.phone ?? '']));

  // Central de avisos (v8.10.0): só dados reais já lidos acima
  // (vendas/clientes) + rotas e cache do plano. Sem dado, sem aviso.
  const notices = buildNotices({
    sales: dashboardSales,
    routes: loadRoutes(),
    clients: dashboardClientsFull,
    plan: loadPlanCache(),
    now,
  });
  const noticeCount = notices.length;

  // Maiores devedores: soma do saldo por cliente (só saldo > 0), top 5.
  const topDebtors = (() => {
    const byClient = new Map<string, { name: string; value: number }>();
    for (const sale of activeDashboardSales) {
      const balance = Number(sale.balance || 0);
      if (balance <= 0) continue;
      const current = byClient.get(sale.clientId) ?? { name: sale.clientName, value: 0 };
      current.value += balance;
      byClient.set(sale.clientId, current);
    }
    return [...byClient.entries()]
      .map(([id, debtor]) => ({ id, name: debtor.name, value: debtor.value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 5);
  })();
  const topDebtor = topDebtors[0];
  const topDebtorPhone = topDebtor ? clientPhoneById.get(topDebtor.id) ?? '' : '';

  // Suporte oficial por e-mail (v8.12.3): contato@nexoravendas.app.br,
  // igual para todos, sem número pessoal e sem variável de ambiente.
  // O clique abre a janelinha do app (copiar / Gmail / aplicativo),
  // porque o mailto sozinho abria tela em branco sem app de e-mail.
  const [showSupportDialog, setShowSupportDialog] = useState(false);

  const menu = [
    'Visão geral',
    'Nova venda',
    'Vendas',
    'Clientes',
    'Rotas e Cobranças',
    'Extrato do cliente',
    'Produtos',
    'Encomendas',
    'Relatórios',
    'Financeiro',
    'Planos e assinatura',
    'Conta e nuvem',
    'Configurações',
    'Avisos',
    'Assistente IA',
  ];

  // Ícones SVG próprios (Etapa 0) — substituem os emojis/símbolos do menu.
  const menuIcon: Record<string, ReactNode> = {
    'Visão geral': <IconHome size={21} />,
    'Nova venda': <IconCart size={21} />,
    Vendas: <IconReports size={21} />,
    Clientes: <IconClients size={21} />,
    'Rotas e Cobranças': <IconPin size={21} />,
    'Extrato do cliente': <IconStatement size={21} />,
    Produtos: <IconProducts size={21} />,
    Encomendas: <IconOrders size={21} />,
    Relatórios: <IconReports size={21} />,
    Financeiro: <IconFinance size={21} />,
    'Planos e assinatura': <IconPlans size={21} />,
    'Conta e nuvem': <IconCloud size={21} />,
    Configurações: <IconSettings size={21} />,
    Avisos: <IconBell size={21} />,
    'Assistente IA': <IconAssistant size={21} />,
  };

  // Ordem e rótulos da referência visual do Ailton. As chaves internas
  // das páginas não mudam — só o texto exibido no menu.
  const menuLabel: Record<string, string> = {
    'Visão geral': 'Painel Inicial',
    'Nova venda': 'Nova Venda',
    'Extrato do cliente': 'Extrato do Cliente',
  };
  const menuGroups: { label: string; items: string[] }[] = [
    { label: '', items: ['Visão geral', 'Nova venda', 'Clientes', 'Vendas', 'Extrato do cliente'] },
    {
      label: 'Gestão',
      items: ['Rotas e Cobranças', 'Produtos', 'Encomendas', 'Relatórios', 'Financeiro', 'Avisos', 'Assistente IA', 'Configurações'],
    },
    { label: 'Conta', items: ['Planos e assinatura', 'Conta e nuvem'] },
  ];

  // Menu inferior no celular (Etapa 0): 5 itens principais + "Mais".
  const bottomMenu = ['Visão geral', 'Vendas', 'Clientes', 'Rotas e Cobranças', 'Financeiro'];
  const moreMenu = menu.filter((item) => !bottomMenu.includes(item));
  const [showMore, setShowMore] = useState(false);

  function goTo(item: string) {
    setAccountInitialMode('login');
    navigate(item);
    setShowMore(false);
  }

  // "Registrar como venda" de uma encomenda: só pré-preenche a Nova venda.
  // A venda só é criada quando o vendedor conferir e tocar em registrar,
  // e a encomenda continua com o mesmo status até ele mudar manualmente.
  function registerSaleFromOrder(order: Order) {
    if (order.saleId) {
      showToast('Esta encomenda já foi registrada como venda.', 'error');
      return;
    }
    // Transitória com escopo (v8.7). orderId/productId vinculam a venda
    // à encomenda e impedem venda duplicada (v8.8).
    writeStorage('nexora-sale-prefill', {
      clientId: order.clientId,
      description: order.description,
      quantity: order.quantity,
      unitPrice: order.unitPrice,
      productId: order.productId,
      orderId: order.id,
    });
    navigate('Nova venda');
  }

  // Botão flutuante do Assistente IA (v8.11.3): identidade NEXORA,
  // visível nas telas principais de quem está logado. Some na própria
  // tela do assistente e nos textos legais; a página de venda já sai
  // antes daqui. É o ÚNICO flutuante: o do WhatsApp saiu na v8.12.0
  // (poluía junto com o da IA). O suporte oficial por e-mail fica
  // como item claro da barra de opções (grupo Ajuda), no menu Mais
  // do celular e em Configurações → Ajuda e suporte (v8.12.3).
  const showAssistantFab =
    props.user !== null &&
    page !== 'Assistente IA' &&
    page !== 'Termos de Uso' &&
    page !== 'Política de Privacidade';

  // Página de venda pública (v8.8.6): tela cheia, sem sidebar/menu.
  // Entrada deslogada (escopo local) e rota #/inicio-vendas caem aqui;
  // logado abrindo o site continua indo direto ao Painel Inicial.
  if (page === SALES_PAGE) {
    return (
      <SalesPage
        signedIn={props.user !== null}
        showLocalUse={props.user === null && props.localScope}
        onEnter={() => {
          setAccountInitialMode('login');
          navigate('Conta e nuvem');
        }}
        onCreateAccount={() => {
          setAccountInitialMode('signup');
          navigate('Conta e nuvem');
        }}
        onOpenApp={() => navigate(DEFAULT_PAGE)}
        onOpenPlans={() => navigate('Planos e assinatura')}
        onUseLocally={() => navigate(DEFAULT_PAGE)}
      />
    );
  }

  return (
    <ToastProvider>
    <div className="app">
      <aside className="sidebar">
        <div className="nx-logo">
          <IconLogoN size={62} />
          <h2 aria-label="NEXORA VENDAS">
            <span className="nx-logo-name" aria-hidden="true">
              NE<span className="nx-logo-x">X</span>ORA
            </span>
            <span className="nx-logo-sub" aria-hidden="true">
              <i />
              VENDAS
              <i />
            </span>
          </h2>
        </div>

        <nav>
          {menuGroups.map((group) => (
            <div key={group.label || 'principal'}>
              {group.label ? <div className="nav-group">{group.label}</div> : null}
              {group.items.map((item) => (
                <a
                  key={item}
                  href="#"
                  className={page === item ? 'active' : ''}
                  onClick={(event) => {
                    event.preventDefault();
                    goTo(item);
                  }}
                >
                  {menuIcon[item]}
                  {menuLabel[item] ?? item}
                  {item === 'Avisos' && noticeCount > 0 && (
                    <span className="nx-nav-badge" aria-label={`${noticeCount} avisos`}>
                      {noticeCount > 99 ? '99+' : noticeCount}
                    </span>
                  )}
                </a>
              ))}
            </div>
          ))}
          <div>
            <div className="nav-group">Ajuda</div>
            <button
              type="button"
              className="nx-support-nav"
              onClick={() => setShowSupportDialog(true)}
              aria-label="Falar com o suporte por e-mail"
              title="Suporte por e-mail"
            >
              <span className="nx-support-nav-icon">
                <IconMail size={21} />
              </span>
              Suporte por e-mail
              <small>Fale conosco</small>
            </button>
          </div>
        </nav>

        <SyncStatus />

        <div className="profile">
          <button
            type="button"
            className="avatar nx-avatar-button"
            onClick={() => profilePhotoInputRef.current?.click()}
            disabled={processingProfilePhoto}
            title="Trocar foto"
            aria-label="Trocar foto de perfil ou da empresa"
          >
            {profile.photoDataUrl ? (
              <img src={profile.photoDataUrl} alt="" />
            ) : (
              profileInitial(profile)
            )}
          </button>
          <div>
            <strong>{displayName}</strong>
            <small>{profileSubtitle(profile)}</small>
          </div>
        </div>

      </aside>

      <main className="content">
        {page === 'Configurações' ? (
          <>
            <header className="topbar">
              <div>
                <h1>Configurações</h1>
                <p>Personalize seu aplicativo.</p>
              </div>
            </header>

            <SettingsProfile
              saved={profile}
              draft={profileDraft}
              onDraftChange={changeProfileDraft}
              onSave={saveProfileDraft}
              justSaved={profileJustSaved}
            />

            <InstallApp variant="settings" />

            <section className="nx-section" style={{ maxWidth: 680 }}>
              <h2 style={{ marginBottom: 8 }}>Ajuda e suporte</h2>
              <p style={{ marginBottom: 16 }}>
                Precisou de ajuda com o NEXORA VENDAS? Fale com o
                suporte oficial pelo e-mail {SUPPORT_EMAIL}.
              </p>
              <button
                type="button"
                className="nx-btn nx-btn-primary"
                onClick={() => setShowSupportDialog(true)}
              >
                <IconMail size={20} />
                Suporte por e-mail
              </button>
            </section>

            <NotificationSettings />

            <Backup />

            <section className="nx-section" style={{ maxWidth: 680 }}>
              <h2 style={{ marginBottom: 8 }}>Termos e privacidade</h2>
              <LegalLinks />
            </section>
          </>
        ) : page === 'Avisos' ? (
              <NoticesScreen notices={notices} onNavigate={navigate} />
            ) : page === 'Assistente IA' ? (
              <Assistant />
            ) : page === 'Termos de Uso' ? (
              <TermosDeUso />
            ) : page === 'Política de Privacidade' ? (
              <PoliticaDePrivacidade />
            ) : page === 'Extrato do cliente' ? (
              <Statement />
            ) : page === 'Produtos' ? (
              <Products />
            ) : page === 'Encomendas' ? (
              <Orders onRegisterSale={registerSaleFromOrder} />
            ) : page === 'Relatórios' ? (
              <Reports />
            ) : page === 'Planos e assinatura' ? (
              <Plans />
            ) : page === 'Conta e nuvem' ? (
              <Account
                user={props.user}
                initialMode={accountInitialMode}
                ensureError={props.ensureError}
                emailMismatch={props.emailMismatch}
                notice={props.notice}
                onRetryEnsure={props.onRetryEnsure}
                onLogoutRequest={props.onLogoutRequest}
              />
            ) : page === 'Rotas e Cobranças' ? (
              <Routes
                onViewStatement={(clientId) => {
                  writeStorage('nexora-statement-client', clientId);
                  navigate('Extrato do cliente');
                }}
              />
            ) : page === 'Financeiro' ? (
              <Finance />
            ) : page === 'Vendas' ? (
              <SalesHistory />
            ) : page === 'Nova venda' ? (
              <Sales />
            ) : page === 'Clientes' ? (
              <Clients />
            ) : (
          <>
            <header className="topbar nx-dash-topbar">
              <div className="nx-greeting">
                <button
                  type="button"
                  className="nx-greeting-avatar nx-avatar-button"
                  onClick={() => profilePhotoInputRef.current?.click()}
                  disabled={processingProfilePhoto}
                  title="Trocar foto"
                  aria-label="Trocar foto de perfil ou da empresa"
                >
                  {profile.photoDataUrl ? (
                    <img src={profile.photoDataUrl} alt="" />
                  ) : (
                    <IconPersonAvatar size={64} />
                  )}
                </button>
                <div>
                  <h1>{page === 'Visão geral' ? greeting : page}</h1>
                  {page === 'Visão geral' ? (
                    <p>Que seja uma ótima venda hoje!</p>
                  ) : (
                    <p>Área do NEXORA VENDAS</p>
                  )}
                </div>
              </div>
              <div className="nx-topbar-right">
                {page === 'Visão geral' && (
                  <InstallApp variant="dashboard" />
                )}
                <button
                  type="button"
                  className="nx-bell"
                  onClick={() => navigate('Avisos')}
                  aria-label={
                    noticeCount > 0
                      ? `${noticeCount} ${noticeCount === 1 ? 'aviso' : 'avisos'} — abrir central de avisos`
                      : 'Central de avisos — nenhum aviso'
                  }
                  title={
                    noticeCount > 0
                      ? `${noticeCount} ${noticeCount === 1 ? 'aviso' : 'avisos'}`
                      : 'Avisos'
                  }
                >
                  <IconBell size={30} />
                  {noticeCount > 0 && (
                    <span className="nx-bell-badge">
                      {noticeCount > 99 ? '99+' : noticeCount}
                    </span>
                  )}
                </button>
                <span className="nx-topbar-divider" aria-hidden="true" />
                <div className="nx-topbar-date">
                  <IconCalendar size={24} />
                  <span>
                    <strong>{todayShort}</strong>
                    <small>{weekdayShort}</small>
                  </span>
                </div>
              </div>
            </header>

            {page === 'Visão geral' ? (
              <div className="nx-dashboard">
                <section className="nx-hero">
                  <svg className="nx-hero-waves" viewBox="0 0 600 220" preserveAspectRatio="none" aria-hidden="true">
                    <path d="M180 220 C320 90 460 160 600 40 L600 220 Z" fill="rgba(54,182,232,0.20)" />
                    <path d="M280 220 C400 110 500 150 600 90 L600 220 Z" fill="rgba(29,127,224,0.28)" />
                    <path d="M380 220 C470 140 540 160 600 130 L600 220 Z" fill="rgba(125,211,248,0.20)" />
                  </svg>
                  <div className="nx-hero-main">
                    <div className="nx-hero-wallet" aria-hidden="true">
                      <IconWalletBig size={96} />
                    </div>
                    <div>
                      <span className="nx-hero-label">A Receber</span>
                      <div className="nx-hero-value">{dashboardMoney(totalPending)}</div>
                      <p className="nx-hero-sub">
                        {debtorCount === 0
                          ? 'Nenhum cliente com saldo pendente. Tudo recebido!'
                          : `${debtorCount} ${debtorCount === 1 ? 'cliente devedor' : 'clientes devedores'} com saldo em aberto`}
                      </p>
                    </div>
                  </div>
                  <span className="nx-hero-divider" aria-hidden="true" />
                  <div className="nx-hero-actions">
                    {topDebtor && topDebtorPhone ? (
                      <a
                        className="nx-btn nx-btn-whatsapp"
                        href={whatsappUrl(topDebtorPhone, `Olá, ${topDebtor.name}! Aqui é do NEXORA VENDAS. Você tem ${dashboardMoney(topDebtor.value)} em aberto. Podemos acertar?`)}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <IconWhatsApp size={20} />
                        Cobrar pelo WhatsApp
                        <IconChevronRight size={18} />
                      </a>
                    ) : topDebtor ? (
                      <Button
                        variant="whatsapp"
                        onClick={() => {
                          navigate('Clientes');
                          showToast(`O maior devedor, ${topDebtor.name}, não tem telefone cadastrado. Cadastre o telefone em Clientes para cobrar no WhatsApp.`, 'error');
                        }}
                      >
                        <IconWhatsApp size={20} />
                        Cobrar pelo WhatsApp
                        <IconChevronRight size={18} />
                      </Button>
                    ) : (
                      <Button variant="secondary" onClick={() => navigate('Nova venda')}>
                        <IconPlus size={18} />
                        Registrar venda
                      </Button>
                    )}
                  </div>
                </section>

                {/* Fileira de indicadores da referência: cada número uma
                    vez, com período claro. Percentual só com base real. */}
                <section className="nx-indicators" aria-label="Indicadores">
                  {[
                    {
                      label: 'Vendas do Dia',
                      value: salesToday.total,
                      hint: salesToday.count === 1 ? '1 venda hoje' : `${salesToday.count} vendas hoje`,
                      percent: percentChange(salesToday.total, yesterday.total),
                      percentLabel: 'vs. ontem',
                      mini: miniToday,
                      icon: <IconCart size={27} />,
                      tone: 'blue',
                    },
                    {
                      label: 'Vendas da Semana',
                      value: salesWeek.total,
                      hint: 'seg a dom',
                      percent: percentChange(salesWeek.total, lastWeek.total),
                      percentLabel: 'vs. semana passada',
                      mini: miniWeek,
                      icon: <IconCalendar size={27} />,
                      tone: 'blue',
                    },
                    {
                      label: 'Vendas do Mês',
                      value: salesMonth.total,
                      hint: salesMonth.count === 1 ? '1 venda no mês' : `${salesMonth.count} vendas no mês`,
                      percent: percentChange(salesMonth.total, salesLastMonth.total),
                      percentLabel: 'vs. mês passado',
                      mini: miniMonth,
                      icon: <IconCalendar size={27} />,
                      tone: 'blue',
                    },
                    {
                      label: 'Recebido no Mês',
                      value: receivedMonth,
                      hint: 'pagamentos do mês',
                      percent: percentChange(receivedMonth, receivedLastMonth),
                      percentLabel: 'vs. mês passado',
                      mini: miniReceived,
                      icon: <IconCheckCircle size={27} />,
                      tone: 'green',
                    },
                    {
                      label: 'Saldo Pendente',
                      value: totalPending,
                      hint:
                        debtorCount === 0
                          ? 'ninguém devendo'
                          : debtorCount === 1
                            ? '1 cliente devedor'
                            : `${debtorCount} clientes devedores`,
                      percent: null,
                      percentLabel: '',
                      mini: topDebtors.length > 0 ? topDebtors.map((debtor) => debtor.value) : [0],
                      icon: <IconClock size={27} />,
                      tone: 'orange',
                    },
                  ].map((card) => {
                    const miniMax = Math.max(0, ...card.mini);
                    return (
                      <div key={card.label} className="nx-indicator">
                        <div className="nx-indicator-top">
                          <span className={`nx-indicator-icon nx-tone-${card.tone}`}>{card.icon}</span>
                          <span className="nx-indicator-label">{card.label}</span>
                        </div>
                        <strong className="nx-indicator-value">{dashboardMoney(card.value)}</strong>
                        <div className="nx-indicator-bottom">
                          {card.percent !== null ? (
                            <span className={card.percent >= 0 ? 'nx-indicator-percent up' : 'nx-indicator-percent down'}>
                              {card.percent >= 0 ? '▲' : '▼'}{' '}
                              {Math.abs(card.percent).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}% {card.percentLabel}
                            </span>
                          ) : (
                            <span className="nx-indicator-hint">{card.hint}</span>
                          )}
                          <div className="nx-mini-bars" aria-hidden="true">
                            {card.mini.map((value, i) => (
                              <span
                                key={i}
                                className={`nx-mini-bar nx-tone-bar-${card.tone}`}
                                style={{ height: `${miniMax > 0 ? Math.max(14, Math.round((value / miniMax) * 100)) : 14}%` }}
                              />
                            ))}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </section>

                {/* Ações rápidas (v8.13.1, correção do Ailton):
                    depois do herói A Receber e dos indicadores, acima
                    de Desempenho das Vendas e Maiores Devedores. */}
                <section className="nx-quick-actions" aria-label="Ações rápidas">
                  <button type="button" className="nx-quick-action qa-blue" onClick={() => navigate('Nova venda')}>
                    <IconCart size={24} />
                    Nova Venda
                  </button>
                  <button type="button" className="nx-quick-action qa-green" onClick={() => navigate('Clientes')}>
                    <IconClients size={24} />
                    Novo Cliente
                  </button>
                  <button type="button" className="nx-quick-action qa-violet" onClick={() => navigate('Financeiro')}>
                    <IconFinance size={24} />
                    Registrar Pagamento
                  </button>
                  <button type="button" className="nx-quick-action qa-orange" onClick={() => navigate('Rotas e Cobranças')}>
                    <IconWhatsApp size={24} />
                    Cobrar Cliente
                  </button>
                  <button type="button" className="nx-quick-action qa-navy" onClick={() => navigate('Extrato do cliente')}>
                    <IconStatement size={24} />
                    Consultar Extrato
                  </button>

                </section>

                <div className="nx-dash-grid">
                  <Card title="Desempenho das Vendas" subtitle="Vendas por período, com dados reais">
                    <div className="nx-chart-toggle" role="tablist" aria-label="Período do gráfico">
                      {(['Mês', 'Semana', 'Dia'] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          role="tab"
                          aria-selected={chartMode === mode}
                          className={chartMode === mode ? 'active' : ''}
                          onClick={() => setChartMode(mode)}
                        >
                          {mode}
                        </button>
                      ))}
                    </div>
                    {(() => {
                      const max = Math.max(0, ...chartSeries.map((point) => point.value));
                      const total = chartSeries.reduce((sum, point) => sum + point.value, 0);
                      if (total === 0) {
                        return (
                          <div className="nx-chart-empty">
                            <IconReports size={28} />
                            <strong>Sem vendas no período</strong>
                            <p>
                              {chartMode === 'Dia'
                                ? 'Nenhuma venda registrada hoje.'
                                : chartMode === 'Semana'
                                  ? 'Nenhuma venda nesta semana (segunda a domingo).'
                                  : 'Nenhuma venda neste mês.'}
                            </p>
                          </div>
                        );
                      }
                      const width = 640;
                      const height = 196;
                      const padX = 34;
                      const padTop = 18;
                      const padBottom = 30;
                      const innerW = width - padX * 2;
                      const innerH = height - padTop - padBottom;
                      const stepX = chartSeries.length > 1 ? innerW / (chartSeries.length - 1) : innerW;
                      const coords = chartSeries.map((point, i) => ({
                        x: padX + i * stepX,
                        y: padTop + innerH - (max > 0 ? (point.value / max) * innerH : 0),
                        ...point,
                      }));
                      // Curva suave (Catmull-Rom → Bézier) só de apresentação:
                      // os valores/pontos são os mesmos dados reais de sempre.
                      const smoothPath = (pts: { x: number; y: number }[]) => {
                        if (pts.length < 3) {
                          return pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
                        }
                        let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
                        for (let i = 0; i < pts.length - 1; i += 1) {
                          const p0 = pts[Math.max(0, i - 1)];
                          const p1 = pts[i];
                          const p2 = pts[i + 1];
                          const p3 = pts[Math.min(pts.length - 1, i + 2)];
                          const c1x = p1.x + (p2.x - p0.x) / 6;
                          const c1y = p1.y + (p2.y - p0.y) / 6;
                          const c2x = p2.x - (p3.x - p1.x) / 6;
                          const c2y = p2.y - (p3.y - p1.y) / 6;
                          d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
                        }
                        return d;
                      };
                      const linePath = smoothPath(coords);
                      const areaPath = `${linePath} L${(padX + innerW).toFixed(1)},${padTop + innerH} L${padX},${padTop + innerH} Z`;
                      const labelEvery = Math.max(1, Math.ceil(chartSeries.length / 8));
                      const peak = coords.reduce((best, c) => (c.value > best.value ? c : best), coords[0]);
                      const peakChipW = 92;
                      const peakChipX = Math.min(Math.max(peak.x - peakChipW / 2, padX), padX + innerW - peakChipW);
                      return (
                        <div>
                          <svg
                            className="nx-line-chart"
                            viewBox={`0 0 ${width} ${height}`}
                            role="img"
                            aria-label={`Desempenho das vendas (${chartMode.toLowerCase()}). Total: ${dashboardMoney(total)}.`}
                          >
                            <defs>
                              <linearGradient id="nx-chart-area-grad" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0%" stopColor="#1d7fe0" stopOpacity="0.32" />
                                <stop offset="100%" stopColor="#1d7fe0" stopOpacity="0.02" />
                              </linearGradient>
                              <linearGradient id="nx-chart-line-grad" x1="0" y1="0" x2="1" y2="0">
                                <stop offset="0%" stopColor="#36b6e8" />
                                <stop offset="100%" stopColor="#0b5fd0" />
                              </linearGradient>
                            </defs>
                            {[0.25, 0.5, 0.75, 1].map((fraction) => (
                              <line
                                key={fraction}
                                x1={padX}
                                x2={padX + innerW}
                                y1={padTop + innerH * (1 - fraction)}
                                y2={padTop + innerH * (1 - fraction)}
                                className="nx-line-grid"
                              />
                            ))}
                            <path d={areaPath} className="nx-line-area" fill="url(#nx-chart-area-grad)" />
                            <path d={linePath} className="nx-line-stroke" stroke="url(#nx-chart-line-grad)" />
                            <line
                              x1={padX}
                              x2={padX + innerW}
                              y1={padTop + innerH}
                              y2={padTop + innerH}
                              className="nx-line-baseline"
                            />
                            {coords.map((c, i) => (
                              <g key={`${c.label}-${i}`}>
                                {c.value > 0 && (
                                  <circle cx={c.x} cy={c.y} r={4} className="nx-line-dot">
                                    <title>{`${c.label}: ${dashboardMoney(c.value)}`}</title>
                                  </circle>
                                )}
                                {i % labelEvery === 0 && (
                                  <text x={c.x} y={height - 8} textAnchor="middle" className="nx-line-label">
                                    {c.label}
                                  </text>
                                )}
                              </g>
                            ))}
                            {peak.value > 0 && (
                              <g className="nx-line-peak">
                                <rect x={peakChipX} y={Math.max(2, peak.y - 34)} width={peakChipW} height={24} rx={12} />
                                <text x={peakChipX + peakChipW / 2} y={Math.max(2, peak.y - 34) + 16} textAnchor="middle">
                                  {dashboardMoney(peak.value)}
                                </text>
                              </g>
                            )}
                            <text x={padX} y={12} className="nx-line-max">
                              {dashboardMoney(max)}
                            </text>
                          </svg>
                          <p className="nx-chart-total">
                            Total no período: <strong>{dashboardMoney(total)}</strong>
                          </p>
                        </div>
                      );
                    })()}
                  </Card>

                  <Card title="Maiores Devedores" subtitle="Quem mais deve para você">
                    {topDebtors.length === 0 ? (
                      <div className="nx-empty">
                        <IconCheck size={28} />
                        <strong>Ninguém devendo</strong>
                        <p>Nenhum cliente com saldo pendente no momento.</p>
                      </div>
                    ) : (
                      <>
                        <div>
                          {topDebtors.map((debtor) => {
                            const phone = clientPhoneById.get(debtor.id) ?? '';
                            const message = `Olá, ${debtor.name}! Aqui é do NEXORA VENDAS. Você tem ${dashboardMoney(debtor.value)} em aberto. Podemos acertar?`;
                            return (
                              <div key={debtor.id} className="nx-debtor">
                                <div className="nx-avatar" aria-hidden="true">
                                  {(debtor.name || '?').trim().charAt(0).toUpperCase()}
                                </div>
                                <div className="nx-debtor-info">
                                  <div className="nx-debtor-name">{debtor.name}</div>
                                  <div className="nx-debtor-bar">
                                    <div
                                      className="nx-debtor-bar-fill"
                                      style={{ width: `${topDebtors[0].value > 0 ? Math.max(4, Math.round((debtor.value / topDebtors[0].value) * 100)) : 0}%` }}
                                    />
                                  </div>
                                </div>
                                <span className="nx-debtor-value">{dashboardMoney(debtor.value)}</span>
                                {phone ? (
                                  <a
                                    className="nx-debtor-charge"
                                    href={whatsappUrl(phone, message)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    aria-label={`Cobrar ${debtor.name} no WhatsApp`}
                                    title={`Cobrar ${debtor.name} no WhatsApp`}
                                  >
                                    <IconWhatsApp size={15} /> Cobrar
                                  </a>
                                ) : (
                                  <button
                                    type="button"
                                    className="nx-debtor-charge"
                                    aria-label={`${debtor.name} não tem telefone cadastrado`}
                                    title="Sem telefone cadastrado — cadastrar em Clientes"
                                    onClick={() => {
                                      navigate('Clientes');
                                      showToast(`${debtor.name} não tem telefone cadastrado. Cadastre o telefone em Clientes para cobrar no WhatsApp.`, 'error');
                                    }}
                                  >
                                    <IconWhatsApp size={15} /> Cobrar
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                        <div style={{ marginTop: 16 }}>
                          <Button variant="secondary" size="small" onClick={() => navigate('Rotas e Cobranças')}>
                            Ver todos
                          </Button>
                        </div>
                      </>
                    )}
                  </Card>
                </div>

                {/* Contadores de clientes (as ações rápidas subiram para
                    logo abaixo da saudação na v8.13.0). */}
                <section className="nx-footer-row" aria-label="Clientes">
                  <div className="nx-secondary-stat">
                    <div className="nx-secondary-stat-icon nx-stat-icon-green"><IconCheckCircle size={26} /></div>
                    <div>
                      <span className="nx-secondary-stat-label">Clientes Cadastrados</span>
                      <strong className="nx-secondary-stat-value">{dashboardClients.length}</strong>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="nx-secondary-stat nx-secondary-stat-button"
                    onClick={() => navigate('Rotas e Cobranças')}
                    title="Ver Rotas e Cobranças"
                  >
                    <div className="nx-secondary-stat-icon nx-stat-icon-red"><span className="nx-alert-dot">!</span></div>
                    <div>
                      <span className="nx-secondary-stat-label">Clientes Devedores</span>
                      <strong className="nx-secondary-stat-value">{debtorCount}</strong>
                    </div>
                  </button>
                </section>

                <section>
                  <h3 style={{ marginBottom: 10 }}>Atividade recente</h3>
                  {recentSales.length === 0 ? (
                    <Card>
                      <div className="nx-empty">
                        <IconSales size={28} />
                        <strong>Nenhuma venda registrada</strong>
                        <p>Suas movimentações aparecerão aqui.</p>
                        <Button variant="primary" onClick={() => navigate('Nova venda')}>
                          Registrar primeira venda
                        </Button>
                      </div>
                    </Card>
                  ) : (
                    <div style={{ display: 'grid', gap: 8 }}>
                      {recentSales.map(sale => (
                        <div key={sale.id} className="nx-activity-item">
                          <div className="nx-avatar" aria-hidden="true">
                            {(sale.clientName || '?').trim().charAt(0).toUpperCase()}
                          </div>
                          <div className="nx-activity-main">
                            <strong>{sale.clientName}</strong>
                            <p>{sale.description}</p>
                            <small>{new Date(sale.createdAt).toLocaleDateString('pt-BR')}</small>
                          </div>
                          <div className="nx-activity-right">
                            <span className="nx-activity-value">{dashboardMoney(Number(sale.total || 0))}</span>
                            <Badge tone={saleBadgeTone(sale.status)}>{sale.status}</Badge>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

              </div>
            ) : (
              <section style={{ background: '#fff', padding: 24, borderRadius: 12 }}>
                <h2>{page}</h2>
                <p>Esta área será desenvolvida na próxima etapa.</p>
              </section>
            )}
          </>
        )}
      </main>

      {/* Assistente IA flutuante (v8.11.3): símbolo orbital N sobre o
          azul profundo/elétrico da marca. No celular fica acima do
          menu inferior (ver .nx-ai-fab em styles.css). */}
      {showAssistantFab && (
        <button
          type="button"
          className="nx-ai-fab"
          onClick={() => goTo('Assistente IA')}
          aria-label="Abrir o Assistente IA"
          title="Assistente IA — fale ou escreva o que precisa"
        >
          <span className="nx-ai-fab-symbol" aria-hidden="true">
            <img src="/nexora-simbolo.svg" alt="" width="34" height="30" />
            <span className="nx-ai-fab-spark">
              <svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor" aria-hidden="true">
                <path d="M12 2l1.8 6.2L20 10l-6.2 1.8L12 18l-1.8-6.2L4 10l6.2-1.8L12 2z" />
              </svg>
            </span>
          </span>
          <span className="nx-ai-fab-label">Assistente IA</span>
        </button>
      )}

      {/* Menu inferior no celular (Etapa 0): 5 itens + "Mais". No desktop,
          só aparece até 640px (ver .nx-bottomnav em styles.css). */}
      <nav className="nx-bottomnav" aria-label="Navegação principal">
        {bottomMenu.map((item) => (
          <button key={item} type="button" className={page === item ? 'active' : ''} onClick={() => goTo(item)}>
            {menuIcon[item]}
            {item === 'Visão geral' ? 'Início' : item === 'Rotas e Cobranças' ? 'Rotas' : item}
          </button>
        ))}
        <button type="button" className={showMore ? 'active' : ''} onClick={() => setShowMore((open) => !open)} aria-expanded={showMore}>
          <IconMore size={20} />
          Mais
        </button>
      </nav>

      {showMore && (
        <>
          <div className="nx-more-overlay" onClick={() => setShowMore(false)} aria-hidden="true" />
          <div className="nx-more-sheet" role="dialog" aria-label="Mais funções">
            <h3>Mais funções</h3>
            <button
              type="button"
              className="nx-more-support"
              aria-label="Falar com o suporte por e-mail"
              onClick={() => {
                setShowMore(false);
                setShowSupportDialog(true);
              }}
            >
              <span className="nx-more-support-icon">
                <IconMail size={21} />
              </span>
              Suporte por e-mail
              <small>Fale conosco</small>
            </button>
            {moreMenu.map((item) => (
              <button key={item} type="button" onClick={() => goTo(item)}>
                {menuIcon[item]}
                {item}
                {item === 'Avisos' && noticeCount > 0 && (
                  <span className="nx-nav-badge" aria-label={`${noticeCount} avisos`}>
                    {noticeCount > 99 ? '99+' : noticeCount}
                  </span>
                )}
              </button>
            ))}
            <button type="button" className="nx-more-close" onClick={() => setShowMore(false)}>
              Fechar
            </button>
          </div>
        </>
      )}
      <input
        ref={profilePhotoInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif"
        aria-label="Escolher foto de perfil ou da empresa"
        className="nx-visually-hidden"
        onChange={onChooseProfilePhotoFromAvatar}
      />
      <SupportDialog
        open={showSupportDialog}
        onClose={() => setShowSupportDialog(false)}
      />
    </div>
    </ToastProvider>
  );
}


// ---------------------------------------------------------------------------
// Gate de boot + listener central de sessão (v8.7, Etapas 2+3).
// Nenhuma tela de negócio renderiza/grava antes de resolver o escopo.
// Conteúdo remonta a cada troca de escopo (key={scopeId}).
// Ordem da sessão: gate de recuperação -> ativar escopo -> ensureProfile
// -> syncPlanFromProfile -> auto-sync.
// ---------------------------------------------------------------------------

function RecoveryGate(props: {
  user: AuthUser;
  onDone: () => Promise<void>;
  onCancel: () => Promise<void>;
}) {
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState('');

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    setErrorCode('');
    const check = validateNewPassword(password, confirmation);
    if (!check.ok) {
      setError(check.error || 'Confira a nova senha.');
      return;
    }
    setBusy(true);
    try {
      const result = await updatePassword(password);
      if (!result.ok) {
        setError(result.error || 'Não consegui trocar a senha.');
        setErrorCode(result.code || '');
        return;
      }
      await props.onDone();
    } finally {
      setBusy(false);
    }
  }

  async function handleRequestNewLink() {
    setBusy(true);
    try {
      await resetPassword(props.user.email);
      setError(
        'Se existir uma conta com este e-mail, enviamos um novo link de recuperação. Feche esta tela e abra o link do e-mail.'
      );
      setErrorCode('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app">
      <main className="content">
        <section className="nx-section" style={{ maxWidth: 520, margin: '40px auto' }}>
          <h1 className="nx-page-title">Criar nova senha</h1>
          <p className="nx-page-sub">
            Você abriu o link de recuperação de senha. Defina a nova senha
            para continuar — seus dados só aparecem depois da troca.
          </p>
          <form onSubmit={handleSubmit}>
            <div className="nx-form-grid">
              <PasswordField
                id="recovery-password"
                label="Nova senha"
                autoComplete="new-password"
                value={password}
                onChange={setPassword}
                placeholder="Pelo menos 6 caracteres"
              />
              <PasswordField
                id="recovery-confirmation"
                label="Confirmar nova senha"
                autoComplete="new-password"
                value={confirmation}
                onChange={setConfirmation}
                placeholder="Repita a nova senha"
              />
            </div>
            <div className="nx-actions">
              <button type="submit" className="nx-btn nx-btn-primary" disabled={busy}>
                {busy ? 'Aguarde...' : 'Salvar nova senha'}
              </button>
              <button
                type="button"
                className="nx-btn nx-btn-ghost"
                disabled={busy}
                onClick={() => void props.onCancel()}
              >
                Cancelar e sair
              </button>
            </div>
          </form>
          {error && (
            <div className="nx-alert-box nx-alert-box--danger">
              <p>{error}</p>
              {(errorCode === 'expired_link' || errorCode === 'session_missing') && (
                <button
                  type="button"
                  className="nx-btn nx-btn-ghost"
                  disabled={busy}
                  onClick={handleRequestNewLink}
                >
                  Pedir novo link
                </button>
              )}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function RecoveryLinkErrorGate(props: {
  message: string;
  initialEmail: string;
  onContinue: () => void;
}) {
  const [email, setEmail] = useState(props.initialEmail);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState('');
  const [error, setError] = useState('');

  async function handleRequest(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setSent('');
    try {
      const result = await resetPassword(email);
      if (!result.ok) {
        setError(result.error || 'Não consegui enviar um novo link.');
        return;
      }
      setSent(
        'Se existir uma conta com este e-mail, enviamos um novo link de recuperação. Confira sua caixa de entrada e o spam.'
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app">
      <main className="content">
        <section className="nx-section" style={{ maxWidth: 520, margin: '40px auto' }}>
          <h1 className="nx-page-title">Link de recuperação</h1>
          <div className="nx-alert-box nx-alert-box--danger">
            <p>{props.message}</p>
          </div>
          <p className="nx-page-sub">
            Peça um novo link para o e-mail da conta. Links de recuperação
            só funcionam uma vez e expiram.
          </p>
          <form onSubmit={handleRequest}>
            <div className="nx-form-grid">
              <div className="nx-field">
                <label className="nx-label" htmlFor="recovery-link-email">E-mail da conta</label>
                <input
                  className="nx-input"
                  id="recovery-link-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="seu@email.com"
                />
              </div>
            </div>
            <div className="nx-actions">
              <button type="submit" className="nx-btn nx-btn-primary" disabled={busy}>
                {busy ? 'Aguarde...' : 'Pedir novo link'}
              </button>
              <button
                type="button"
                className="nx-btn nx-btn-ghost"
                disabled={busy}
                onClick={props.onContinue}
              >
                Continuar para o app
              </button>
            </div>
          </form>
          {sent && (
            <div className="nx-alert-box">
              <p>{sent}</p>
            </div>
          )}
          {error && (
            <div className="nx-alert-box nx-alert-box--danger">
              <p>{error}</p>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function App() {
  const [ready, setReady] = useState(false);
  const [scope, setScope] = useState<ScopeId | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [recoveryUser, setRecoveryUser] = useState<AuthUser | null>(null);
  const [expiredBanner, setExpiredBanner] = useState(false);
  const [ensureError, setEnsureError] = useState('');
  const [emailMismatch, setEmailMismatch] = useState(false);
  const [notice, setNotice] = useState('');
  const [initialPage, setInitialPage] = useState(() =>
    typeof window !== 'undefined'
      ? resolveInitialPage(window.location.hash, window.location.search)
      : DEFAULT_PAGE
  );
  const [initialPageExplicit, setInitialPageExplicit] = useState(false);
  function landOnAccountPage() {
    setInitialPage('Conta e nuvem');
    setInitialPageExplicit(true);
  }
  const [contentNonce, setContentNonce] = useState(0);
  const [adoptionTick, setAdoptionTick] = useState(0);
  const [adoptionLater, setAdoptionLater] = useState(false);
  const [storageIssues, setStorageIssues] = useState<StorageIssue[]>([]);
  const [swUpdateReady, setSwUpdateReady] = useState(false);
  const [bootTimedOut, setBootTimedOut] = useState(false);
  const [recoveryLinkError, setRecoveryLinkError] = useState('');

  const explicitLogoutRef = useRef(false);
  const prevUserIdRef = useRef<string | null>(null);
  const sequenceRef = useRef(0);
  const linkErrorShownRef = useRef(false);
  const userRef = useRef<AuthUser | null>(null);
  userRef.current = user;

  function activateScope(next: ScopeId) {
    setActiveScope(next);
    setScope(next);
    setReady(true);
    setBootTimedOut(false);
  }

  async function afterSessionEstablished(sessionUser: AuthUser, seq: number) {
    // ensureProfile -> syncPlanFromProfile (só após ensure ok) -> auto-sync.
    const ensured = await ensureProfile(sessionUser);
    if (sequenceRef.current !== seq) return;
    setEnsureError(ensured.ok ? '' : ensured.error || 'Erro ao confirmar o perfil.');
    setEmailMismatch(ensured.emailMismatch);
    if (ensured.ok) {
      await syncPlanFromProfile(sessionUser);
      if (sequenceRef.current !== seq) return;
      void syncNow(sessionUser.id);
    }
  }

  async function handleAuthEvent(nextUser: AuthUser | null, event: AuthEvent) {
    const seq = ++sequenceRef.current;
    const snapshot = getAuthReturnSnapshot();

    if (event === 'TOKEN_REFRESHED') {
      if (nextUser) setUser(nextUser);
      return;
    }
    if (event === 'USER_UPDATED') {
      // Troca de senha concluída não reabre o gate.
      if (nextUser) setUser(nextUser);
      return;
    }

    if (nextUser) {
      const flag = getRecoveryFlag();
      const recoveryPending = isRecoveryPending({
        event,
        snapshotKind: snapshot.kind,
        flag,
        userId: nextUser.id,
      });
      if (flag && flag.userId !== nextUser.id) {
        clearRecoveryFlag(); // troca de usuário limpa a flag
      }
      if (recoveryPending) {
        setRecoveryFlag(nextUser.id);
        setRecoveryUser(nextUser);
        setUser(nextUser);
        prevUserIdRef.current = nextUser.id;
        clearAuthHash();
        setRecoveryLinkError('');
        setBootTimedOut(false);
        setReady(true);
        return;
      }
      if (snapshot.kind === 'error' && !linkErrorShownRef.current) {
        // Link reusado/expirado com sessão existente: erro claro com
        // opção de pedir outro, sem entrar silenciosamente na conta.
        linkErrorShownRef.current = true;
        setRecoveryLinkError(
          snapshot.errorMessage ||
            'Este link expirou ou já foi usado. Peça um novo link e tente de novo.'
        );
        clearAuthHash();
      }
      setRecoveryUser(null);
      const previousUserId = prevUserIdRef.current;
      if (previousUserId && previousUserId !== nextUser.id) {
        // Sem vazar contagens/e-mail da conta anterior.
        setNotice(
          'Você entrou em outra conta. Os dados da conta anterior continuam guardados separados neste aparelho.'
        );
        const previousScope = getActiveScope();
        if (previousScope) clearTransient(previousScope);
      }
      prevUserIdRef.current = nextUser.id;
      explicitLogoutRef.current = false;
      setExpiredBanner(false);
      setUser(nextUser);
      updateMeta({ everLoggedIn: true });
      activateScope(scopeForUser(nextUser.id));
      if (snapshot.kind === 'signup') {
        setNotice('E-mail confirmado! Sua conta está ativa e sincronizando.');
        landOnAccountPage();
        clearAuthHash();
      }
      await afterSessionEstablished(nextUser, seq);
      return;
    }

    // Sem usuário.
    setUser(null);
    if (event === 'SIGNED_OUT' && explicitLogoutRef.current) {
      explicitLogoutRef.current = false;
      prevUserIdRef.current = null;
      setRecoveryUser(null);
      setExpiredBanner(false);
      setEnsureError('');
      setEmailMismatch(false);
      activateScope('local');
      return;
    }
    if (event === 'SIGNED_OUT' && prevUserIdRef.current) {
      // Expiração involuntária: mantém o escopo com banner até
      // fechar/reabrir. Sync fica parado (sem usuário confirmado).
      setExpiredBanner(true);
      setReady(true);
      return;
    }
    // Boot sem sessão (INITIAL_SESSION ou equivalente).
    const meta = loadMeta();
    const legacy = legacySummary();
    const resolution = resolveBootScope({
      sessionUserId: null,
      legacyHasData: legacy.hasData,
      everLoggedIn: meta.everLoggedIn,
      persistedScope: meta.lastScope,
      offlinePersistedSession:
        typeof navigator !== 'undefined' &&
        navigator.onLine === false &&
        hasPersistedSupabaseSession(),
    });
    if (snapshot.kind === 'error' || snapshot.kind === 'recovery') {
      // Link expirado/reusado, ou retorno de recuperação sem sessão:
      // erro claro com opção de pedir outro (gate), nunca boot silencioso.
      if (!linkErrorShownRef.current) {
        linkErrorShownRef.current = true;
        setRecoveryLinkError(
          snapshot.errorMessage ||
            'Este link expirou ou já foi usado. Peça um novo link e tente de novo.'
        );
      }
      clearRecoveryFlag();
      landOnAccountPage();
      clearAuthHash();
    } else if (getRecoveryFlag()) {
      // Flag de recuperação sem sessão (sessão expirou entre o clique e
      // o F5): mesma saída clara, sem travar nem fingir login.
      if (!linkErrorShownRef.current) {
        linkErrorShownRef.current = true;
        setRecoveryLinkError(
          'Sua sessão de recuperação expirou. Peça um novo link e tente de novo.'
        );
      }
      clearRecoveryFlag();
      landOnAccountPage();
    } else if (snapshot.kind === 'signup') {
      setNotice('E-mail confirmado! Entre com e-mail e senha para continuar.');
      landOnAccountPage();
      clearAuthHash();
    }
    activateScope(resolution.scope);
  }

  useEffect(() => {
    if (!isSupabaseConfigured()) {
      const meta = loadMeta();
      const resolution = resolveBootScope({
        sessionUserId: null,
        legacyHasData: legacySummary().hasData,
        everLoggedIn: meta.everLoggedIn,
        persistedScope: meta.lastScope,
      });
      activateScope(resolution.scope);
      return;
    }
    const off = onAuthChange((nextUser, event) => {
      handleAuthEvent(nextUser, event).catch(() => {
        // Falha inesperada no boot nunca vira carregamento eterno.
        setBootTimedOut(true);
      });
    });
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Nenhum carregamento de boot trava para sempre (v8.8.1): se a sessão
  // não resolver no prazo, mostra erro visível com caminho de saída.
  useEffect(() => {
    if (!isSupabaseConfigured()) return;
    if (recoveryUser || recoveryLinkError) return;
    if (ready && scope) return;
    const timer = window.setTimeout(() => setBootTimedOut(true), BOOT_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [ready, scope, recoveryUser, recoveryLinkError]);

  // Multi-aba: outra aba trocou de escopo/conta -> recarrega para não
  // misturar dados entre contas. Outra aba gravou lista de registros
  // da conta ativa -> a tela aberta está velha: remonta o conteúdo
  // (v8.14.0, P0-2; debounce junta as várias chaves de um lançamento).
  useEffect(() => {
    let remountTimer: number | undefined;
    function scheduleRemount() {
      window.clearTimeout(remountTimer);
      remountTimer = window.setTimeout(() => setContentNonce((n) => n + 1), 300);
    }
    function onStorage(event: StorageEvent) {
      if (event.key === META_KEY) {
        const meta = loadMeta();
        const active = getActiveScope();
        if (meta.lastScope && active && meta.lastScope !== active) {
          window.location.reload();
        }
        return;
      }
      if (isRecordListStorageKey(event.key, getActiveScope())) {
        scheduleRemount();
      }
    }
    window.addEventListener('storage', onStorage);
    return () => {
      window.clearTimeout(remountTimer);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  // Download de outro aparelho mudou dados locais (v8.14.0, P0-2):
  // remonta o conteúdo na mesma tela (a rota fica no hash) para a
  // tela aberta não regravar a lista velha por cima do que baixou —
  // era assim que saldo pago voltava e crédito podia ser gasto 2x.
  useEffect(() => {
    function onDataChanged() {
      setContentNonce((n) => n + 1);
    }
    window.addEventListener(SYNC_DATA_CHANGED_EVENT, onDataChanged);
    return () => window.removeEventListener(SYNC_DATA_CHANGED_EVENT, onDataChanged);
  }, []);

  // Auto-sync quando a internet volta (só dono confirmado do escopo).
  useEffect(() => {
    function onOnline() {
      const current = userRef.current;
      if (current && getActiveScope() === scopeForUser(current.id)) {
        void syncNow(current.id);
      }
    }
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

  // Dado local corrompido / falha de gravação (v8.8): aviso persistente
  // no topo, com cópia preservada para baixar. Varre ao trocar de escopo.
  useEffect(() => {
    if (!scope) return;
    setStorageIssues(scanStorageHealth());
    function onHealth() {
      setStorageIssues(getStorageIssues());
    }
    window.addEventListener(STORAGE_HEALTH_EVENT, onHealth);
    return () => window.removeEventListener(STORAGE_HEALTH_EVENT, onHealth);
  }, [scope]);

  // Nova versão do app pronta (service worker): aviso discreto.
  useEffect(() => {
    function onUpdate() {
      setSwUpdateReady(true);
    }
    window.addEventListener(SW_UPDATE_EVENT, onUpdate);
    return () => window.removeEventListener(SW_UPDATE_EVENT, onUpdate);
  }, []);

  async function handleLogoutRequest() {
    const currentScope = getActiveScope();
    let pending = 0;
    try {
      pending = pendingSyncCount(loadSyncQueue());
    } catch {
      pending = 0;
    }
    if (pending > 0) {
      const ok = window.confirm(
        `Você tem ${pending} operação(ões) aguardando sincronização.\n\n` +
          'Elas ficam guardadas separadas, na conta atual, neste aparelho — ' +
          'não aparecem para outra conta e sincronizam quando você entrar de novo.\n\n' +
          'Deseja sair mesmo assim?'
      );
      if (!ok) return;
    }
    if (currentScope) clearTransient(currentScope);
    explicitLogoutRef.current = true;
    await signOut();
    // Se o evento não chegar (offline), resolve local aqui mesmo.
    if (getActiveScope() !== 'local') {
      explicitLogoutRef.current = false;
      prevUserIdRef.current = null;
      setUser(null);
      setRecoveryUser(null);
      setExpiredBanner(false);
      activateScope('local');
    }
    setNotice('Você saiu da conta. Os dados dela continuam guardados separados neste aparelho.');
    landOnAccountPage();
    setContentNonce((n) => n + 1);
  }

  async function handleRetryEnsure() {
    const current = userRef.current;
    if (!current) return;
    const seq = ++sequenceRef.current;
    const ensured = await ensureProfile(current, undefined, { force: true });
    if (sequenceRef.current !== seq) return;
    setEnsureError(ensured.ok ? '' : ensured.error || 'Erro ao confirmar o perfil.');
    setEmailMismatch(ensured.emailMismatch);
    if (ensured.ok) {
      await syncPlanFromProfile(current);
      void syncNow(current.id);
    }
  }

  async function handleRecoveryDone() {
    const current = recoveryUser;
    if (!current) return;
    clearRecoveryFlag();
    setRecoveryUser(null);
    setNotice('Senha alterada com sucesso. Você já está na sua conta.');
    landOnAccountPage();
    updateMeta({ everLoggedIn: true });
    activateScope(scopeForUser(current.id));
    const seq = ++sequenceRef.current;
    await afterSessionEstablished(current, seq);
  }

  async function handleRecoveryCancel() {
    clearRecoveryFlag();
    setRecoveryUser(null);
    explicitLogoutRef.current = true;
    await signOut();
    prevUserIdRef.current = null;
    setUser(null);
    activateScope('local');
    landOnAccountPage();
    setContentNonce((n) => n + 1);
  }

  const bootView = resolveBootGateView({
    ready,
    hasScope: scope !== null,
    hasRecoveryUser: recoveryUser !== null,
    hasLinkError: recoveryLinkError !== '',
    bootTimedOut,
  });

  if (bootView === 'recovery' && recoveryUser) {
    return (
      <RecoveryGate
        user={recoveryUser}
        onDone={handleRecoveryDone}
        onCancel={handleRecoveryCancel}
      />
    );
  }

  if (bootView === 'link-error') {
    return (
      <RecoveryLinkErrorGate
        message={recoveryLinkError}
        initialEmail={user?.email || ''}
        onContinue={() => {
          setRecoveryLinkError('');
          if (!scope) activateScope('local');
        }}
      />
    );
  }

  if (bootView === 'boot-error') {
    return (
      <div className="app">
        <main className="content">
          <section className="nx-section" style={{ maxWidth: 520, margin: '40px auto' }}>
            <h1 className="nx-page-title">Não consegui carregar sua conta</h1>
            <p className="nx-page-sub">
              A confirmação da sessão demorou demais. Confira sua internet
              e tente de novo — seus dados continuam salvos neste aparelho.
            </p>
            <div className="nx-actions">
              <button
                type="button"
                className="nx-btn nx-btn-primary"
                onClick={() => window.location.reload()}
              >
                Tentar de novo
              </button>
              <button
                type="button"
                className="nx-btn nx-btn-ghost"
                onClick={() => {
                  landOnAccountPage();
                  activateScope('local');
                }}
              >
                Continuar neste aparelho
              </button>
            </div>
          </section>
        </main>
      </div>
    );
  }

  if (bootView === 'loading' || !scope) {
    return (
      <div className="app">
        <main className="content">
          <section className="nx-section" style={{ maxWidth: 520, margin: '40px auto' }}>
            <p className="nx-muted">Carregando sua conta...</p>
          </section>
        </main>
      </div>
    );
  }

  // Avisos de adoção (persistentes, nunca silenciosos).
  const meta = loadMeta();
  void adoptionTick;
  const isAccountScope = scopeKind(scope) === 'account' && user !== null;
  const legacy = isAccountScope ? legacySummary() : null;
  const local = isAccountScope ? summarizeScope('local') : null;
  const showLegacyPrompt = Boolean(
    isAccountScope &&
      legacy?.hasData &&
      meta.legacyAdoptedBy === null &&
      meta.legacyDecision !== 'adopted'
  );
  const showLocalPrompt = Boolean(
    isAccountScope && local?.hasData && meta.localDecision !== 'adopted'
  );

  function handleAdopt(from: 'legacy' | 'local') {
    if (!user) return;
    const summary = from === 'legacy' ? legacy : local;
    if (!summary) return;
    const ok = window.confirm(
      (from === 'legacy'
        ? 'Adotar os dados antigos deste aparelho nesta conta?\n\n'
        : 'Adotar os dados locais (sem conta) nesta conta?\n\n') +
        `São ${describeSummary(summary)}.\n` +
        `Esta conta já tem: ${describeSummary(summarizeScope(scopeForUser(user.id)))}.\n\n` +
        'Se esta conta já tiver registros com o mesmo id, os da conta vencem ' +
        'e os conflitos são contados. ' +
        (from === 'legacy'
          ? 'Os dados antigos continuam guardados como arquivo, sem apagar nada.'
          : 'Depois de copiar e verificar, os dados locais são limpos.') +
        '\n\nDeseja continuar?'
    );
    if (!ok) return;
    const result = adoptScopeData({
      from,
      to: scopeForUser(user.id),
      move: from === 'local',
    });
    if (!result.ok) {
      setNotice(result.error || 'Não consegui adotar os dados. Nada foi apagado.');
      return;
    }
    if (from === 'legacy') {
      updateMeta({ legacyAdoptedBy: user.id, legacyDecision: 'adopted' });
    } else {
      updateMeta({ localDecision: 'adopted' });
    }
    setNotice(
      `Dados adotados nesta conta: ${result.added} registro(s) novo(s)` +
        (result.conflicts > 0
          ? `, ${result.conflicts} já existiam e foram mantidos os da conta`
          : '') +
        '. Sincronizando...'
    );
    setAdoptionTick((n) => n + 1);
    setContentNonce((n) => n + 1);
    void syncNow(user.id);
  }

  function handleAdoptionLater() {
    updateMeta({ legacyDecision: 'later', localDecision: 'later' });
    setAdoptionLater(true);
    setAdoptionTick((n) => n + 1);
  }

  return (
    <>
      {(expiredBanner || ensureError || showLegacyPrompt || showLocalPrompt ||
        storageIssues.length > 0 || swUpdateReady) && (
        <div style={{ maxWidth: 1100, margin: '12px auto 0', padding: '0 16px' }}>
          {swUpdateReady && (
            <div className="nx-alert-box nx-alert-box--warning">
              <p>Uma nova versão do NEXORA VENDAS está pronta.</p>
              <div className="nx-actions">
                <button
                  type="button"
                  className="nx-btn nx-btn-primary"
                  onClick={() => applyServiceWorkerUpdate()}
                >
                  Atualizar agora
                </button>
                <button
                  type="button"
                  className="nx-btn nx-btn-ghost"
                  onClick={() => setSwUpdateReady(false)}
                >
                  Depois
                </button>
              </div>
            </div>
          )}
          {storageIssues.map((issue) => (
            <div key={issue.key} className="nx-alert-box nx-alert-box--danger">
              <p>{issue.message}</p>
              <div className="nx-actions">
                {issue.kind === 'corrompido' && (
                  <button
                    type="button"
                    className="nx-btn nx-btn-ghost"
                    onClick={() => {
                      const raw = getQuarantinedRaw(issue.key);
                      if (raw !== null) {
                        downloadTextFile(
                          `nexora-dado-corrompido-${storageKeyLabel(issue.key)}.txt`,
                          raw,
                          'text/plain;charset=utf-8'
                        );
                      }
                    }}
                  >
                    Baixar cópia preservada
                  </button>
                )}
                <button
                  type="button"
                  className="nx-btn nx-btn-ghost"
                  onClick={() => {
                    acknowledgeStorageIssue(issue.key);
                    setStorageIssues(getStorageIssues());
                  }}
                >
                  Entendi
                </button>
              </div>
            </div>
          ))}
          {expiredBanner && (
            <p className="nx-alert-box nx-alert-box--warning">
              Sua sessão expirou. Você continua vendo os dados desta conta
              neste aparelho, mas a sincronização está parada. Entre de novo
              em Conta e nuvem para sincronizar; ao fechar e reabrir, os
              dados da conta não aparecem sem login.
            </p>
          )}
          {ensureError && user && (
            <div className="nx-alert-box nx-alert-box--danger">
              <p>
                Não consegui confirmar seu perfil na nuvem: {ensureError}{' '}
                Você pode continuar usando o aplicativo neste aparelho.
              </p>
              <button type="button" className="nx-btn nx-btn-ghost" onClick={handleRetryEnsure}>
                Tentar de novo
              </button>
            </div>
          )}
          {(showLegacyPrompt || showLocalPrompt) && adoptionLater && (
            <div className="nx-alert-box nx-alert-box--warning">
              <p>
                Há dados neste aparelho aguardando adoção por esta conta.
              </p>
              <button
                type="button"
                className="nx-btn nx-btn-ghost"
                onClick={() => setAdoptionLater(false)}
              >
                Ver opções
              </button>
            </div>
          )}
          {(showLegacyPrompt || showLocalPrompt) && !adoptionLater && (
            <div className="nx-alert-box nx-alert-box--warning">
              {showLegacyPrompt && legacy && (
                <p>
                  <strong className="nx-strong">Dados antigos neste aparelho:</strong>{' '}
                  {describeSummary(legacy)}. Eles ainda não pertencem a
                  nenhuma conta e não foram misturados com os seus.
                </p>
              )}
              {showLocalPrompt && local && (
                <p>
                  <strong className="nx-strong">Dados locais sem conta:</strong>{' '}
                  {describeSummary(local)}. Se você recusar, eles continuam
                  visíveis apenas sem login, com este aviso ao entrar.
                </p>
              )}
              <div className="nx-actions">
                {showLegacyPrompt && (
                  <>
                    <button
                      type="button"
                      className="nx-btn nx-btn-primary"
                      onClick={() => handleAdopt('legacy')}
                    >
                      Adotar dados antigos nesta conta
                    </button>
                    <button
                      type="button"
                      className="nx-btn nx-btn-ghost"
                      onClick={() =>
                        downloadJsonBackup(buildBackup('legacy'), 'nexora-backup-legado')
                      }
                    >
                      Exportar backup dos dados antigos
                    </button>
                  </>
                )}
                {showLocalPrompt && (
                  <>
                    <button
                      type="button"
                      className="nx-btn nx-btn-primary"
                      onClick={() => handleAdopt('local')}
                    >
                      Adotar dados locais nesta conta
                    </button>
                    <button
                      type="button"
                      className="nx-btn nx-btn-ghost"
                      onClick={() =>
                        downloadJsonBackup(buildBackup('local'), 'nexora-backup-local')
                      }
                    >
                      Exportar backup dos dados locais
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="nx-btn nx-btn-ghost"
                  onClick={handleAdoptionLater}
                >
                  Decidir depois
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      <AppContent
        key={`${scope}:${contentNonce}`}
        user={user}
        localScope={scope === 'local'}
        initialPage={initialPage}
        initialPageExplicit={initialPageExplicit}
        onInitialPageConsumed={() => setInitialPageExplicit(false)}
        ensureError={ensureError}
        emailMismatch={emailMismatch}
        notice={notice}
        onRetryEnsure={handleRetryEnsure}
        onLogoutRequest={handleLogoutRequest}
      />
    </>
  );
}

export default App;
