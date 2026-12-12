// Edge Function: asaas-checkout (v7.4) — cria o Checkout recorrente Asaas.
// ---------------------------------------------------------------------------
// Quem chama: o app (usuário logado, via supabase.functions.invoke).
// O que faz: valida o JWT, verifica se já existe assinatura ativa do mesmo
// plano (anti-duplicidade) e cria o Checkout RECURRENT (só cartão de
// crédito) SEM customer e SEM customerData. Devolve SÓ a URL do Checkout
// — nunca a chave da Asaas, nunca dados do cartão.
// T17 validado em sandbox 2026-12-12: customer pré-criado só com
// nome+e-mail é RECUSADO no POST /checkouts ("O campo phone/cpfCnpj/
// address/addressNumber/postalCode/province/city deve existir para o
// customer informado") — o Checkout hospedado NÃO completa os dados de
// um customer informado incompleto. Sem customer/customerData, o
// pagador preenche CPF/CNPJ, telefone e endereço na própria página da
// Asaas (customerData é opcional na documentação oficial). CPF/CNPJ
// nunca passa pelo NEXORA nem é armazenado (decisão 4 mantida).
// O vínculo usuário<->assinatura é feito pelo worker via
// externalReference (= user.id), asaas_checkout_id salvo no profile e
// os ids que a Asaas devolve nos webhooks. O plano só sobe com
// PAYMENT_CONFIRMED (webhook) — nunca aqui.

import {
  asaasEnvLabel,
  asaasFetch,
  bearerToken,
  errorResponse,
  getUserFromJwt,
  handleCorsPreflight,
  jsonResponse,
  supabaseRest,
  todayDate,
} from '../_shared/asaas.ts';
import { PLAN_PRICES_CENTS } from '../_shared/planLogic.ts';

type ProfileRow = {
  id: string;
  plan: string;
  plan_status: string | null;
};

type AsaasCheckout = { id: string; link?: string; checkoutUrl?: string; url?: string };

const PLAN_LABELS: Record<string, string> = {
  profissional: 'Profissional',
  premium: 'Premium',
};


// v7.3: callback é OBRIGATÓRIO no POST /checkouts (documentação oficial
// Asaas), assim como items. A origem de retorno só é aceita se for https
// válida e sem credenciais; senão usa o header Origin (https); senão um
// fallback https fixo (trocar pelo domínio real em produção).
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

// Link do Checkout (documentação oficial Asaas, "Checkout link and
// customer redirection"): a criação devolve o id e o link é
// https://asaas.com/checkoutSession/show?id=<id> em produção;
// em sandbox, o mesmo caminho no host sandbox.asaas.com.
function checkoutLinkFromId(id: string): string {
  const host = asaasEnvLabel() === 'production' ? 'asaas.com' : 'sandbox.asaas.com';
  return `https://${host}/checkoutSession/show?id=${encodeURIComponent(id)}`;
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

  let body: { plan?: unknown; returnUrl?: unknown } = {};
  try {
    body = (await req.json()) as { plan?: unknown; returnUrl?: unknown };
  } catch {
    return errorResponse('Corpo da requisição inválido.', 400);
  }
  const plan = body.plan === 'profissional' || body.plan === 'premium' ? body.plan : null;
  if (!plan) return errorResponse('Informe o plano: profissional ou premium.', 400);

  // Lê o perfil do usuário (service_role dentro da função autenticada;
  // o usuário já foi validado pelo JWT e só age sobre a própria linha).
  // Correção v7.2: se a leitura com service_role falhar (projeto sem
  // chave legada — ver _shared/asaas.ts), tenta com o JWT do próprio
  // usuário, que passa pelo RLS da própria linha de profiles.
  const profileQuery =
    `select=id,plan,plan_status&id=eq.${user.id}`;
  const profileRes = await supabaseRest<ProfileRow[]>('profiles', {
    service: true,
    query: profileQuery,
  });
  let profile = profileRes.ok && profileRes.data && profileRes.data[0] ? profileRes.data[0] : null;
  if (!profile) {
    const userRes = await supabaseRest<ProfileRow[]>('profiles', { query: profileQuery, jwt });
    profile = userRes.ok && userRes.data && userRes.data[0] ? userRes.data[0] : null;
  }
  if (!profile) {
    return errorResponse('Perfil não encontrado. Crie a conta na nuvem primeiro.', 404);
  }

  // Anti-duplicidade: mesmo plano já ativo -> não cria outra assinatura.
  if (profile.plan === plan && profile.plan_status === 'ativo') {
    return errorResponse('Este plano já está ativo na sua conta.', 409, 'already-active');
  }

  const value = PLAN_PRICES_CENTS[plan] / 100; // Asaas recebe reais (19.90 / 29.90)
  const description = `NEXORA VENDAS — Plano ${PLAN_LABELS[plan]} (mensal)`;

  // 1) SEM customer pré-criado e SEM customerData (v7.4/T17, ver
  //    cabeçalho): mesmo que profile.asaas_customer_id exista de uma
  //    tentativa antiga, ele é IGNORADO aqui (não apagamos coluna nem
  //    dado); o pagador preenche os dados na página da Asaas.

  // 2) Checkout recorrente (só cartão de crédito na v7.1).
  // v7.3 (erro real em sandbox 2026-12-12: "O campo 'items' é
  // obrigatório"): a documentação oficial exige items e callback no
  // POST /checkouts; o valor vai em items (reais), e subscription só
  // leva cycle + nextDueDate.
  const checkoutBody: Record<string, unknown> = {
    billingTypes: ['CREDIT_CARD'],
    chargeTypes: ['RECURRENT'],
    externalReference: user.id,
    minutesToExpire: 1440,
    callback: buildCallback(body.returnUrl, req.headers.get('origin')),
    items: [
      {
        name: `NEXORA VENDAS — Plano ${PLAN_LABELS[plan]}`,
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
    return errorResponse('Não consegui criar o pagamento na Asaas: ' + checkout.error, 502);
  }
  const checkoutUrl =
    checkout.data.link ||
    checkout.data.checkoutUrl ||
    checkout.data.url ||
    (checkout.data.id ? checkoutLinkFromId(checkout.data.id) : null);
  if (!checkoutUrl) {
    return errorResponse('A Asaas não devolveu a URL do Checkout. Tente de novo.', 502);
  }

  // 3) Grava o último checkout (reconciliação) — sem mudar o plano.
  // v7.2: fallback com o JWT do próprio usuário se o service_role falhar.
  const checkoutSaved = await supabaseRest('profiles', {
    service: true,
    method: 'PATCH',
    query: `id=eq.${user.id}`,
    body: { asaas_checkout_id: checkout.data.id },
  });
  if (!checkoutSaved.ok) {
    await supabaseRest('profiles', {
      method: 'PATCH',
      query: `id=eq.${user.id}`,
      body: { asaas_checkout_id: checkout.data.id },
      jwt,
    });
  }

  return jsonResponse({
    ok: true,
    checkoutUrl,
    checkoutId: checkout.data.id,
    plan,
    // O plano só é liberado quando o pagamento for confirmado (webhook).
    note: 'Conclua o pagamento na página da Asaas. O plano é liberado automaticamente quando o pagamento for confirmado.',
  });
});
