// Testes locais do NEXORA VENDAS (v6) — sem Supabase real, sem rede.
// Roda com: node scripts/run-local-tests.mjs
// O que é testado: fila (sem descarte silencioso), mesclagem da fila,
// backup v6 com plano e compatibilidade com backups antigos, e a conversão
// local → nuvem (centavos, owner_id, idempotência por UUID).
// O que NÃO é testado aqui (precisa de projeto Supabase de desenvolvimento):
// login, envio real da fila, download da nuvem e isolamento por RLS.

import {
  enqueueSyncOperation,
  loadSyncQueue,
  saveSyncQueue,
  mergeSyncQueues,
  syncQueueWarning,
  isSyncQueueBlocked,
  loadPlanId,
  savePlanId,
  discardSyncOperation,
  loadSyncDiscarded,
  pendingSyncCount,
  removeStorage,
  writeStorage,
  SYNC_QUEUE_MAX,
  type SyncOperation,
} from '../src/nexoraData';
import { setActiveScope } from '../src/accountScope';
import {
  planQueueSync,
  sortOpsByDependency,
  classifySyncError,
  queueAfterMigration,
} from '../src/sync';
import { buildBackup, validateBackup, backupOwnerWarning, restampBackupQueue } from '../src/backup.ts';

setActiveScope('local');
import { toCloudSale, toCloudClient, toCloudReceipt, toCloudCredit, toCents } from '../src/cloudRows';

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

function resetQueue() {
  saveSyncQueue([]);
  removeStorage('nexora-sync-queue-blocked');
}

function makeOp(id: string, entityId: string): SyncOperation {
  return {
    id,
    entity: 'cliente',
    entityId,
    label: 'Teste ' + entityId,
    operation: 'criar',
    createdAt: new Date().toISOString(),
    status: 'pendente',
    attempts: 0,
    ownerId: null,
  };
}

console.log('1) Fila: sem descarte silencioso');
resetQueue();
for (let i = 0; i < 600; i++) {
  enqueueSyncOperation('cliente', 'criar', 'cliente-' + i, 'Cliente ' + i);
}
check('600 operações na fila, nenhuma descartada', loadSyncQueue().length === 600, 'tamanho=' + loadSyncQueue().length);
check('aviso de fila cheia aparece a partir de 500', syncQueueWarning().length > 0);

console.log('2) Fila: teto de 5000 sem descartar as antigas');
resetQueue();
for (let i = 0; i < SYNC_QUEUE_MAX; i++) {
  enqueueSyncOperation('cliente', 'criar', 'c-' + i, 'C ' + i);
}
const firstBefore = loadSyncQueue()[0]?.entityId;
enqueueSyncOperation('cliente', 'criar', 'c-novo', 'Novo');
const after = loadSyncQueue();
check('fila continua com 5000 (nada descartado)', after.length === SYNC_QUEUE_MAX, 'tamanho=' + after.length);
check('a operação mais antiga continua na fila', after[0]?.entityId === firstBefore, 'primeiro=' + after[0]?.entityId);
check('a operação nova recusada não entrou', !after.some((op) => op.entityId === 'c-novo'));
check('fila marcada como bloqueada (aviso explícito)', isSyncQueueBlocked());
resetQueue();
check('depois de limpar, o bloqueio sai', !isSyncQueueBlocked());

console.log('3) Fila: combinação de operações continua funcionando');
resetQueue();
enqueueSyncOperation('cliente', 'criar', 'x1', 'X');
enqueueSyncOperation('cliente', 'editar', 'x1', 'X editado');
check('criar + editar continua 1 operação "criar"', loadSyncQueue().length === 1 && loadSyncQueue()[0]?.operation === 'criar');
enqueueSyncOperation('cliente', 'excluir', 'x1', 'X');
check('criar + excluir se cancelam (fila vazia)', loadSyncQueue().length === 0);

