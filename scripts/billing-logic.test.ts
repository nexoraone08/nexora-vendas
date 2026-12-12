// Testes locais da cobrança Asaas (v7.1) — sem Asaas real, sem rede.
// Roda com: node scripts/run-local-tests.mjs
// O que é testado: máquina de estados do plano, trial, carência,
// cancelamento programado, idempotência e eventos fora de ordem.
// O que NÃO é testado aqui (precisa de sandbox Asaas + Supabase de dev):
// Checkout real, webhook real, worker real, rotina agendada real.

import {
  emptyBillingState,
  canStartTrial,
  startTrialState,
  effectivePlanId,
  shouldApplyEvent,
  applyBillingEvent,
  schedulerTransitions,
  backoffMs,
  TRIAL_DAYS,
  GRACE_DAYS,
  type BillingState,
} from '../src/billingLogic';

let passed = 0;
let failed = 0;

function check(name: string, condition: boolean, detail = '') {
  if (condition) {
    passed += 1;
    console.log('  ok - ' + name);
  } else {
    failed += 1;
    console.log('  FALHOU - ' + name + (detail ? ' (' + detail + ')' : ''));
  }
}

const DAY = 24 * 60 * 60 * 1000;
const t0 = new Date('2026-12-11T10:00:00.000Z');

function activeState(): BillingState {
  return {
    ...emptyBillingState(),
    plan: 'profissional',
    planStatus: 'ativo',
    currentPeriodEnd: new Date(t0.getTime() + 30 * DAY).toISOString(),
    nextDueDate: '2027-01-10',
    lastTransitionAt: t0.toISOString(),
  };
}

console.log('1) Trial: 30 dias, uma única vez, sem cobrança');
let s = emptyBillingState();
check('conta nova pode iniciar o trial', canStartTrial(s));
s = startTrialState(s, t0);
check('trial é Profissional com status trial', s.plan === 'profissional' && s.planStatus === 'trial');
check('trial termina em +30 dias', s.trialEndsAt === new Date(t0.getTime() + TRIAL_DAYS * DAY).toISOString());
check('depois de iniciar, não pode iniciar de novo', !canStartTrial(s));
check('plano efetivo durante o trial é Profissional', effectivePlanId(s, new Date(t0.getTime() + 10 * DAY)) === 'profissional');
check('plano efetivo depois do fim do trial é Gratuito', effectivePlanId(s, new Date(t0.getTime() + 31 * DAY)) === 'gratuito');

console.log('2) Trial expira pela rotina agendada (sem cobrança)');
{
  const expired = startTrialState(emptyBillingState(), t0);
  const { next, applied } = schedulerTransitions(expired, new Date(t0.getTime() + 31 * DAY));
  check('rotina aplica SCHEDULER_TRIAL_EXPIRED', applied.includes('SCHEDULER_TRIAL_EXPIRED'));
  check('depois da rotina, plano é Gratuito', next.plan === 'gratuito' && next.planStatus === 'gratuito');
  const again = schedulerTransitions(next, new Date(t0.getTime() + 32 * DAY));
  check('rodar a rotina de novo não muda nada (idempotente)', again.applied.length === 0);
}

console.log('3) Primeira contratação: CHECKOUT_PAID e SUBSCRIPTION_CREATED não sobem o plano');
{
  const base = emptyBillingState();
  check('CHECKOUT_PAID sozinho não muda o plano', !shouldApplyEvent(base, { event: 'CHECKOUT_PAID' }).apply);
  check('SUBSCRIPTION_CREATED sozinho não muda o plano', !shouldApplyEvent(base, { event: 'SUBSCRIPTION_CREATED' }).apply);
  check('PAYMENT_CREATED sozinho não muda o plano', !shouldApplyEvent(base, { event: 'PAYMENT_CREATED' }).apply);
  const after = applyBillingEvent(base, {
    event: 'PAYMENT_CONFIRMED',
    plan: 'profissional',
    currentPeriodEnd: new Date(t0.getTime() + 30 * DAY).toISOString(),
    nextDueDate: '2027-01-10',
  }, t0);
  check('PAYMENT_CONFIRMED sobe para Profissional ativo', after.plan === 'profissional' && after.planStatus === 'ativo');
  check('datas vindas da Asaas são guardadas', after.nextDueDate === '2027-01-10');
}

console.log('4) Renovação: PAYMENT_CONFIRMED no mesmo plano renova as datas');
{
  const active = activeState();
  const renewed = applyBillingEvent(active, {
    event: 'PAYMENT_CONFIRMED',
    plan: 'profissional',
    currentPeriodEnd: new Date(t0.getTime() + 60 * DAY).toISOString(),
    nextDueDate: '2027-02-09',
  }, new Date(t0.getTime() + 30 * DAY));
  check('continua Profissional ativo', renewed.plan === 'profissional' && renewed.planStatus === 'ativo');
  check('próximo vencimento renovado', renewed.nextDueDate === '2027-02-09');
}

