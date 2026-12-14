// Edge Function: asaas-scheduler (v8.7, Etapa 4) — rotina agendada diária.
// ---------------------------------------------------------------------------
// Nada que depende de "quando uma data passar" pode depender de o
// usuário abrir o app. Ordem de cada rodada:
//  0. Chama o worker no início (aguardando com timeout) para drenar a
//     fila de eventos antes das viradas por data. (Além disso, o
//     runbook agenda pg_cron de 15min direto no worker.)
//  1. Expira checkout_sessions abertas vencidas.
//  2. Órfãs: assinatura ativa de dono vinculado a outra (com carência de
//     24h para não matar upgrade em andamento) ou de profile já
//     cancelado/inadimplente/gratuito -> fila de DELETE + alerta.
//  3. Fila de cancelamento vencida (cancel_delete_*): DELETE confirmado
//     pela Asaas (exclusão/inativa/404) ou retry com backoff + alerta.
//  4. Viradas por data (trial, cancelamento, downgrade, carência):
//     - Cancelamento só FINALIZA depois do DELETE confirmado. Período
//       nulo reconfirma assinatura+cobranças (nextDueDate vira o fim;
//       já excluída finaliza; sem data e >1 ciclo desde o pedido,
//       DELETE mantendo o acesso registrado até pedido+30d).
//     - Varre cancel_at_period_end=true em qualquer status (inclusive
//       carência+cancelamento).
//     - Downgrade só vira se o valor na Asaas já for o do plano pendente.
//     - Carência vencida NÃO deleta a assinatura (pay-overdue reativa).
//  5. Varredura leve de divergências: reconcilia (só customer vinculado)
//     os profiles pagos mais antigos, com teto por rodada.
// Idempotente; cada virada gera auditoria SCHEDULER_* em billing_events.
// O scheduler NUNCA toca profiles.last_event_at (guarda de eventos).
// Quem chama: só interno (x-internal-token ou service_role).

import {
  createBillingAlert,
  deleteAsaasSubscriptionConfirmed,
  env,
  errorResponse,
  fetchAsaasSubscription,
  handleCorsPreflight,
  jsonResponse,
  listPaymentsBySubscription,
  serviceRoleKey,
  supabaseRest,
  timingSafeEqual,
  toCents,
} from '../_shared/asaas.ts';
import {
  attemptSubscriptionDelete,
  enqueueSubscriptionCancel,
  processCancelQueue,
} from '../_shared/cancelQueue.ts';
import {
  PROFILE_SELECT,
  loadSubscriptionRow,
  patchProfile,
  patchSubscriptionRow,
  profileToState,
  type ProfileRow,
  type SubscriptionRow,
} from '../_shared/profileState.ts';
import { reconcileOwner } from '../_shared/reconcile.ts';
import {
  cancelFinalizationDecision,
  PLAN_PRICES_CENTS,
  schedulerTransitions,
  type BillingState,
} from '../_shared/planLogic.ts';

