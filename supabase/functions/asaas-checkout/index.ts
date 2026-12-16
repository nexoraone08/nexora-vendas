// Edge Function: asaas-checkout (v8.7, Etapa 4) — Checkout recorrente Asaas.
// ---------------------------------------------------------------------------
// Quem chama: o app (usuário logado). O usuário vem do JWT validado,
// nunca do corpo. Anti-dupla-assinatura (auditoria C4):
//  1. Reconciliação rápida (gratuito/inadimplente/cancelado/trial e
//     sempre que houver customer): ACTIVE perdida na Asaas é adotada e
//     a guarda passa a bloquear — nunca uma segunda recorrente.
//  2. checkoutGuard puro (planLogic): already-active / cancel-scheduled /
//     overdue / use-change-plan / upgrade só com intenção registrada.
//  3. Consulta à Asaas antes de criar, quando houver customer: lista as
//     ACTIVE do customer; extra é enfileirada para DELETE + alerta.
//  4. Trava checkout_sessions (um aberto por dono, índice único parcial)
//     inserida ANTES de chamar a Asaas. Conflito: mesmo plano devolve o
//     link existente; plano diferente cancela o anterior na Asaas
//     (POST /checkouts/{id}/cancel) e cria novo. minutesToExpire=60.
//  5. Falha de service_role = 500 claro, sem checkout órfão: se gravar
//     o id falhar, o Checkout é cancelado na Asaas. SEM fallback com o
//     JWT do usuário (morto desde a segurança v8.6).
// Checkout SEM customer/customerData (T17): CPF/CNPJ, telefone e
// endereço são preenchidos na página hospedada da Asaas. O plano só
// sobe com PAYMENT_CONFIRMED (worker) — nunca aqui.

import {
  asaasEnvLabel,
  asaasFetch,
  bearerToken,
  cancelAsaasCheckout,
  createAsaasCustomer,
  createAsaasSubscription,
  createBillingAlert,
  deleteAsaasSubscriptionConfirmed,
  errorResponse,
  getUserFromJwt,
  handleCorsPreflight,
  jsonResponse,
  listPaymentsBySubscription,
  listSubscriptionsByCustomer,
  supabaseRest,
  todayDate,
  toCents,
} from '../_shared/asaas.ts';
import { enqueueSubscriptionCancel } from '../_shared/cancelQueue.ts';
import {
  loadProfile,
  patchProfile,
  profileToState,
} from '../_shared/profileState.ts';
import { reconcileOwner } from '../_shared/reconcile.ts';
import {
  checkoutGuard,
  isValidCpfCnpj,
  normalizeDocument,
  PLAN_PRICES_CENTS,
  planFromValueCents,
} from '../_shared/planLogic.ts';
import {
  checkoutItemDescription,
  checkoutItemName,
} from '../_shared/checkoutItem.ts';

type AsaasCheckout = { id: string; link?: string; checkoutUrl?: string; url?: string };

type CheckoutSessionRow = {
  id: string;
  owner_id: string;
  plan: string;
  purpose: string;
  replaces_subscription_id: string | null;
  asaas_checkout_id: string | null;
  checkout_url: string | null;
  status: string;
  expires_at: string | null;
  billing_type: string | null;
  asaas_subscription_id: string | null;
  asaas_customer_id: string | null;
};

const PLAN_LABELS: Record<string, string> = {
  profissional: 'Profissional',
  premium: 'Premium',
};

const FALLBACK_RETURN_ORIGIN = 'https://app.nexora-vendas.com.br';

