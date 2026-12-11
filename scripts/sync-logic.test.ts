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
  SYNC_QUEUE_MAX,
  type SyncOperation,
} from '../src/nexoraData';
import { buildBackup, validateBackup } from '../src/backup.ts';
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
  try {
    localStorage.removeItem('nexora-sync-queue-blocked');
  } catch {
    // Sem armazenamento no teste: ignora.
  }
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

console.log('5) Backup v6: plano incluído; backups antigos continuam válidos');
savePlanId('profissional');
const backup = buildBackup();
check('backup é versão 6', backup.version === 6, 'versão=' + backup.version);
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

console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
if (failed > 0) process.exit(1);
