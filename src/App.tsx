import { useEffect, useState } from 'react';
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
import { loadProfile, type ProfileSettings, type Order } from './nexoraData';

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

  const totalSold = activeDashboardSales.reduce((sum, sale) => sum + Number(sale.total || 0), 0);
  const totalReceived = activeDashboardSales.reduce((sum, sale) => sum + Number(sale.received || 0), 0);
  const totalPending = activeDashboardSales.reduce((sum, sale) => sum + Number(sale.balance || 0), 0);
  const debtorCount = new Set(
    activeDashboardSales.filter(sale => Number(sale.balance || 0) > 0).map(sale => sale.clientId)
  ).size;

  const now = new Date();
  const monthlySales = activeDashboardSales
    .filter(sale => {
      const date = new Date(sale.createdAt);
      return date.getMonth() === now.getMonth() && date.getFullYear() === now.getFullYear();
    })
    .reduce((sum, sale) => sum + Number(sale.total || 0), 0);

  const recentSales = [...activeDashboardSales]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 5);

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
    <div className="app">
      <aside className="sidebar">
        <h2>NEXORA<span> VENDAS</span></h2>

        <nav>
          {menu.map((item) => (
            <a
              key={item}
              href="#"
              className={page === item ? 'active' : ''}
              onClick={(event) => {
                event.preventDefault();
                setPage(item);
              }}
            >
              {item === 'Visão geral' ? '▦ ' :
               item === 'Nova venda' ? '＋ ' :
               item === 'Vendas' ? '▤ ' :
               item === 'Clientes' ? '♙ ' :
               item === 'Extrato do cliente' ? '▧ ' :
               item === 'Produtos' ? '▣ ' :
               item === 'Encomendas' ? '📦 ' :
               item === 'Relatórios' ? '🧾 ' :
               item === 'Rotas e Cobranças' ? '🗺 ' :
               item === 'Planos e assinatura' ? '⭐ ' :
               item === 'Conta e nuvem' ? '☁️ ' :
               item === 'Financeiro' ? '◷ ' : '⚙️ '}
              {item}
            </a>
          ))}
        </nav>

        <SyncStatus />

        <div className="profile">
          <div className="avatar">NV</div>
          <div>
            <strong>{displayName}</strong>
            <small>Administrador</small>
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

            <section style={{ background: '#fff', padding: 24, borderRadius: 12, maxWidth: 650, marginBottom: 22 }}>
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
                style={{ display: 'block', width: '100%', padding: 12, margin: '8px 0 18px', border: '1px solid #ccc', borderRadius: 8 }}
              />

              <p style={{ color: '#16834a', fontSize: 14 }}>
                Configurações salvas automaticamente neste navegador.
              </p>
            </section>

            <section style={{ background: '#fff', padding: 24, borderRadius: 12, maxWidth: 650, marginBottom: 22 }}>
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
                style={{ display: 'block', width: '100%', padding: 12, margin: '8px 0 18px', border: '1px solid #ccc', borderRadius: 8 }}
              />

              <label htmlFor="support-message">Mensagem inicial</label>
              <textarea
                id="support-message"
                value={support.message}
                onChange={(e) => setSupport({ ...support, message: e.target.value })}
                rows={3}
                style={{ display: 'block', width: '100%', padding: 12, margin: '8px 0 18px', border: '1px solid #ccc', borderRadius: 8 }}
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
            <header className="topbar">
              <div>
                <h1>{page}</h1>
                <p>{page === 'Visão geral' ? 'Bem-vindo ao seu painel de vendas!' : 'Área do NEXORA VENDAS'}</p>
              </div>
              <button className="new-sale" onClick={() => setPage('Nova venda')}>
                + Nova venda
              </button>
            </header>

            {page === 'Visão geral' ? (
              <>
                <section className="welcome">
                  <div>
                    <span>SEU NEGÓCIO, MAIS INTELIGENTE</span>
                    <h2>Bem-vindo ao NEXORA VENDAS</h2>
                    <p>Organize suas vendas, clientes e recebimentos em um só lugar.</p>
                  </div>
                  <div className="welcome-icon">↗️</div>
                </section>

                <h3>Resumo do negócio</h3>

                <section className="stats">
                  <div className="stat-card">
                    <span>Vendas realizadas</span>
                    <strong>{activeDashboardSales.length}</strong>
                    <small>Total de vendas</small>
                  </div>
                  <div className="stat-card">
                    <span>Faturamento</span>
                    <strong>{dashboardMoney(totalSold)}</strong>
                    <small>Valor total vendido</small>
                  </div>
                  <div className="stat-card">
                    <span>Total recebido</span>
                    <strong>{dashboardMoney(totalReceived)}</strong>
                    <small>Pagamentos recebidos</small>
                  </div>
                  <div className="stat-card">
                    <span>Valores a receber</span>
                    <strong>{dashboardMoney(totalPending)}</strong>
                    <small>Saldo pendente</small>
                  </div>
                  <div className="stat-card">
                    <span>Clientes cadastrados</span>
                    <strong>{dashboardClients.length}</strong>
                    <small>Total de clientes</small>
                  </div>
                  <div className="stat-card">
                    <span>Clientes devedores</span>
                    <strong>{debtorCount}</strong>
                    <small>Com saldo pendente</small>
                  </div>
                  <div className="stat-card">
                    <span>Vendido neste mês</span>
                    <strong>{dashboardMoney(monthlySales)}</strong>
                    <small>Desempenho mensal</small>
                  </div>
                </section>

                <section className="activity">
                  <h3>Atividade recente</h3>
                  {recentSales.length === 0 ? (
                    <div className="empty">
                      <span>▤</span>
                      <strong>Nenhuma venda registrada</strong>
                      <p>Suas movimentações aparecerão aqui.</p>
                      <button className="new-sale" onClick={() => setPage('Nova venda')}>
                        Registrar primeira venda
                      </button>
                    </div>
                  ) : (
                    <div style={{ display: 'grid', gap: 12 }}>
                      {recentSales.map(sale => (
                        <div key={sale.id} style={{ background: '#fff', padding: 14, borderRadius: 10, display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                          <div>
                            <strong>{sale.clientName}</strong>
                            <p style={{ margin: '4px 0', color: '#64748b' }}>{sale.description}</p>
                            <small>{new Date(sale.createdAt).toLocaleDateString('pt-BR')} · {sale.status}</small>
                          </div>
                          <strong>{dashboardMoney(Number(sale.total || 0))}</strong>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </>
            ) : (
              <section style={{ background: '#fff', padding: 24, borderRadius: 12 }}>
                <h2>{page}</h2>
                <p>Esta área será desenvolvida na próxima etapa.</p>
              </section>
            )}
          </>
        )}
      </main>

      {support.enabled && support.phone.replace(/\D/g, '').length >= 12 && (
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
    </div>
  );
}

export default App;
