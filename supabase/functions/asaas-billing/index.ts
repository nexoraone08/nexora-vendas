// Edge Function: asaas-billing (v8.7, Etapa 4) — ações autenticadas.
// ---------------------------------------------------------------------------
// Quem chama: o app (usuário logado). O usuário vem do JWT validado.
// Ações: start-trial | cancel | uncancel | status | change-plan |
// pay-overdue. Tudo via service_role; SEM fallback com JWT do usuário
// (morto desde a segurança v8.6 — authenticated não grava cobrança).
// - Trial: 30 dias, 1x, sem cartão; recusado com assinatura ativa, em
//   carência ou cancelamento programado, mesmo sem trial anterior.
// - Cancel: programado, sem DELETE imediato; reconfirma a data do fim
//   do período na Asaas ao agendar.
// - Uncancel: confere assinatura ativa e período vigente na Asaas;
//   senão, erro orientando reassinar.
// - Status: reconciliação real (dispara varredura limitada do worker e
//   confere a Asaas) com resposta honesta reconciled/found/reason.
// - Change-plan: downgrade grava pending_plan -> PUT valor +
//   updatePendingPayments -> confirma lendo a assinatura; falha limpa
//   o pending. Upgrade é pelo Checkout (intenção purpose=upgrade).
// - Pay-overdue: devolve a invoiceUrl da cobrança vencida/aberta da
//   assinatura vinculada, validando o host da Asaas.

import {
  asaasFetch,
  bearerToken,
  createBillingAlert,
  env,
  errorResponse,
  fetchAsaasSubscription,
  getUserFromJwt,
  handleCorsPreflight,
  jsonResponse,
  listPaymentsBySubscription,
  supabaseRest,
  toCents,
  type AsaasSubscription,
} from '../_shared/asaas.ts';
import {
  loadProfile,
  loadSubscriptionRow,
  patchProfile,
  patchSubscriptionRow,
  profileToState,
} from '../_shared/profileState.ts';
import { reconcileOwner } from '../_shared/reconcile.ts';
import {
  checkoutGuard,
  downgradeGuard,
  endOfDayBrt,
  isAsaasInvoiceUrl,
  PLAN_PRICES_CENTS,
  startTrialState,
  trialRefusalCode,
} from '../_shared/planLogic.ts';

const PLAN_LABELS: Record<string, string> = {
  profissional: 'Profissional',
  premium: 'Premium',
};

