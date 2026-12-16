// Testes do Pix v8.9 — lógica pura + verificações estáticas do fluxo.
// Sem rede: documento, liberação só no RECEIVED, tela e função.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  isPixBillingType,
  isValidCpfCnpj,
  normalizeDocument,
  paymentEventReleasesPlan,
  reconcileDecision,
  emptyBillingState,
} from '../src/billingLogic';

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const plans = read('src/Plans.tsx');
const billing = read('src/billing.ts');
const checkout = read('supabase/functions/asaas-checkout/index.ts');
const worker = read('supabase/functions/asaas-worker/index.ts');
const reconcile = read('supabase/functions/_shared/reconcile.ts');
const legal = read('src/legal.tsx');
const migration = read('docs/migracao-pix-v8-9.sql');
const planLogic = read('supabase/functions/_shared/planLogic.ts');
const billingLogic = read('src/billingLogic.ts');
const profileState = read('supabase/functions/_shared/profileState.ts');
const billingFn = read('supabase/functions/asaas-billing/index.ts');

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean) {
  if (condition) {
    passed += 1;
    console.log('  ok - ' + name);
  } else {
    failed += 1;
    console.log('  FALHOU - ' + name);
  }
}

console.log('1) CPF/CNPJ');
check('CPF válido formatado', isValidCpfCnpj('123.456.789-09'));
check('CPF válido só números', isValidCpfCnpj('12345678909'));
check('CPF dígito errado recusado', !isValidCpfCnpj('12345678900'));
check('CPF repetido recusado', !isValidCpfCnpj('11111111111'));
check('CNPJ válido', isValidCpfCnpj('11.222.333/0001-81'));
check('CNPJ inválido recusado', !isValidCpfCnpj('11222333000182'));
check('curto recusado', !isValidCpfCnpj('123'));
check('normalize só dígitos', normalizeDocument('123.456.789-09') === '12345678909');

console.log('2) Liberação do plano');
check('Pix CONFIRMED não libera', !paymentEventReleasesPlan('PAYMENT_CONFIRMED', 'PIX'));
check('Pix RECEIVED libera', paymentEventReleasesPlan('PAYMENT_RECEIVED', 'PIX'));
check('cartão CONFIRMED libera', paymentEventReleasesPlan('PAYMENT_CONFIRMED', 'CREDIT_CARD'));
check('isPixBillingType', isPixBillingType('pix') && !isPixBillingType('CREDIT_CARD'));

console.log('3) Reconciliação: Pix nunca pago não vira carência');
const decision = reconcileDecision(emptyBillingState(), 'sub_pix', [
  {
    id: 'sub_pix',
    customerId: 'cus_1',
    status: 'ACTIVE',
    valueCents: 1990,
    nextDueDate: '2027-01-16',
    hasConfirmedPayment: false,
    lastConfirmedPaymentAt: null,
    lastConfirmedDueDate: null,
    overdueDueDate: '2026-12-16',
  },
]);
check('sem pagamento: não sobe plano', !decision.patch?.plan);
check('sem pagamento: não entra em carência', decision.patch?.planStatus !== 'em_carencia');

console.log('4) Função de assinatura Pix');
check('cria cliente na Asaas', checkout.includes('createAsaasCustomer'));
check('assinatura billingType PIX', checkout.includes("billingType: 'PIX'"));
check('documento validado no servidor', checkout.includes('isValidCpfCnpj(payerDocument)'));
check('reusa fatura aguardando', checkout.includes('aguardando pagamento'));
check('falha apaga assinatura órfã', checkout.includes('deleteAsaasSubscriptionConfirmed(subscriptionId)'));
check('cartão intacto', checkout.includes("billingTypes: ['CREDIT_CARD']") && checkout.includes("chargeTypes: ['RECURRENT']"));
check('documento não gravado em patch', !/patchProfile\([^)]*payerDocument/.test(checkout));

console.log('5) Worker/reconciliação Pix');
check('worker segura CONFIRMED Pix', worker.includes('aguardando PAYMENT_RECEIVED'));
check('worker exige RECEIVED no Pix', worker.includes("paymentStatus === 'RECEIVED'"));
check('reconcile só RECEIVED no Pix', reconcile.includes("status === 'RECEIVED'"));

console.log('6) Tela de Planos');
check('escolha Cartão/Pix', plans.includes('Cartão de crédito') && plans.includes("setPaymentMethod('pix')"));
check('formulário nome+documento', plans.includes('Nome completo do pagador') && plans.includes('CPF ou CNPJ do pagador'));
check('texto não é débito automático', plans.includes('não é débito automático'));
check('aguardando pagamento Pix', plans.includes('Aguardando pagamento Pix'));
check('botão Pagar agora', plans.includes('Pagar agora'));
check('billing cria Pix', billing.includes('createPixSubscription'));

console.log('7) Legal e migração');
check('termos citam Pix manual', legal.includes('não é débito automático'));
check('privacidade: documento não guardado', legal.includes('não é guardado no banco de dados do NEXORA VENDAS'));
check('migração billing_type', migration.includes('billing_type') && migration.includes('checkout_sessions'));
check('migração sem coluna de documento', !/add column[^;]*(cpf|cnpj|document)/i.test(migration));
check('espelho planLogic com Pix', planLogic.includes('isValidCpfCnpj') && billingLogic.includes('isValidCpfCnpj'));

console.log('8) Fallback sem migração Pix (v8.9.1)');
check('loadProfile lê sem billing_type', profileState.includes('PROFILE_SELECT_SEM_BILLING_TYPE'));
check('subscriptions lê sem billing_type', profileState.includes('SUBSCRIPTION_SELECT_SEM_BILLING_TYPE'));
check('patch tenta sem billing_type', profileState.includes('semBillingType(body)'));
check('trava tenta sem billing_type', checkout.includes('semBillingType'));
check('erro de backend mostra detalhe', billingFn.includes('falha ao ler sua conta') && billing.includes("code === 'billing-backend-unavailable'"));

console.log('');
console.log('Pix: ' + passed + ' passaram, ' + failed + ' falharam');
if (failed > 0) process.exit(1);
