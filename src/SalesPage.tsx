// Página de venda pública do NEXORA VENDAS (v8.8.6).
//
// Visual e textos da prévia aprovada pelo Ailton em 2026-12-16.
// Quem abre o site deslogado (escopo local) cai aqui; quem está
// logado vai direto ao Painel Inicial. A rota pública é
// #/inicio-vendas e também abre logado (botões viram atalhos do app).
//
// Honestidade: nenhum número ou funcionalidade inventada.
// Os recursos de cada plano vêm do mesmo catálogo da tela de Planos
// (planCatalog.ts), com a mesma nota honesta — sem nota de prévia.
// As âncoras internas rolam a página sem tocar no hash, porque o
// hash é a rota do app (#/clientes, #/termos...).

import { useState, type ReactNode } from 'react';
import { PLAN_CATALOG, PLAN_HONESTY_NOTE } from './planCatalog';
import { SUPPORT_EMAIL } from './support';
import SupportDialog from './SupportDialog';
import InstallApp from './InstallApp';
import './sales.css';

export type SalesPageProps = {
  signedIn: boolean;
  /** Mostra o atalho discreto de uso local sem conta (escopo local). */
  showLocalUse: boolean;
  onEnter: () => void;
  onCreateAccount: () => void;
  onOpenApp: () => void;
  onOpenPlans: () => void;
  onUseLocally: () => void;
};

function scrollToSection(id: string) {
  try {
    document
      .getElementById(id)
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch {
    // Sem janela: nada a rolar.
  }
}

function LogoMark({ size = 44 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <ellipse cx="24" cy="24" rx="21" ry="9.5" stroke="#22c3e6" strokeWidth="2" transform="rotate(-24 24 24)" />
      <ellipse cx="24" cy="24" rx="21" ry="9.5" stroke="#2f8bff" strokeWidth="2" opacity=".65" transform="rotate(38 24 24)" />
      <path d="M17 33V15l14 18V15" stroke="#ffffff" strokeWidth="4.4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="41.5" cy="13.5" r="2.6" fill="#22c3e6" />
    </svg>
  );
}

function Brand({ onClick }: { onClick?: () => void }) {
  const content = (
    <>
      <LogoMark />
      <span className="nx-sales-brand-name">
        <strong>
          NE<span className="nx-sales-x">X</span>ORA
        </strong>
        <span>VENDAS</span>
      </span>
    </>
  );
  if (!onClick) return <span className="nx-sales-brand">{content}</span>;
  return (
    <button
      type="button"
      className="nx-sales-brand nx-sales-brand-btn"
      onClick={onClick}
      aria-label="NEXORA VENDAS — voltar ao topo"
    >
      {content}
    </button>
  );
}

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

function Ico({ children, size = 23 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      {children}
    </svg>
  );
}

const IconCheck = ({ size = 19 }: { size?: number }) => (
  <Ico size={size}>
    <path d="M5 12.5l4.5 4.5L19 7.5" {...stroke} strokeWidth={2.4} />
  </Ico>
);
const IconOffline = ({ size = 19 }: { size?: number }) => (
  <Ico size={size}>
    <path d="M5 12.5a10 10 0 0 1 14 0M8.5 16a5.5 5.5 0 0 1 7 0" {...stroke} />
    <circle cx="12" cy="19.4" r="1.5" fill="currentColor" />
    <path d="M4 4l16 16" {...stroke} />
  </Ico>
);
const IconCloud = () => (
  <Ico size={19}>
    <path d="M7 18a4.5 4.5 0 0 1-.4-9A6 6 0 0 1 18.3 11 3.8 3.8 0 0 1 17.5 18H7z" {...stroke} />
  </Ico>
);
const IconPhone = () => (
  <Ico size={19}>
    <rect x="7" y="3" width="10" height="18" rx="2.5" {...stroke} />
    <path d="M11 18h2" {...stroke} />
  </Ico>
);
const IconShield = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M12 3l7 3v5c0 4.6-3 8.4-7 10-4-1.6-7-5.4-7-10V6l7-3z" stroke="#22c3e6" strokeWidth="2" strokeLinejoin="round" />
    <path d="M9 12l2 2 4-4" stroke="#22c3e6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const IconX = () => (
  <Ico size={20}>
    <circle cx="12" cy="12" r="9" {...stroke} />
    <path d="M9 9l6 6M15 9l-6 6" {...stroke} />
  </Ico>
);
const IconChevron = () => (
  <Ico size={20}>
    <path d="M6 9.5l6 6 6-6" {...stroke} strokeWidth={2.2} />
  </Ico>
);
const IconLock = () => (
  <Ico size={21}>
    <rect x="5" y="11" width="14" height="9" rx="2" {...stroke} />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" {...stroke} />
  </Ico>
);
const IconClock = () => (
  <Ico size={21}>
    <circle cx="12" cy="12" r="9" {...stroke} />
    <path d="M12 7v5l3.5 2" {...stroke} />
  </Ico>
);

