// Testes locais da cobrança Asaas (v7.1 + v8.7 Etapa 4) — sem rede.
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
  checkoutGuard,
  downgradeGuard,
  trialRefusalCode,
  endOfDayBrt,
  graceEndsAtForDueDate,
  cancelFinalizationDecision,
  workerClaimDecision,
  workerFailureOutcome,
  isLeaseExpired,
  reconcileDecision,
  isAsaasInvoiceUrl,
  planFromValueCents,
  formatBillingDate,
  TRIAL_DAYS,
  GRACE_DAYS,
  WORKER_MAX_ATTEMPTS,
  type BillingState,
  type ReconcileSubscriptionInfo,
} from '../src/billingLogic';
import {
  checkoutGuard as checkoutGuardMirror,
  applyBillingEvent as applyBillingEventMirror,
  graceEndsAtForDueDate as graceMirror,
} from '../supabase/functions/_shared/planLogic';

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
    // v8.7: a guarda fora-de-ordem é o maior event_date aplicado.
    lastEventAt: t0.toISOString(),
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


console.log('10) checkoutGuard: matriz anti-dupla-assinatura (v8.7)');
{
  const ativo = activeState();
  const premiumAtivo: BillingState = { ...activeState(), plan: 'premium' };
  const carencia: BillingState = { ...activeState(), planStatus: 'em_carencia', graceEndsAt: new Date(t0.getTime() + 7 * DAY).toISOString() };
  const canceladoProg: BillingState = { ...activeState(), planStatus: 'cancelado_programado', cancelAtPeriodEnd: true, cancelScheduledAt: t0.toISOString() };
  const trial = startTrialState(emptyBillingState(), t0);
  const code = (r: ReturnType<typeof checkoutGuard>) => (r.allowed ? r.purpose : r.code);

  check('ativo mesmo plano -> already-active', code(checkoutGuard(ativo, 'profissional', { linkedSubscriptionId: 'sub_1' })) === 'already-active');
  check('carência mesmo plano -> already-active', code(checkoutGuard(carencia, 'profissional', { linkedSubscriptionId: 'sub_1' })) === 'already-active');
  check('cancelado_programado mesmo plano -> already-active', code(checkoutGuard(canceladoProg, 'profissional', { linkedSubscriptionId: 'sub_1' })) === 'already-active');
  check('cancelado_programado outro plano -> cancel-scheduled', code(checkoutGuard(canceladoProg, 'premium', { linkedSubscriptionId: 'sub_1' })) === 'cancel-scheduled');
  check('carência outro plano -> overdue (pagar)', code(checkoutGuard(carencia, 'premium', { linkedSubscriptionId: 'sub_1' })) === 'overdue');
  check('downgrade via checkout -> use-change-plan', code(checkoutGuard(premiumAtivo, 'profissional', { linkedSubscriptionId: 'sub_1' })) === 'use-change-plan');
  check('upgrade com vínculo -> permitido purpose=upgrade', code(checkoutGuard(ativo, 'premium', { linkedSubscriptionId: 'sub_1' })) === 'upgrade');
  check('upgrade sem vínculo -> needs-reconciliation', code(checkoutGuard(ativo, 'premium', {})) === 'needs-reconciliation');
  check('trial pode assinar (purpose=new)', code(checkoutGuard(trial, 'profissional')) === 'new');
  check('gratuito pode assinar', code(checkoutGuard(emptyBillingState(), 'premium')) === 'new');
  check('inadimplente pode assinar (após reconciliação na função)', code(checkoutGuard({ ...emptyBillingState(), planStatus: 'inadimplente' }, 'profissional')) === 'new');
  check('cancelado pode assinar', code(checkoutGuard({ ...emptyBillingState(), planStatus: 'cancelado' }, 'profissional')) === 'new');
  check('espelho planLogic decide igual (upgrade)', checkoutGuardMirror(ativo, 'premium', { linkedSubscriptionId: 'sub_1' }).allowed === true);
  check('espelho planLogic decide igual (cancel-scheduled)', (() => { const r = checkoutGuardMirror(canceladoProg, 'premium', { linkedSubscriptionId: 'sub_1' }); return !r.allowed && r.code === 'cancel-scheduled'; })());
}

