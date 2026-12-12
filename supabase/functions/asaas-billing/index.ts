// Edge Function: asaas-billing (v7.1) — ações autenticadas de cobrança.
// ---------------------------------------------------------------------------
// Quem chama: o app (usuário logado, via supabase.functions.invoke).
// Ações:
//  - start-trial: trial de 30 dias, 1x por conta, sem cartão, sem Asaas,
//    sem cobrança. Não cria cliente nem assinatura na Asaas.
//  - cancel: cancelamento PROGRAMADO (correção C4) — nenhum DELETE imediato
//    na Asaas; acesso pago até o fim do período pago.
//  - uncancel: reverte o cancelamento programado antes do fim do ciclo.
//  - status: reconciliação — reconfere a assinatura na Asaas e alinha o
//    banco (não é polling automático; só quando o usuário pede).
//  - change-plan: upgrade -> novo Checkout (plano só muda com o pagamento
//    confirmado); downgrade -> valor atualizado na Asaas + troca agendada
//    para o próximo ciclo (pending_plan), sem reembolso automático.
// O usuário é sempre o do JWT validado — nunca do corpo da requisição.

import {
  asaasFetch,
  bearerToken,
  errorResponse,
  getUserFromJwt,
  handleCorsPreflight,
  jsonResponse,
  supabaseRest,
  toCents,
} from '../_shared/asaas.ts';
import {
  canStartTrial,
  emptyBillingState,
  startTrialState,
  type BillingState,
  type PlanId,
} from '../_shared/planLogic.ts';

type ProfileRow = {
  id: string;
  email: string | null;
  name: string | null;
  plan: string;
  plan_status: string | null;
  trial_started_at: string | null;
  trial_ends_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  next_due_date: string | null;
  cancel_at_period_end: boolean | null;
  cancel_scheduled_at: string | null;
  grace_ends_at: string | null;
  pending_plan: string | null;
  asaas_customer_id: string | null;
  asaas_subscription_id: string | null;
  last_payment_at: string | null;
};

type AsaasSubscription = {
  id: string;
  customer: string;
  value?: number;
  cycle?: string;
  nextDueDate?: string;
  status?: string;
};

function profileToState(row: ProfileRow): BillingState {
  const base = emptyBillingState();
  return {
    ...base,
    plan: (row.plan === 'profissional' || row.plan === 'premium' ? row.plan : 'gratuito') as PlanId,
    planStatus: (row.plan_status || 'gratuito') as BillingState['planStatus'],
    trialStartedAt: row.trial_started_at,
    trialEndsAt: row.trial_ends_at,
    currentPeriodEnd: row.current_period_end,
    nextDueDate: row.next_due_date,
    cancelAtPeriodEnd: row.cancel_at_period_end === true,
    cancelScheduledAt: row.cancel_scheduled_at,
    graceEndsAt: row.grace_ends_at,
    pendingPlan:
      row.pending_plan === 'profissional' || row.pending_plan === 'premium'
        ? row.pending_plan
        : null,
  };
}

// Correção v7.2: tenta primeiro com service_role (chave nova, via
// SUPABASE_SECRET_KEYS — ver _shared/asaas.ts) e, se falhar, tenta com o
// JWT do próprio usuário (anon + JWT, que passa pelo RLS da própria linha
// de profiles: "profiles: próprio usuário", id = auth.uid()). Sem este
// fallback, uma chave de serviço ausente virava 404 "Perfil não encontrado"
// mesmo com o perfil existindo. O JWT nunca é confiado para escolher o
// usuário — o id vem do JWT já validado em getUserFromJwt.
async function loadProfile(userId: string, jwt?: string): Promise<ProfileRow | null> {
  const query =
    `select=id,email,name,plan,plan_status,trial_started_at,trial_ends_at,current_period_start,current_period_end,next_due_date,cancel_at_period_end,cancel_scheduled_at,grace_ends_at,pending_plan,asaas_customer_id,asaas_subscription_id,last_payment_at&id=eq.${userId}`;
  const res = await supabaseRest<ProfileRow[]>('profiles', {
    service: true,
    query,
  });
  if (res.ok && res.data && res.data[0]) return res.data[0];
  if (!jwt) return null;
  const userRes = await supabaseRest<ProfileRow[]>('profiles', { query, jwt });
  return userRes.ok && userRes.data && userRes.data[0] ? userRes.data[0] : null;
}