const BENEFITS: { title: string; text: string; icon: ReactNode; featured?: boolean }[] = [
  {
    title: 'Clientes organizados',
    text: 'Cadastro completo de cada cliente, com histórico de compras e pagamentos.',
    icon: (
      <Ico>
        <circle cx="9" cy="8" r="3.4" {...stroke} />
        <path d="M3.5 19.5c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5M16 5.4a3.4 3.4 0 0 1 0 5.9M17.8 15.3c1.6.7 2.5 2.1 2.8 4.2" {...stroke} />
      </Ico>
    ),
  },
  {
    title: 'Vendas a prazo sob controle',
    text: 'Registre a venda fiado na hora e saiba exatamente o saldo de cada cliente.',
    icon: (
      <Ico>
        <path d="M5 4h14v16l-2.3-1.6L14.4 20l-2.4-1.6L9.6 20l-2.3-1.6L5 20V4z" {...stroke} />
        <path d="M8.5 9h7M8.5 13h5" {...stroke} />
      </Ico>
    ),
  },
  {
    title: 'Recebimentos registrados',
    text: 'Cada pagamento anotado, com o saldo atualizado automaticamente. Pagou a mais? Vira crédito do cliente.',
    icon: (
      <Ico>
        <rect x="3" y="6" width="18" height="13" rx="2.5" {...stroke} />
        <path d="M3 10h18M7 15.5h4" {...stroke} />
      </Ico>
    ),
  },
  {
    title: 'Dívidas claras',
    text: 'Veja quem está devendo e quanto, sem folhear caderno.',
    icon: (
      <Ico>
        <path d="M4 19V6M4 19h16" {...stroke} />
        <path d="M8 15v-4M12.5 15V8M17 15v-6" {...stroke} strokeWidth={2.4} />
      </Ico>
    ),
  },
  {
    title: 'Rotas e visitas',
    text: 'Organize seu dia de visitas e saiba quem cobrar em cada rua.',
    icon: (
      <Ico>
        <path d="M12 21s7-5.6 7-11a7 7 0 1 0-14 0c0 5.4 7 11 7 11z" {...stroke} />
        <circle cx="12" cy="10" r="2.8" {...stroke} />
      </Ico>
    ),
  },
  {
    title: 'Cobrança pelo WhatsApp',
    text: 'Mande a cobrança direto do sistema para o WhatsApp do cliente.',
    icon: (
      <Ico>
        <path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 21l2-5.4A8.5 8.5 0 1 1 21 11.5z" {...stroke} />
      </Ico>
    ),
  },
  {
    title: 'Encomendas',
    text: 'Controle os pedidos dos clientes sem perder nenhum.',
    icon: (
      <Ico>
        <path d="M4 8l8-4 8 4v8l-8 4-8-4V8z" {...stroke} />
        <path d="M4 8l8 4 8-4M12 12v8" {...stroke} />
      </Ico>
    ),
  },
  {
    title: 'Produtos',
    text: 'Cadastre o que você vende e agilize cada venda.',
    icon: (
      <Ico>
        <path d="M4 4h7l9 9-7 7-9-9V4z" {...stroke} />
        <circle cx="8.5" cy="8.5" r="1.8" fill="currentColor" />
      </Ico>
    ),
  },
  {
    title: 'Relatórios',
    text: 'Vendas do dia, da semana e do mês, com dados reais do seu negócio. Nada de número inventado.',
    icon: (
      <Ico>
        <path d="M5 20a9 9 0 1 1 14 0" {...stroke} />
        <path d="M12 15l4.5-5.5" {...stroke} />
        <circle cx="12" cy="15" r="1.6" fill="currentColor" />
      </Ico>
    ),
  },
  {
    title: 'Funciona offline',
    text: 'Vendeu sem internet? Registra do mesmo jeito. Quando a conexão volta, tudo sincroniza na nuvem.',
    featured: true,
    icon: <IconOffline size={23} />,
  },
  {
    title: 'Backup dos seus dados',
    text: 'Exporte e guarde uma cópia das suas informações.',
    icon: (
      <Ico>
        <path d="M12 3v11M7.5 10.5L12 15l4.5-4.5" {...stroke} />
        <path d="M4 19h16" {...stroke} />
      </Ico>
    ),
  },
];