console.log('11) Trial guardado (v8.7)');
{
  const ativoSemTrial = activeState();
  check('ativo sem trial anterior NÃO ganha trial', !canStartTrial(ativoSemTrial) && trialRefusalCode(ativoSemTrial) === 'trial-not-available');
  const carencia: BillingState = { ...activeState(), planStatus: 'em_carencia' };
  check('em carência não ganha trial', !canStartTrial(carencia));
  const canceladoProg: BillingState = { ...activeState(), planStatus: 'cancelado_programado', cancelAtPeriodEnd: true };
  check('cancelado_programado não ganha trial', !canStartTrial(canceladoProg) && trialRefusalCode(canceladoProg) === 'trial-not-available');
  const jaUsou: BillingState = { ...emptyBillingState(), trialStartedAt: t0.toISOString() };
  check('já usou -> trial-already-used', trialRefusalCode(jaUsou) === 'trial-already-used');
  check('gratuito sem trial pode', canStartTrial(emptyBillingState()) && trialRefusalCode(emptyBillingState()) === null);
  const started = startTrialState(emptyBillingState(), t0);
  check('start-trial grava lastTransitionAt', started.lastTransitionAt === t0.toISOString());
}

console.log('12) Datas BRT e carência do vencimento (v8.7)');
{
  check('fim do dia BRT 2027-01-10 = 2027-01-11T02:59:59.999Z', endOfDayBrt('2027-01-10') === '2027-01-11T02:59:59.999Z');
  check('data inválida -> null', endOfDayBrt('10/01/2027') === null && endOfDayBrt(null) === null);
  check('carência: dueDate 2027-01-10 + 7d fim do dia BRT', graceEndsAtForDueDate('2027-01-10') === '2027-01-18T02:59:59.999Z');
  check('espelho de carência igual', graceMirror('2027-01-10') === graceEndsAtForDueDate('2027-01-10'));
  const ativo = activeState();
  const overdue = applyBillingEvent(ativo, { event: 'PAYMENT_OVERDUE', dueDate: '2027-01-10', currentPeriodEnd: '2099-01-01T00:00:00.000Z', nextDueDate: '2099-01-01' }, t0);
  check('OVERDUE usa dueDate+7 BRT', overdue.graceEndsAt === '2027-01-18T02:59:59.999Z');
  check('OVERDUE não sobrescreve currentPeriodEnd/nextDueDate', overdue.currentPeriodEnd === ativo.currentPeriodEnd && overdue.nextDueDate === ativo.nextDueDate);
  check('plano efetivo na carência mesmo com período vencido', effectivePlanId({ ...overdue, currentPeriodEnd: new Date(t0.getTime() - DAY).toISOString() }, new Date('2027-01-15T12:00:00.000Z')) === 'profissional');
  check('plano efetivo cai depois da carência', effectivePlanId(overdue, new Date('2027-01-19T12:00:00.000Z')) === 'gratuito');
  const pagoNaGraca = applyBillingEvent(overdue, { event: 'PAYMENT_CONFIRMED', plan: 'profissional', currentPeriodEnd: endOfDayBrt('2027-02-09'), nextDueDate: '2027-02-09' }, new Date('2027-01-15T12:00:00.000Z'));
  check('pagamento na graça reativa e limpa carência', pagoNaGraca.planStatus === 'ativo' && pagoNaGraca.graceEndsAt === null);
  check('formatBillingDate de data só-dia não muda o dia', formatBillingDate('2027-01-10') === '10/01/2027');
}