console.log('5) Inadimplência: carência de 7 dias, depois Gratuito');
{
  const active = activeState();
  const overdue = applyBillingEvent(active, { event: 'PAYMENT_OVERDUE' }, t0);
  check('PAYMENT_OVERDUE entra em carência', overdue.planStatus === 'em_carencia');
  check('carência dura 7 dias', overdue.graceEndsAt === new Date(t0.getTime() + GRACE_DAYS * DAY).toISOString());
  check('plano efetivo continua Profissional na carência', effectivePlanId(overdue, new Date(t0.getTime() + 3 * DAY)) === 'profissional');
  const secondOverdue = shouldApplyEvent(overdue, { event: 'PAYMENT_OVERDUE' });
  check('PAYMENT_OVERDUE repetido não reinicia a carência', !secondOverdue.apply);
  const paid = applyBillingEvent(overdue, {
    event: 'PAYMENT_CONFIRMED',
    plan: 'profissional',
    currentPeriodEnd: new Date(t0.getTime() + 30 * DAY).toISOString(),
    nextDueDate: '2027-01-10',
  }, new Date(t0.getTime() + 3 * DAY));
  check('pagamento dentro da carência reativa', paid.planStatus === 'ativo' && paid.graceEndsAt === null);
  const expired = applyBillingEvent(active, { event: 'PAYMENT_OVERDUE' }, t0);
  const { next, applied } = schedulerTransitions(expired, new Date(t0.getTime() + 8 * DAY));
  check('rotina aplica SCHEDULER_GRACE_EXPIRED após 7 dias', applied.includes('SCHEDULER_GRACE_EXPIRED'));
  check('depois da carência, plano é Gratuito', next.plan === 'gratuito' && next.planStatus === 'inadimplente');
}

console.log('6) Cancelamento programado: sem DELETE imediato, acesso até o fim do ciclo');
{
  const active = activeState();
  // O cancelamento é uma marcação no banco (asaas-billing), não um evento:
  // simula o estado cancelado_programado e a rotina no fim do ciclo.
  const scheduled: BillingState = {
    ...active,
    planStatus: 'cancelado_programado',
    cancelAtPeriodEnd: true,
    cancelScheduledAt: t0.toISOString(),
  };
  check('plano efetivo continua Profissional até o fim do ciclo', effectivePlanId(scheduled, new Date(t0.getTime() + 10 * DAY)) === 'profissional');
  const { next, applied } = schedulerTransitions(scheduled, new Date(t0.getTime() + 31 * DAY));
  check('rotina aplica SCHEDULER_CANCELLATION_APPLIED no fim do ciclo', applied.includes('SCHEDULER_CANCELLATION_APPLIED'));
  check('depois do fim do ciclo, plano é Gratuito', next.plan === 'gratuito' && next.planStatus === 'cancelado');
  // SUBSCRIPTION_DELETED com ciclo vigente mantém o acesso até o fim do ciclo.
  const deleted = applyBillingEvent(active, { event: 'SUBSCRIPTION_DELETED' }, t0);
  check('SUBSCRIPTION_DELETED com ciclo vigente vira cancelado_programado', deleted.planStatus === 'cancelado_programado' && deleted.plan === 'profissional');
}

console.log('7) Eventos fora de ordem e estorno');
{
  const active = activeState();
  const stale = shouldApplyEvent(active, {
    event: 'PAYMENT_OVERDUE',
    eventDate: new Date(t0.getTime() - 5 * DAY).toISOString(),
  });
  check('evento mais antigo que o estado atual é ignorado', !stale.apply);
  const refunded = applyBillingEvent(active, { event: 'PAYMENT_REFUNDED' }, t0);
  check('estorno corta o acesso pago', refunded.plan === 'gratuito' && refunded.planStatus === 'inadimplente');
  const refundedAgain = shouldApplyEvent(refunded, { event: 'PAYMENT_REFUNDED' });
  check('estorno repetido sem acesso pago é ignorado', !refundedAgain.apply);
}

console.log('8) Backoff de reprocessamento do worker');
check('1ª tentativa: 1 minuto', backoffMs(1) === 60_000);
check('2ª tentativa: 5 minutos', backoffMs(2) === 5 * 60_000);
check('3ª tentativa: 15 minutos', backoffMs(3) === 15 * 60_000);
check('4ª tentativa: 1 hora', backoffMs(4) === 60 * 60_000);
check('5ª tentativa em diante: 6 horas', backoffMs(5) === 6 * 60 * 60_000 && backoffMs(20) === 6 * 60 * 60_000);

console.log('9) Downgrade agendado para o próximo ciclo');
{
  const premium: BillingState = {
    ...activeState(),
    plan: 'premium',
    pendingPlan: 'profissional',
  };
  const { next, applied } = schedulerTransitions(premium, new Date(t0.getTime() + 31 * DAY));
  check('rotina aplica SCHEDULER_DOWNGRADE_APPLIED no fim do ciclo', applied.includes('SCHEDULER_DOWNGRADE_APPLIED'));
  check('depois do ciclo, plano é Profissional', next.plan === 'profissional' && next.pendingPlan === null);
  const before = schedulerTransitions(premium, new Date(t0.getTime() + 10 * DAY));
  check('antes do fim do ciclo, downgrade não aplica', before.applied.length === 0 && before.next.plan === 'premium');
}

console.log(`\nCobrança: ${passed} passaram, ${failed} falharam.`);
if (failed > 0) process.exit(1);