const PLAN_DESCRIPTIONS: Record<string, string> = {
  gratuito: 'Para conhecer e começar a organizar.',
  profissional: 'Para quem vende a prazo todo dia.',
  premium: 'Para quem quer apoiar ainda mais o desenvolvimento.',
};

const PLAN_CTA_SIGNED_OUT: Record<string, string> = {
  gratuito: 'Criar conta grátis',
  profissional: 'Começar teste grátis de 30 dias',
  premium: 'Testar grátis primeiro',
};

const FAQ: { question: string; answer: ReactNode }[] = [
  {
    question: 'Preciso de cartão para testar?',
    answer:
      'Não. O teste de 30 dias não pede cartão e não cobra nada ao terminar. Se você não assinar, a conta volta para o plano Gratuito e seus dados continuam lá.',
  },
  {
    question: 'Funciona sem internet?',
    answer:
      'Sim. As funções principais de venda e recebimento funcionam offline no seu aparelho. Quando a internet volta, os dados sincronizam automaticamente na nuvem.',
  },
  {
    question: 'Posso usar no celular e no computador?',
    answer:
      'Sim. O NEXORA VENDAS funciona no celular, no tablet e no computador, com os mesmos dados sincronizados na sua conta.',
  },
  {
    question: 'Como pago a assinatura?',
    answer:
      'Por Pix ou cartão, pela Asaas, empresa especializada em pagamentos. No cartão, a renovação é mensal e automática. No Pix, todo mês uma nova cobrança é gerada e você paga o QR Code de novo — não é débito automático. O plano é liberado após a confirmação do pagamento, e a data da próxima cobrança aparece na tela de Planos.',
  },
  {
    question: 'Posso cancelar quando quiser?',
    answer:
      'Pode, direto no sistema. Você continua com o plano pago até o fim do período que já pagou. Depois, volta para o Gratuito, sem novas cobranças e sem perder seus dados.',
  },
  {
    question: 'E se eu me arrepender da assinatura?',
    answer:
      'Você tem 7 dias corridos a partir da contratação para desistir e receber o reembolso, conforme o Código de Defesa do Consumidor. É só falar com o suporte.',
  },
  {
    question: 'Meus dados e os dados dos meus clientes estão seguros?',
    answer: (
      <>
        Cada conta só acessa os próprios dados. A sincronização é feita em nuvem
        com acesso protegido, e você pode exportar um backup dos seus dados a
        qualquer momento. Detalhes na nossa{' '}
        <a href="#/privacidade">Política de Privacidade</a>.
      </>
    ),
  },
  {
    question: 'O sistema emite nota fiscal?',
    answer:
      'Não. O NEXORA VENDAS é uma ferramenta de organização de vendas e cobranças. Ele não substitui contador nem emite nota fiscal.',
  },
  {
    question: 'Como falo com o suporte?',
    answer: `Pelo e-mail ${SUPPORT_EMAIL}. É só tocar em Suporte por e-mail dentro do sistema ou escrever para esse endereço.`,
  },
];