console.log('4) Mesclagem da fila na restauração (sem perda, sem duplicar)');
const current = [makeOp('op-a', 'a'), makeOp('op-b', 'b')];
const incoming = [makeOp('op-b', 'b'), makeOp('op-c', 'c')];
const merged = mergeSyncQueues(current, incoming);
check('mesclagem tem 3 operações (a, b, c)', merged.length === 3, 'tamanho=' + merged.length);
check('sem duplicar o id b', merged.filter((op) => op.id === 'op-b').length === 1);
check('ordem: atuais primeiro', merged[0]?.id === 'op-a' && merged[2]?.id === 'op-c');

console.log('5) Backup v7: dono/escopo, plano informativo; antigos válidos');
savePlanId('profissional');
const backup = buildBackup();
check('backup é versão 7', backup.version === 7, 'versão=' + backup.version);
check('backup local sem dono', backup.ownerId === null && backup.scopeKind === 'local');
check('backup inclui tombstones', Array.isArray(backup.data.syncDiscarded));
check('backup inclui o plano atual', backup.data.plan === 'profissional');
check('plano lido de volta é o mesmo', loadPlanId() === 'profissional');
const old = validateBackup({
  app: 'NEXORA VENDAS',
  version: 2,
  exportedAt: '2026-01-01T00:00:00.000Z',
  data: { clients: [], sales: [] },
});
check('backup antigo v2 (sem fila/plano) é aceito', old.ok === true);
if (old.ok) {
  check('backup antigo: plano ausente, não sobrescreve', old.backup.data.plan === undefined);
}
const corrupt = validateBackup({ app: 'NEXORA VENDAS', version: 6, data: { clients: 'não é lista' } });
check('backup corrompido é recusado', corrupt.ok === false);
savePlanId('gratuito');

console.log('6) Conversão local → nuvem (centavos e idempotência)');
check('R$ 10,33 = 1033 centavos', toCents(10.33) === 1033);
const saleRow = toCloudSale(
  { id: 'v-1', clientId: 'c-1', clientName: 'Maria', description: 'Bolo', quantity: 3, unitPrice: 10.33, total: 30.99, received: 5, balance: 25.99, paymentMethod: 'Pix', status: 'Parcial', createdAt: '2026-12-10T10:00:00.000Z' },
  'dono-1'
);
check('venda: total 3099 centavos', saleRow.total_cents === 3099, 'total=' + saleRow.total_cents);
check('venda: recebido 500 centavos', saleRow.received_cents === 500);
check('venda: owner_id do vendedor', saleRow.owner_id === 'dono-1');
check('venda: mesmo id (idempotência)', saleRow.id === 'v-1');
const clientRow = toCloudClient(
  { id: 'c-1', name: 'Maria', document: '', phone: '5591999999999', address: 'Rua A', city: 'Belém', locality: 'Centro', notes: '' },
  'dono-1'
);
check('cliente: cidade e bairro preservados', clientRow.city === 'Belém' && clientRow.locality === 'Centro');
const receiptRow = toCloudReceipt(
  { id: 'r-1', clientId: 'c-1', clientName: 'Maria', amount: 80, method: 'Pix', mode: 'saldo', allocations: [{ saleId: 'v-1', description: 'Bolo', amount: 50 }], createdAt: '2026-12-10T11:00:00.000Z' },
  'dono-1'
);
check('recebimento: 8000 centavos, alocação 5000', receiptRow.amount_cents === 8000 && (receiptRow.allocations as { amount_cents: number }[])[0]?.amount_cents === 5000);
const creditRow = toCloudCredit(
  { id: 'cr-1', clientId: 'c-1', clientName: 'Maria', amount: 30, originalAmount: 30, source: 'Pagamento excedente', createdAt: '2026-12-10T11:00:00.000Z' },
  'dono-1'
);
check('crédito: 3000 centavos', creditRow.amount_cents === 3000);

