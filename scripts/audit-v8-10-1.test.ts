// Testes da rodada mínima da auditoria v8.10 (v8.10.1) — sem rede.
// A1: e-mail forjado não adota assinatura (migração + reconciliação).
// A2: upgrade Pix aguardando pagamento nunca é cancelado.
// Textos honestos: Pix na venda, renovação só no cartão, Premium sem
// suporte exclusivo/"mais completo"/"MAIS ESCOLHIDO".

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkoutCancelProtection,
  emptyBillingState,
  reconcileDecision,
  type ReconcileSubscriptionInfo,
} from '../src/billingLogic';

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const reconcile = read('supabase/functions/_shared/reconcile.ts');
const asaas = read('supabase/functions/_shared/asaas.ts');
const checkout = read('supabase/functions/asaas-checkout/index.ts');
const migration = read('docs/migracao-auditoria-v8-10-1.sql');
const asaasSchema = read('docs/asaas-schema.sql');
const catalog = read('src/planCatalog.ts');
const sales = read('src/SalesPage.tsx');
const plans = read('src/Plans.tsx');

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

console.log('1) A1: reconciliação sem adoção por e-mail');
check('reconcile não busca customer por e-mail',
  !reconcile.includes('findCustomersByEmail') &&
  !reconcile.includes('profile.email'));
check('asaas.ts sem findCustomersByEmail', !asaas.includes('findCustomersByEmail'));
check('customer só por vínculo gravado',
  reconcile.includes('asaas_customer_id') &&
  reconcile.includes('checkout_sessions') &&
  reconcile.includes('billing_events'));

console.log('2) A1: migração amarra e-mail ao autenticado');
check('policy exige email = JWT',
  migration.includes("lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))"));
check('trigger recusa e-mail divergente',
  migration.includes('profiles_email_matches_auth') &&
  migration.includes('enforce_profile_email_matches_auth'));
check('corrige divergências existentes pela auth.users',
  migration.includes('update public.profiles') &&
  migration.includes('from auth.users'));
check('índice único lower(email)',
  migration.includes('profiles_email_unique') &&
  migration.includes('lower(email)'));
check('schema de instalação com a mesma proteção',
  asaasSchema.includes("auth.jwt() ->> 'email'") &&
  asaasSchema.includes('profiles_email_unique'));

console.log('3) A2: proteção de checkout/upgrade (lógica pura)');
const now = new Date('2026-12-16T15:00:00.000Z');
const session = (partial: Record<string, unknown>) => ({
  asaasSubscriptionId: 'sub_nova',
  status: 'aberto',
  purpose: 'upgrade',
  expiresAt: '2027-01-15T15:00:00.000Z',
  createdAt: '2026-12-16T14:00:00.000Z',
  updatedAt: '2026-12-16T14:00:00.000Z',
  ...partial,
});
check('upgrade Pix aberto protege a assinatura nova',
  checkoutCancelProtection([session({})], now).protectedIds.has('sub_nova'));
check('upgrade recente fechado ainda protege (24h)',
  checkoutCancelProtection([session({ status: 'pago' })], now)
    .protectedIds.has('sub_nova'));
check('upgrade antigo fechado não protege',
  !checkoutCancelProtection(
    [session({ status: 'pago', updatedAt: '2026-12-10T14:00:00.000Z' })],
    now
  ).protectedIds.has('sub_nova'));
check('sessão aberta expirada e antiga não protege',
  !checkoutCancelProtection(
    [session({
      expiresAt: '2026-12-10T14:59:00.000Z',
      createdAt: '2026-11-10T14:00:00.000Z',
      updatedAt: '2026-12-10T14:00:00.000Z',
    })],
    now
  ).protectedIds.has('sub_nova'));
check('upgrade expirado mas recente ainda protege (dúvida = não deleta)',
  checkoutCancelProtection(
    [session({ expiresAt: '2026-12-16T14:59:00.000Z' })],
    now
  ).protectedIds.has('sub_nova'));
check('upgrade aberto sem id protege todas as extras',
  checkoutCancelProtection([session({ asaasSubscriptionId: null })], now)
    .protectAllExtras);
check('sessão nova aberta com id protege só ela',
  (() => {
    const p = checkoutCancelProtection([session({ purpose: 'new' })], now);
    return p.protectedIds.has('sub_nova') && !p.protectAllExtras;
  })());

console.log('4) A2: reconciliação não cancela upgrade aguardando');
const info = (
  partial: Partial<ReconcileSubscriptionInfo>
): ReconcileSubscriptionInfo => ({
  id: 'sub_antiga',
  customerId: 'cus_1',
  status: 'ACTIVE',
  valueCents: 1990,
  nextDueDate: '2027-01-10',
  hasConfirmedPayment: true,
  lastConfirmedPaymentAt: '2026-12-10T15:00:00.000Z',
  lastConfirmedDueDate: '2026-12-10',
  overdueDueDate: null,
  ...partial,
});
const upgradeAguardando = reconcileDecision(
  { ...emptyBillingState(), plan: 'profissional', planStatus: 'ativo' },
  'sub_antiga',
  [
    info({}),
    info({
      id: 'sub_nova',
      valueCents: 2990,
      hasConfirmedPayment: false,
      lastConfirmedPaymentAt: null,
      lastConfirmedDueDate: null,
      protectedFromCancel: true,
    }),
  ],
  now
);
check('mantém a antiga confirmada enquanto o Pix não paga',
  upgradeAguardando.adoptSubscriptionId === 'sub_antiga');
check('NÃO cancela a nova aguardando pagamento',
  upgradeAguardando.cancelExtraIds.length === 0);
const upgradePago = reconcileDecision(
  { ...emptyBillingState(), plan: 'profissional', planStatus: 'ativo' },
  'sub_antiga',
  [
    info({}),
    info({
      id: 'sub_nova',
      valueCents: 2990,
      lastConfirmedPaymentAt: '2026-12-16T14:30:00.000Z',
      lastConfirmedDueDate: '2026-12-16',
    }),
  ],
  now
);
check('upgrade pago adota a nova e cancela a antiga',
  upgradePago.adoptSubscriptionId === 'sub_nova' &&
  upgradePago.cancelExtraIds.includes('sub_antiga'));
check('reconcile lê sessões e protege antes de decidir',
  reconcile.includes('loadCheckoutGuardSessions') &&
  reconcile.includes('protectedFromCancel = true'));
check('checkout não enfileira extra de sessão aberta',
  checkout.includes('openSession.asaas_subscription_id === extra.id'));

console.log('5) Textos honestos');
check('catálogo: renovação automática só no cartão, Pix paga o QR',
  catalog.includes('Cartão renova automático; no Pix, você paga o QR Code todo mês') &&
  !catalog.includes('Assinatura mensal com renovação automática'));
check('Premium sem suporte como diferencial',
  !catalog.includes("'Suporte pelo WhatsApp'"));
check('venda menciona Pix sem débito automático',
  sales.includes('Por Pix ou cartão') &&
  sales.includes('não é débito automático'));
check('sem "mais completo"', !sales.includes('mais completo'));
check('sem selo MAIS ESCOLHIDO', !plans.includes('MAIS ESCOLHIDO'));

console.log(`\nAuditoria v8.10.1: ${passed} passaram, ${failed} falharam.`);
if (failed > 0) process.exit(1);