function SalesPage(props: SalesPageProps) {
  const primaryAction = props.signedIn ? props.onOpenApp : props.onCreateAccount;
  // Suporte por e-mail (v8.12.3): janelinha do app em vez de mailto
  // direto, que abria tela em branco sem aplicativo de e-mail.
  const [showSupportDialog, setShowSupportDialog] = useState(false);

  return (
    <div className="nx-sales">
      <header className="nx-sales-topbar">
        <div className="nx-sales-wrap nx-sales-topbar-in">
          <Brand onClick={() => scrollToSection('nx-sales-topo')} />
          <nav className="nx-sales-topnav" aria-label="Seções da página">
            <button type="button" onClick={() => scrollToSection('nx-sales-beneficios')}>
              Benefícios
            </button>
            <button type="button" onClick={() => scrollToSection('nx-sales-como-funciona')}>
              Como funciona
            </button>
            <button type="button" onClick={() => scrollToSection('nx-sales-planos')}>
              Planos
            </button>
            <button type="button" onClick={() => scrollToSection('nx-sales-faq')}>
              Perguntas frequentes
            </button>
          </nav>
          <div className="nx-sales-top-actions">
            {props.signedIn ? (
              <button
                type="button"
                className="nx-sales-btn nx-sales-btn-primary nx-sales-btn-small"
                onClick={props.onOpenApp}
              >
                Ir para o Painel
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="nx-sales-btn nx-sales-btn-enter nx-sales-btn-small"
                  onClick={props.onEnter}
                >
                  Entrar
                </button>
                <button
                  type="button"
                  className="nx-sales-btn nx-sales-btn-primary nx-sales-btn-small"
                  onClick={props.onCreateAccount}
                >
                  Testar grátis
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <div className="nx-sales-hero" id="nx-sales-topo">
        <div className="nx-sales-wrap nx-sales-hero-in">
          <div>
            <h1>
              Sua caderneta
              <br />
              virou <span className="nx-sales-hl">sistema.</span>
            </h1>
            <p className="nx-sales-lead">
              O <strong>NEXORA VENDAS</strong> é o caderno digital de quem vende na
              rua, de porta em porta ou tem um pequeno comércio. Clientes, vendas a
              prazo, recebimentos e dívidas organizados no celular, no tablet ou no
              computador — <strong>mesmo sem internet</strong>.
            </p>
            <div className="nx-sales-hero-cta">
              <button
                type="button"
                className="nx-sales-btn nx-sales-btn-primary"
                onClick={primaryAction}
              >
                {props.signedIn ? 'Ir para o Painel Inicial' : 'Testar grátis por 30 dias'}
              </button>
              {!props.signedIn && (
                <button
                  type="button"
                  className="nx-sales-btn nx-sales-btn-outline-light"
                  onClick={props.onEnter}
                >
                  Já tenho conta — Entrar
                </button>
              )}
              <p className="nx-sales-cta-note">
                <IconShield />
                Sem cartão. Sem cobrança automática ao fim do teste.
              </p>
              {props.showLocalUse && (
                <button
                  type="button"
                  className="nx-sales-local-link"
                  onClick={props.onUseLocally}
                >
                  Continuar sem conta neste aparelho
                </button>
              )}
            </div>
            {/* Instalação como aplicativo (v8.13.0): quem chega pelo
                link do WhatsApp instala sem loja; some para quem já
                instalou. */}
            <InstallApp variant="sales" />
            <ul className="nx-sales-hero-points">
              <li>
                <IconOffline /> Funciona offline
              </li>
              <li>
                <IconCloud /> Sincroniza na nuvem
              </li>
              <li>
                <IconPhone /> Celular, tablet e computador
              </li>
            </ul>
          </div>

          <div className="nx-sales-phone-zone" aria-hidden="true">
            <div className="nx-sales-phone">
              <div className="nx-sales-phone-screen">
                <div className="nx-sales-phone-head">
                  <div className="nx-sales-ph-brand">
                    <LogoMark size={26} />
                    NE<span className="nx-sales-x">X</span>ORA&nbsp;VENDAS
                  </div>
                  <p>
                    <strong>
                      Quem deve, quanto deve
                      <br />e desde quando.
                    </strong>
                    Sem folhear caderno.
                  </p>
                </div>
                <div className="nx-sales-phone-body">
                  <div className="nx-sales-ph-row">
                    <span className="nx-sales-ph-ico">{BENEFITS[0].icon}</span>
                    <div>
                      <b>Clientes</b>
                      <span>Histórico de compras e pagamentos</span>
                    </div>
                  </div>
                  <div className="nx-sales-ph-row">
                    <span className="nx-sales-ph-ico">{BENEFITS[1].icon}</span>
                    <div>
                      <b>Vendas a prazo</b>
                      <span>Saldo de cada cliente sob controle</span>
                    </div>
                  </div>
                  <div className="nx-sales-ph-row">
                    <span className="nx-sales-ph-ico">{BENEFITS[2].icon}</span>
                    <div>
                      <b>Recebimentos</b>
                      <span>Saldo atualizado automaticamente</span>
                    </div>
                    <span className="nx-sales-ph-check">
                      <Ico size={21}>
                        <circle cx="12" cy="12" r="9" {...stroke} />
                        <path d="M8.5 12.4l2.4 2.4 4.6-5" {...stroke} />
                      </Ico>
                    </span>
                  </div>
                  <div className="nx-sales-ph-offline">
                    <IconOffline />
                    Sem internet? Registra do mesmo jeito.
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <section className="nx-sales-section nx-sales-problem">
        <div className="nx-sales-wrap">
          <div className="nx-sales-sec-head">
            <h2>O problema que você conhece</h2>
          </div>
          <div className="nx-sales-problem-grid">
            <ul className="nx-sales-pain-list">
              <li>
                <IconX />
                Caderneta perdida ou página rasgada
              </li>
              <li>
                <IconX />
                Cliente que “já pagou” — e você sem prova
              </li>
              <li>
                <IconX />
                Conta de cabeça que nunca fecha
              </li>
            </ul>
            <div className="nx-sales-answer">
              <h3>Quem vende a prazo precisa saber, a qualquer hora:</h3>
              <p>
                <strong>quem deve, quanto deve e desde quando.</strong> É exatamente
                isso que o NEXORA VENDAS coloca na sua mão — na rua, na porta do
                cliente ou no balcão.
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="nx-sales-section" id="nx-sales-beneficios">
        <div className="nx-sales-wrap">
          <div className="nx-sales-sec-head">
            <h2>O que o NEXORA VENDAS faz por você</h2>
            <p>Tudo o que a caderneta fazia, organizado — e o que ela nunca conseguiu fazer.</p>
          </div>
          <div className="nx-sales-benefits">
            {BENEFITS.map((benefit) => (
              <article
                key={benefit.title}
                className={
                  'nx-sales-benefit' + (benefit.featured ? ' nx-sales-benefit-featured' : '')
                }
              >
                <span className="nx-sales-b-ico">{benefit.icon}</span>
                <h3>{benefit.title}</h3>
                <p>{benefit.text}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="nx-sales-section nx-sales-how" id="nx-sales-como-funciona">
        <div className="nx-sales-wrap">
          <div className="nx-sales-sec-head">
            <h2>Como funciona</h2>
            <p>Do cadastro à primeira venda registrada em poucos minutos.</p>
          </div>
          <ol className="nx-sales-steps">
            <li>
              <span className="nx-sales-num">1</span>
              <h3>Crie sua conta</h3>
              <p>Com e-mail e senha, direto no site.</p>
            </li>
            <li>
              <span className="nx-sales-num">2</span>
              <h3>Ative o teste grátis</h3>
              <p>
                <strong>30 dias</strong> com os recursos do plano Profissional — sem
                cartão.
              </p>
            </li>
            <li>
              <span className="nx-sales-num">3</span>
              <h3>Cadastre e venda</h3>
              <p>Cadastre seus clientes e comece a registrar vendas e recebimentos.</p>
            </li>
            <li>
              <span className="nx-sales-num">4</span>
              <h3>Você decide</h3>
              <p>
                No fim do teste, assina um plano pago ou continua no Gratuito.{' '}
                <strong>Nada é cobrado sem a sua autorização.</strong>
              </p>
            </li>
          </ol>
        </div>
      </section>

      <section className="nx-sales-section" id="nx-sales-planos">
        <div className="nx-sales-wrap">
          <div className="nx-sales-sec-head">
            <h2>Planos e preços</h2>
            <p>
              Comece grátis. Teste o Profissional por <strong>30 dias sem cartão</strong>{' '}
              e só pague se fizer sentido para o seu negócio.
            </p>
          </div>

          <div className="nx-sales-plans">
            {PLAN_CATALOG.map((plan) => (
              <article
                key={plan.id}
                className={'nx-sales-plan' + (plan.highlight ? ' nx-sales-plan-highlight' : '')}
              >
                {plan.highlight && (
                  <span className="nx-sales-badge">Teste grátis de 30 dias</span>
                )}
                <h3>{plan.name}</h3>
                <p className="nx-sales-plan-for">{PLAN_DESCRIPTIONS[plan.id]}</p>
                <div className="nx-sales-price">
                  <span className="nx-sales-price-value">{plan.price}</span>
                  <span className="nx-sales-price-per">{plan.priceNote}</span>
                </div>
                <ul>
                  {plan.features.map((feature) => (
                    <li key={feature}>
                      <IconCheck />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className={
                    'nx-sales-btn ' +
                    (plan.highlight ? 'nx-sales-btn-primary' : 'nx-sales-btn-ghost')
                  }
                  onClick={props.signedIn ? props.onOpenPlans : props.onCreateAccount}
                >
                  {props.signedIn
                    ? 'Ver planos e assinatura'
                    : PLAN_CTA_SIGNED_OUT[plan.id]}
                </button>
              </article>
            ))}
          </div>

          <p className="nx-sales-honesty-note">{PLAN_HONESTY_NOTE}</p>

          <div className="nx-sales-plan-conditions">
            <div>
              <IconLock />
              <span>
                Pagamento por <strong>Pix ou cartão</strong>, processado pela{' '}
                <strong>Asaas</strong>. No Pix, você paga o QR Code todo mês, sem
                débito automático. Seus dados de cartão não ficam no NEXORA.
              </span>
            </div>
            <div>
              <IconCheck size={21} />
              <span>
                <strong>Cancele quando quiser:</strong> você mantém o acesso até o fim
                do período já pago.
              </span>
            </div>
            <div>
              <IconClock />
              <span>
                Atrasou? Você tem <strong>7 dias de carência</strong> com acesso
                mantido para regularizar.
              </span>
            </div>
          </div>
        </div>
      </section>

      <section className="nx-sales-section nx-sales-faq" id="nx-sales-faq">
        <div className="nx-sales-wrap">
          <div className="nx-sales-sec-head">
            <h2>Perguntas frequentes</h2>
            <p>Respostas diretas, sem letra miúda escondida.</p>
          </div>
          <div className="nx-sales-faq-list">
            {FAQ.map((item, index) => (
              <details key={item.question} open={index === 0}>
                <summary>
                  {item.question}
                  <span className="nx-sales-chev">
                    <IconChevron />
                  </span>
                </summary>
                <div className="nx-sales-faq-answer">
                  <p>{item.answer}</p>
                </div>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="nx-sales-section nx-sales-final">
        <div className="nx-sales-wrap">
          <h2>Troque a caderneta pelo controle.</h2>
          <p>
            Teste grátis por 30 dias, sem cartão e sem compromisso. Se não for para
            você, não paga nada.
          </p>
          <button
            type="button"
            className="nx-sales-btn nx-sales-btn-light"
            onClick={primaryAction}
          >
            {props.signedIn ? 'Ir para o Painel Inicial' : 'Testar grátis agora'}
          </button>
          {!props.signedIn && (
            <p className="nx-sales-final-enter">
              Já tem conta?{' '}
              <button type="button" className="nx-sales-final-link" onClick={props.onEnter}>
                Entrar
              </button>
            </p>
          )}
        </div>
      </section>

      <footer className="nx-sales-footer">
        <div className="nx-sales-wrap">
          <div className="nx-sales-foot-grid">
            <div>
              <Brand />
              <p>
                O caderno digital de quem vende na rua, de porta em porta ou tem um
                pequeno comércio.
              </p>
            </div>
            <div>
              <h4>Responsável</h4>
              <p>
                AILTON RODRIGUES DO ROSARIO
                <br />
                CPF 028.650.272-01
                <br />
                São João da Ponta/PA
              </p>
            </div>
            <div>
              <h4>Links</h4>
              <ul>
                <li>
                  <button
                    type="button"
                    className="nx-sales-foot-link"
                    onClick={props.signedIn ? props.onOpenApp : props.onEnter}
                  >
                    Acessar o sistema
                  </button>
                </li>
                <li>
                  <a href="#/termos">Termos de Uso</a>
                </li>
                <li>
                  <a href="#/privacidade">Política de Privacidade</a>
                </li>
                <li>
                  <button
                    type="button"
                    className="nx-sales-foot-link"
                    onClick={() => scrollToSection('nx-sales-planos')}
                  >
                    Planos e preços
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    className="nx-sales-foot-link"
                    onClick={() => scrollToSection('nx-sales-faq')}
                  >
                    Perguntas frequentes
                  </button>
                </li>
              </ul>
              <p className="nx-sales-foot-support">
                Suporte por e-mail:{' '}
                <button
                  type="button"
                  onClick={() => setShowSupportDialog(true)}
                >
                  {SUPPORT_EMAIL}
                </button>
              </p>
            </div>
          </div>
          <p className="nx-sales-foot-bottom">NEXORA VENDAS · www.nexoravendas.app.br</p>
        </div>
      </footer>
      <SupportDialog
        open={showSupportDialog}
        onClose={() => setShowSupportDialog(false)}
      />
    </div>
  );
}

export default SalesPage;