console.log('13) Fora de ordem, não-descancela e assinatura não vinculada (v8.7)');
{
  const ativo = activeState();
  const confirmado = applyBillingEvent(ativo, {
    event: 'PAYMENT_CONFIRMED', plan: 'profissional',
    currentPeriodEnd: endOfDayBrt('2027-02-09'), nextDueDate: '2027-02-09',
    eventDate: new Date(t0.getTime() + 30 * DAY).toISOString(),
  }, new Date(t0.getTime() + 30 * DAY));
  check('lastEventAt guarda o maior event_date aplicado', confirmado.lastEventAt === new Date(t0.getTime() + 30 * DAY).toISOString());
  const atrasado = shouldApplyEvent(confirmado, { event: 'PAYMENT_OVERDUE', eventDate: new Date(t0.getTime() + 10 * DAY).toISOString() });
  check('evento anterior ao lastEventAt é ignorado', !atrasado.apply);
  const schedulerNaoToca = schedulerTransitions(
    { ...startTrialState(emptyBillingState(), t0), lastEventAt: t0.toISOString() },
    new Date(t0.getTime() + 31 * DAY)
  );
  check('scheduler não toca lastEventAt', schedulerNaoToca.next.lastEventAt === t0.toISOString());

  const canceladoProg: BillingState = { ...activeState(), planStatus: 'cancelado_programado', cancelAtPeriodEnd: true, cancelScheduledAt: t0.toISOString() };
  const renovado = applyBillingEvent(canceladoProg, {
    event: 'PAYMENT_CONFIRMED', plan: 'profissional',
    currentPeriodStart: '2027-01-10T03:00:00.000Z',
    currentPeriodEnd: endOfDayBrt('2027-02-09'), nextDueDate: '2027-02-09',
    lastPaymentAt: '2027-01-10T15:00:00.000Z',
    subscriptionLinked: true,
  }, new Date(t0.getTime() + 30 * DAY));
  check('CONFIRMED não descancela', renovado.planStatus === 'cancelado_programado' && renovado.cancelAtPeriodEnd === true);
  check('CONFIRMED atualiza período cobrado e último pagamento', renovado.nextDueDate === '2027-02-09' && renovado.lastPaymentAt === '2027-01-10T15:00:00.000Z' && renovado.currentPeriodStart === '2027-01-10T03:00:00.000Z');

  const naoVinculada = shouldApplyEvent(ativo, { event: 'PAYMENT_CONFIRMED', plan: 'premium', subscriptionLinked: false });
  check('CONFIRMED de assinatura não vinculada não aplica', !naoVinculada.apply);
  const semTocar = applyBillingEvent(ativo, { event: 'PAYMENT_CONFIRMED', plan: 'premium', subscriptionLinked: false }, t0);
  check('não vinculada não toca o profile', semTocar.plan === 'profissional' && semTocar.planStatus === 'ativo');
  const adocao = shouldApplyEvent(emptyBillingState(), { event: 'PAYMENT_CONFIRMED', plan: 'premium', subscriptionLinked: false, isLegitAdoptionOrUpgrade: true });
  check('adoção legítima aplica', adocao.apply);
  const upgrade = applyBillingEventMirror(ativo, { event: 'PAYMENT_CONFIRMED', plan: 'premium', subscriptionLinked: false, isLegitAdoptionOrUpgrade: true }, t0);
  check('espelho: upgrade legítimo sobe para Premium', upgrade.plan === 'premium' && upgrade.planStatus === 'ativo');

  const parcial = shouldApplyEvent(ativo, { event: 'PAYMENT_REFUNDED', refundScope: 'partial-or-old' });
  check('estorno parcial/antigo só registro', !parcial.apply);
  const total = applyBillingEvent(ativo, { event: 'PAYMENT_REFUNDED', refundScope: 'full-current' }, t0);
  check('estorno total vigente corta', total.plan === 'gratuito' && total.planStatus === 'inadimplente');
  check('valor fora da tabela não vira plano', planFromValueCents(1500) === null && planFromValueCents(1990) === 'profissional' && planFromValueCents(2990) === 'premium');
}