console.log('7) Fila com dono: carimbo e coalescing só do mesmo dono');
setActiveScope('u:dono-a');
resetQueue();
enqueueSyncOperation('cliente', 'criar', 'c-a', 'Cliente A');
check('operação carimbada com o dono do escopo', loadSyncQueue()[0]?.ownerId === 'dono-a');
enqueueSyncOperation('cliente', 'editar', 'c-a', 'Cliente A editado');
check('coalescing do mesmo dono continua 1', loadSyncQueue().length === 1);
// Operação estrangeira do mesmo registro não é reaproveitada.
saveSyncQueue([
  ...loadSyncQueue(),
  { ...makeOp('op-estrangeira', 'c-b'), ownerId: 'dono-b' },
]);
enqueueSyncOperation('cliente', 'editar', 'c-b', 'Tentando editar B');
const mixed = loadSyncQueue();
check('coalescing não toca operação de outra conta', mixed.filter((op) => op.entityId === 'c-b').length === 2);
check('estrangeira preserva dono', mixed.find((op) => op.id === 'op-estrangeira')?.ownerId === 'dono-b');
setActiveScope('local');
resetQueue();
enqueueSyncOperation('cliente', 'criar', 'c-local', 'Local');
check('operação local sem dono', loadSyncQueue()[0]?.ownerId === null);

console.log('8) Normalização e mesclagem preservam dono/bloqueada');
writeStorage('nexora-sync-queue', [
  { id: 'op1', entity: 'venda', entityId: 's1', label: 'V', operation: 'criar', createdAt: '2026-01-01', status: 'bloqueada', attempts: 2, ownerId: 'dono-a', blockedReason: 'motivo', lastErrorCode: '23503', lastAttemptAt: '2026-01-02' },
]);
const normalized = loadSyncQueue()[0];
check('bloqueada preservada', normalized?.status === 'bloqueada' && normalized?.blockedReason === 'motivo');
check('dono/código/tentativa preservados', normalized?.ownerId === 'dono-a' && normalized?.lastErrorCode === '23503' && normalized?.lastAttemptAt === '2026-01-02');
const mergedOwner = mergeSyncQueues([], [{ ...makeOp('op-m', 'x'), ownerId: 'dono-b', status: 'bloqueada' }]);
check('merge preserva dono e bloqueada', mergedOwner[0]?.ownerId === 'dono-b' && mergedOwner[0]?.status === 'bloqueada');
check('bloqueada conta como pendência', pendingSyncCount(mergedOwner) === 1);

console.log('9) Planejamento: estrangeira/nula/órfã bloqueiam sem travar o resto');
const planData = {
  clients: [{ id: 'c1', name: 'Maria' }],
  products: [{ id: 'p1', name: 'Bolo' }],
  sales: [
    { id: 's-ok', clientId: 'c1', description: 'Venda ok' },
    { id: 's-offline', clientId: 'OFFLINE', description: 'Venda de outra conta' },
  ],
  receipts: [],
  routes: [],
  orders: [{ id: 'o1', clientId: 'c1', productId: 'p1', description: 'Encomenda' }],
};
const planQueue: SyncOperation[] = [
  { ...makeOp('op-venda-offline', 's-offline'), entity: 'venda', ownerId: 'dono-a' },
  { ...makeOp('op-venda-ok', 's-ok'), entity: 'venda', ownerId: 'dono-a' },
  { ...makeOp('op-estrangeira2', 'c1'), ownerId: 'dono-b' },
  { ...makeOp('op-sem-dono', 'c1'), ownerId: null },
  { ...makeOp('op-sumida', 'nao-existe'), entity: 'venda', ownerId: 'dono-a' },
  { ...makeOp('op-encomenda', 'o1'), entity: 'encomenda', ownerId: 'dono-a' },
];
const plan = planQueueSync(planQueue, 'dono-a', planData);
check('venda ok e encomenda enviam', plan.send.map((op) => op.id).join(',') === 'op-venda-ok,op-encomenda', plan.send.map((op) => op.id).join(','));
check('venda OFFLINE bloqueada explicada', plan.blocked.some((b) => b.op.id === 'op-venda-offline' && b.reason.includes('outra conta')));
check('estrangeira bloqueada', plan.blocked.some((b) => b.op.id === 'op-estrangeira2'));
check('sem dono em conta bloqueada', plan.blocked.some((b) => b.op.id === 'op-sem-dono'));
check('registro sumido bloqueado visível', plan.blocked.some((b) => b.op.id === 'op-sumida'));
check('cliente local sem op entra antes (enqueueFirst)', plan.enqueueFirst.some((e) => e.entity === 'cliente' && e.entityId === 'c1'));
check('produto local sem op entra antes', plan.enqueueFirst.some((e) => e.entity === 'produto' && e.entityId === 'p1'));

