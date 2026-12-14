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

console.log(`\nSegurança do plano: ${passed} passaram, ${failed} falharam.`);
if (failed > 0) process.exit(1);