console.log('14) Scheduler v8.7: período nulo, carência+cancelamento, downgrade por valor');
{
  const canceladoProg: BillingState = { ...activeState(), planStatus: 'cancelado_programado', cancelAtPeriodEnd: true, cancelScheduledAt: t0.toISOString() };
  check('período futuro: espera', cancelFinalizationDecision(canceladoProg, new Date(t0.getTime() + 10 * DAY)).action === 'wait');
  check('período vencido: delete-and-finalize', cancelFinalizationDecision(canceladoProg, new Date(t0.getTime() + 31 * DAY)).action === 'delete-and-finalize');
  const semPeriodo: BillingState = { ...canceladoProg, currentPeriodEnd: null, nextDueDate: null };
  check('período nulo sem reconfirmação: espera', cancelFinalizationDecision(semPeriodo, new Date(t0.getTime() + 10 * DAY), null).action === 'wait');
  const comNextDue = cancelFinalizationDecision(semPeriodo, new Date(t0.getTime() + 10 * DAY), { deleted: false, nextDueDate: '2027-02-09' });
  check('período nulo: nextDueDate vira fim do período', comNextDue.action === 'update-period-end');
  check('período nulo já excluída: finaliza', cancelFinalizationDecision(semPeriodo, new Date(t0.getTime() + 10 * DAY), { deleted: true, nextDueDate: null }).action === 'finalize-already-deleted');
  const semDataVelho = cancelFinalizationDecision(semPeriodo, new Date(t0.getTime() + 31 * DAY), { deleted: false, nextDueDate: null });
  check('sem data e >1 ciclo: DELETE mantendo acesso até pedido+30d', semDataVelho.action === 'delete-and-finalize' && semDataVelho.accessUntil === new Date(t0.getTime() + 30 * DAY).toISOString());
  check('sem data dentro do ciclo: espera', cancelFinalizationDecision(semPeriodo, new Date(t0.getTime() + 10 * DAY), { deleted: false, nextDueDate: null }).action === 'wait');

  const carenciaCancel: BillingState = {
    ...activeState(), planStatus: 'em_carencia', cancelAtPeriodEnd: true,
    cancelScheduledAt: t0.toISOString(), graceEndsAt: new Date(t0.getTime() + 37 * DAY).toISOString(),
  };
  const virada = schedulerTransitions(carenciaCancel, new Date(t0.getTime() + 31 * DAY));
  check('carência+cancelamento finaliza no fim do período (sem graça extra)', virada.applied.includes('SCHEDULER_CANCELLATION_APPLIED') && virada.next.planStatus === 'cancelado');
  const deNovo = schedulerTransitions(virada.next, new Date(t0.getTime() + 32 * DAY));
  check('agendado idempotente: segunda rodada não muda', deNovo.applied.length === 0);

  const premiumPendente: BillingState = { ...activeState(), plan: 'premium', pendingPlan: 'profissional' };
  const valorErrado = schedulerTransitions(premiumPendente, new Date(t0.getTime() + 31 * DAY), { asaasValueCents: 2990 });
  check('downgrade não vira se valor Asaas ainda é o antigo', valorErrado.applied.length === 0 && valorErrado.blocked.includes('SCHEDULER_DOWNGRADE_VALUE_MISMATCH'));
  const valorCerto = schedulerTransitions(premiumPendente, new Date(t0.getTime() + 31 * DAY), { asaasValueCents: 1990 });
  check('downgrade vira com valor Asaas = pendente', valorCerto.applied.includes('SCHEDULER_DOWNGRADE_APPLIED') && valorCerto.next.plan === 'profissional');
  const confirmadoNovoValor = schedulerTransitions(premiumPendente, new Date(t0.getTime() + 31 * DAY), { asaasValueCents: null, downgradeConfirmedByPayment: true });
  check('downgrade vira com CONFIRMED no novo valor', confirmadoNovoValor.applied.includes('SCHEDULER_DOWNGRADE_APPLIED'));

  const guardaDowngrade = downgradeGuard(canceladoProg, 'profissional', { linkedSubscriptionId: 'sub_1' });
  check('downgrade recusado com cancelamento programado', !guardaDowngrade.allowed && guardaDowngrade.code === 'cancel-scheduled');
}

console.log('15) Worker: claim, lease e teto (decisão pura)');
{
  const agora = new Date(t0.getTime() + 60 * 60 * 1000);
  check('recebido é reivindicável', workerClaimDecision({ status: 'recebido', attempts: 0, claimedAt: null, nextRetryAt: null }, agora) === 'claim');
  check('falhou com retry futuro espera', workerClaimDecision({ status: 'falhou', attempts: 1, claimedAt: null, nextRetryAt: new Date(agora.getTime() + DAY).toISOString() }, agora) === 'skip');
  check('falhou com retry vencido reivindica', workerClaimDecision({ status: 'falhou', attempts: 1, claimedAt: null, nextRetryAt: new Date(agora.getTime() - DAY).toISOString() }, agora) === 'claim');
  check('processando com lease vigente espera', workerClaimDecision({ status: 'processando', attempts: 0, claimedAt: new Date(agora.getTime() - 5 * 60 * 1000).toISOString(), nextRetryAt: null }, agora) === 'skip');
  check('processando com lease vencido resgata', workerClaimDecision({ status: 'processando', attempts: 0, claimedAt: new Date(agora.getTime() - 11 * 60 * 1000).toISOString(), nextRetryAt: null }, agora) === 'claim');
  check('lease sem claimed_at é resgatável', isLeaseExpired(null, agora));
  check('teto de tentativas vira morto', workerFailureOutcome(WORKER_MAX_ATTEMPTS) === 'morto' && workerFailureOutcome(WORKER_MAX_ATTEMPTS - 1) === 'falhou');
  check('attempts no teto decide dead', workerClaimDecision({ status: 'falhou', attempts: WORKER_MAX_ATTEMPTS, claimedAt: null, nextRetryAt: null }, agora) === 'dead');
  check('processado/morto não reivindica', workerClaimDecision({ status: 'processado', attempts: 0, claimedAt: null, nextRetryAt: null }, agora) === 'skip' && workerClaimDecision({ status: 'morto', attempts: 10, claimedAt: null, nextRetryAt: null }, agora) === 'skip');
}