function safeHttpsOrigin(candidate: unknown): string | null {
  if (typeof candidate !== 'string' || !candidate) return null;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function buildCallback(returnUrl: unknown, originHeader: string | null) {
  const origin =
    safeHttpsOrigin(returnUrl) || safeHttpsOrigin(originHeader) || FALLBACK_RETURN_ORIGIN;
  return {
    successUrl: `${origin}/?checkout=sucesso`,
    cancelUrl: `${origin}/?checkout=cancelado`,
    expiredUrl: `${origin}/?checkout=expirado`,
  };
}

function checkoutLinkFromId(id: string): string {
  const host = asaasEnvLabel() === 'production' ? 'asaas.com' : 'sandbox.asaas.com';
  return `https://${host}/checkoutSession/show?id=${encodeURIComponent(id)}`;
}

async function loadOpenSession(ownerId: string): Promise<CheckoutSessionRow | null> {
  const res = await supabaseRest<CheckoutSessionRow[]>('checkout_sessions', {
    service: true,
    query: `select=*&owner_id=eq.${ownerId}&status=eq.aberto&order=created_at.desc&limit=1`,
  });
  return res.ok && res.data && res.data[0] ? res.data[0] : null;
}

async function closeSession(
  sessionId: string,
  status: string,
  extra: Record<string, unknown> = {}
): Promise<void> {
  await supabaseRest('checkout_sessions', {
    service: true,
    method: 'PATCH',
    query: `id=eq.${sessionId}`,
    body: { status, closed_at: new Date().toISOString(), ...extra },
  });
}

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return errorResponse('Método não permitido.', 405);

  const jwt = bearerToken(req);
  const user = await getUserFromJwt(jwt);
  if (!user) return errorResponse('Faça login na sua conta para continuar.', 401, 'not-logged-in');

  let body: {
    plan?: unknown;
    returnUrl?: unknown;
    paymentMethod?: unknown;
    payerName?: unknown;
    payerDocument?: unknown;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return errorResponse('Corpo da requisição inválido.', 400);
  }
  const plan = body.plan === 'profissional' || body.plan === 'premium' ? body.plan : null;
  if (!plan) return errorResponse('Informe o plano: profissional ou premium.', 400);
  const paymentMethod = body.paymentMethod === 'pix' ? 'pix' : 'card';
  const billingType = paymentMethod === 'pix' ? 'PIX' : 'CREDIT_CARD';
  // Pix (v8.9): nome + CPF/CNPJ só para criar o cliente na Asaas.
  // O documento NÃO é gravado no banco nem em log.
  const payerName = typeof body.payerName === 'string' ? body.payerName.trim() : '';
  const payerDocument = normalizeDocument(body.payerDocument);
  if (paymentMethod === 'pix') {
    if (payerName.length < 3) {
      return errorResponse('Informe o nome completo do pagador para assinar por Pix.', 400, 'pix-payer-name-required');
    }
    if (!isValidCpfCnpj(payerDocument)) {
      return errorResponse('CPF/CNPJ inválido. Confira os números e tente de novo.', 400, 'pix-document-invalid');
    }
  }

  const loaded = await loadProfile(user.id);
  if (!loaded.backendOk) {
    return errorResponse(
      'Serviço de cobrança indisponível no momento (falha ao ler sua conta). Tente de novo em alguns minutos.',
      500,
      'billing-backend-unavailable'
    );
  }
  if (!loaded.profile) {
    return errorResponse('Perfil não encontrado. Crie a conta na nuvem primeiro.', 404);
  }
  let profile = loaded.profile;
  let state = profileToState(profile);

  // 1) Reconciliação rápida antes de criar: quem está sem plano pago (ou
  //    já tem customer) pode ter uma ACTIVE perdida na Asaas; ela é
  //    adotada e a guarda abaixo bloqueia a duplicidade.
  const needsReconcile =
    state.planStatus === 'gratuito' ||
    state.planStatus === 'inadimplente' ||
    state.planStatus === 'cancelado' ||
    state.planStatus === 'trial' ||
    Boolean(profile.asaas_customer_id);
  if (needsReconcile) {
    await reconcileOwner(profile);
    const reloaded = await loadProfile(user.id);
    if (reloaded.profile) {
      profile = reloaded.profile;
      state = profileToState(profile);
    }
  }

  // 2) Guarda anti-dupla-assinatura.
  const guard = checkoutGuard(state, plan, {
    linkedSubscriptionId: profile.asaas_subscription_id,
  });
  if (!guard.allowed) {
    return jsonResponse(
      { ok: false, error: guard.message, code: guard.code, action: guard.action || null },
      409
    );
  }
  let purpose = guard.purpose;
  let replacesSubscriptionId =
    purpose === 'upgrade' ? profile.asaas_subscription_id : null;

  // Pix aguardando pagamento: mesma fatura, nunca uma segunda assinatura.
  const earlyOpen = await loadOpenSession(user.id);
  if (
    earlyOpen &&
    earlyOpen.plan === plan &&
    (earlyOpen.billing_type || 'CREDIT_CARD') === billingType &&
    earlyOpen.checkout_url &&
    earlyOpen.expires_at &&
    new Date(earlyOpen.expires_at).getTime() > Date.now()
  ) {
    return jsonResponse({
      ok: true,
      checkoutUrl: earlyOpen.checkout_url,
      checkoutId: earlyOpen.asaas_checkout_id,
      subscriptionId: earlyOpen.asaas_subscription_id,
      plan,
      purpose: earlyOpen.purpose,
      paymentMethod,
      reused: true,
      note:
        paymentMethod === 'pix'
          ? 'Você já tem uma cobrança Pix aguardando pagamento para este plano; reutilizei a mesma fatura.'
          : 'Você já tinha um pagamento aberto para este plano; reutilizei o mesmo link.',
    });
  }

  // 3) Consulta à Asaas antes de criar, quando houver customer: no
  //    máximo uma ACTIVE por dono.
  if (profile.asaas_customer_id) {
    const actives = await listSubscriptionsByCustomer(profile.asaas_customer_id);
    if (!actives.ok) {
      return errorResponse(
        'Não consegui conferir suas assinaturas na Asaas agora. Tente de novo em alguns minutos para não correr risco de cobrança dupla.',
        502,
        'asaas-unavailable'
      );
    }
    const activeSubs = actives.data.filter((s) => s.status === 'ACTIVE');
    if (purpose === 'new' && activeSubs.length > 0) {
      // Já existe assinatura ACTIVE na Asaas (confirmada ou aguardando
      // confirmação): nunca criar uma segunda recorrente por cima.
      await reconcileOwner(profile);
      return errorResponse(
        'Já existe uma assinatura ativa na Asaas para a sua conta (pode estar aguardando a confirmação do pagamento). Use "Atualizar status" em Planos para conferir antes de assinar de novo.',
        409,
        'already-active'
      );
    }
    const unexpected = activeSubs.filter(
      (s) => s.id !== profile.asaas_subscription_id
    );
    if (unexpected.length > 0) {
      // ACTIVE que o banco não conhecia como vinculada: adota via
      // reconciliação, enfileira extras e bloqueia este Checkout.
      const openSession = await loadOpenSession(user.id);
      for (const extra of unexpected) {
        if (purpose === 'upgrade' && activeSubs.length === 1) break;
        // A2: assinatura de checkout/upgrade aberto (ex.: upgrade Pix
        // aguardando pagamento) nunca é enfileirada para DELETE aqui;
        // a troca intencional de plano é tratada na trava de sessão.
        if (openSession && openSession.status === 'aberto') {
          if (
            !openSession.asaas_subscription_id ||
            openSession.asaas_subscription_id === extra.id
          ) {
            continue;
          }
        }
        await enqueueSubscriptionCancel({
          ownerId: user.id,
          asaasSubscriptionId: extra.id,
          asaasCustomerId: extra.customer,
          plan: planFromValueCents(toCents(extra.value)) || 'profissional',
          valueCents: toCents(extra.value),
          reason: 'ACTIVE extra descoberta antes do Checkout',
        });
        await createBillingAlert(
          user.id,
          'extra_active_subscription',
          `ACTIVE ${extra.id} não vinculada descoberta antes do Checkout; DELETE enfileirado.`,
          { asaasSubscriptionId: extra.id }
        );
      }
      await reconcileOwner(profile);
      const reloaded = await loadProfile(user.id);
      if (reloaded.profile) {
        profile = reloaded.profile;
        state = profileToState(profile);
      }
      const reguard = checkoutGuard(state, plan, {
        linkedSubscriptionId: profile.asaas_subscription_id,
      });
      if (!reguard.allowed) {
        return jsonResponse(
          { ok: false, error: reguard.message, code: reguard.code, action: reguard.action || null },
          409
        );
      }
      // A reconciliação pode ter adotado a assinatura real: a intenção
      // registrada passa a ser a da guarda reavaliada.
      purpose = reguard.purpose;
      replacesSubscriptionId =
        purpose === 'upgrade' ? profile.asaas_subscription_id : null;
      if (activeSubs.some((s) => s.id !== profile.asaas_subscription_id) && purpose !== 'upgrade') {
        return errorResponse(
          'Encontrei uma assinatura ativa na Asaas para a sua conta e já alinhei o cadastro. Use "Atualizar status" em Planos para conferir antes de assinar de novo.',
          409,
          'already-active'
        );
      }
    }
  }

  // 4) Trava: um Checkout aberto por dono, inserido ANTES da Asaas.
  const expiresAt = new Date(Date.now() + (paymentMethod === 'pix' ? 30 * 24 : 1) * 60 * 60 * 1000).toISOString();
  let session: CheckoutSessionRow | null = null;
  for (let attempt = 0; attempt < 3 && !session; attempt++) {
    const sessionBody: Record<string, unknown> = {
      owner_id: user.id,
      plan,
      purpose,
      replaces_subscription_id: replacesSubscriptionId,
      billing_type: billingType,
      status: 'aberto',
      expires_at: expiresAt,
    };
    let inserted = await supabaseRest<CheckoutSessionRow[]>('checkout_sessions', {
      service: true,
      method: 'POST',
      returnRepresentation: true,
      body: sessionBody,
    });
    if (!inserted.ok && inserted.status !== 409) {
      // Banco sem a migração Pix v8.9: tenta sem billing_type antes de
      // declarar o serviço indisponível (a migração continua necessária
      // para registrar o meio; ver docs/migracao-pix-v8-9.sql).
      const { billing_type: _ignorado, ...semBillingType } = sessionBody;
      inserted = await supabaseRest<CheckoutSessionRow[]>('checkout_sessions', {
        service: true,
        method: 'POST',
        returnRepresentation: true,
        body: semBillingType,
      });
    }
    if (inserted.ok && inserted.data && inserted.data[0]) {
      session = inserted.data[0];
      break;
    }
    if (!inserted.ok && inserted.status !== 409) {
      return errorResponse(
        'Serviço de cobrança indisponível no momento (falha ao registrar o pagamento). Tente de novo em alguns minutos.',
        500,
        'billing-backend-unavailable'
      );
    }
    // Conflito da trava: já existe um Checkout aberto.
    const open = await loadOpenSession(user.id);
    if (!open) continue; // fechou entre a tentativa e a leitura: tenta de novo
    const openExpired =
      !open.expires_at || new Date(open.expires_at).getTime() <= Date.now();
    if (openExpired) {
      await closeSession(open.id, 'expirado');
      continue;
    }
    if (open.plan === plan && (open.billing_type || 'CREDIT_CARD') === billingType && open.checkout_url) {
      // Mesmo plano: devolve o link existente (nada de segundo Checkout).
      return jsonResponse({
        ok: true,
        checkoutUrl: open.checkout_url,
        checkoutId: open.asaas_checkout_id,
        plan,
        purpose: open.purpose,
        paymentMethod,
        subscriptionId: open.asaas_subscription_id,
        reused: true,
        note: 'Você já tinha um pagamento aberto para este plano; reutilizei o mesmo link.',
      });
    }
    // Plano diferente (ou link ainda não gravado): cancela o anterior
    // na Asaas e fecha a trava para criar o novo.
    if (open.asaas_subscription_id) {
      const deleted = await deleteAsaasSubscriptionConfirmed(open.asaas_subscription_id);
      if (!deleted.confirmed) {
        return errorResponse(
          'Já existe uma assinatura aguardando pagamento e não consegui encerrá-la para trocar. Use "Atualizar status" em Planos.',
          409,
          'checkout-in-progress'
        );
      }
    } else if (open.asaas_checkout_id) {
      await cancelAsaasCheckout(open.asaas_checkout_id);
    }
    await closeSession(open.id, 'substituido');
  }
  if (!session) {
    return errorResponse(
      'Já existe um pagamento em andamento para a sua conta. Aguarde alguns minutos ou use "Atualizar status" em Planos.',
      409,
      'checkout-in-progress'
    );
  }

  // 5a) Pix (v8.9): cliente + assinatura billingType=PIX na Asaas.
  // O plano NÃO sobe aqui: só no PAYMENT_RECEIVED (worker).
  if (paymentMethod === 'pix') {
    let customerId = profile.asaas_customer_id;
    if (!customerId) {
      const customer = await createAsaasCustomer({
        name: payerName,
        cpfCnpj: payerDocument,
        ...(user.email ? { email: user.email } : {}),
        externalReference: user.id,
      });
      if (!customer.ok || !customer.data.id) {
        await closeSession(session.id, 'falhou');
        return errorResponse(
          'A Asaas não aceitou os dados do pagador: ' + (customer.ok ? 'resposta sem cliente' : customer.error),
          422,
          'pix-customer-rejected'
        );
      }
      customerId = customer.data.id;
      const savedCustomer = await patchProfile(user.id, {
        asaas_customer_id: customerId,
      });
      if (!savedCustomer) {
        await closeSession(session.id, 'falhou');
        return errorResponse(
          'Serviço de cobrança indisponível no momento (falha ao registrar o cliente). Nenhuma assinatura foi criada; tente de novo.',
          500,
          'billing-backend-unavailable'
        );
      }
    }
    const subscription = await createAsaasSubscription({
      customer: customerId,
      billingType: 'PIX',
      cycle: 'MONTHLY',
      value: PLAN_PRICES_CENTS[plan] / 100,
      nextDueDate: todayDate(),
      description: checkoutItemDescription(PLAN_LABELS[plan]),
      externalReference: user.id,
    });
    if (!subscription.ok || !subscription.data.id) {
      await closeSession(session.id, 'falhou');
      return errorResponse(
        'Não consegui criar a assinatura Pix na Asaas: ' +
          (subscription.ok ? 'resposta sem assinatura' : subscription.error),
        502,
        'asaas-unavailable'
      );
    }
    const subscriptionId = subscription.data.id;
    const payments = await listPaymentsBySubscription(subscriptionId);
    const firstCharge = payments.ok
      ? payments.data
          .filter((pay) => pay.invoiceUrl && pay.status !== 'RECEIVED' && pay.status !== 'CONFIRMED')
          .sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''))[0]
      : undefined;
    if (!firstCharge?.invoiceUrl) {
      await deleteAsaasSubscriptionConfirmed(subscriptionId);
      await closeSession(session.id, 'falhou');
      return errorResponse(
        'A Asaas criou a assinatura, mas não devolveu a fatura Pix. Encerrei essa assinatura para não gerar cobrança órfã; tente de novo.',
        502,
        'asaas-unavailable'
      );
    }
    let sessionSaved = await supabaseRest('checkout_sessions', {
      service: true,
      method: 'PATCH',
      query: `id=eq.${session.id}`,
      body: {
        asaas_subscription_id: subscriptionId,
        asaas_customer_id: customerId,
        checkout_url: firstCharge.invoiceUrl,
      },
    });
    if (!sessionSaved.ok) {
      // Sem a coluna asaas_subscription_id (migração Pix pendente):
      // grava ao menos cliente + fatura para a trava reutilizar o link.
      sessionSaved = await supabaseRest('checkout_sessions', {
        service: true,
        method: 'PATCH',
        query: `id=eq.${session.id}`,
        body: {
          asaas_customer_id: customerId,
          checkout_url: firstCharge.invoiceUrl,
        },
      });
    }
    // Assinatura nova: vincula já (aguardando pagamento). Upgrade: o
    // vínculo só troca após o pagamento (sessão purpose=upgrade).
    const profileSaved = sessionSaved.ok
      ? purpose === 'new'
        ? await patchProfile(user.id, {
            asaas_customer_id: customerId,
            asaas_subscription_id: subscriptionId,
            billing_type: 'PIX',
          })
        : await patchProfile(user.id, { asaas_customer_id: customerId })
      : false;
    if (!sessionSaved.ok || !profileSaved) {
      await deleteAsaasSubscriptionConfirmed(subscriptionId);
      await closeSession(session.id, 'falhou');
      return errorResponse(
        'Serviço de cobrança indisponível no momento (falha ao registrar o pagamento). A assinatura Pix foi encerrada; tente de novo.',
        500,
        'billing-backend-unavailable'
      );
    }
    return jsonResponse({
      ok: true,
      checkoutUrl: firstCharge.invoiceUrl,
      checkoutId: null,
      subscriptionId,
      plan,
      purpose,
      paymentMethod: 'pix',
      note:
        'Fatura Pix aberta na página da Asaas. Pague o QR Code por lá: o plano é liberado quando o Pix for recebido. Todo mês uma nova cobrança Pix é gerada e você paga o QR de novo — não é débito automático.',
    });
  }

  // 5) Cria o Checkout recorrente na Asaas (sem customer/customerData).
  const value = PLAN_PRICES_CENTS[plan] / 100;
  const description = checkoutItemDescription(PLAN_LABELS[plan]);
  const checkoutBody: Record<string, unknown> = {
    billingTypes: ['CREDIT_CARD'],
    chargeTypes: ['RECURRENT'],
    externalReference: user.id,
    minutesToExpire: 60,
    callback: buildCallback(body.returnUrl, req.headers.get('origin')),
    items: [
      {
        // Limite da Asaas: name com no máximo 30 caracteres (v8.8.3).
        name: checkoutItemName(PLAN_LABELS[plan]),
        description,
        quantity: 1,
        value,
      },
    ],
    subscription: {
      cycle: 'MONTHLY',
      nextDueDate: todayDate(),
    },
  };
  const checkout = await asaasFetch<AsaasCheckout>('/checkouts', 'POST', checkoutBody);
  if (!checkout.ok) {
    await closeSession(session.id, 'falhou');
    return errorResponse('Não consegui criar o pagamento na Asaas: ' + checkout.error, 502);
  }
  const checkoutUrl =
    checkout.data.link ||
    checkout.data.checkoutUrl ||
    checkout.data.url ||
    (checkout.data.id ? checkoutLinkFromId(checkout.data.id) : null);
  if (!checkoutUrl || !checkout.data.id) {
    if (checkout.data.id) await cancelAsaasCheckout(checkout.data.id);
    await closeSession(session.id, 'falhou');
    return errorResponse('A Asaas não devolveu a URL do Checkout. Tente de novo.', 502);
  }

  // 6) Grava id/link na trava e no profile (compatibilidade de resolução
  //    do dono). Se gravar falhar, cancela na Asaas: sem checkout órfão.
  const sessionSaved = await supabaseRest('checkout_sessions', {
    service: true,
    method: 'PATCH',
    query: `id=eq.${session.id}`,
    body: { asaas_checkout_id: checkout.data.id, checkout_url: checkoutUrl },
  });
  const profileSaved = sessionSaved.ok
    ? await patchProfile(user.id, { asaas_checkout_id: checkout.data.id })
    : false;
  if (!sessionSaved.ok || !profileSaved) {
    await cancelAsaasCheckout(checkout.data.id);
    await closeSession(session.id, 'falhou');
    return errorResponse(
      'Serviço de cobrança indisponível no momento (falha ao registrar o pagamento). Nenhuma cobrança foi criada; tente de novo em alguns minutos.',
      500,
      'billing-backend-unavailable'
    );
  }

  return jsonResponse({
    ok: true,
    checkoutUrl,
    checkoutId: checkout.data.id,
    plan,
    purpose,
    paymentMethod: 'card',
    note:
      purpose === 'upgrade'
        ? 'Upgrade: o valor cheio do novo plano é cobrado agora, a assinatura anterior é cancelada após a confirmação e não há desconto proporcional (pró-rata) do período já pago.'
        : 'Conclua o pagamento na página da Asaas. O plano é liberado automaticamente quando o pagamento for confirmado.',
  });
});
