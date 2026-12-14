// Testes da Etapa 6 / v8.8 (produto redondo) — sem rede, sem Supabase.
// Cobre: preço com centavos (A9), service worker/offline (A10), dado
// corrompido/quota (A11), sync update/delete/efeitos/paginação (A3),
// backup forte/atômico, recebido único Dashboard=Relatórios, textos
// honestos de planos e a migração SQL v8.8 (estático).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setActiveScope, readRaw, writeRaw } from '../src/accountScope';
import {
  parseDecimalInput,
  formatDecimalInput,
  readStorage,
  writeStorage,
  getStorageIssues,
  acknowledgeStorageIssue,
  getQuarantinedRaw,
  enqueueRecordChanges,
  loadSyncQueue,
  saveSyncQueue,
  createReceivedCalculator,
  loadOrders,
  saveOrders,
} from '../src/nexoraData';
import {
  mergeDownloadedRecords,
  fetchAllPages,
  isMissingTombstoneTable,
} from '../src/sync';
import { validateBackup, restoreBackupAtomically, toCsv, type BackupData } from '../src/backup.ts';
import { PLAN_CATALOG, PLAN_HONESTY_NOTE } from '../src/planCatalog';
import { shouldRegisterServiceWorker } from '../src/pwa';
import { toCloudOrder } from '../src/cloudRows';

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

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

setActiveScope('local');

console.log('1) Preço com centavos (A9)');
check('"19,90" vira 19.9', parseDecimalInput('19,90') === 19.9);
check('"19.90" vira 19.9', parseDecimalInput('19.90') === 19.9);
check('"1.234,56" vira 1234.56', parseDecimalInput('1.234,56') === 1234.56);
check('"0,01" vira 0.01', parseDecimalInput('0,01') === 0.01);
check('inteiro "20" vira 20', parseDecimalInput('20') === 20);
check('vazio é NaN (validação avisa)', Number.isNaN(parseDecimalInput('')));
check('texto é NaN', Number.isNaN(parseDecimalInput('abc')));
check('duas vírgulas é NaN', Number.isNaN(parseDecimalInput('1,2,3')));
check('formatar 19.9 -> "19,90"', formatDecimalInput(19.9) === '19,90');
check('formatar 20 -> "20"', formatDecimalInput(20) === '20');
check('ida e volta produto->venda', parseDecimalInput(formatDecimalInput(19.9)) === 19.9);

console.log('2) Service worker: classificação de cache (A10)');
const swTemplate = read('src/service-worker.js');
check('template tem marcadores de versão/precache',
  swTemplate.includes('__NEXORA_CACHE_VERSION__') && swTemplate.includes('__NEXORA_PRECACHE__'));
check('SW apaga caches antigos na ativação', swTemplate.includes("key.startsWith('nexora-')"));
check('SW só troca de versão com SKIP_WAITING', swTemplate.includes('SKIP_WAITING'));
const classifySource = swTemplate.slice(
  swTemplate.indexOf('function classifyRequest'),
  swTemplate.indexOf("self.addEventListener('install'")
);
const classify = new Function(
  classifySource + '\nreturn classifyRequest;'
)() as (url: string, method: string, mode: string, origin: string) => string;
const origin = 'https://nexora.example';
check('navegação é navigation', classify(origin + '/', 'GET', 'navigate', origin) === 'navigation');
check('asset com hash é asset', classify(origin + '/assets/index-abc.js', 'GET', 'script', origin) === 'asset');
check('ícone é static', classify(origin + '/nexora-icon.png', 'GET', 'image', origin) === 'static');
check('Supabase (outra origem) nunca cacheia',
  classify('https://xyz.supabase.co/rest/v1/clients', 'GET', 'cors', origin) === 'bypass');
check('Asaas (outra origem) nunca cacheia',
  classify('https://api.asaas.com/v3/payments', 'GET', 'cors', origin) === 'bypass');
