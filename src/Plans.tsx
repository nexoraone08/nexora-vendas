// Planos e assinatura do NEXORA VENDAS (v7.1 — Asaas, sandbox primeiro).
// ---------------------------------------------------------------------------
// Fluxos reais, via Edge Functions (src/billing.ts). O app NUNCA vê a chave
// da Asaas e NUNCA vê o cartão: o pagamento é feito na página hospedada do
// Checkout da Asaas (só cartão de crédito na v7.1). CPF/CNPJ não é coletado
// nem armazenado no NEXORA — se a Asaas pedir, é no Checkout dela.
// O plano só sobe quando o pagamento for confirmado (webhook); voltar do
// Checkout não é confirmação — a tela mostra "aguardando confirmação".
// Trial: 30 dias, uma única vez por conta, sem cartão, sem cobrança
// automática; no fim, volta para o Gratuito sozinho.
// Cancelamento é programado: acesso pago até o fim do período pago.
// Nenhuma função essencial é bloqueada por plano nesta etapa; a
// sincronização na nuvem continua em todos os planos.

import { useEffect, useState } from 'react';
import { formatBillingDate } from './billingLogic';
import {
  getBillingStatus,
  startTrial,
  createCheckout,
  changePlan,
  cancelSubscription,
  uncancelSubscription,
  refreshBillingStatus,
  type BillingStatus,
} from './billing';
import type { PlanId } from './nexoraData';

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
      'Sincronização na nuvem',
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

const PLAN_NAMES: Record<PlanId, string> = {
  gratuito: 'Gratuito',
  profissional: 'Profissional',
  premium: 'Premium',
};

function statusText(status: BillingStatus): string {
  switch (status.planStatus) {
    case 'trial':
      return `Profissional (teste grátis — termina em ${formatBillingDate(status.trialEndsAt)}, faltam ${status.trialDaysLeft} dia(s)). Nada será cobrado automaticamente.`;
    case 'ativo':
      return `${PLAN_NAMES[status.effectivePlan]} ativo${status.nextDueDate ? ` — próxima cobrança em ${formatBillingDate(status.nextDueDate)}` : ''}.`;
    case 'em_carencia':
      return `Pagamento atrasado — você está nos 7 dias de carência${status.graceEndsAt ? ` (até ${formatBillingDate(status.graceEndsAt)})` : ''}. Atualize o pagamento para não perder o plano.`;
    case 'cancelado_programado':
      return `Cancelamento programado — você continua com o ${PLAN_NAMES[status.effectivePlan]} até ${formatBillingDate(status.currentPeriodEnd)}. Depois, volta para o Gratuito, sem perder seus dados.`;
    case 'inadimplente':
      return 'Pagamento não confirmado — você voltou para o Gratuito. Seus dados continuam intactos.';
    case 'cancelado':
      return 'Assinatura cancelada — você está no Gratuito. Seus dados continuam intactos.';
    default:
      return 'Gratuito.';
  }
}

