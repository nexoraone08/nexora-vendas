// Edge Function: asaas-scheduler (v7.1) — rotina agendada diária.
// ---------------------------------------------------------------------------
// Correção C5: nada que precisa acontecer "quando uma data passar" pode
// depender de o usuário abrir o app. Esta função roda 1x por dia (pg_cron /
// Supabase Scheduled Function) e aplica, por data, sem apagar dados:
//  1. Trial vencido sem assinatura ativa -> Gratuito (sem cobrança).
//  2. Cancelamento programado vencido -> Gratuito (e encerra a assinatura
//     na Asaas SÓ agora, no fim do período — nunca no clique de cancelar).
//  3. Downgrade agendado (pending_plan) no fim do ciclo -> plano novo.
//  4. Carência de 7 dias vencida sem pagamento -> Gratuito.
// Idempotente: rodar 2x no mesmo dia não muda nada na 2ª vez (só age
// quando o estado atual ainda exige a transição). Cada virada é registrada
// em billing_events (SCHEDULER_*) para auditoria. Quem chama: só interno
// (x-internal-token ou service_role) / agendador.

import {
  asaasFetch,
  env,
  errorResponse,
  handleCorsPreflight,
  jsonResponse,
  serviceRoleKey,
  supabaseRest,
} from '../_shared/asaas.ts';
import {
  schedulerTransitions,
  type BillingState,
  type PlanId,
} from '../_shared/planLogic.ts';

type ProfileRow = {
  id: string;
  plan: string;
  plan_status: string | null;
  trial_started_at: string | null;
  trial_ends_at: string | null;
  current_period_end: string | null;
  next_due_date: string | null;
  cancel_at_period_end: boolean | null;
  cancel_scheduled_at: string | null;
  grace_ends_at: string | null;
  pending_plan: string | null;
  asaas_subscription_id: string | null;
};

function profileToState(row: ProfileRow): BillingState {
  return {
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
    lastTransitionAt: null,
  };
}

async function auditEvent(ownerId: string, event: string, nowIso: string): Promise<void> {
  // Idempotente: asaas_event_id único por usuário/dia/tipo.
  const day = nowIso.slice(0, 10);
  await supabaseRest('billing_events', {
    service: true,
    method: 'POST',
    ignoreDuplicates: true,
    body: {
      owner_id: ownerId,
      asaas_event_id: `scheduler-${event}-${ownerId}-${day}`,
      event,
      resource_type: 'scheduler',
      payload: { scheduler: true, event, appliedAt: nowIso },
      status: 'processado',
      attempts: 0,
      processed_at: nowIso,
      event_date: nowIso,
    },
  });
}

Deno.serve(async (req: Request) => {
  // CORS (v7.1): responder ao preflight OPTIONS antes de qualquer
  // verificação (método, auth, token). Sem isto o navegador bloqueia
  // a chamada do app e o supabase-js devolve FunctionsFetchError.
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return errorResponse('Método não permitido.', 405);

  const internalToken = req.headers.get('x-internal-token') || '';
  const expectedInternal = env('ASAAS_INTERNAL_TOKEN');
  const authHeader = req.headers.get('Authorization') || '';
  const serviceKey = serviceRoleKey(); // v7.2: legada ou SUPABASE_SECRET_KEYS
  const authorized =
    (expectedInternal && internalToken === expectedInternal) ||
    (serviceKey && authHeader === 'Bearer ' + serviceKey);
  if (!authorized) return errorResponse('Não autorizado.', 401, 'unauthorized');

  const now = new Date();
  const nowIso = now.toISOString();

  // Busca só os perfis que podem precisar de virada (evita varrer tudo).
  const res = await supabaseRest<ProfileRow[]>('profiles', {
    service: true,
    query:
      'select=id,plan,plan_status,trial_started_at,trial_ends_at,current_period_end,next_due_date,cancel_at_period_end,cancel_scheduled_at,grace_ends_at,pending_plan,asaas_subscription_id' +
      '&or=(plan_status.eq.trial,plan_status.eq.cancelado_programado,plan_status.eq.em_carencia,pending_plan.not.is.null)',
  });
  if (!res.ok) return errorResponse('Não consegui ler os perfis: ' + (res.error || 'erro'), 500);

  let checked = 0;
  let appliedCount = 0;
  const applied: Array<{ userId: string; events: string[] }> = [];

  for (const row of res.data || []) {
    checked += 1;
    const state = profileToState(row);
    const { next, applied: events } = schedulerTransitions(state, now);
    if (events.length === 0) continue;

    const patch: Record<string, unknown> = {
      plan: next.plan,
      plan_status: next.planStatus,
      cancel_at_period_end: next.cancelAtPeriodEnd,
      pending_plan: next.pendingPlan,
      grace_ends_at: next.graceEndsAt,
    };
    const updated = await supabaseRest('profiles', {
      service: true,
      method: 'PATCH',
      query: `id=eq.${row.id}`,
      body: patch,
    });
    if (!updated.ok) continue;

    // Cancelamento programado vencido: encerra a assinatura na Asaas SÓ agora.
    if (events.includes('SCHEDULER_CANCELLATION_APPLIED') && row.asaas_subscription_id) {
      await asaasFetch(`/subscriptions/${encodeURIComponent(row.asaas_subscription_id)}`, 'DELETE');
      const subRow = await supabaseRest<Array<{ id: string }>>('subscriptions', {
        service: true,
        query: `select=id&asaas_subscription_id=eq.${encodeURIComponent(row.asaas_subscription_id)}&limit=1`,
      });
      if (subRow.ok && subRow.data && subRow.data[0]) {
        await supabaseRest('subscriptions', {
          service: true,
          method: 'PATCH',
          query: `id=eq.${subRow.data[0].id}`,
          body: { status: 'cancelada', canceled_at: nowIso },
        });
      }
    }

    for (const event of events) {
      await auditEvent(row.id, event, nowIso);
    }
    appliedCount += events.length;
    applied.push({ userId: row.id, events });
  }

  return jsonResponse({
    ok: true,
    checked,
    transitionsApplied: appliedCount,
    applied,
    ranAt: nowIso,
  });
});