check('auth mesma origem nunca cacheia',
  classify(origin + '/auth/v1/token', 'GET', 'cors', origin) === 'bypass');
check('POST nunca cacheia', classify(origin + '/assets/x.js', 'POST', 'cors', origin) === 'bypass');
check('registra só em produção', shouldRegisterServiceWorker(true, true) === true &&
  shouldRegisterServiceWorker(false, true) === false &&
  shouldRegisterServiceWorker(true, false) === false);
const manifest = JSON.parse(read('public/manifest.webmanifest')) as {
  display: string; start_url: string; icons: { sizes: string; type: string }[];
};
check('manifest instalável (standalone + ícone 512)',
  manifest.display === 'standalone' && manifest.start_url === '/' &&
  manifest.icons.some((i) => i.sizes === '512x512' && i.type === 'image/png'));

console.log('3) Sync: merge por updated_at, tombstone, pendente (A3)');
const t1 = '2026-12-14T10:00:00.000Z';
const t2 = '2026-12-14T11:00:00.000Z';
const t3 = '2026-12-14T12:00:00.000Z';
let merge = mergeDownloadedRecords({
  local: [{ id: 'a', name: 'Velho', updatedAt: t1 }],
  cloud: [{ id: 'a', name: 'Novo', updatedAt: t2 }],
  tombstones: [],
  pendingIds: new Set(),
});
check('nuvem mais nova atualiza existente', merge.merged[0]?.name === 'Novo' && merge.updated === 1);
merge = mergeDownloadedRecords({
  local: [{ id: 'a', name: 'Local novo', updatedAt: t3 }],
  cloud: [{ id: 'a', name: 'Nuvem velha', updatedAt: t2 }],
  tombstones: [],
  pendingIds: new Set(),
});
check('local mais novo mantém e enfileira', merge.merged[0]?.name === 'Local novo' &&
  merge.enqueueIds.includes('a') && merge.conflictsKeptLocal === 1);
merge = mergeDownloadedRecords({
  local: [{ id: 'a', name: 'Editando offline', updatedAt: t1 }],
  cloud: [{ id: 'a', name: 'Nuvem', updatedAt: t2 }],
  tombstones: [],
  pendingIds: new Set(['a']),
});
check('edição pendente nunca é sobrescrita', merge.merged[0]?.name === 'Editando offline' &&
  merge.conflictsKeptLocal === 1 && merge.updated === 0);
merge = mergeDownloadedRecords({
  local: [{ id: 'a', name: 'Apagado no outro', updatedAt: t1 }],
  cloud: [],
  tombstones: [{ entity: 'cliente', entityId: 'a', deletedAt: t2 }],
  pendingIds: new Set(),
});
check('tombstone apaga cópia local', merge.merged.length === 0 && merge.deleted === 1);
merge = mergeDownloadedRecords({
  local: [{ id: 'a', name: 'Editado depois', updatedAt: t3 }],
  cloud: [],
  tombstones: [{ entity: 'cliente', entityId: 'a', deletedAt: t2 }],
  pendingIds: new Set(),
});
check('edição mais nova vence exclusão', merge.merged.length === 1 && merge.enqueueIds.includes('a'));
merge = mergeDownloadedRecords({
  local: [],
  cloud: [{ id: 'a', name: 'Zombie', updatedAt: t1 }, { id: 'b', name: 'Novo', updatedAt: t1 }],
  tombstones: [{ entity: 'cliente', entityId: 'a', deletedAt: t2 }],
  pendingIds: new Set(),
});
check('apagado não ressuscita; novo baixa', merge.merged.length === 1 &&
  merge.merged[0]?.id === 'b' && merge.downloaded === 1);
merge = mergeDownloadedRecords({
  local: [{ id: 'a', name: 'Só local', updatedAt: t1 }],
  cloud: [],
  tombstones: [],
  pendingIds: new Set(),
});
check('só local sem tombstone é mantido (sem perda)', merge.merged.length === 1 && merge.deleted === 0);

