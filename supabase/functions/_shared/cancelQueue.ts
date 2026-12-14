// Fila persistente de cancelamento na Asaas (v8.7, cancelamento garantido).
// ---------------------------------------------------------------------------
// Invariante: no máximo uma assinatura ACTIVE por dono. Toda assinatura
// extra/órfã ou vencida para cancelamento entra nesta fila (colunas
// cancel_delete_* em subscriptions) e o DELETE só é dado como feito
// quando a Asaas confirma exclusão/inativa/404. Falha = retry com
// backoff + alerta; nunca "cancelou no banco, esqueceu na Asaas".

import {
  createBillingAlert,
  deleteAsaasSubscriptionConfirmed,
  supabaseRest,
} from './asaas.ts';
import { backoffMs } from './planLogic.ts';
import {
  loadSubscriptionRow,
  patchSubscriptionRow,
  type SubscriptionRow,
} from './profileState.ts';

/**
 * Enfileira o DELETE de uma assinatura (cria a linha mínima se preciso,
 * a partir dos dados conhecidos). `when` = quando tentar (padrão: agora;
 * renovação após cancelamento agenda para o novo fim do período).
 */
export async function enqueueSubscriptionCancel(args: {
  ownerId: string;
  asaasSubscriptionId: string;
  asaasCustomerId: string | null;
  plan: string;
  valueCents: number;
  reason: string;
  when?: Date;
}): Promise<boolean> {
  const whenIso = (args.when || new Date()).toISOString();
  const existing = await loadSubscriptionRow(args.asaasSubscriptionId);
  if (existing) {
    if (existing.status === 'cancelada') return true;
    // Já enfileirada para antes/igual: mantém o agendamento mais cedo.
    const currentRetry = existing.cancel_delete_next_retry_at;
    const nextRetry =
      currentRetry && currentRetry < whenIso ? currentRetry : whenIso;
    return patchSubscriptionRow(existing.id, {
      cancel_delete_next_retry_at: nextRetry,
      cancel_delete_error: existing.cancel_delete_error || `enfileirado: ${args.reason}`,
    });
  }
  const res = await supabaseRest('subscriptions', {
    service: true,
    method: 'POST',
    body: {
      owner_id: args.ownerId,
      asaas_customer_id: args.asaasCustomerId || '',
      asaas_subscription_id: args.asaasSubscriptionId,
      plan: args.plan === 'premium' ? 'premium' : 'profissional',
      value_cents: args.valueCents > 0 ? args.valueCents : 1990,
      cycle: 'MONTHLY',
      status: 'cancelada_programada',
      cancel_at_period_end: true,
      cancel_delete_attempts: 0,
      cancel_delete_next_retry_at: whenIso,
      cancel_delete_error: `enfileirado: ${args.reason}`,
    },
  });
  return res.ok;
}

/**
 * Tenta o DELETE de uma linha da fila. Sucesso confirmado: linha vira
 * 'cancelada', fila limpa. Falha: attempts+1, próximo retry com
 * backoff, erro gravado e alerta (na 3ª falha e a cada 5 depois).
 */
export async function attemptSubscriptionDelete(
  row: SubscriptionRow
): Promise<{ deleted: boolean; error?: string }> {
  const result = await deleteAsaasSubscriptionConfirmed(row.asaas_subscription_id);
  const nowIso = new Date().toISOString();
  if (result.confirmed) {
    await patchSubscriptionRow(row.id, {
      status: 'cancelada',
      canceled_at: nowIso,
      cancel_at_period_end: false,
      cancel_delete_next_retry_at: null,
      cancel_delete_error: null,
    });
    return { deleted: true };
  }
  const attempts = (row.cancel_delete_attempts || 0) + 1;
  await patchSubscriptionRow(row.id, {
    cancel_delete_attempts: attempts,
    cancel_delete_next_retry_at: new Date(Date.now() + backoffMs(attempts)).toISOString(),
    cancel_delete_error: result.error || 'DELETE não confirmado na Asaas',
  });
  if (attempts === 3 || attempts % 5 === 0) {
    await createBillingAlert(
      row.owner_id,
      'cancel_delete_failed',
      `DELETE da assinatura ${row.asaas_subscription_id} não confirmado após ${attempts} tentativas: ${result.error || 'erro'}`,
      { asaasSubscriptionId: row.asaas_subscription_id, attempts }
    );
  }
  return { deleted: false, error: result.error };
}

/** Processa a fila vencida (scheduler/worker). Limite por rodada. */
export async function processCancelQueue(limit = 50): Promise<{
  attempted: number;
  deleted: number;
  failed: number;
}> {
  const nowIso = new Date().toISOString();
  const res = await supabaseRest<SubscriptionRow[]>('subscriptions', {
    service: true,
    query:
      `select=*&cancel_delete_next_retry_at=not.is.null` +
      `&cancel_delete_next_retry_at=lte.${encodeURIComponent(nowIso)}` +
      `&status=neq.cancelada&order=cancel_delete_next_retry_at.asc&limit=${limit}`,
  });
  const rows = res.ok && res.data ? res.data : [];
  let deleted = 0;
  let failed = 0;
  for (const row of rows) {
    const outcome = await attemptSubscriptionDelete(row);
    if (outcome.deleted) deleted += 1;
    else failed += 1;
  }
  return { attempted: rows.length, deleted, failed };
}
