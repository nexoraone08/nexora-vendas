// Testes locais da resolução do dono do evento Asaas (v7.6) — sem rede.
// Roda com: node scripts/run-local-tests.mjs
// O que é testado: extração de identificadores do payload real observado
// em sandbox (payment.customer/subscription/checkoutSession), dono único
// sem adivinhar entre contas e normalização de e-mail.
// O que NÃO é testado aqui: consultas ao banco/Asaas do asaas-worker.

import {
  checkoutSessionIdFromPayload,
  customerIdFromPayload,
  externalReferenceFromPayload,
  normalizeEmail,
  subscriptionIdFromPayload,
  uniqueOwnerId,
} from '../supabase/functions/_shared/ownerResolution';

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

console.log('1) Payload de pagamento real (sandbox 2026-12-12)');
const paymentPayload = {
  event: 'PAYMENT_CONFIRMED',
  payment: {
    id: 'pay_0_exemplo',
    customer: 'cus_000010368836',
    subscription: 'sub_exemplo',
    checkoutSession: '12f90795-c88a-48b9-8db8-exemplo',
  },
};
check('checkoutSession extraído do pagamento',
  checkoutSessionIdFromPayload(paymentPayload) === '12f90795-c88a-48b9-8db8-exemplo');
check('customer extraído do pagamento',
  customerIdFromPayload(paymentPayload) === 'cus_000010368836');
check('subscription extraída do pagamento',
  subscriptionIdFromPayload(paymentPayload) === 'sub_exemplo');
check('sem externalReference no pagamento (causa do owner_not_found)',
  externalReferenceFromPayload(paymentPayload) === null);

console.log('2) Payloads de checkout e assinatura');
check('checkout.id vira checkoutSession',
  checkoutSessionIdFromPayload({ checkout: { id: 'chk-1' } }) === 'chk-1');
check('externalReference do checkout',
  externalReferenceFromPayload({ checkout: { externalReference: 'user-1' } }) === 'user-1');
check('externalReference da assinatura',
  externalReferenceFromPayload({ subscription: { externalReference: 'user-2' } }) === 'user-2');
check('subscription.id e customer da assinatura',
  subscriptionIdFromPayload({ subscription: { id: 'sub_1', customer: 'cus_1' } }) === 'sub_1' &&
  customerIdFromPayload({ subscription: { id: 'sub_1', customer: 'cus_1' } }) === 'cus_1');
check('payload vazio não inventa ids',
  checkoutSessionIdFromPayload({}) === null &&
  customerIdFromPayload(null) === null &&
  subscriptionIdFromPayload(undefined) === null &&
  externalReferenceFromPayload('texto') === null);
check('ids em branco são ignorados',
  checkoutSessionIdFromPayload({ payment: { checkoutSession: '   ' } }) === null);

console.log('3) Dono único: nunca adivinhar entre contas');
check('um candidato resolve', uniqueOwnerId(['user-1']) === 'user-1');
check('repetidos do mesmo dono resolvem',
  uniqueOwnerId(['user-1', null, 'user-1', undefined]) === 'user-1');
check('dois donos distintos não resolvem',
  uniqueOwnerId(['user-1', 'user-2']) === null);
check('nenhum candidato não resolve', uniqueOwnerId([null, undefined, '']) === null);

console.log('4) E-mail do cliente Asaas');
check('normaliza trim e minúsculas',
  normalizeEmail('  Pessoa@Exemplo.COM ') === 'pessoa@exemplo.com');
check('e-mail vazio vira null', normalizeEmail('') === null && normalizeEmail(null) === null);

console.log(`\nowner-resolution: ${passed} passaram, ${failed} falharam`);
if (failed > 0) process.exit(1);