console.log('4) Sync: paginação e tabela ausente');
async function paginationChecks() {
  const total = 2500;
  const { data, error } = await fetchAllPages<number>(async (from, to) => ({
    data: Array.from({ length: Math.max(0, Math.min(to, total - 1) - from + 1) }, (_, i) => from + i),
    error: null,
  }), 1000);
  check('2500 linhas em 3 páginas, sem truncar', data.length === 2500 && error === null);
  const failedPage = await fetchAllPages<number>(async () => ({
    data: null, error: { message: 'rede', code: 'network' },
  }));
  check('erro de página é devolvido', failedPage.error?.code === 'network');
  check('tabela tombstone ausente reconhecida',
    isMissingTombstoneTable({ code: 'PGRST205', message: "Could not find the table 'public.sync_tombstones' in the schema cache" }));
  check('erro comum não é tabela ausente',
    !isMissingTombstoneTable({ code: '42501', message: 'permission denied' }));
}

console.log('5) Efeitos financeiros enfileiram vendas/créditos (A3)');
saveSyncQueue([]);
const salesBefore = [
  { id: 's1', clientName: 'Maria', description: 'Bolo', balance: 50, updatedAt: t1 },
  { id: 's2', clientName: 'Maria', description: 'Suco', balance: 20, updatedAt: t1 },
];
const salesAfter = [
  { id: 's1', clientName: 'Maria', description: 'Bolo', balance: 0, updatedAt: t2 },
  { id: 's2', clientName: 'Maria', description: 'Suco', balance: 20, updatedAt: t1 },
];
enqueueRecordChanges('venda', salesBefore, salesAfter, (r) => String(r.description));
let queue = loadSyncQueue();
check('venda abatida enfileirada, intacta não', queue.length === 1 &&
  queue[0]?.entity === 'venda' && queue[0]?.entityId === 's1' && queue[0]?.operation === 'editar');
saveSyncQueue([]);
enqueueRecordChanges(
  'credito',
  [{ id: 'c1', clientName: 'Maria', amount: 30 }, { id: 'c2', clientName: 'Maria', amount: 10 }],
  [{ id: 'c2', clientName: 'Maria', amount: 5 }, { id: 'c3', clientName: 'Maria', amount: 7 }],
  () => 'crédito'
);
queue = loadSyncQueue();
check('crédito consumido vira excluir', queue.some((op) => op.entityId === 'c1' && op.operation === 'excluir'));
check('crédito alterado vira editar', queue.some((op) => op.entityId === 'c2' && op.operation === 'editar'));
check('crédito novo vira criar', queue.some((op) => op.entityId === 'c3' && op.operation === 'criar'));
saveSyncQueue([]);

console.log('6) Recebido único Dashboard = Relatórios');
const calc = createReceivedCalculator(
  [
    { id: 's1', received: 80, status: 'Parcial', createdAt: '2026-12-05T10:00:00' },
    { id: 's2', received: 50, status: 'Cancelada', createdAt: '2026-12-05T10:00:00' },
  ],
  [
    { amount: 30, method: 'Pix', createdAt: '2026-12-10T10:00:00',
      allocations: [{ saleId: 's1', amount: 30 }] },
    { amount: 20, method: 'Crédito', createdAt: '2026-12-11T10:00:00',
      allocations: [{ saleId: 's1', amount: 20 }] },
  ]
);
const december = calc(new Date(2026, 11, 1), new Date(2026, 11, 31, 23, 59, 59));
// Entrada na venda = 80 - 30 - 20 = 30; + recebimento Pix 30 = 60.
// Crédito abatido (20) não é dinheiro novo; venda cancelada fora.
check('recebido do mês = entrada + dinheiro, sem crédito', december === 60, String(december));

console.log('7) Dado corrompido e quota (A11)');
writeRaw('local', 'nexora-clients', '{"truncado":');
const fallbackClients = readStorage('nexora-clients', [] as unknown[]);
check('leitura corrompida devolve vazio sem apagar', Array.isArray(fallbackClients) &&
  readRaw('local', 'nexora-clients') === '{"truncado":');