function Plans() {
  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function reload() {
    const next = await getBillingStatus();
    setStatus(next);
    setLoading(false);
  }

  useEffect(() => {
    reload();
    // v7.3: retorno do Checkout Asaas (?checkout=sucesso/cancelado/
    // expirado). Só mensagem amigável — quem confirma pagamento é o
    // webhook; use "Atualizar status" para conferir o plano.
    const checkoutReturn = new URLSearchParams(window.location.search).get('checkout');
    if (checkoutReturn === 'sucesso') {
      setMessage(
        'Pagamento concluído na Asaas. O plano é liberado automaticamente quando o pagamento for confirmado — pode levar alguns minutos. Use "Atualizar status" abaixo para conferir.'
      );
    } else if (checkoutReturn === 'cancelado') {
      setMessage('Pagamento cancelado na Asaas. Nenhuma cobrança foi feita e seu plano não mudou.');
    } else if (checkoutReturn === 'expirado') {
      setMessage('O link de pagamento da Asaas expirou. Nenhuma cobrança foi feita; tente assinar de novo quando quiser.');
    }
  }, []);

  async function handleTrial() {
    if (!status) return;
    if (!window.confirm(
      'Você vai testar o Profissional por 30 dias, sem pagar nada e sem cadastrar cartão.\n\n' +
        'Ao final, NADA será cobrado automaticamente: você escolhe se assina ou volta para o Gratuito.\n\n' +
        'Deseja começar o teste?'
    )) return;
    setBusy(true);
    setError('');
    setMessage('');
    const result = await startTrial();
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setStatus(result.data);
    setMessage('Teste de 30 dias ativado! Você está usando o Profissional completo, sem pagar nada.');
  }

  async function handleSubscribe(plan: Exclude<PlanId, 'gratuito'>) {
    if (!status) return;
    const isChange = status.effectivePlan !== 'gratuito' && status.planStatus === 'ativo';
    const action = isChange ? 'trocar de plano' : 'assinar';
    const confirmText =
      `Você vai ${action} para o plano ${PLAN_NAMES[plan]} — ${plan === 'profissional' ? 'R$ 19,90' : 'R$ 29,90'}/mês, com renovação mensal automática enquanto a assinatura estiver ativa.\n\n` +
      'O pagamento é feito na página segura da Asaas (só cartão de crédito). O NEXORA não vê nem guarda o seu cartão.\n\n' +
      'O plano só é liberado depois que o pagamento for confirmado. Você pode cancelar quando quiser e continua com o plano pago até o fim do período já pago.\n\n' +
      'Deseja continuar para o pagamento?';
    if (!window.confirm(confirmText)) return;
    setBusy(true);
    setError('');
    setMessage('');
    // Downgrade (plano menor): agenda para o próximo ciclo, sem Checkout.
    // Upgrade ou primeira assinatura: novo Checkout na Asaas.
    const order: PlanId[] = ['gratuito', 'profissional', 'premium'];
    const isDowngrade =
      isChange && order.indexOf(plan) < order.indexOf(status.effectivePlan);
    if (isDowngrade) {
      const downgrade = await changePlan(plan);
      setBusy(false);
      if (!downgrade.ok) {
        setError(downgrade.error);
        return;
      }
      setMessage(downgrade.data.message);
      await reload();
      return;
    }
    const result = await createCheckout(plan);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    // Abre o Checkout hospedado da Asaas numa nova aba.
    window.open(result.data.checkoutUrl, '_blank', 'noopener,noreferrer');
    setMessage(
      'Checkout aberto na página da Asaas. Conclua o pagamento por lá. ' +
        'O plano é liberado automaticamente quando o pagamento for confirmado — pode levar alguns minutos. ' +
        'Use "Atualizar status" abaixo para conferir.'
    );
  }

  async function handleCancel() {
    if (!status) return;
    if (!window.confirm(
      'Cancelar a assinatura?\n\n' +
        `Você continua com o plano pago até ${formatBillingDate(status.currentPeriodEnd)} (fim do período já pago). Depois disso, volta para o Gratuito, sem perder seus dados.\n\n` +
        'Nenhuma nova cobrança será feita.'
    )) return;
    setBusy(true);
    setError('');
    setMessage('');
    const result = await cancelSubscription();
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setStatus(result.data);
    setMessage('Cancelamento programado. Você continua com o plano pago até o fim do período já pago.');
  }

  async function handleUncancel() {
    setBusy(true);
    setError('');
    setMessage('');
    const result = await uncancelSubscription();
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setStatus(result.data);
    setMessage('Cancelamento revertido. Sua assinatura continua normalmente.');
  }

  async function handleRefresh() {
    setBusy(true);
    setError('');
    setMessage('');
    const result = await refreshBillingStatus();
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setStatus(result.data);
    setMessage('Status atualizado com o servidor.');
  }

  if (loading || !status) {
    return (
      <div>
        <h1 style={{ fontSize: 27, color: '#172b4d' }}>Planos e assinatura</h1>
        <p style={{ color: '#718096', marginTop: 7 }}>Carregando seu plano...</p>
      </div>
    );
  }

  const currentPlan = status.effectivePlan;
  const canTrial = !status.trialUsed && status.planStatus !== 'trial' && status.planStatus !== 'ativo';
  const hasActiveSubscription =
    status.planStatus === 'ativo' || status.planStatus === 'em_carencia';
  const cancelScheduled = status.planStatus === 'cancelado_programado';

  return (
    <div>
      <header>
        <h1 style={{ fontSize: 27, color: '#172b4d' }}>Planos e assinatura</h1>
        <p style={{ color: '#718096', marginTop: 7 }}>
          Seu plano atual: <strong>{PLAN_NAMES[currentPlan]}</strong> — {statusText(status)}
          {' '}As funções essenciais — vender, receber e cobrar — nunca ficam
          bloqueadas por crédito de IA, e a sincronização na nuvem funciona
          em todos os planos.
        </p>
        <p style={{ marginTop: 10 }}>
          <button
            style={{ padding: '9px 14px', cursor: 'pointer' }}
            onClick={handleRefresh}
            disabled={busy}
          >
            Atualizar status
          </button>
        </p>
        {error && <p style={{ color: '#dc2626', marginTop: 10 }}>{error}</p>}
        {message && <p style={{ color: '#16834a', marginTop: 10 }}>{message}</p>}
      </header>

      {canTrial && (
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
            Use o Profissional completo por 30 dias, sem pagar e sem cadastrar
            cartão. Ao final, você escolhe um plano — sem cobrança automática
            sem a sua permissão.
          </p>
          <button
            className="new-sale"
            style={{ marginTop: 12 }}
            onClick={handleTrial}
            disabled={busy}
          >
            Começar teste de 30 dias
          </button>
        </section>
      )}

      {status.trialUsed && status.planStatus !== 'trial' && (
        <p style={{ color: '#64748b', marginTop: 16, lineHeight: 1.5 }}>
          Você já usou seu teste grátis de 30 dias. Para usar o Profissional
          ou o Premium, assine um plano abaixo.
        </p>
      )}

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
            {plan.id !== 'gratuito' && (
              <button
                className="new-sale"
                style={{ marginTop: 16, width: '100%' }}
                onClick={() => {
                  if (plan.id !== 'gratuito') handleSubscribe(plan.id);
                }}
                disabled={busy || currentPlan === plan.id}
              >
                {currentPlan === plan.id
                  ? 'Plano atual'
                  : hasActiveSubscription
                    ? `Trocar para ${plan.name}`
                    : `Assinar ${plan.name}`}
              </button>
            )}
          </div>
        ))}
      </section>

      {hasActiveSubscription && !cancelScheduled && (
        <section
          style={{
            background: '#fff',
            border: '1px solid #e5eaf1',
            borderRadius: 12,
            padding: 20,
            marginTop: 20,
          }}
        >
          <h3>Cancelar assinatura</h3>
          <p style={{ color: '#64748b', marginTop: 8, lineHeight: 1.6 }}>
            Se cancelar, você continua com o plano pago até{' '}
            {formatBillingDate(status.currentPeriodEnd) || 'o fim do período já pago'}.
            Depois disso, volta para o Gratuito, sem perder seus dados.
            Nenhuma nova cobrança será feita.
          </p>
          <button
            style={{ marginTop: 12, padding: '11px 16px', cursor: 'pointer' }}
            onClick={handleCancel}
            disabled={busy}
          >
            Cancelar assinatura
          </button>
        </section>
      )}

      {cancelScheduled && (
        <section
          style={{
            background: '#fff',
            border: '1px solid #e5eaf1',
            borderRadius: 12,
            padding: 20,
            marginTop: 20,
          }}
        >
          <h3>Cancelamento programado</h3>
          <p style={{ color: '#64748b', marginTop: 8, lineHeight: 1.6 }}>
            Seu acesso pago continua até {formatBillingDate(status.currentPeriodEnd)}.
            Se mudar de ideia antes disso, pode manter a assinatura.
          </p>
          <button
            className="new-sale"
            style={{ marginTop: 12 }}
            onClick={handleUncancel}
            disabled={busy}
          >
            Manter minha assinatura
          </button>
        </section>
      )}

      <section
        style={{
          background: '#fff',
          border: '1px solid #e5eaf1',
          borderRadius: 12,
          padding: 20,
          marginTop: 20,
        }}
      >
        <h3>Como funciona a assinatura</h3>
        <p style={{ color: '#64748b', marginTop: 8, lineHeight: 1.6 }}>
          1. Você escolhe o plano e confirma o pagamento na página segura da
          Asaas (só cartão de crédito). O NEXORA não vê nem guarda o seu
          cartão, nem CPF/CNPJ.<br />
          2. O plano é liberado quando o pagamento for confirmado — voltar da
          página da Asaas não é confirmação.<br />
          3. A renovação é mensal, automática, enquanto a assinatura estiver
          ativa. Se o pagamento atrasar, você tem 7 dias de carência.<br />
          4. Se cancelar, continua com o plano pago até o fim do período já
          pago e depois volta para o Gratuito, com todos os seus dados.
        </p>
      </section>
    </div>
  );
}

export default Plans;
