// Testes estáticos de segurança do plano (v8.6, auditoria C1/C2) — sem rede.
// Roda com: node scripts/run-local-tests.mjs
// O que é testado: os schemas/migração não concedem escrita de plano/
// cobrança a authenticated, e o frontend não envia colunas sensíveis.
// O que NÃO é testado aqui: o Postgres ao vivo (roteiro anti-autopromoção
// no changelog v8.6, para executar guiado no sandbox).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');
// Ignora comentários SQL (o bloco de reversão da migração é comentado).
const uncomment = (sql: string) =>
  sql.split('\n').filter((line) => !line.trimStart().startsWith('--')).join('\n');

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean) {
  if (condition) { passed += 1; console.log('  ok - ' + name); }
  else { failed += 1; console.log('  FALHOU - ' + name); }
}

const base = uncomment(read('docs/supabase-schema.sql'));
const asaas = uncomment(read('docs/asaas-schema.sql'));
const migration = uncomment(read('docs/migracao-seguranca-plano.sql'));
const cobranca = uncomment(read('docs/migracao-cobranca-v8-7.sql'));
const sync = read('src/sync.ts');
const auth = read('src/auth.ts');

console.log('1) Nenhum grant total de cobrança para authenticated');
for (const [label, sql] of [['supabase-schema', base], ['asaas-schema', asaas], ['migração', migration]] as const) {
  for (const table of ['profiles', 'subscriptions', 'billing_events']) {
    check(`${label}: sem CRUD total em ${table} para authenticated`,
      !new RegExp(`grant select, insert, update, delete on public\\.${table} to authenticated`).test(sql));
  }
}
check('migração revoga tudo de public/anon/authenticated nas 3 tabelas',
  ['profiles', 'subscriptions', 'billing_events'].every((t) =>
    migration.includes(`revoke all on public.${t} from public, anon, authenticated;`)));
check('migração mantém CRUD de service_role nas 3 tabelas',
  ['profiles', 'subscriptions', 'billing_events'].every((t) =>
    migration.includes(`grant select, insert, update, delete on public.${t} to service_role;`)));

console.log('2) profiles: authenticated só grava nome/suporte');
check('insert por coluna segura',
  migration.includes('grant insert (id, email, name, support_phone, support_message)'));
check('update por coluna segura (sem email, sem plano)',
  migration.includes('grant update (name, support_phone, support_message)'));
check('policy de insert exige nascer gratuito',
  migration.includes("and plan = 'gratuito'") && migration.includes("and plan_status = 'gratuito'"));
check('sem policy for all em profiles/subscriptions/billing_events na migração',
  !/create policy "[^"]*" on public\.(profiles|subscriptions|billing_events)\s*\n?\s*for all/.test(migration));

console.log('3) billing_events/subscriptions: authenticated só lê');
check('select próprio em subscriptions', migration.includes('create policy "subscriptions: ler as minhas"'));
check('select próprio em billing_events', migration.includes('create policy "billing_events: ler os meus"'));
check('grant select authenticated nas duas',
  migration.includes('grant select on public.subscriptions to authenticated;') &&
  migration.includes('grant select on public.billing_events to authenticated;'));

console.log('4) Frontend não envia coluna sensível');
check('sync.ts não envia plan na migração', !/^\s*plan:/m.test(sync));
check('sync.ts não lê nexora-plan para gravar', !sync.includes("readStorage<string>('nexora-plan'"));
check('auth.ts ensureProfile ignora conflito e não envia plano',
  auth.includes('ignoreDuplicates: true') && !/plan_status:/.test(auth));


console.log('5) Cobrança v8.7: tabelas novas só service_role (migração + schema)');
for (const [label, sql] of [['migração v8.7', cobranca], ['asaas-schema', asaas]] as const) {
  for (const table of ['checkout_sessions', 'billing_alerts']) {
    check(`${label}: RLS ligado em ${table}`,
      sql.includes(`alter table public.${table} enable row level security;`));
    check(`${label}: revoke de public/anon/authenticated em ${table}`,
      sql.includes(`revoke all on public.${table} from public, anon, authenticated;`));
    check(`${label}: CRUD só service_role em ${table}`,
      sql.includes(`grant select, insert, update, delete on public.${table} to service_role;`));
    check(`${label}: sem grant para authenticated em ${table}`,
      !new RegExp(`grant [^;]*on public\\.${table} to authenticated`).test(sql));
    check(`${label}: sem policy para authenticated em ${table}`,
      !new RegExp(`create policy "[^"]*" on public\\.${table}`).test(sql));
  }
  check(`${label}: trava um checkout aberto por dono`,
    sql.includes('checkout_sessions_one_open_per_owner') &&
    sql.includes("where status = 'aberto'"));
  check(`${label}: billing_events aceita status morto`,
    sql.includes("'falhou', 'morto'"));
  check(`${label}: claim/lease/dead-letter em billing_events`,
    sql.includes('claimed_at') && sql.includes('claim_token') && sql.includes('dead_letter_at'));
  check(`${label}: fila de cancelamento em subscriptions`,
    sql.includes('cancel_delete_attempts') &&
    sql.includes('cancel_delete_next_retry_at') &&
    sql.includes('cancel_delete_error'));
  check(`${label}: last_event_at em profiles`, sql.includes('last_event_at'));
  check(`${label}: únicos parciais customer/assinatura`,
    sql.includes('profiles_asaas_customer_unique') &&
    sql.includes('profiles_asaas_subscription_unique'));
  check(`${label}: índices da fila/lease/morto`,
    sql.includes('billing_events_pending_idx') &&
    sql.includes('billing_events_lease_idx') &&
    sql.includes('billing_events_dead_idx'));
}
check('migração v8.7 confere duplicados antes dos únicos',
  cobranca.indexOf('having count(*) > 1') < cobranca.indexOf('profiles_asaas_customer_unique'));
check('migração v8.7 sem RPC e sem apagar dados',
  !/create (or replace )?function/i.test(cobranca) &&
  !/drop table/i.test(cobranca) &&
  !/delete from/i.test(cobranca));
check('migração v8.7 perfil novo nasce sem last_event_at',
  cobranca.includes('and last_event_at is null'));
check('asaas-schema perfil novo nasce sem last_event_at',
  asaas.includes('and last_event_at is null'));

console.log(`\nSegurança do plano: ${passed} passaram, ${failed} falharam.`);
if (failed > 0) process.exit(1);
