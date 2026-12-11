// Planos e assinatura do NEXORA VENDAS (v5a — só apresentação, sem cobrança real).
// Os botões de assinar/teste explicam honestamente que o pagamento ainda não
// está ligado: não coletam cartão, não criam cobrança e não mudam o plano.
// O plano atual é só local (Grátis) até a nuvem e o pagamento serem ligados.

import { loadPlanId, type PlanId } from './nexoraData';

type Plan = {
  id: PlanId;
  name: string;
  price: string;
  priceNote: string;
  features: string[];
  highlight: boolean;
};

const PLANS: Plan[] = [
  {
    id: 'gratuito',
    name: 'Gratuito',
    price: 'R$ 0',
    priceNote: 'para sempre',
    features: [
      'Clientes, vendas, recebimentos e dívidas',
      'Rotas, produtos, encomendas e relatórios',
      'Cobrança por WhatsApp',
      'Backup e exportação dos seus dados',
      'IA com limite mensal',
    ],
    highlight: false,
  },
  {
    id: 'profissional',
    name: 'Profissional',
    price: 'R$ 19,90',
    priceNote: 'por mês',
    features: [
      'Tudo do Gratuito',
      'Sincronização na nuvem (quando ligada)',
      'Backup automático na nuvem',
      'Relatórios completos e exportação',
      'IA com limite maior',
    ],
    highlight: true,
  },
  {
    id: 'premium',
    name: 'Premium',
    price: 'R$ 29,90',
    priceNote: 'por mês',
    features: [
      'Tudo do Profissional',
      'IA com limite superior',
      'Prioridade no suporte',
      'Novos recursos primeiro',
    ],
    highlight: false,
  },
];

function Plans() {
  const currentPlan = loadPlanId();

  function explainNotReady(planName: string) {
    alert(
      `O plano ${planName} ainda não pode ser assinado por aqui.\n\n` +
        'A assinatura ainda não está ligada a nenhum pagamento real: ' +
        'nenhum cartão é pedido e nada será cobrado.\n\n' +
        'Para ligar a cobrança de verdade, é preciso primeiro criar o ' +
        'projeto na nuvem (Supabase) e depois ligar o pagamento — veja o ' +
        'passo a passo no plano comercial (NEXORA_Plano_Comercial_v5.md).\n\n' +
        'Por enquanto, o aplicativo continua funcionando normalmente no plano Gratuito.'
    );
  }

  function explainTrial() {
    alert(
      'O teste de 30 dias ainda não está ativo.\n\n' +
        'Quando a nuvem e a assinatura forem ligadas, você poderá testar o ' +
        'plano Profissional completo por 30 dias, sem pagar nada.\n\n' +
        'Ao final do teste, você escolhe um plano. Não haverá cobrança ' +
        'automática sem o seu consentimento explícito.\n\n' +
        'Por enquanto, continue usando o plano Gratuito normalmente.'
    );
  }

  return (
    <div>
      <header>
        <h1 style={{ fontSize: 27, color: '#172b4d' }}>Planos e assinatura</h1>
        <p style={{ color: '#718096', marginTop: 7 }}>
          Seu plano atual: <strong>Gratuito</strong> (só neste aparelho).
          As funções essenciais — vender, receber e cobrar — nunca ficam
          bloqueadas por crédito de IA.
        </p>
      </header>

      <section
        style={{
          background: '#fff8e6',
          border: '1px solid #f0d48a',
          borderRadius: 12,
          padding: 18,
          marginTop: 20,
        }}
      >
        <strong>Teste de 30 dias do Profissional</strong>
        <p style={{ color: '#64748b', marginTop: 8, lineHeight: 1.5 }}>
          Quando a assinatura for ligada, você poderá usar o Profissional
          completo por 30 dias, sem pagar. Ao final, você escolhe um plano —
          sem cobrança automática sem a sua permissão.
        </p>
        <button
          className="new-sale"
          style={{ marginTop: 12 }}
          onClick={explainTrial}
        >
          Começar teste de 30 dias
        </button>
      </section>

      <section
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 16,
          marginTop: 20,
        }}
      >
        {PLANS.map((plan) => (
          <div
            key={plan.id}
            style={{
              background: '#fff',
              border: plan.highlight
                ? '2px solid #147fbd'
                : '1px solid #e5eaf1',
              borderRadius: 14,
              padding: 20,
            }}
          >
            {plan.highlight && (
              <small style={{ color: '#147fbd', fontWeight: 'bold' }}>
                MAIS ESCOLHIDO
              </small>
            )}
            <h2 style={{ marginTop: 6 }}>{plan.name}</h2>
            <p style={{ marginTop: 8 }}>
              <strong style={{ fontSize: 26 }}>{plan.price}</strong>{' '}
              <small style={{ color: '#64748b' }}>{plan.priceNote}</small>
            </p>
            {currentPlan === plan.id && (
              <p style={{ color: '#16834a', fontWeight: 'bold', marginTop: 8 }}>
                ✓ Seu plano atual
              </p>
            )}
            <ul style={{ marginTop: 14, paddingLeft: 18, lineHeight: 1.7, color: '#475569' }}>
              {plan.features.map((feature) => (
                <li key={feature}>{feature}</li>
              ))}
            </ul>
            <button
              className="new-sale"
              style={{ marginTop: 16, width: '100%' }}
              onClick={() => explainNotReady(plan.name)}
            >
              {plan.id === 'gratuito' ? 'Usar Gratuito' : `Assinar ${plan.name}`}
            </button>
          </div>
        ))}
      </section>

      <section
        style={{
          background: '#fff',
          border: '1px solid #e5eaf1',
          borderRadius: 12,
          padding: 20,
          marginTop: 20,
        }}
      >
        <h3>Como vai funcionar a assinatura</h3>
        <p style={{ color: '#64748b', marginTop: 8, lineHeight: 1.6 }}>
          1. Você cria a conta na nuvem (Supabase) e o pagamento é ligado
          numa próxima etapa, depois que a nuvem e o pagamento forem
          ligados.<br />
          2. Ao assinar, você escolhe o plano e confirma o pagamento.<br />
          3. Se cancelar, o aplicativo volta para o plano Gratuito e seus
          dados continuam com você — dá para exportar tudo em Configurações →
          Backup e dados.
        </p>
        <p style={{ color: '#64748b', marginTop: 8, lineHeight: 1.6 }}>
          A sincronização na nuvem e o backup automático só passam a funcionar
          depois que a nuvem for ligada. Por enquanto, seus dados ficam só
          neste aparelho — faça backup com frequência.
        </p>
      </section>
    </div>
  );
}

export default Plans;