/** Dispara varredura limitada do worker (aguarda com timeout curto). */
async function triggerWorkerSweep(): Promise<void> {
  const url = env('SUPABASE_URL');
  const internalToken = env('ASAAS_INTERNAL_TOKEN');
  if (!url || !internalToken) return;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    await fetch(`${url}/functions/v1/asaas-worker`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-token': internalToken,
      },
      body: JSON.stringify({ trigger: 'billing-status', limit: 20 }),
      signal: controller.signal,
    });
    clearTimeout(timer);
  } catch {
    // Worker indisponível não impede a reconciliação direta.
  }
}

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return errorResponse('Método não permitido.', 405);

  const jwt = bearerToken(req);
  const user = await getUserFromJwt(jwt);
  if (!user) return errorResponse('Faça login na sua conta para continuar.', 401, 'not-logged-in');

  let body: { action?: unknown; plan?: unknown } = {};
  try {
    body = (await req.json()) as { action?: unknown; plan?: unknown };
  } catch {
    return errorResponse('Corpo da requisição inválido.', 400);
  }
  const action = typeof body.action === 'string' ? body.action : '';

  const loaded = await loadProfile(user.id);
  if (!loaded.backendOk) {
    return errorResponse(
      'Serviço de cobrança indisponível no momento (falha ao ler sua conta' +
        (loaded.error ? ': ' + loaded.error.slice(0, 160) : '') +
        '). Tente de novo em alguns minutos.',
      500,
      'billing-backend-unavailable'
    );
  }
  if (!loaded.profile) {
    return errorResponse('Perfil não encontrado. Crie a conta na nuvem primeiro.', 404);
  }
  const profile = loaded.profile;
  const state = profileToState(profile);
  const now = new Date();
  const nowIso = now.toISOString();

  // --- start-trial -----------------------------------------------------
  if (action === 'start-trial') {
    const refusal = trialRefusalCode(state);
    if (refusal === 'trial-already-used') {
      return errorResponse('Você já usou seu teste grátis de 30 dias.', 409, refusal);
    }
    if (refusal === 'trial-not-available') {
      return errorResponse(
        'O teste grátis não está disponível com uma assinatura ativa, em carência ou com cancelamento programado.',
        409,
        refusal
      );
    }
    const next = startTrialState(state, now);
    // PATCH condicional: só grava se o trial ainda não foi usado
    // (corrida entre duas abas não cria dois trials).
    const res = await supabaseRest<Array<{ id: string }>>('profiles', {
      service: true,
      method: 'PATCH',
      query: `id=eq.${user.id}&trial_started_at=is.null`,
      returnRepresentation: true,
      body: {
        plan: next.plan,
        plan_status: next.planStatus,
        trial_started_at: next.trialStartedAt,
        trial_ends_at: next.trialEndsAt,
        last_transition_at: next.lastTransitionAt,
      },
    });
    if (!res.ok) {
      return errorResponse('Não consegui ativar o teste. Tente de novo.', 500, 'billing-backend-unavailable');
    }
    if (!res.data || res.data.length === 0) {
      return errorResponse('Você já usou seu teste grátis de 30 dias.', 409, 'trial-already-used');
    }
    return jsonResponse({ ok: true, plan: next.plan, trialEndsAt: next.trialEndsAt });
  }

  // --- cancel (programado, reconfirmando a data) -----------------------
  if (action === 'cancel') {
    if (state.planStatus === 'cancelado_programado' || state.cancelAtPeriodEnd) {
      return errorResponse('O cancelamento já está programado.', 409, 'cancel-scheduled');
    }
    if (state.planStatus !== 'ativo' && state.planStatus !== 'em_carencia') {
      return errorResponse('Não há assinatura ativa para cancelar.', 409, 'no-active-subscription');
    }
    // Reconfirma o fim do período na Asaas ao agendar.
    let periodEnd = state.currentPeriodEnd;
    let nextDueDate = state.nextDueDate;
    let dateUnconfirmed = false;
    if (profile.asaas_subscription_id) {
      const asaas = await fetchAsaasSubscription(profile.asaas_subscription_id);
      if (asaas.ok && asaas.data.nextDueDate) {
        nextDueDate = asaas.data.nextDueDate;
        periodEnd = endOfDayBrt(asaas.data.nextDueDate) || periodEnd;
      } else if (!asaas.ok && asaas.status !== 404) {
        dateUnconfirmed = true;
        await createBillingAlert(
          user.id,
          'cancel_date_unconfirmed',
          `Cancelamento agendado sem reconfirmar a data na Asaas: ${asaas.error}`,
          { asaasSubscriptionId: profile.asaas_subscription_id }
        );
      }
    }
    const ok = await patchProfile(user.id, {
      plan_status: 'cancelado_programado',
      cancel_at_period_end: true,
      cancel_scheduled_at: nowIso,
      current_period_end: periodEnd,
      next_due_date: nextDueDate,
      pending_plan: null,
      last_transition_at: nowIso,
    });
    if (!ok) return errorResponse('Não consegui programar o cancelamento. Tente de novo.', 500, 'billing-backend-unavailable');
    if (profile.asaas_subscription_id) {
      const row = await loadSubscriptionRow(profile.asaas_subscription_id);
      if (row) {
        await patchSubscriptionRow(row.id, {
          status: 'cancelada_programada',
          cancel_at_period_end: true,
          cancel_scheduled_at: nowIso,
          current_period_end: periodEnd,
          next_due_date: nextDueDate,
          // DELETE só no fim do período: fila zerada por enquanto.
          cancel_delete_attempts: 0,
          cancel_delete_next_retry_at: null,
          cancel_delete_error: null,
        });
      }
    }
    return jsonResponse({
      ok: true,
      cancelAtPeriodEnd: true,
      currentPeriodEnd: periodEnd,
      dateUnconfirmed,
    });
  }

  // --- uncancel ---------------------------------------------------------
  if (action === 'uncancel') {
    if (state.planStatus !== 'cancelado_programado' && !state.cancelAtPeriodEnd) {
      return errorResponse('Não há cancelamento programado para reverter.', 409, 'no-cancel-scheduled');
    }
    const periodEndMs = state.currentPeriodEnd
      ? new Date(state.currentPeriodEnd).getTime()
      : null;
    if (periodEndMs !== null && now.getTime() >= periodEndMs) {
      return errorResponse(
        'O período pago já acabou e a assinatura foi encerrada. Para voltar, assine um plano novamente.',
        409,
        'uncancel-not-possible'
      );
    }
    if (!profile.asaas_subscription_id) {
      return errorResponse(
        'Não encontrei a assinatura vinculada para manter. Use "Atualizar status" ou assine novamente.',
        409,
        'uncancel-not-possible'
      );
    }
    const asaas = await fetchAsaasSubscription(profile.asaas_subscription_id);
    if (!asaas.ok) {
      if (asaas.status === 404) {
        return errorResponse(
          'A assinatura já foi encerrada na Asaas. Para voltar, assine um plano novamente.',
          409,
          'uncancel-not-possible'
        );
      }
      return errorResponse(
        'Não consegui conferir a assinatura na Asaas agora. Tente de novo em alguns minutos.',
        502,
        'asaas-unavailable'
      );
    }
    if (asaas.data.deleted === true || asaas.data.status !== 'ACTIVE') {
      return errorResponse(
        'A assinatura já foi encerrada na Asaas. Para voltar, assine um plano novamente.',
        409,
        'uncancel-not-possible'
      );
    }
    const periodEnd = endOfDayBrt(asaas.data.nextDueDate || null) || state.currentPeriodEnd;
    const inGrace =
      state.graceEndsAt !== null &&
      now.getTime() < new Date(state.graceEndsAt).getTime() &&
      periodEnd !== null &&
      now.getTime() >= new Date(periodEnd).getTime();
    const ok = await patchProfile(user.id, {
      plan_status: inGrace ? 'em_carencia' : 'ativo',
      cancel_at_period_end: false,
      cancel_scheduled_at: null,
      current_period_end: periodEnd,
      next_due_date: asaas.data.nextDueDate || state.nextDueDate,
      last_transition_at: nowIso,
    });
    if (!ok) return errorResponse('Não consegui reverter o cancelamento. Tente de novo.', 500, 'billing-backend-unavailable');
    const row = await loadSubscriptionRow(profile.asaas_subscription_id);
    if (row) {
      await patchSubscriptionRow(row.id, {
        status: inGrace ? 'em_carencia' : 'ativa',
        cancel_at_period_end: false,
        cancel_scheduled_at: null,
        cancel_delete_attempts: 0,
        cancel_delete_next_retry_at: null,
        cancel_delete_error: null,
      });
    }
    return jsonResponse({ ok: true });
  }

  // --- status: reconciliação real --------------------------------------
  if (action === 'status') {
    await triggerWorkerSweep();
    const reloaded = await loadProfile(user.id);
    const current = reloaded.profile || profile;
    const result = await reconcileOwner(current);
    const after = await loadProfile(user.id);
    const finalProfile = after.profile || current;
    const finalState = profileToState(finalProfile);
    return jsonResponse({
      ok: true,
      reconciled: result.reconciled,
      found: result.found,
      reason: result.reason,
      plan: finalState.plan,
      planStatus: finalState.planStatus,
      nextDueDate: finalState.nextDueDate,
      currentPeriodStart: finalState.currentPeriodStart,
      currentPeriodEnd: finalState.currentPeriodEnd,
      lastPaymentAt: finalState.lastPaymentAt,
      graceEndsAt: finalState.graceEndsAt,
      pendingPlan: finalState.pendingPlan,
    });
  }

  // --- pay-overdue -------------------------------------------------------
  if (action === 'pay-overdue') {
    const pixAwaitingPayment =
      profile.billing_type === 'PIX' && Boolean(profile.asaas_subscription_id);
    if (
      state.planStatus !== 'em_carencia' &&
      state.planStatus !== 'inadimplente' &&
      state.planStatus !== 'ativo' &&
      !pixAwaitingPayment
    ) {
      return errorResponse(
        'Não há cobrança aberta para pagar neste estado da conta.',
        409,
        'no-open-charge'
      );
    }
    if (!profile.asaas_subscription_id) {
      return errorResponse(
        'Não encontrei a assinatura vinculada. Use "Atualizar status" para conferir; se nada for encontrado, assine novamente.',
        409,
        'no-open-charge'
      );
    }
    const payments = await listPaymentsBySubscription(profile.asaas_subscription_id);
    if (!payments.ok) {
      return errorResponse(
        'Não consegui conferir as cobranças na Asaas agora. Tente de novo em alguns minutos.',
        502,
        'asaas-unavailable'
      );
    }
    const open = payments.data
      .filter(
        (p) =>
          p.subscription === profile.asaas_subscription_id &&
          ((p.status || '').toUpperCase() === 'OVERDUE' ||
            (p.status || '').toUpperCase() === 'PENDING')
      )
      .sort((a, b) => {
        const rank = (s?: string) => ((s || '').toUpperCase() === 'OVERDUE' ? 0 : 1);
        return rank(a.status) - rank(b.status) || (a.dueDate || '').localeCompare(b.dueDate || '');
      });
    const charge = open.find((p) => isAsaasInvoiceUrl(p.invoiceUrl));
    if (!charge || !charge.invoiceUrl) {
      return errorResponse(
        'Não há cobrança aberta para pagar nesta assinatura. Use "Atualizar status" para conferir; se o plano não voltar, assine novamente.',
        409,
        'no-open-charge'
      );
    }
    return jsonResponse({
      ok: true,
      invoiceUrl: charge.invoiceUrl,
      dueDate: charge.dueDate || null,
      valueCents: toCents(charge.value),
    });
  }

  // --- change-plan -------------------------------------------------------
  if (action === 'change-plan') {
    const target =
      body.plan === 'profissional' || body.plan === 'premium' ? body.plan : null;
    if (!target) return errorResponse('Informe o plano: profissional ou premium.', 400);

    const order = ['gratuito', 'profissional', 'premium'];
    const isUpgrade = order.indexOf(target) > order.indexOf(state.plan);
    if (isUpgrade && state.planStatus === 'ativo') {
      const guard = checkoutGuard(state, target, {
        linkedSubscriptionId: profile.asaas_subscription_id,
      });
      if (!guard.allowed) {
        return jsonResponse(
          { ok: false, error: guard.message, code: guard.code, action: guard.action || null },
          409
        );
      }
      return jsonResponse({
        ok: true,
        upgrade: true,
        message:
          'Upgrade pelo Checkout do plano maior: o valor cheio é cobrado agora, a assinatura anterior é cancelada após a confirmação e não há desconto proporcional (pró-rata).',
      });
    }

    const guard = downgradeGuard(state, target, {
      linkedSubscriptionId: profile.asaas_subscription_id,
    });
    if (!guard.allowed) {
      return errorResponse(guard.message, 409, guard.code);
    }
    const subscriptionId = profile.asaas_subscription_id as string;
    const valueCents = PLAN_PRICES_CENTS[target];

    // 1) Grava a intenção (pending_plan) ANTES de mexer na Asaas.
    const pendingSaved = await patchProfile(user.id, {
      pending_plan: target,
      last_transition_at: nowIso,
    });
    if (!pendingSaved) {
      return errorResponse('Não consegui agendar a troca. Tente de novo.', 500, 'billing-backend-unavailable');
    }
    // 2) Atualiza o valor na Asaas, incluindo cobranças pendentes.
    const updated = await asaasFetch<AsaasSubscription>(
      `/subscriptions/${encodeURIComponent(subscriptionId)}`,
      'PUT',
      { value: valueCents / 100, updatePendingPayments: true }
    );
    if (!updated.ok) {
      await patchProfile(user.id, { pending_plan: state.pendingPlan });
      return errorResponse(
        'Não consegui alterar o valor na Asaas: ' + updated.error,
        502,
        'asaas-unavailable'
      );
    }
    // 3) Confirma lendo a assinatura de volta.
    const confirmed = await fetchAsaasSubscription(subscriptionId);
    if (!confirmed.ok || toCents(confirmed.data.value) !== valueCents) {
      await patchProfile(user.id, { pending_plan: state.pendingPlan });
      await createBillingAlert(
        user.id,
        'downgrade_value_mismatch',
        `Downgrade para ${target}: valor na Asaas não confirmou ${valueCents} centavos; pending_plan limpo.`,
        { asaasSubscriptionId: subscriptionId, targetPlan: target }
      );
      return errorResponse(
        'A Asaas não confirmou o novo valor da assinatura. Nada foi agendado; tente de novo ou use "Atualizar status".',
        502,
        'asaas-unavailable'
      );
    }
    return jsonResponse({
      ok: true,
      scheduled: true,
      pendingPlan: target,
      effectiveAt: state.currentPeriodEnd,
      message: `Troca agendada: você continua com o ${PLAN_LABELS[state.plan]} até o fim do período já pago e depois passa para o ${PLAN_LABELS[target]}, sem reembolso automático da diferença.`,
    });
  }

  return errorResponse('Ação desconhecida.', 400);
});