async function patchProfile(
  userId: string,
  body: Record<string, unknown>,
  jwt?: string
): Promise<boolean> {
  const res = await supabaseRest('profiles', {
    service: true,
    method: 'PATCH',
    query: `id=eq.${userId}`,
    body,
  });
  if (res.ok) return true;
  if (!jwt) return false;
  const userRes = await supabaseRest('profiles', {
    method: 'PATCH',
    query: `id=eq.${userId}`,
    body,
    jwt,
  });
  return userRes.ok;
}

Deno.serve(async (req: Request) => {
  // CORS (v7.1): responder ao preflight OPTIONS antes de qualquer
  // verificação (método, auth, token). Sem isto o navegador bloqueia
  // a chamada do app e o supabase-js devolve FunctionsFetchError.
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
  const profile = await loadProfile(user.id, jwt);
  if (!profile) return errorResponse('Perfil não encontrado. Crie a conta na nuvem primeiro.', 404);
  const state = profileToState(profile);

  // --- start-trial: só banco, sem Asaas, sem cartão, sem cobrança. ---
  if (action === 'start-trial') {
    if (!canStartTrial(state)) {
      return errorResponse('Você já usou seu teste grátis de 30 dias.', 409, 'trial-already-used');
    }
    const next = startTrialState(state, new Date());
    const ok = await patchProfile(user.id, {
      plan: next.plan,
      plan_status: next.planStatus,
      trial_started_at: next.trialStartedAt,
      trial_ends_at: next.trialEndsAt,
    }, jwt);
    if (!ok) return errorResponse('Não consegui ativar o teste. Tente de novo.', 500);
    return jsonResponse({ ok: true, plan: next.plan, trialEndsAt: next.trialEndsAt });
  }

  // --- cancel: programado, sem DELETE imediato (C4). ---
  if (action === 'cancel') {
    if (state.planStatus !== 'ativo' && state.planStatus !== 'em_carencia') {
      return errorResponse('Não há assinatura ativa para cancelar.', 409);
    }
    const now = new Date().toISOString();
    const ok = await patchProfile(user.id, {
      plan_status: 'cancelado_programado',
      cancel_at_period_end: true,
      cancel_scheduled_at: now,
    }, jwt);
    if (!ok) return errorResponse('Não consegui programar o cancelamento. Tente de novo.', 500);
    // Espelha na tabela subscriptions (sem encerrar na Asaas agora).
    if (profile.asaas_subscription_id) {
      const subRow = await supabaseRest<Array<{ id: string }>>('subscriptions', {
        service: true,
        query: `select=id&asaas_subscription_id=eq.${encodeURIComponent(profile.asaas_subscription_id)}&limit=1`,
      });
      if (subRow.ok && subRow.data && subRow.data[0]) {
        await supabaseRest('subscriptions', {
          service: true,
          method: 'PATCH',
          query: `id=eq.${subRow.data[0].id}`,
          body: {
            status: 'cancelada_programada',
            cancel_at_period_end: true,
            cancel_scheduled_at: now,
          },
        });
      }
    }
    return jsonResponse({
      ok: true,
      cancelAtPeriodEnd: true,
      currentPeriodEnd: state.currentPeriodEnd,
    });
  }

  // --- uncancel: reverte o cancelamento programado antes do fim do ciclo. ---
  if (action === 'uncancel') {
    if (state.planStatus !== 'cancelado_programado') {
      return errorResponse('Não há cancelamento programado para reverter.', 409);
    }
    const ok = await patchProfile(user.id, {
      plan_status: 'ativo',
      cancel_at_period_end: false,
      cancel_scheduled_at: null,
    }, jwt);
    if (!ok) return errorResponse('Não consegui reverter o cancelamento. Tente de novo.', 500);
    if (profile.asaas_subscription_id) {
      const subRow = await supabaseRest<Array<{ id: string }>>('subscriptions', {
        service: true,
        query: `select=id&asaas_subscription_id=eq.${encodeURIComponent(profile.asaas_subscription_id)}&limit=1`,
      });
      if (subRow.ok && subRow.data && subRow.data[0]) {
        await supabaseRest('subscriptions', {
          service: true,
          method: 'PATCH',
          query: `id=eq.${subRow.data[0].id}`,
          body: { status: 'ativa', cancel_at_period_end: false, cancel_scheduled_at: null },
        });
      }
    }
    return jsonResponse({ ok: true });
  }

  // --- status: reconciliação com a Asaas (só quando o usuário pede). ---
  if (action === 'status') {
    if (profile.asaas_subscription_id) {
      const asaas = await asaasFetch<AsaasSubscription>(
        `/subscriptions/${encodeURIComponent(profile.asaas_subscription_id)}`,
        'GET'
      );
      if (asaas.ok) {
        // Alinha as datas com as da Asaas; o plano só muda pelo webhook.
        await patchProfile(user.id, {
          next_due_date: asaas.data.nextDueDate || state.nextDueDate,
          current_period_end: asaas.data.nextDueDate
            ? new Date(asaas.data.nextDueDate + 'T23:59:59.999Z').toISOString()
            : state.currentPeriodEnd,
        }, jwt);
        return jsonResponse({
          ok: true,
          reconciled: true,
          asaasStatus: asaas.data.status,
          nextDueDate: asaas.data.nextDueDate || null,
        });
      }
    }
    return jsonResponse({ ok: true, reconciled: false });
  }

  // --- change-plan: upgrade via novo Checkout; downgrade no próximo ciclo. ---
  if (action === 'change-plan') {
    const target =
      body.plan === 'profissional' || body.plan === 'premium' ? body.plan : null;
    if (!target) return errorResponse('Informe o plano: profissional ou premium.', 400);
    if (state.plan === target && state.planStatus === 'ativo') {
      return errorResponse('Este plano já está ativo na sua conta.', 409, 'already-active');
    }
    if (!profile.asaas_subscription_id) {
      return errorResponse('Você ainda não tem assinatura ativa. Use "Assinar" em vez de trocar de plano.', 409);
    }
    const order: PlanId[] = ['gratuito', 'profissional', 'premium'];
    const isUpgrade = order.indexOf(target) > order.indexOf(state.plan);
    if (isUpgrade) {
      // Upgrade: o app cria um novo Checkout (asaas-checkout); o plano só
      // muda para o Premium quando o novo pagamento for confirmado.
      return jsonResponse({
        ok: true,
        upgrade: true,
        message: 'Para o upgrade, crie um novo Checkout do plano escolhido. O plano só muda quando o novo pagamento for confirmado.',
      });
    }
    // Downgrade: atualiza o valor na Asaas (vale a partir do próximo ciclo)
    // e agenda a troca no banco; o scheduler aplica no fim do ciclo pago.
    const value = target === 'profissional' ? 19.9 : 29.9;
    const updated = await asaasFetch<AsaasSubscription>(
      `/subscriptions/${encodeURIComponent(profile.asaas_subscription_id)}`,
      'PUT',
      { value }
    );
    if (!updated.ok) {
      return errorResponse('Não consegui alterar o valor na Asaas: ' + updated.error, 502);
    }
    const ok = await patchProfile(user.id, { pending_plan: target }, jwt);
    if (!ok) return errorResponse('Não consegui agendar o downgrade. Tente de novo.', 500);
    return jsonResponse({
      ok: true,
      scheduled: true,
      message: `Downgrade agendado: você continua com o plano atual até ${state.currentPeriodEnd || 'o fim do período pago'} e depois passa para o ${target === 'profissional' ? 'Profissional' : 'Premium'}, sem reembolso automático da diferença.`,
    });
  }

  return errorResponse('Ação desconhecida.', 400);
});