console.log('16) Reconciliação pura: múltiplas, overdue, não encontrado');
{
  const info = (partial: Partial<ReconcileSubscriptionInfo>): ReconcileSubscriptionInfo => ({
    id: 'sub_1', customerId: 'cus_1', status: 'ACTIVE', valueCents: 1990,
    nextDueDate: '2027-02-09', hasConfirmedPayment: true,
    lastConfirmedPaymentAt: '2027-01-10T15:00:00.000Z',
    lastConfirmedDueDate: '2027-01-10', overdueDueDate: null, ...partial,
  });
  const nada = reconcileDecision(emptyBillingState(), null, [], t0);
  check('não encontrado: found=false e nada muda', !nada.found && nada.patch === null);
  const multiplas = reconcileDecision(activeState(), 'sub_1', [
    info({ id: 'sub_1', lastConfirmedPaymentAt: '2026-12-10T15:00:00.000Z' }),
    info({ id: 'sub_2', valueCents: 2990, lastConfirmedPaymentAt: '2027-01-10T15:00:00.000Z' }),
  ], t0);
  check('múltiplas ACTIVE: adota a confirmada mais recente', multiplas.adoptSubscriptionId === 'sub_2' && multiplas.patch?.plan === 'premium');
  check('múltiplas ACTIVE: extra vai para cancelamento', multiplas.cancelExtraIds.includes('sub_1'));
  const overdue = reconcileDecision(activeState(), 'sub_1', [
    info({ hasConfirmedPayment: true, overdueDueDate: '2027-01-10' }),
  ], t0);
  check('overdue: carência do vencimento', overdue.patch?.planStatus === 'em_carencia' && overdue.patch?.graceEndsAt === '2027-01-18T02:59:59.999Z');
  const semPagamento = reconcileDecision(emptyBillingState(), null, [
    info({ hasConfirmedPayment: false, lastConfirmedPaymentAt: null, lastConfirmedDueDate: null }),
  ], t0);
  check('ACTIVE sem pagamento confirmado não sobe o plano', semPagamento.found && semPagamento.patch?.plan === undefined);
  const encerrada = reconcileDecision(activeState(), 'sub_1', [
    info({ status: 'INACTIVE', hasConfirmedPayment: false }),
  ], new Date(t0.getTime() + 10 * DAY));
  check('INACTIVE com período vigente respeita o período', encerrada.patch?.planStatus === 'cancelado_programado');
  const encerradaVencida = reconcileDecision(activeState(), 'sub_1', [
    info({ status: 'DELETED', hasConfirmedPayment: false }),
  ], new Date(t0.getTime() + 31 * DAY));
  check('deleted com período vencido cancela', encerradaVencida.patch?.planStatus === 'cancelado' && encerradaVencida.patch?.plan === 'gratuito');
  check('invoiceUrl só de host Asaas https', isAsaasInvoiceUrl('https://www.asaas.com/i/abc') && isAsaasInvoiceUrl('https://sandbox.asaas.com/i/abc') && !isAsaasInvoiceUrl('https://asaas.com.evil.com/i/abc') && !isAsaasInvoiceUrl('http://www.asaas.com/i/abc') && !isAsaasInvoiceUrl(null));
}

console.log(`\nCobrança: ${passed} passaram, ${failed} falharam.`);
if (failed > 0) process.exit(1);
