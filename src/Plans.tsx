// Planos e assinatura do NEXORA VENDAS (v8.7 — Asaas, sandbox primeiro).
// ---------------------------------------------------------------------------
// Fluxos reais, via Edge Functions (src/billing.ts). O app NUNCA vê a chave
// da Asaas e NUNCA vê o cartão: o pagamento é feito na página hospedada do
// Checkout da Asaas (só cartão de crédito). CPF/CNPJ não é coletado nem
// armazenado no NEXORA — se a Asaas pedir, é no Checkout dela.
// O plano só sobe quando o pagamento for confirmado (webhook); voltar do
// Checkout não é confirmação — a tela mostra "aguardando confirmação".
// Trial: 30 dias, uma única vez por conta, sem cartão, sem cobrança
// automática; no fim, volta para o Gratuito sozinho.
// Cancelamento é programado: acesso pago até o fim do período pago.
// Upgrade: valor cheio cobrado agora, assinatura anterior cancelada após
// a confirmação, sem desconto proporcional (pró-rata). Downgrade: vale no
// próximo ciclo. As guardas dos botões espelham o servidor
// (checkoutGuard/downgradeGuard/canStartTrial de billingLogic); o
// servidor é quem decide de verdade (409 com código).
// Nenhuma função essencial é bloqueada por plano nesta etapa; a
// sincronização na nuvem continua em todos os planos.

import { useEffect, useState } from 'react';
import { LegalLinks } from './legal';
import {
  canStartTrial,
  checkoutGuard,
  downgradeGuard,
  emptyBillingState,
  formatBillingDate,
  PLAN_STATUS_LABELS,
  type BillingState,
} from './billingLogic';
import {
  getBillingStatus,
  startTrial,
  createCheckout,
  createPixSubscription,
  changePlan,
  cancelSubscription,
  uncancelSubscription,
  payOverdue,
  refreshBillingStatus,
  type BillingStatus,
} from './billing';
import type { PlanId } from './nexoraData';
import { isValidCpfCnpj } from './billingLogic';
import { PLAN_CATALOG, PLAN_HONESTY_NOTE } from './planCatalog';

// Catálogo honesto (v8.8): sem IA/backup automático inexistentes,
// sem bloquear o essencial, preços aprovados intactos.
const PLANS = PLAN_CATALOG;

const PLAN_NAMES: Record<PlanId, string> = {
  gratuito: 'Gratuito',
  profissional: 'Profissional',
  premium: 'Premium',
};

/** Estado puro a partir do cache, para as guardas espelharem o servidor. */
function stateFromStatus(status: BillingStatus): BillingState {
  return {
    ...emptyBillingState(),
    plan: status.plan,
    planStatus: status.planStatus,
    trialStartedAt: status.trialStartedAt,
    trialEndsAt: status.trialEndsAt,
    currentPeriodStart: status.currentPeriodStart,
    currentPeriodEnd: status.currentPeriodEnd,
    nextDueDate: status.nextDueDate,
    cancelAtPeriodEnd: status.cancelAtPeriodEnd,
    cancelScheduledAt: status.cancelScheduledAt,
    graceEndsAt: status.graceEndsAt,
    pendingPlan: status.pendingPlan,
    lastPaymentAt: status.lastPaymentAt,
  };
}

function dateOrHonest(value: string | null | undefined): string {
  const formatted = formatBillingDate(value);
  return formatted || 'data ainda não confirmada — use "Atualizar status" para conferir';
}