check('cópia preservada em quarentena', getQuarantinedRaw('nexora-clients') === '{"truncado":');
check('aviso registrado', getStorageIssues().some((i) => i.key === 'nexora-clients' && i.kind === 'corrompido'));
check('gravação vazia de montagem recusada', writeStorage('nexora-clients', []) === false &&
  readRaw('local', 'nexora-clients') === '{"truncado":');
check('gravação com dados só depois da quarentena',
  writeStorage('nexora-clients', [{ id: 'novo', name: 'Novo' }]) === true &&
  getQuarantinedRaw('nexora-clients') === '{"truncado":');
acknowledgeStorageIssue('nexora-clients');

const storage = globalThis.localStorage as unknown as {
  setItem: (k: string, v: string) => void;
};
const originalSetItem = storage.setItem.bind(globalThis.localStorage);
storage.setItem = () => {
  const err = new Error('QuotaExceededError: sem espaço');
  err.name = 'QuotaExceededError';
  throw err;
};
const quotaWrite = writeStorage('nexora-sales', [{ id: 's1' }]);
storage.setItem = originalSetItem;
check('quota não finge sucesso', quotaWrite === false &&
  getStorageIssues().some((i) => i.key === 'nexora-sales' && i.kind === 'gravacao'));
acknowledgeStorageIssue('nexora-sales');

console.log('8) Backup: validação forte');
const validBackup = {
  app: 'NEXORA VENDAS', version: 7, exportedAt: '2026-12-14T10:00:00.000Z',
  data: {
    clients: [{ id: 'c1', name: 'Maria' }],
    sales: [{ id: 's1', clientId: 'c1', total: 19.9, received: 10, balance: 9.9, quantity: 1, unitPrice: 19.9, status: 'Parcial' }],
    receipts: [], credits: [], routes: [], products: [], orders: [],
    syncQueue: [], syncDiscarded: [],
  },
};
check('backup válido aceito', validateBackup(validBackup).ok === true);
check('versão futura recusada', validateBackup({ ...validBackup, version: 99 }).ok === false);
check('valor negativo recusado', validateBackup({
  ...validBackup,
  data: { ...validBackup.data, sales: [{ id: 's1', total: -5, received: 0, balance: 0 }] },
}).ok === false);
check('recebido maior que total recusado', validateBackup({
  ...validBackup,
  data: { ...validBackup.data, sales: [{ id: 's1', total: 10, received: 20, balance: 0 }] },
}).ok === false);
check('id duplicado recusado', validateBackup({
  ...validBackup,
  data: { ...validBackup.data, clients: [{ id: 'c1' }, { id: 'c1' }] },
}).ok === false);
check('registro sem id recusado', validateBackup({
  ...validBackup,
  data: { ...validBackup.data, clients: [{ name: 'Sem id' }] },
}).ok === false);
check('status desconhecido recusado', validateBackup({
  ...validBackup,
  data: { ...validBackup.data, sales: [{ id: 's1', total: 10, received: 0, balance: 10, status: 'Inventada' }] },
}).ok === false);
check('backup antigo sem listas continua aceito',
  validateBackup({ app: 'NEXORA VENDAS', version: 2, data: { clients: [], sales: [] } }).ok === true);

