import { useEffect, useState, type ReactNode } from 'react';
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
import SyncStatus from './SyncStatus';
import { getCurrentUser } from './auth';
import { syncNow } from './sync';
import { isSupabaseConfigured } from './supabase';
import { loadProfile, whatsappUrl, type ProfileSettings, type Order } from './nexoraData';
import {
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
import Button from './components/Button';
import Badge, { saleBadgeTone } from './components/Badge';
import { ToastProvider, showToast } from './components/Toast';

type SupportSettings = {
  phone: string;
  message: string;
  enabled: boolean;
};

const defaultSupport: SupportSettings = {
  phone: '5591991903384',
  message: 'Olá! Preciso de suporte com o NEXORA VENDAS.',
  enabled: true,
};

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
};

function dashboardRead<T>(key: string, fallback: T): T {
  try {
    const saved = localStorage.getItem(key);
    return saved ? JSON.parse(saved) : fallback;
  } catch {
    return fallback;
  }
}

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

/**
 * Dinheiro que entrou num período:
 * - recebimentos registrados no período (nexora-receipts), exceto os
 *   de método "Crédito" (abatimento de crédito antigo, não é dinheiro
 *   novo — mesma separação que Relatórios já faz);
 * - mais o valor recebido no ato da venda das vendas criadas no
 *   período. Esse valor não gera registro em nexora-receipts, então é
 *   derivado: sale.received menos tudo que os recebimentos alocaram
 *   na venda (nunca abaixo de zero). Sem isso, o card mostraria menos
 *   do que o vendedor realmente recebeu.
 */
function receivedInRange(
  sales: DashboardSale[],
  receipts: DashboardReceipt[],
  start: Date,
  end: Date
): number {
  const inRange = (value: string) => {
    const date = new Date(value);
    return !Number.isNaN(date.getTime()) && date >= start && date <= end;
  };

  let total = 0;
  const allocatedBySale = new Map<string, number>();
  for (const receipt of receipts) {
    for (const allocation of receipt.allocations ?? []) {
      allocatedBySale.set(
        allocation.saleId,
        (allocatedBySale.get(allocation.saleId) ?? 0) + Number(allocation.amount || 0)
      );
    }
    if (receipt.method !== 'Crédito' && inRange(receipt.createdAt)) {
      total += Number(receipt.amount || 0);
    }
  }

  for (const sale of sales) {
    if (!inRange(sale.createdAt)) continue;
    const paidAtSale = Number(sale.received || 0) - (allocatedBySale.get(sale.id) ?? 0);
    if (paidAtSale > 0) total += paidAtSale;
  }

  return total;
}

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