function statusText(status: BillingStatus): string {
  switch (status.planStatus) {
    case 'trial':
      return `Profissional (teste grátis — termina em ${dateOrHonest(status.trialEndsAt)}, faltam ${status.trialDaysLeft} dia(s)). Nada será cobrado automaticamente.`;
    case 'ativo':
      return `${PLAN_NAMES[status.effectivePlan]} ativo — próxima cobrança em ${dateOrHonest(status.nextDueDate)}.`;
    case 'em_carencia':
      return `Pagamento atrasado — você está nos 7 dias de carência (até ${dateOrHonest(status.graceEndsAt)}). Pague a cobrança aberta para não perder o plano.`;
    case 'cancelado_programado':
      return `Cancelamento programado — você continua com o ${PLAN_NAMES[status.effectivePlan]} até ${dateOrHonest(status.currentPeriodEnd)}. Depois, volta para o Gratuito, sem perder seus dados.`;
    case 'inadimplente':
      return 'Pagamento não confirmado — você voltou para o Gratuito. Se houver cobrança aberta, pague para reativar; seus dados continuam intactos.';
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
  const [paymentMethod, setPaymentMethod] = useState<'card' | 'pix'>('card');
  const [payerName, setPayerName] = useState('');
  const [payerDocument, setPayerDocument] = useState('');

  async function reload() {
    const next = await getBillingStatus();
    setStatus(next);
    setLoading(false);
  }

  useEffect(() => {
    reload();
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
    const state = stateFromStatus(status);
    const order: PlanId[] = ['gratuito', 'profissional', 'premium'];
    const isDowngrade =
      status.planStatus === 'ativo' &&
      order.indexOf(plan) < order.indexOf(status.plan);
    const isUpgrade =
      status.planStatus === 'ativo' &&
      order.indexOf(plan) > order.indexOf(status.plan);

    if (isDowngrade) {
      const guard = downgradeGuard(state, plan, { linkedSubscriptionId: 'cache-ativo' });
      if (!guard.allowed) {
        setError(guard.message);
        return;
      }
      if (!window.confirm(
        `Agendar a troca para o ${PLAN_NAMES[plan]} (${plan === 'profissional' ? 'R$ 19,90' : 'R$ 29,90'}/mês)?\n\n` +
          `Você continua com o ${PLAN_NAMES[status.plan]} até ${dateOrHonest(status.currentPeriodEnd)} (fim do período já pago) e depois passa para o ${PLAN_NAMES[plan]}, sem reembolso automático da diferença e sem nova cobrança agora.`
      )) return;
      setBusy(true);
      setError('');
      setMessage('');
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

    const guard = checkoutGuard(state, plan, {
      // O cache não guarda o id da assinatura; quem confere o vínculo
      // de verdade é o servidor (409 needs-reconciliation).
      linkedSubscriptionId: status.planStatus === 'ativo' ? 'cache-ativo' : null,
    });
    if (!guard.allowed) {
      setError(guard.message);
      return;
    }
    const price = plan === 'profissional' ? 'R$ 19,90' : 'R$ 29,90';
    if (paymentMethod === 'pix') {
      if (payerName.trim().length < 3) {
        setError('Informe o nome completo do pagador para assinar por Pix.');
        return;
      }
      if (!isValidCpfCnpj(payerDocument)) {
        setError('CPF/CNPJ inválido. Confira os números e tente de novo.');
        return;
      }
      if (!window.confirm(
        `Você vai assinar o plano ${PLAN_NAMES[plan]} — ${price}/mês por Pix.\n\n` +
          'Todo mês a Asaas gera uma nova cobrança e você paga o QR Code de novo — não é débito automático. Se atrasar, você tem 7 dias de carência.\n\n' +
          'Seu nome e CPF/CNPJ vão para a Asaas gerar a cobrança e não ficam guardados no NEXORA. O plano só é liberado quando o Pix for recebido.\n\n' +
          'Deseja continuar para a fatura Pix?'
      )) return;
      setBusy(true);
      setError('');
      setMessage('');
      const pixResult = await createPixSubscription(plan, payerName.trim(), payerDocument);
      setBusy(false);
      if (!pixResult.ok) {
        setError(pixResult.error);
        return;
      }
      window.open(pixResult.data.checkoutUrl, '_blank', 'noopener,noreferrer');
      setMessage(
        pixResult.data.note ||
          'Fatura Pix aberta na página da Asaas. Pague o QR Code por lá; o plano é liberado quando o Pix for recebido. Use "Atualizar status" para conferir.'
      );
      return;
    }
    const confirmText = isUpgrade
      ? `Upgrade para o ${PLAN_NAMES[plan]} — ${price}/mês.\n\n` +
        `O valor cheio do novo plano (${price}) é cobrado agora, a sua assinatura anterior é cancelada após a confirmação do pagamento e NÃO há desconto proporcional (pró-rata) do período já pago do plano atual.\n\n` +
        'O pagamento é feito na página segura da Asaas (só cartão de crédito). O NEXORA não vê nem guarda o seu cartão. O plano só muda depois que o pagamento for confirmado.\n\n' +
        'Deseja continuar para o pagamento?'
      : `Você vai assinar o plano ${PLAN_NAMES[plan]} — ${price}/mês, com renovação mensal automática enquanto a assinatura estiver ativa.\n\n` +
        'O pagamento é feito na página segura da Asaas (só cartão de crédito). O NEXORA não vê nem guarda o seu cartão, nem CPF/CNPJ.\n\n' +
        'O plano só é liberado depois que o pagamento for confirmado. Você pode cancelar quando quiser e continua com o plano pago até o fim do período já pago.\n\n' +
        'Deseja continuar para o pagamento?';
    if (!window.confirm(confirmText)) return;
    setBusy(true);
    setError('');
    setMessage('');
    const result = await createCheckout(plan);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    window.open(result.data.checkoutUrl, '_blank', 'noopener,noreferrer');
    setMessage(
      result.data.note ||
        'Checkout aberto na página da Asaas. Conclua o pagamento por lá. O plano é liberado automaticamente quando o pagamento for confirmado — pode levar alguns minutos. Use "Atualizar status" abaixo para conferir.'
    );
  }

  async function handlePayOverdue() {
    setBusy(true);
    setError('');
    setMessage('');
    const result = await payOverdue();
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    window.open(result.data.invoiceUrl, '_blank', 'noopener,noreferrer');
    setMessage(
      'Cobrança aberta na página da Asaas. Depois de pagar, o plano é reativado quando o pagamento for confirmado — use "Atualizar status" para conferir.'
    );
  }

  async function handleCancel() {
    if (!status) return;
    if (!window.confirm(
      'Cancelar a assinatura?\n\n' +
        `Você continua com o plano pago até ${dateOrHonest(status.currentPeriodEnd)} (fim do período já pago). Depois disso, volta para o Gratuito, sem perder seus dados.\n\n` +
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
    if (result.data.reconciled && result.data.found) {
      setMessage(`Status conferido na Asaas: ${result.data.reason}`);
    } else if (!result.data.found) {
      setMessage(
        'Conferi na Asaas e não encontrei assinatura para esta conta. Se você acabou de pagar, aguarde alguns minutos e atualize de novo.'
      );
    } else {
      setMessage(`Não consegui confirmar tudo agora: ${result.data.reason}`);
    }
  }

  if (loading || !status) {
    return (
      <div className="nx-page">
        <h2 className="nx-page-title">Planos e assinatura</h2>
        <p className="nx-page-sub">Carregando seu plano...</p>
      </div>
    );
  }

  const currentPlan = status.effectivePlan;
  const state = stateFromStatus(status);
  const canTrial =
    canStartTrial(state) &&
    (status.planStatus === 'gratuito' ||
      status.planStatus === 'inadimplente' ||
      status.planStatus === 'cancelado');
  const hasActiveSubscription =
    status.planStatus === 'ativo' || status.planStatus === 'em_carencia';
  const cancelScheduled =
    status.planStatus === 'cancelado_programado' || status.cancelAtPeriodEnd;
  const pixAwaitingPayment =
    status.billingType === 'PIX' &&
    (status.planStatus === 'gratuito' ||
      status.planStatus === 'trial' ||
      status.planStatus === 'inadimplente');
  const showPayOverdue =
    status.planStatus === 'em_carencia' ||
    status.planStatus === 'inadimplente' ||
    pixAwaitingPayment;

  function planButton(planId: Exclude<PlanId, 'gratuito'>): { label: string; disabled: boolean } {
    if (cancelScheduled) {
      return {
        label: currentPlan === planId ? 'Plano atual (cancelamento programado)' : 'Indisponível: cancelamento programado',
        disabled: true,
      };
    }
    if (status!.planStatus === 'em_carencia') {
      return { label: 'Pague a cobrança aberta para trocar', disabled: true };
    }
    if (status!.planStatus === 'ativo' && status!.plan === planId) {
      return { label: 'Plano atual', disabled: true };
    }
    if (status!.planStatus === 'ativo') {
      const order: PlanId[] = ['gratuito', 'profissional', 'premium'];
      return order.indexOf(planId) > order.indexOf(status!.plan)
        ? { label: `Upgrade para ${PLAN_NAMES[planId]}`, disabled: false }
        : { label: `Agendar downgrade para ${PLAN_NAMES[planId]}`, disabled: false };
    }
    if (status!.planStatus === 'trial' && planId === 'profissional') {
      return { label: 'Assinar Profissional (encerra o teste)', disabled: false };
    }
    return { label: `Assinar ${PLAN_NAMES[planId]}`, disabled: false };
  }

  // Apresentação v8.8.2: mesma informação, sem repetir o mesmo dado
  // três vezes. Card atual em destaque, fatos uma vez só, planos
  // lado a lado em largura contida. Regras/fluxos/textos intactos.
  const statusBadgeTone =
    status.planStatus === 'ativo'
      ? 'nx-badge--success'
      : status.planStatus === 'trial'
        ? 'nx-badge--info'
        : status.planStatus === 'em_carencia' ||
            status.planStatus === 'cancelado_programado'
          ? 'nx-badge--warning'
          : status.planStatus === 'inadimplente'
            ? 'nx-badge--danger'
            : 'nx-badge--neutral';

  return (
    <div className="nx-page nx-plans">
      <header className="nx-plans-head">
        <div>
          <h2 className="nx-page-title">Planos e assinatura</h2>
          <p className="nx-page-sub">
            As funções essenciais — vender, receber e cobrar — nunca ficam
            bloqueadas por crédito de IA, e a sincronização na nuvem funciona
            em todos os planos.
          </p>
        </div>
        <div className="nx-actions">
          {showPayOverdue && (
            <button
              className="nx-btn nx-btn-primary nx-btn-sm"
              onClick={handlePayOverdue}
              disabled={busy}
            >
              Pagar agora
            </button>
          )}
          <button
            className="nx-btn nx-btn-ghost nx-btn-sm"
            onClick={handleRefresh}
            disabled={busy}
          >
            Atualizar status
          </button>
        </div>
      </header>
      {error && <p className="nx-alert-box nx-alert-box--danger">{error}</p>}
      {message && <p className="nx-alert-box nx-alert-box--success">{message}</p>}

      <section className="nx-current-plan" aria-label="Sua assinatura atual">
        <div className="nx-current-plan-top">
          <div>
            <span className="nx-current-plan-label">Seu plano atual</span>
            <strong className="nx-current-plan-name">{PLAN_NAMES[currentPlan]}</strong>
          </div>
          <span className={'nx-badge ' + statusBadgeTone}>
            {PLAN_STATUS_LABELS[status.planStatus]}
          </span>
        </div>
        <p className="nx-current-plan-status">{statusText(status)}</p>

        {(hasActiveSubscription || cancelScheduled) && (
          <dl className="nx-plan-facts">
            <div>
              <dt>Próxima cobrança</dt>
              <dd>{dateOrHonest(status.nextDueDate)}</dd>
            </div>
            <div>
              <dt>Período pago atual</dt>
              <dd>
                {dateOrHonest(status.currentPeriodStart)} a{' '}
                {dateOrHonest(status.currentPeriodEnd)}
              </dd>
            </div>
            <div>
              <dt>Último pagamento confirmado</dt>
              <dd>{dateOrHonest(status.lastPaymentAt)}</dd>
            </div>
          </dl>
        )}
        {status.planStatus === 'trial' && (
          <dl className="nx-plan-facts">
            <div>
              <dt>Teste grátis termina em</dt>
              <dd>{dateOrHonest(status.trialEndsAt)}</dd>
            </div>
            <div>
              <dt>Tempo restante</dt>
              <dd>{status.trialDaysLeft} dia(s)</dd>
            </div>
            <div>
              <dt>Cobrança automática</dt>
              <dd>Nenhuma</dd>
            </div>
          </dl>
        )}
        {!hasActiveSubscription && !cancelScheduled && status.planStatus !== 'trial' && (
          <p className="nx-current-plan-note">
            Sem assinatura paga ativa. Todos os recursos continuam disponíveis no Gratuito; assine abaixo se quiser apoiar o NEXORA VENDAS.
          </p>
        )}

        {pixAwaitingPayment && (
          <p className="nx-plan-notice nx-plan-notice--warning">
            Aguardando pagamento Pix: pague o QR Code da fatura para liberar o
            plano. Use o botão "Pagar agora" acima para abrir a fatura.
          </p>
        )}
        {status.planStatus === 'em_carencia' && (
          <p className="nx-plan-notice nx-plan-notice--warning">
            Carência: pague até {dateOrHonest(status.graceEndsAt)} para manter o plano.
          </p>
        )}
        {cancelScheduled && (
          <div className="nx-plan-notice nx-plan-notice--warning">
            <p>
              Cancelamento programado: acesso pago até {dateOrHonest(status.currentPeriodEnd)};
              depois volta para o Gratuito, sem perder seus dados.
            </p>
            <button
              className="nx-btn nx-btn-primary"
              onClick={handleUncancel}
              disabled={busy}
            >
              Manter minha assinatura
            </button>
          </div>
        )}
        {status.pendingPlan && (
          <p className="nx-plan-notice">
            Troca agendada: você passa para o {PLAN_NAMES[status.pendingPlan]} a partir de{' '}
            {dateOrHonest(status.currentPeriodEnd)} (próximo ciclo), sem reembolso
            automático da diferença.
          </p>
        )}
      </section>

      {canTrial && (
        <section className="nx-trial-offer">
          <div>
            <strong className="nx-strong">Teste de 30 dias do Profissional</strong>
            <p className="nx-muted">
              Use o Profissional completo por 30 dias, sem pagar e sem cadastrar
              cartão. Ao final, você escolhe um plano — sem cobrança automática
              sem a sua permissão.
            </p>
          </div>
          <button
            className="nx-btn nx-btn-primary"
            onClick={handleTrial}
            disabled={busy}
          >
            Começar teste de 30 dias
          </button>
        </section>
      )}

      {status.trialUsed && status.planStatus !== 'trial' && (
        <p className="nx-muted nx-plans-note">
          Você já usou seu teste grátis de 30 dias. Para usar o Profissional
          ou o Premium, assine um plano abaixo.
        </p>
      )}

      <section className="nx-section" aria-label="Forma de pagamento">
        <h3 className="nx-section-title">Forma de pagamento</h3>
        <div className="nx-actions" role="radiogroup" aria-label="Cartão ou Pix">
          <button
            type="button"
            role="radio"
            aria-checked={paymentMethod === 'card'}
            className={'nx-btn ' + (paymentMethod === 'card' ? 'nx-btn-primary' : 'nx-btn-ghost')}
            onClick={() => setPaymentMethod('card')}
            disabled={busy}
          >
            Cartão de crédito
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={paymentMethod === 'pix'}
            className={'nx-btn ' + (paymentMethod === 'pix' ? 'nx-btn-primary' : 'nx-btn-ghost')}
            onClick={() => setPaymentMethod('pix')}
            disabled={busy}
          >
            Pix
          </button>
        </div>
        {paymentMethod === 'card' ? (
          <p className="nx-muted">
            Cartão: renovação mensal automática na página segura da Asaas. O
            NEXORA não vê nem guarda o seu cartão.
          </p>
        ) : (
          <div>
            <p className="nx-muted">
              Pix: todo mês uma nova cobrança é gerada e você paga o QR Code
              de novo — não é débito automático. Atrasou, tem 7 dias de
              carência. Nome e CPF/CNPJ vão para a Asaas gerar a cobrança e
              não ficam guardados no NEXORA.
            </p>
            <div className="nx-field">
              <label>Nome completo do pagador</label>
              <input
                value={payerName}
                onChange={(e) => setPayerName(e.target.value)}
                autoComplete="name"
                placeholder="Seu nome completo"
              />
            </div>
            <div className="nx-field">
              <label>CPF ou CNPJ do pagador</label>
              <input
                value={payerDocument}
                onChange={(e) => setPayerDocument(e.target.value)}
                inputMode="numeric"
                autoComplete="off"
                placeholder="Somente números"
              />
            </div>
          </div>
        )}
      </section>

      <section className="nx-plans-grid" aria-label="Planos disponíveis">
        {PLANS.map((plan) => {
          const button = plan.id !== 'gratuito' ? planButton(plan.id) : null;
          const isCurrent = currentPlan === plan.id;
          return (
            <div
              key={plan.id}
              className={
                'nx-plan-card' +
                (plan.highlight ? ' nx-plan-card--featured' : '') +
                (isCurrent ? ' nx-plan-card--current' : '')
              }
            >
              <div className="nx-plan-card-badges">
                {plan.highlight && (
                  <span className="nx-badge nx-badge--info">MAIS ESCOLHIDO</span>
                )}
                {isCurrent && (
                  <span className="nx-badge nx-badge--success">✓ Seu plano atual</span>
                )}
              </div>
              <h3 className="nx-plan-card-name">{plan.name}</h3>
              <p className="nx-plan-card-price">
                <strong className="nx-price">{plan.price}</strong>{' '}
                <small className="nx-muted">{plan.priceNote}</small>
              </p>
              <ul className="nx-plan-features">
                {plan.features.map((feature) => (
                  <li key={feature}>{feature}</li>
                ))}
              </ul>
              {plan.id !== 'gratuito' && button && (
                <button
                  className="nx-btn nx-btn-primary nx-plan-card-action"
                  onClick={() => {
                    if (plan.id !== 'gratuito') handleSubscribe(plan.id);
                  }}
                  disabled={busy || button.disabled}
                >
                  {button.label}
                </button>
              )}
            </div>
          );
        })}
      </section>

      <p className="nx-muted nx-plans-note">{PLAN_HONESTY_NOTE}</p>

      {hasActiveSubscription && !cancelScheduled && (
        <section className="nx-cancel-plan">
          <div>
            <h3 className="nx-section-title">Cancelar assinatura</h3>
            <p className="nx-muted">
              Se cancelar, você continua com o plano pago até{' '}
              {dateOrHonest(status.currentPeriodEnd)}.
              Depois disso, volta para o Gratuito, sem perder seus dados.
              Nenhuma nova cobrança será feita.
            </p>
          </div>
          <button
            className="nx-btn nx-btn-danger"
            onClick={handleCancel}
            disabled={busy}
          >
            Cancelar assinatura
          </button>
        </section>
      )}

      <section className="nx-section nx-how-it-works">
        <h3 className="nx-section-title">Como funciona a assinatura</h3>
        <ol className="nx-how-list">
          <li>
            Você escolhe o plano e a forma de pagamento: cartão, na página
            segura da Asaas (o NEXORA não vê nem guarda o seu cartão), ou
            Pix, pagando o QR Code da fatura. No Pix, nome e CPF/CNPJ vão
            para a Asaas gerar a cobrança e não ficam guardados no NEXORA.
          </li>
          <li>
            O plano é liberado quando o pagamento for confirmado — voltar da
            página da Asaas não é confirmação.
          </li>
          <li>
            No cartão, a renovação é mensal e automática. No Pix, uma nova
            cobrança é gerada todo mês e você paga o QR Code de novo — não é
            débito automático. Se o pagamento atrasar, você tem 7 dias de
            carência a partir do vencimento e pode pagar a cobrança aberta em
            "Pagar agora".
          </li>
          <li>
            Upgrade cobra o valor cheio do novo plano na hora e cancela a
            assinatura anterior após a confirmação, sem desconto proporcional.
            Downgrade vale a partir do próximo ciclo.
          </li>
          <li>
            Se cancelar, continua com o plano pago até o fim do período já
            pago e depois volta para o Gratuito, com todos os seus dados.
          </li>
        </ol>
      </section>

      <LegalLinks />
    </div>
  );
}

export default Plans;
