// Resolução do dono de um evento Asaas (v7.6) — lógica pura, sem rede.
// ---------------------------------------------------------------------------
// Problema real em sandbox (2026-12-12): eventos CHECKOUT_* chegavam com
// owner_id, mas SUBSCRIPTION_*/PAYMENT_* ficavam com owner_id NULO e
// falhavam com "owner_not_found". O externalReference (= user.id) não vem
// nesses payloads, e customer/subscription ainda não estavam gravados em
// profiles/subscriptions. O que o payload de pagamento TRAZ é:
// payment.customer, payment.subscription e payment.checkoutSession
// (uuid do checkout) — e o checkoutSession liga ao profiles.asaas_checkout_id
// salvo quando o Checkout foi criado, além de ligar aos eventos irmãos
// (CHECKOUT_*) já identificados em billing_events.
//
// Este módulo só extrai identificadores e decide candidatos únicos; quem
// consulta o banco/Asaas é o asaas-worker. Regra de segurança: se houver
// mais de um dono candidato distinto, NÃO adivinhar (devolve null).

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** externalReference (= user.id do NEXORA) em qualquer objeto do payload. */
export function externalReferenceFromPayload(payload: unknown): string | null {
  const root = asRecord(payload);
  const subscription = asRecord(root.subscription);
  const checkout = asRecord(root.checkout);
  const payment = asRecord(root.payment);
  return (
    asNonEmptyString(subscription.externalReference) ||
    asNonEmptyString(checkout.externalReference) ||
    asNonEmptyString(payment.externalReference) ||
    asNonEmptyString(root.externalReference)
  );
}

/**
 * Id da sessão de checkout ligada ao evento: payment.checkoutSession,
 * checkout.id ou subscription.checkoutSession. É o mesmo id salvo em
 * profiles.asaas_checkout_id na criação do Checkout.
 */
export function checkoutSessionIdFromPayload(payload: unknown): string | null {
  const root = asRecord(payload);
  const payment = asRecord(root.payment);
  const checkout = asRecord(root.checkout);
  const subscription = asRecord(root.subscription);
  return (
    asNonEmptyString(payment.checkoutSession) ||
    asNonEmptyString(checkout.id) ||
    asNonEmptyString(subscription.checkoutSession)
  );
}

/** Id do cliente Asaas no payload (payment.customer / subscription.customer). */
export function customerIdFromPayload(payload: unknown): string | null {
  const root = asRecord(payload);
  const payment = asRecord(root.payment);
  const subscription = asRecord(root.subscription);
  const checkout = asRecord(root.checkout);
  return (
    asNonEmptyString(payment.customer) ||
    asNonEmptyString(subscription.customer) ||
    asNonEmptyString(checkout.customer)
  );
}

/** Id da assinatura Asaas no payload (payment.subscription / subscription.id). */
export function subscriptionIdFromPayload(payload: unknown): string | null {
  const root = asRecord(payload);
  const payment = asRecord(root.payment);
  const subscription = asRecord(root.subscription);
  return asNonEmptyString(payment.subscription) || asNonEmptyString(subscription.id);
}

/**
 * Dono único entre candidatos: ignora vazios; se sobrar exatamente um
 * distinto, devolve ele; se houver mais de um distinto, devolve null
 * (nunca adivinhar entre contas).
 */
export function uniqueOwnerId(
  candidates: Array<string | null | undefined>
): string | null {
  const distinct = new Set<string>();
  for (const candidate of candidates) {
    const value = asNonEmptyString(candidate);
    if (value) distinct.add(value);
  }
  if (distinct.size !== 1) return null;
  return [...distinct][0];
}

/** E-mail normalizado para comparação (trim + minúsculas); vazio -> null. */
export function normalizeEmail(value: unknown): string | null {
  const email = asNonEmptyString(value);
  return email ? email.toLowerCase() : null;
}