async function auditEvent(ownerId: string, event: string, nowIso: string): Promise<void> {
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

async function callWorkerFirst(): Promise<Record<string, unknown> | null> {
  const url = env('SUPABASE_URL');
  const internalToken = env('ASAAS_INTERNAL_TOKEN');
  if (!url || !internalToken) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    const res = await fetch(`${url}/functions/v1/asaas-worker`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-token': internalToken,
      },
      body: JSON.stringify({ trigger: 'scheduler' }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return data
      ? {
          checked: data.checked ?? null,
          processed: data.processed ?? null,
          failed: data.failed ?? null,
          dead: data.dead ?? null,
        }
      : { error: `worker respondeu HTTP ${res.status}` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'falha ao chamar o worker' };
  }
}

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return errorResponse('Método não permitido.', 405);

  const internalToken = req.headers.get('x-internal-token') || '';
  const expectedInternal = env('ASAAS_INTERNAL_TOKEN');
  const authHeader = req.headers.get('Authorization') || '';
  const serviceKey = serviceRoleKey();
  const authorized =
    (expectedInternal && timingSafeEqual(internalToken, expectedInternal)) ||
    (serviceKey && authHeader === 'Bearer ' + serviceKey);
  if (!authorized) return errorResponse('Não autorizado.', 401, 'unauthorized');

  const now = new Date();
  const nowIso = now.toISOString();

  // 0) Worker primeiro (drena eventos antes das viradas por data).
  const worker = await callWorkerFirst();

  // 1) Expira checkout_sessions abertas vencidas (a Asaas já expirou o
  //    link por minutesToExpire=60; aqui só fecha a trava).
  let checkoutExpired = 0;
  {
    const res = await supabaseRest<Array<{ id: string }>>('checkout_sessions', {
      service: true,
      method: 'PATCH',
      query: `status=eq.aberto&expires_at=lte.${encodeURIComponent(nowIso)}`,
      returnRepresentation: true,
      body: { status: 'expirado', closed_at: nowIso },
    });
    checkoutExpired = res.ok && res.data ? res.data.length : 0;
  }

  // 2) Órfãs ativas -> fila de DELETE + alerta.
  let orphansEnqueued = 0;
  {
    const res = await supabaseRest<SubscriptionRow[]>('subscriptions', {
      service: true,
      query:
        'select=*&status=in.(ativa,em_carencia)&cancel_delete_next_retry_at=is.null' +
        '&order=created_at.asc&limit=200',
    });
    const rows = res.ok && res.data ? res.data : [];
    const ownerIds = [...new Set(rows.map((r) => r.owner_id))];
    const profilesById = new Map<string, ProfileRow>();
    if (ownerIds.length > 0) {
      const profiles = await supabaseRest<ProfileRow[]>('profiles', {
        service: true,
        query: `select=${PROFILE_SELECT}&id=in.(${ownerIds.join(',')})`,
      });
      if (profiles.ok && profiles.data) {
        for (const p of profiles.data) profilesById.set(p.id, p);
      }
    }
    for (const row of rows) {
      const owner = profilesById.get(row.owner_id);
      if (!owner) continue;
      const linkedToOther =
        owner.asaas_subscription_id !== null &&
        owner.asaas_subscription_id !== row.asaas_subscription_id;
      const ownerWithoutPaidPlan =
        owner.plan_status === 'cancelado' ||
        owner.plan_status === 'inadimplente' ||
        owner.plan_status === 'gratuito';
      if (!linkedToOther && !ownerWithoutPaidPlan) continue;
      if (owner.asaas_subscription_id === row.asaas_subscription_id) continue;
      // Upgrade em andamento: profile ativo vinculado a outra e linha
      // recente podem ser a nova assinatura aguardando o CONFIRMED.
      // Só vira órfã depois de 24h (o worker confirma em minutos).
      const rowAgeMs = now.getTime() - new Date(row.created_at).getTime();
      if (linkedToOther && !ownerWithoutPaidPlan && rowAgeMs < 24 * 60 * 60 * 1000) {
        continue;
      }
      const queued = await enqueueSubscriptionCancel({
        ownerId: row.owner_id,
        asaasSubscriptionId: row.asaas_subscription_id,
        asaasCustomerId: row.asaas_customer_id,
        plan: row.plan,
        valueCents: row.value_cents,
        reason: linkedToOther
          ? 'órfã ativa: dono vinculado a outra assinatura'
          : 'órfã ativa: profile sem plano pago',
      });
      if (queued) {
        orphansEnqueued += 1;
        await createBillingAlert(
          row.owner_id,
          'orphan_active_subscription',
          `Assinatura ativa órfã ${row.asaas_subscription_id} enfileirada para DELETE pelo scheduler.`,
          { asaasSubscriptionId: row.asaas_subscription_id }
        );
      }
    }
  }

  // 3) Fila de cancelamento vencida.
  const cancelQueue = await processCancelQueue(50);

  // 4) Viradas por data.
  const res = await supabaseRest<ProfileRow[]>('profiles', {
    service: true,
    query:
      `select=${PROFILE_SELECT}` +
      '&or=(plan_status.eq.trial,plan_status.eq.cancelado_programado,plan_status.eq.em_carencia,cancel_at_period_end.eq.true,pending_plan.not.is.null)' +
      '&limit=500',
  });
  if (!res.ok) return errorResponse('Não consegui ler os perfis: ' + (res.error || 'erro'), 500);

  let checked = 0;
  let transitionsApplied = 0;
  let cancellationsFinalized = 0;
  let cancellationsPendingDelete = 0;
  const applied: Array<{ userId: string; events: string[] }> = [];

  for (const row of res.data || []) {
    checked += 1;
    const state = profileToState(row);
    const events: string[] = [];
    let next: BillingState = { ...state };

    // 4a) Cancelamento programado: DELETE confirmado antes de finalizar.
    if (state.cancelAtPeriodEnd || state.planStatus === 'cancelado_programado') {
      let decision = cancelFinalizationDecision(state, now, null);
      let reconfirmedNextDueDate: string | null = null;
      if (
        decision.action === 'wait' &&
        state.currentPeriodEnd === null &&
        row.asaas_subscription_id
      ) {
        // Período nulo: reconfirma assinatura + cobranças.
        const sub = await fetchAsaasSubscription(row.asaas_subscription_id);
        if (sub.ok) {
          let nextDueDate = sub.data.nextDueDate || null;
          if (!nextDueDate) {
            const payments = await listPaymentsBySubscription(row.asaas_subscription_id);
            if (payments.ok) {
              const future = payments.data
                .filter((p) => (p.status || '').toUpperCase() === 'PENDING' && p.dueDate)
                .map((p) => p.dueDate as string)
                .sort();
              nextDueDate = future[0] || null;
            }
          }
          reconfirmedNextDueDate = nextDueDate;
          decision = cancelFinalizationDecision(state, now, {
            deleted: sub.data.deleted === true || sub.data.status !== 'ACTIVE',
            nextDueDate,
          });
        } else if (sub.status === 404) {
          decision = cancelFinalizationDecision(state, now, {
            deleted: true,
            nextDueDate: null,
          });
        }
      }

      if (decision.action === 'update-period-end') {
        await patchProfile(row.id, {
          current_period_end: decision.periodEnd,
          ...(reconfirmedNextDueDate ? { next_due_date: reconfirmedNextDueDate } : {}),
        });
        const subRow = row.asaas_subscription_id
          ? await loadSubscriptionRow(row.asaas_subscription_id)
          : null;
        if (subRow) {
          await patchSubscriptionRow(subRow.id, {
            current_period_end: decision.periodEnd,
          });
        }
        next = { ...next, currentPeriodEnd: decision.periodEnd };
      } else if (
        decision.action === 'delete-and-finalize' ||
        decision.action === 'finalize-already-deleted'
      ) {
        let confirmed = decision.action === 'finalize-already-deleted';
        if (!confirmed && row.asaas_subscription_id) {
          const subRow = await loadSubscriptionRow(row.asaas_subscription_id);
          if (subRow) {
            const outcome = await attemptSubscriptionDelete(subRow);
            confirmed = outcome.deleted;
            if (!confirmed) {
              cancellationsPendingDelete += 1;
              await createBillingAlert(
                row.id,
                'cancel_finalize_pending_delete',
                `Cancelamento vencido, mas o DELETE da assinatura ${row.asaas_subscription_id} ainda não foi confirmado na Asaas; profile mantido em cancelado_programado.`,
                { asaasSubscriptionId: row.asaas_subscription_id }
              );
            }
          } else {
            const outcome = await deleteAsaasSubscriptionConfirmed(
              row.asaas_subscription_id
            );
            confirmed = outcome.confirmed;
            if (!confirmed) cancellationsPendingDelete += 1;
          }
        }
        if (!row.asaas_subscription_id) confirmed = true;
        if (confirmed) {
          next = {
            ...next,
            plan: 'gratuito',
            planStatus: 'cancelado',
            cancelAtPeriodEnd: false,
            pendingPlan: null,
            graceEndsAt: null,
            currentPeriodEnd: decision.accessUntil || next.currentPeriodEnd,
            lastTransitionAt: nowIso,
          };
          events.push('SCHEDULER_CANCELLATION_APPLIED');
          cancellationsFinalized += 1;
        }
      }
    }

    // 4b) Trial / downgrade (por valor) / carência.
    if (next.planStatus !== 'cancelado' || events.length === 0) {
      let asaasValueCents: number | null | undefined;
      if (
        next.pendingPlan &&
        next.planStatus === 'ativo' &&
        next.currentPeriodEnd &&
        now.getTime() >= new Date(next.currentPeriodEnd).getTime() &&
        row.asaas_subscription_id
      ) {
        const sub = await fetchAsaasSubscription(row.asaas_subscription_id);
        if (sub.ok) {
          asaasValueCents = toCents(sub.data.value);
        } else {
          asaasValueCents = null; // sem reconfirmar, não vira
          await createBillingAlert(
            row.id,
            'downgrade_unconfirmed',
            `Downgrade pendente não aplicado: não consegui reconfirmar o valor na Asaas (${sub.error}).`,
            { asaasSubscriptionId: row.asaas_subscription_id, pendingPlan: next.pendingPlan }
          );
        }
      }
      const result = schedulerTransitions(next, now, { asaasValueCents });
      // A transição de cancelamento já foi tratada com DELETE confirmado;
      // não reaplicar a decisão pura aqui.
      const extra = result.applied.filter(
        (e) => e !== 'SCHEDULER_CANCELLATION_APPLIED'
      );
      if (extra.length > 0) {
        next = {
          ...result.next,
          // Preserva o cancelamento já finalizado acima.
          ...(events.includes('SCHEDULER_CANCELLATION_APPLIED')
            ? {
                plan: 'gratuito' as const,
                planStatus: 'cancelado' as const,
                cancelAtPeriodEnd: false,
              }
            : {}),
        };
        events.push(...extra);
      }
      if (result.blocked.includes('SCHEDULER_DOWNGRADE_VALUE_MISMATCH')) {
        await createBillingAlert(
          row.id,
          'downgrade_value_mismatch',
          `Downgrade para ${next.pendingPlan} não aplicado: valor na Asaas (${asaasValueCents} centavos) difere do plano pendente (${next.pendingPlan ? PLAN_PRICES_CENTS[next.pendingPlan as 'profissional' | 'premium'] : '?'}).`,
          { asaasSubscriptionId: row.asaas_subscription_id, pendingPlan: next.pendingPlan }
        );
      }
    }

    if (events.length === 0) continue;

    const patch: Record<string, unknown> = {
      plan: next.plan,
      plan_status: next.planStatus,
      cancel_at_period_end: next.cancelAtPeriodEnd,
      pending_plan: next.pendingPlan,
      grace_ends_at: next.graceEndsAt,
      current_period_end: next.currentPeriodEnd,
      last_transition_at: nowIso,
      // last_event_at: NUNCA tocado pelo scheduler.
    };
    if (events.includes('SCHEDULER_CANCELLATION_APPLIED')) {
      // Desvincula: CONFIRMED atrasado da assinatura encerrada não
      // ressuscita a conta (customer fica para reconciliação).
      patch.asaas_subscription_id = null;
    }
    const updated = await patchProfile(row.id, patch);
    if (!updated) continue;

    if (events.includes('SCHEDULER_DOWNGRADE_APPLIED') && row.asaas_subscription_id) {
      const subRow = await loadSubscriptionRow(row.asaas_subscription_id);
      if (subRow) {
        await patchSubscriptionRow(subRow.id, {
          plan: next.plan,
          value_cents:
            next.plan === 'gratuito'
              ? subRow.value_cents
              : PLAN_PRICES_CENTS[next.plan as 'profissional' | 'premium'],
        });
      }
    }

    for (const event of events) await auditEvent(row.id, event, nowIso);
    transitionsApplied += events.length;
    applied.push({ userId: row.id, events });
  }

  // 5) Varredura leve de divergências (teto por rodada).
  let reconciledChecked = 0;
  let reconciledChanged = 0;
  {
    const stale = await supabaseRest<ProfileRow[]>('profiles', {
      service: true,
      query:
        `select=${PROFILE_SELECT}` +
        '&plan_status=in.(ativo,em_carencia,cancelado_programado)' +
        '&asaas_customer_id=not.is.null&order=updated_at.asc&limit=25',
    });
    for (const profile of stale.data || []) {
      reconciledChecked += 1;
      const before = profileToState(profile);
      const result = await reconcileOwner(profile, { light: true });
      if (result.reconciled && result.found) {
        const after = await supabaseRest<ProfileRow[]>('profiles', {
          service: true,
          query: `select=${PROFILE_SELECT}&id=eq.${profile.id}`,
        });
        const afterState = after.data && after.data[0] ? profileToState(after.data[0]) : before;
        if (
          afterState.plan !== before.plan ||
          afterState.planStatus !== before.planStatus ||
          afterState.currentPeriodEnd !== before.currentPeriodEnd ||
          afterState.nextDueDate !== before.nextDueDate
        ) {
          reconciledChanged += 1;
        }
      }
    }
  }

  return jsonResponse({
    ok: true,
    worker,
    checkoutExpired,
    orphansEnqueued,
    cancelQueue,
    checked,
    transitionsApplied,
    cancellationsFinalized,
    cancellationsPendingDelete,
    reconciledChecked,
    reconciledChanged,
    applied,
    ranAt: nowIso,
  });
});