function App() {
  const [page, setPage] = useState('Visão geral');

  const [support, setSupport] = useState<SupportSettings>(() => {
    try {
      const saved = localStorage.getItem('nexora-support');
      return saved ? { ...defaultSupport, ...JSON.parse(saved) } : defaultSupport;
    } catch {
      return defaultSupport;
    }
  });

  useEffect(() => {
    localStorage.setItem('nexora-support', JSON.stringify(support));
  }, [support]);

  // Sincronização automática quando a internet volta (v6): só tenta se a
  // nuvem estiver configurada e o usuário estiver logado. Offline, o app
  // continua funcionando normalmente — nada bloqueia o uso.
  useEffect(() => {
    if (!isSupabaseConfigured()) return;
    function tryAutoSync() {
      getCurrentUser().then((user) => {
        if (user) void syncNow(user.id);
      });
    }
    tryAutoSync();
    window.addEventListener('online', tryAutoSync);
    return () => window.removeEventListener('online', tryAutoSync);
  }, []);

  const [profile, setProfile] = useState<ProfileSettings>(() => loadProfile());

  useEffect(() => {
    localStorage.setItem('nexora-profile', JSON.stringify(profile));
  }, [profile]);

  const displayName = profile.name.trim() || 'Meu negócio';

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
  const receivedMonth = receivedInRange(activeDashboardSales, dashboardReceipts, monthRange.start, monthRange.end);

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
  const receivedLastMonth = receivedInRange(
    activeDashboardSales,
    dashboardReceipts,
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
    receivedInRange(activeDashboardSales, dashboardReceipts, bucket.start, bucket.end)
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

  const whatsappLink = 'https://wa.me/' + support.phone.replace(/[\s\-()+]/g, '') + '?text=' + encodeURIComponent(support.message);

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
      items: ['Rotas e Cobranças', 'Produtos', 'Encomendas', 'Relatórios', 'Financeiro', 'Configurações'],
    },
    { label: 'Conta', items: ['Planos e assinatura', 'Conta e nuvem'] },
  ];

  // Menu inferior no celular (Etapa 0): 5 itens principais + "Mais".
  const bottomMenu = ['Visão geral', 'Vendas', 'Clientes', 'Rotas e Cobranças', 'Financeiro'];
  const moreMenu = menu.filter((item) => !bottomMenu.includes(item));
  const [showMore, setShowMore] = useState(false);

  function goTo(item: string) {
    setPage(item);
    setShowMore(false);
  }

  // "Registrar como venda" de uma encomenda: só pré-preenche a Nova venda.
  // A venda só é criada quando o vendedor conferir e tocar em registrar,
  // e a encomenda continua com o mesmo status até ele mudar manualmente.
  function registerSaleFromOrder(order: Order) {
    try {
      localStorage.setItem(
        'nexora-sale-prefill',
        JSON.stringify({
          clientId: order.clientId,
          description: order.description,
          quantity: order.quantity,
          unitPrice: order.unitPrice,
        })
      );
    } catch {
      // Sem acesso ao armazenamento: abre a Nova venda sem pré-preenchimento.
    }
    setPage('Nova venda');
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
                </a>
              ))}
            </div>
          ))}
        </nav>

        <SyncStatus />

        <div className="profile">
          <div className="avatar">{(firstName || 'N').charAt(0).toUpperCase()}</div>
          <div>
            <strong>{displayName}</strong>
            <small>Administrador</small>
          </div>
        </div>

        {support.enabled && support.phone.replace(/\D/g, '').length >= 12 && (
          <a
            className="nx-support-card"
            href={whatsappLink}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span className="nx-support-icon"><IconWhatsApp size={20} /></span>
            <span>
              <strong>Suporte WhatsApp</strong>
              <small>Fale conosco</small>
            </span>
          </a>
        )}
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

            <section className="nx-section" style={{ maxWidth: 680 }}>
              <h2 style={{ marginBottom: 8 }}>Seu nome</h2>
              <p style={{ marginBottom: 20 }}>
                Este nome aparece como autor quando você corrige um recebimento.
                Se deixar em branco, continua aparecendo “Usuário deste dispositivo”.
              </p>

              <label htmlFor="profile-name">Seu nome</label>
              <input
                id="profile-name"
                type="text"
                value={profile.name}
                onChange={(e) => setProfile({ name: e.target.value })}
                placeholder="Ex.: Ailton"
                className="nx-input" style={{ marginBottom: 18 }}
              />

              <p style={{ color: '#16834a', fontSize: 14 }}>
                Configurações salvas automaticamente neste navegador.
              </p>
            </section>

            <section className="nx-section" style={{ maxWidth: 680 }}>
              <h2 style={{ marginBottom: 8 }}>Suporte via WhatsApp</h2>
              <p style={{ marginBottom: 20 }}>
                Configure o contato que receberá as solicitações de ajuda.
              </p>

              <label htmlFor="support-phone">Número do WhatsApp com código do país e DDD</label>
              <input
                id="support-phone"
                type="tel"
                value={support.phone}
                onChange={(e) => setSupport({ ...support, phone: e.target.value })}
                placeholder="5591991903384"
                className="nx-input" style={{ marginBottom: 18 }}
              />

              <label htmlFor="support-message">Mensagem inicial</label>
              <textarea
                id="support-message"
                value={support.message}
                onChange={(e) => setSupport({ ...support, message: e.target.value })}
                rows={3}
                className="nx-input" style={{ marginBottom: 18 }}
              />

              <label style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
                <input
                  type="checkbox"
                  checked={support.enabled}
                  onChange={(e) => setSupport({ ...support, enabled: e.target.checked })}
                />
                Exibir botão de suporte no aplicativo
              </label>

              <p style={{ color: '#16834a', fontSize: 14 }}>
                Configurações salvas automaticamente neste navegador.
              </p>
            </section>

            <Backup />
          </>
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
              <Account />
            ) : page === 'Rotas e Cobranças' ? (
              <Routes
                onViewStatement={(clientId) => {
                  try {
                    localStorage.setItem('nexora-statement-client', clientId);
                  } catch {
                    // Sem acesso ao armazenamento: abre o extrato sem pré-seleção.
                  }
                  setPage('Extrato do cliente');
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
                <div className="nx-greeting-avatar" aria-hidden="true">
                  <IconPersonAvatar size={56} />
                </div>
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
                {debtorCount > 0 && (
                  <button
                    type="button"
                    className="nx-bell"
                    onClick={() => setPage('Rotas e Cobranças')}
                    aria-label={`${debtorCount} ${debtorCount === 1 ? 'cliente devedor' : 'clientes devedores'} — ver cobranças`}
                    title={`${debtorCount} ${debtorCount === 1 ? 'cliente devedor' : 'clientes devedores'}`}
                  >
                    <IconBell size={22} />
                    <span className="nx-bell-badge">{debtorCount}</span>
                  </button>
                )}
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
                          setPage('Clientes');
                          showToast(`O maior devedor, ${topDebtor.name}, não tem telefone cadastrado. Cadastre o telefone em Clientes para cobrar no WhatsApp.`, 'error');
                        }}
                      >
                        <IconWhatsApp size={20} />
                        Cobrar pelo WhatsApp
                        <IconChevronRight size={18} />
                      </Button>
                    ) : (
                      <Button variant="secondary" onClick={() => setPage('Nova venda')}>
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
                                      setPage('Clientes');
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
                          <Button variant="secondary" size="small" onClick={() => setPage('Rotas e Cobranças')}>
                            Ver todos
                          </Button>
                        </div>
                      </>
                    )}
                  </Card>
                </div>

                {/* Rodapé da referência: ações rápidas coloridas + clientes.
                    Atalhos para telas existentes, nenhuma função nova. */}
                <section className="nx-footer-row" aria-label="Ações rápidas e clientes">
                  <button type="button" className="nx-quick-action qa-blue" onClick={() => setPage('Nova venda')}>
                    <IconCart size={24} />
                    Nova Venda
                  </button>
                  <button type="button" className="nx-quick-action qa-green" onClick={() => setPage('Clientes')}>
                    <IconClients size={24} />
                    Novo Cliente
                  </button>
                  <button type="button" className="nx-quick-action qa-violet" onClick={() => setPage('Financeiro')}>
                    <IconFinance size={24} />
                    Registrar Pagamento
                  </button>
                  <button type="button" className="nx-quick-action qa-orange" onClick={() => setPage('Rotas e Cobranças')}>
                    <IconWhatsApp size={24} />
                    Cobrar Cliente
                  </button>
                  <button type="button" className="nx-quick-action qa-navy" onClick={() => setPage('Extrato do cliente')}>
                    <IconStatement size={24} />
                    Consultar Extrato
                  </button>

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
                    onClick={() => setPage('Rotas e Cobranças')}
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
                        <Button variant="primary" onClick={() => setPage('Nova venda')}>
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

      {/* Etapa 1: na Visão geral o botão Cobrar do herói já é o WhatsApp em destaque; o flutuante de suporte continua nas outras telas. */}
      {page !== 'Visão geral' && support.enabled && support.phone.replace(/\D/g, '').length >= 12 && (
        <a
          href={whatsappLink}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Falar com o suporte pelo WhatsApp"
          title="Suporte pelo WhatsApp"
          style={{
            position: 'fixed',
            right: 24,
            bottom: 24,
            width: 60,
            height: 60,
            borderRadius: '50%',
            background: '#25D366',
            color: '#fff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 30,
            textDecoration: 'none',
            boxShadow: '0 4px 14px rgba(0,0,0,.25)',
            zIndex: 1000,
          }}
        >
          <svg viewBox="0 0 32 32" width="34" height="34" fill="white" aria-hidden="true">
            <path d="M16 3C8.8 3 3 8.7 3 15.8c0 2.5.7 4.8 2 6.8L3.5 29l6.6-1.7c1.8 1 3.8 1.5 5.9 1.5 7.2 0 13-5.8 13-12.9C29 8.7 23.2 3 16 3zm0 23.5c-1.9 0-3.8-.5-5.4-1.5l-.4-.2-3.9 1 1-3.8-.3-.4a10.6 10.6 0 0 1-1.7-5.8C5.3 9.9 10.1 5.2 16 5.2s10.7 4.7 10.7 10.6S21.9 26.5 16 26.5zm5.9-7.9c-.3-.2-1.8-.9-2.1-1s-.5-.2-.7.2-.8 1-1 1.2-.4.2-.7.1c-.4-.2-1.4-.5-2.6-1.6-1-.8-1.6-1.8-1.8-2.1-.2-.3 0-.5.1-.7l.5-.6c.2-.2.2-.4.3-.6.1-.2 0-.4 0-.6s-.7-1.7-1-2.3c-.2-.6-.5-.5-.7-.5h-.6c-.2 0-.6.1-.9.4-.3.4-1.2 1.2-1.2 2.8s1.2 3.2 1.4 3.4c.2.2 2.4 3.7 5.8 5.1.8.3 1.4.5 1.9.6.8.2 1.5.2 2 .1.6-.1 1.8-.7 2.1-1.4.3-.7.3-1.3.2-1.4-.1-.2-.3-.3-.6-.5z"/>
          </svg>
        </a>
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
            {moreMenu.map((item) => (
              <button key={item} type="button" onClick={() => goTo(item)}>
                {menuIcon[item]}
                {item}
              </button>
            ))}
            <button type="button" className="nx-more-close" onClick={() => setShowMore(false)}>
              Fechar
            </button>
          </div>
        </>
      )}
    </div>
    </ToastProvider>
  );
}

export default App;