console.log('9) Backup: restauração atômica com rollback');
writeStorage('nexora-clients', [{ id: 'atual', name: 'Atual' }]);
writeStorage('nexora-sales', [{ id: 'v-atual', total: 10 }]);
const parsed = validateBackup(validBackup);
check('backup para restaurar validado', parsed.ok === true);
if (parsed.ok) {
  const restored = restoreBackupAtomically(parsed.backup, { restampOwnerId: null });
  check('restauração grava tudo', restored.ok === true &&
    readStorage<{ id: string }[]>('nexora-clients', [])[0]?.id === 'c1');

  // Falha no meio (quota simulada uma vez) -> volta ao estado anterior.
  writeStorage('nexora-clients', [{ id: 'antes', name: 'Antes' }]);
  let failOnce = true;
  storage.setItem = (k: string, v: string) => {
    if (failOnce && k.includes('nexora-sales')) {
      failOnce = false;
      throw new Error('QuotaExceededError');
    }
    originalSetItem(k, v);
  };
  const rolled = restoreBackupAtomically(parsed.backup as BackupData, { restampOwnerId: null });
  storage.setItem = originalSetItem;
  check('falha no meio faz rollback completo', rolled.ok === false && rolled.rolledBack === true &&
    readStorage<{ id: string }[]>('nexora-clients', [])[0]?.id === 'antes');
}

console.log('10) Encomenda vinculada à venda (anti-duplicação)');
saveOrders([{
  id: 'o1', clientId: 'c1', clientName: 'Maria', description: 'Bolo',
  quantity: 1, unitPrice: 19.9, total: 19.9, orderDate: '2026-12-14',
  deliveryDate: '', status: 'Entregue', notes: '', saleId: 's1',
  createdAt: t1, updatedAt: t2,
}]);
check('saleId preservado na leitura local', loadOrders()[0]?.saleId === 's1');
check('sale_id vai para a nuvem', toCloudOrder(
  { id: 'o1', clientId: 'c1', saleId: 's1', total: 19.9 }, 'dono-1'
).sale_id === 's1');

console.log('11) Planos honestos, preços intactos');
const catalogText = JSON.stringify(PLAN_CATALOG) + PLAN_HONESTY_NOTE;
check('sem promessa de IA', !/IA com limite|inteligência artificial/i.test(catalogText));
check('sem backup automático inexistente', !/backup automático/i.test(catalogText));
check('sem relatórios completos como diferenciador', !/relatórios completos/i.test(catalogText));
check('preços aprovados', PLAN_CATALOG.map((p) => p.price).join('|') === 'R$ 0|R$ 19,90|R$ 29,90');
check('aviso honesto presente', PLAN_HONESTY_NOTE.includes('nada essencial é bloqueado'));

console.log('12) CSV sem injeção de fórmula');
check('célula = vira texto', toCsv(['Nome'], [['=2+2']]).includes("'=2+2"));
check('número negativo continua número', toCsv(['Valor'], [['-5,00']]).includes('-5,00') &&
  !toCsv(['Valor'], [['-5,00']]).includes("'-5,00"));

console.log('13) Migração v8.8 e schema (estático)');
const migration = read('docs/migracao-produto-v8-8.sql');
const schema = read('docs/supabase-schema.sql');
for (const [label, sql] of [['migração', migration], ['schema', schema]] as const) {
  check(`${label}: tombstones com RLS do dono`,
    sql.includes('create table if not exists public.sync_tombstones') &&
    sql.includes('"sync_tombstones: só os meus"'));
  check(`${label}: FK composta cliente/venda`,
    sql.includes('sales_client_owner_fk') && sql.includes('orders_sale_owner_fk'));
  check(`${label}: checks não-negativos`,
    sql.includes('sales_values_nonnegative') && sql.includes('credits_values_nonnegative'));
  check(`${label}: última edição vence`,
    sql.includes('preserve_newer_business_row') && sql.includes('block_delete_if_newer_edit'));
  check(`${label}: sem apagar tabela/dados`,
    !/drop table|delete from|truncate/i.test(sql));
}
check('migração confere referência cruzada antes da FK',
  migration.indexOf('referência(s) para registro de outro dono') <
  migration.indexOf('add constraint sales_client_owner_fk'));
check('migração não mexe em cobrança/plano',
  !/alter table public\.(profiles|subscriptions|billing_events)/.test(migration));

paginationChecks().then(() => {
  console.log(`\nEtapa 6 (v8.8): ${passed} passaram, ${failed} falharam.`);
  if (failed > 0) process.exit(1);
});