console.log('10) Ordem por dependência e exclusões inversas');
const ordered = sortOpsByDependency([
  { ...makeOp('op-enc', 'o1'), entity: 'encomenda', ownerId: 'a' },
  { ...makeOp('op-rec', 'r1'), entity: 'recebimento', ownerId: 'a' },
  { ...makeOp('op-venda', 's1'), entity: 'venda', ownerId: 'a' },
  { ...makeOp('op-cli', 'c1'), entity: 'cliente', ownerId: 'a' },
  { ...makeOp('op-rota', 'rt1'), entity: 'rota', ownerId: 'a' },
  { ...makeOp('op-del-cli', 'c2'), entity: 'cliente', operation: 'excluir', ownerId: 'a' },
  { ...makeOp('op-del-venda', 's2'), entity: 'venda', operation: 'excluir', ownerId: 'a' },
]).map((op) => op.id);
check('cliente->venda->recebimento->rota->encomenda', ordered.slice(0, 5).join(',') === 'op-cli,op-venda,op-rec,op-rota,op-enc', ordered.join(','));
check('exclusão de venda antes da de cliente', ordered.indexOf('op-del-venda') < ordered.indexOf('op-del-cli'));

console.log('11) Classificação de erro');
check('23503 bloqueada', classifySyncError({ code: '23503' }).kind === 'blocked');
check('23505 bloqueada', classifySyncError({ code: '23505' }).kind === 'blocked');
check('42501 bloqueada', classifySyncError({ code: '42501' }).kind === 'blocked');
check('429 retry', classifySyncError({ status: 429 }).kind === 'retry');
check('5xx retry', classifySyncError({ status: 503 }).kind === 'retry');
check('rede retry', classifySyncError({ message: 'Failed to fetch' }).kind === 'retry');
check('motivo em pt-BR', classifySyncError({ code: '23503' }).reason.includes('nesta conta'));

console.log('12) Migração limpa só cobertas e só sem falhas; tombstone');
const migQueue: SyncOperation[] = [
  { ...makeOp('op-minha', 'c1'), ownerId: 'dono-a' },
  { ...makeOp('op-outra', 'c2'), ownerId: 'dono-b' },
  { ...makeOp('op-bloqueada', 'c3'), ownerId: 'dono-a', status: 'bloqueada' },
  { ...makeOp('op-excluir', 'c4'), ownerId: 'dono-a', operation: 'excluir' },
];
check('com falha não limpa nada', queueAfterMigration(migQueue, 'dono-a', 1).length === 4);
const afterMig = queueAfterMigration(migQueue, 'dono-a', 0);
check('sem falha limpa só a coberta', afterMig.length === 3 && !afterMig.some((op) => op.id === 'op-minha'));
setActiveScope('u:dono-a');
saveSyncQueue([{ ...makeOp('op-descartar', 'c1'), ownerId: 'dono-a', status: 'bloqueada' }]);
discardSyncOperation('op-descartar', 'teste');
check('descartar tira da fila', loadSyncQueue().length === 0);
check('tombstone gravado no escopo', loadSyncDiscarded().some((d) => d.id === 'op-descartar'));
const backupComTombstone = buildBackup();
check('tombstone vai no backup v7', backupComTombstone.data.syncDiscarded.length === 1);
check('backup da conta tem dono', backupComTombstone.ownerId === 'dono-a' && backupComTombstone.scopeKind === 'account');
check('aviso backup de outra conta', backupOwnerWarning(backupComTombstone, 'u:dono-b') !== null);
check('sem aviso para a mesma conta', backupOwnerWarning(backupComTombstone, 'u:dono-a') === null);
check('recarimbo só muda dono', restampBackupQueue(migQueue, 'dono-b').every((op) => op.ownerId === 'dono-b'));
setActiveScope('local');
resetQueue();

console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
if (failed > 0) process.exit(1);
