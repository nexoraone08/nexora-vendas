// Edge Function: asaas-webhook (v8.7) — recebe eventos da Asaas.
// v8.7: evento duplicado também acorda o worker (a fila pode ter
// pendentes esperando varredura).
// v7.5 (2026-12-12): comparação do token tolerante a espaços/quebras de
// linha nas pontas (trim nos dois lados) + diagnóstico seguro no 401
// (só boolean/comprimentos, nunca o valor). O comentário de versão
// também força o deploy a reconhecer mudança e renovar o ambiente
// (deploy com "No change found" pode não renovar segredos).
// ---------------------------------------------------------------------------
// Correção C1 — a regra central: GRAVAR o evento ANTES de responder 200,
// e NÃO processar o plano nesta função. O processamento é do asaas-worker,
// em segundo plano, a partir da fila persistente (billing_events).
//
// Ordem exata:
//  1. Validar o token (header `asaas-access-token` vs segredo
//     ASAAS_WEBHOOK_TOKEN). Sem token válido -> 401, sem tocar no banco.
//     NUNCA usar a API key da Asaas como token de webhook.
//  2. Gravar o evento em billing_events (asaas_event_id único,
//     status='recebido'). Se já existir -> reenvio: responde 200 sem efeito.
//  3. Responder HTTP 200 rápido.
//  4. Acordar o worker (fire-and-forget, sem bloquear a resposta).
// Se cair depois do 200, o evento já está gravado: o worker processa depois.

import {
  bearerToken,
  env,
  errorResponse,
  handleCorsPreflight,
  jsonResponse,
  supabaseRest,
  timingSafeEqual,
} from '../_shared/asaas.ts';

// Deno / Edge Runtime: waitUntil permite trabalho em segundo plano após a
// resposta. Declarado de forma defensiva para não quebrar fora do runtime.
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

type AsaasEventPayload = {
  id?: string;
  event?: string;
  dateCreated?: string;
  subscription?: { id?: string; customer?: string };
  payment?: { id?: string; customer?: string; subscription?: string };
  checkout?: { id?: string; customer?: string };
  customer?: string;
};

function eventOwnerHints(payload: AsaasEventPayload): {
  customerId: string | null;
  subscriptionId: string | null;
  resourceId: string | null;
  resourceType: string;
} {
  const subscriptionId =
    payload.subscription?.id || payload.payment?.subscription || null;
  const customerId =
    payload.subscription?.customer ||
    payload.payment?.customer ||
    payload.checkout?.customer ||
    (typeof payload.customer === 'string' ? payload.customer : null);
  const resourceId =
    payload.payment?.id || payload.subscription?.id || payload.checkout?.id || null;
  const resourceType = payload.payment
    ? 'payment'
    : payload.subscription
      ? 'subscription'
      : 'checkout';
  return { customerId, subscriptionId, resourceId, resourceType };
}

async function triggerWorker(): Promise<void> {
  const url = env('SUPABASE_URL');
  const internalToken = env('ASAAS_INTERNAL_TOKEN');
  if (!url || !internalToken) return; // Sem segredo interno, o worker varre por conta própria.
  try {
    await fetch(`${url}/functions/v1/asaas-worker`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-token': internalToken,
      },
      body: JSON.stringify({ trigger: 'webhook' }),
    });
  } catch {
    // Falha ao acordar o worker não é erro do webhook: o evento já está
    // gravado e o worker o processa na próxima varredura.
  }
}

Deno.serve(async (req: Request) => {
  // CORS (v7.1): responder ao preflight OPTIONS antes de qualquer
  // verificação (método, auth, token). Sem isto o navegador bloqueia
  // a chamada do app e o supabase-js devolve FunctionsFetchError.
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return errorResponse('Método não permitido.', 405);

  // 1) Validar o token ANTES de qualquer coisa.
  // v7.5: trim() nos dois lados — valor colado no painel pode trazer
  // espaço/quebra de linha nas pontas. Token vazio continua 401.
  // O valor do token NUNCA é logado nem devolvido.
  const token = (req.headers.get('asaas-access-token') || '').trim();
  const expected = env('ASAAS_WEBHOOK_TOKEN').trim();
  if (!expected || !token || !timingSafeEqual(token, expected)) {
    // Diagnóstico seguro: só metadados não sensíveis (configurado?
    // comprimentos após trim). Nunca valor, prefixo, sufixo ou hash.
    return jsonResponse(
      {
        ok: false,
        error: 'Token do webhook inválido.',
        code: 'invalid-webhook-token',
        secretConfigured: expected.length > 0,
        expectedLength: expected.length,
        receivedLength: token.length,
      },
      401,
    );
  }

  let payload: AsaasEventPayload;
  try {
    payload = (await req.json()) as AsaasEventPayload;
  } catch {
    return errorResponse('Corpo do webhook inválido.', 400);
  }
  const eventId = typeof payload.id === 'string' ? payload.id : '';
  const event = typeof payload.event === 'string' ? payload.event : '';
  if (!eventId || !event) {
    return errorResponse('Evento sem id ou sem nome.', 400);
  }

  // 2) Gravar o evento (idempotente). Se já existir, é reenvio: 200 sem efeito.
  const existing = await supabaseRest<Array<{ id: string }>>('billing_events', {
    service: true,
    query: `select=id&asaas_event_id=eq.${encodeURIComponent(eventId)}&limit=1`,
  });
  if (existing.ok && existing.data && existing.data.length > 0) {
    // Duplicado: sem efeito no plano, mas acorda o worker — pode haver
    // eventos pendentes na fila esperando a varredura.
    try {
      const p = triggerWorker();
      if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(p);
      else void p;
    } catch {
      // ignora
    }
    return jsonResponse({ ok: true, duplicate: true });
  }

  const hints = eventOwnerHints(payload);
  const inserted = await supabaseRest('billing_events', {
    service: true,
    method: 'POST',
    ignoreDuplicates: true,
    returnRepresentation: true,
    body: {
      asaas_event_id: eventId,
      event,
      resource_type: hints.resourceType,
      resource_id: hints.resourceId,
      asaas_customer_id: hints.customerId,
      asaas_subscription_id: hints.subscriptionId,
      payload,
      status: 'recebido',
      attempts: 0,
      event_date: payload.dateCreated || null,
    },
  });
  if (!inserted.ok) {
    // Conflito de id único = outro processo gravou primeiro: trata como duplicado.
    if (inserted.status === 409) {
      try {
        const p = triggerWorker();
        if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(p);
        else void p;
      } catch {
        // ignora
      }
      return jsonResponse({ ok: true, duplicate: true });
    }
    return errorResponse('Não consegui gravar o evento: ' + (inserted.error || 'erro'), 500);
  }

  // 3) Responder 200 rápido — sem processar o plano aqui.
  // 4) Acordar o worker em segundo plano (não bloqueia a resposta).
  try {
    const p = triggerWorker();
    if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(p);
    else void p;
  } catch {
    // Ignora: o worker varre os pendentes mesmo sem o gatilho.
  }
  return jsonResponse({ ok: true, received: true });
});
