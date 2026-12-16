// Testes dos P0 de sincronização (v8.14.0, revisão técnica v8.13):
// P0-1 edição durante o sync não se perde (fila relida, revisão da
// operação, reconciliação de registro só local, trava de concorrência);
// P0-2 tela velha não sobrescreve o download (evento de dados baixados
// remonta o conteúdo; outra aba idem via evento storage).
// Sem Supabase real: funções puras + fila real em LocalStorage memória
// + verificações estáticas da fiação (padrão das outras suítes).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  enqueueSyncOperation,
  loadSyncQueue,
  saveSyncQueue,
  type SyncOperation,
} from '../src/nexoraData';
import { setActiveScope, isRecordListStorageKey, physicalKey } from '../src/accountScope';
import {
  mergeDownloadedRecords,
  removeQueueOp,
  updateQueueOp,
  queueOpChangedSince,
  pendingOpsArrivedDuringSync,
  SYNC_DATA_CHANGED_EVENT,
} from '../src/sync';

setActiveScope('local');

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

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

function makeOp(id: string, entityId: string, extra: Partial<SyncOperation> = {}): SyncOperation {
  return {
    id,
    entity: 'venda',
    entityId,
    label: 'Venda ' + entityId,
    operation: 'criar',
    createdAt: new Date().toISOString(),
    status: 'pendente',
    attempts: 0,
    ownerId: 'dono-1',
    revision: 0,
    ...extra,
  };
}

console.log('1) P0-1: confirmar operação não apaga operação nascida durante o sync');
// Simula o sync: snapshot da fila, usuário lança venda nova durante o
// envio (enqueue grava no armazenamento), sync confirma a antiga
// relendo a fila — a nova tem de sobreviver.
setActiveScope('u:dono-1');
saveSyncQueue([makeOp('op-antiga', 'venda-1')]);
const snapshot = loadSyncQueue();
enqueueSyncOperation('venda', 'criar', 'venda-2', 'Venda nova durante o sync');
check('operação nova entrou na fila durante o sync', loadSyncQueue().length === 2);
saveSyncQueue(removeQueueOp(loadSyncQueue(), 'op-antiga'));
check(
  'confirmar a antiga preserva a nova (antes: cópia velha apagava a nova)',
  loadSyncQueue().length === 1 && loadSyncQueue()[0]?.entityId === 'venda-2'
);
check('snapshot velho era o que apagava (reprodução do bug)',
  removeQueueOp(snapshot, 'op-antiga').length === 0);

// Falha/bloqueio idem: patch relido não apaga a operação nova.
saveSyncQueue([makeOp('op-a', 'venda-1')]);
enqueueSyncOperation('cliente', 'criar', 'cliente-9', 'Cliente durante o sync');
saveSyncQueue(
  updateQueueOp(loadSyncQueue(), 'op-a', (op) => ({
    ...op,
    status: 'erro' as const,
    attempts: (op.attempts || 0) + 1,
  }))
);
const afterPatch = loadSyncQueue();
check(
  'marcar erro relendo a fila preserva operação nova',
  afterPatch.length === 2 &&
    afterPatch.find((o) => o.id === 'op-a')?.status === 'erro' &&
    afterPatch.some((o) => o.entityId === 'cliente-9')
);

console.log('2) P0-1: editar o mesmo registro durante o envio mantém a operação');
// A edição coalesce na mesma operação e sobe a revisão: o sync percebe
// que mudou desde o snapshot e NÃO remove a operação ao confirmar.
saveSyncQueue([makeOp('op-edit', 'venda-5', { operation: 'editar' })]);
const sendingSnapshot = loadSyncQueue()[0];
enqueueSyncOperation('venda', 'editar', 'venda-5', 'Venda editada durante o envio');
const current = loadSyncQueue()[0];
check('coalescing sobe a revisão da operação',
  (current.revision ?? 0) > (sendingSnapshot.revision ?? 0));
check('sync detecta mudança desde o snapshot (não remove ao confirmar)',
  queueOpChangedSince(loadSyncQueue(), sendingSnapshot));
check('sem edição no meio, não detecta mudança',
  !queueOpChangedSince([sendingSnapshot], sendingSnapshot));

console.log('3) P0-1: criar+excluir durante o envio vira exclusão de verdade');
// Se o "criar" já está sendo enviado (sendingAt) ou já foi tentado,
// cancelar os dois deixaria a linha na nuvem e o registro ressuscitaria.
saveSyncQueue([makeOp('op-criar', 'venda-7', { sendingAt: new Date().toISOString() })]);
enqueueSyncOperation('venda', 'excluir', 'venda-7', 'Venda excluída durante o envio');
check(
  'excluir durante o envio não cancela: vira operação excluir',
  loadSyncQueue().length === 1 && loadSyncQueue()[0]?.operation === 'excluir'
);
saveSyncQueue([makeOp('op-criar2', 'venda-8', { attempts: 1 })]);
enqueueSyncOperation('venda', 'excluir', 'venda-8', 'Venda excluída após tentativa');
check('excluir após tentativa também vira excluir',
  loadSyncQueue().length === 1 && loadSyncQueue()[0]?.operation === 'excluir');
saveSyncQueue([makeOp('op-criar3', 'venda-9')]);
enqueueSyncOperation('venda', 'excluir', 'venda-9', 'Nunca enviada');
check('criar+excluir sem nunca enviar continua cancelando (comportamento atual)',
  loadSyncQueue().length === 0);

console.log('4) P0-1: operação que chegou durante o sync agenda nova passagem');
const initial = [makeOp('op-1', 'venda-1'), makeOp('op-2', 'venda-2', { revision: 3 })];
const arrived = pendingOpsArrivedDuringSync(
  initial,
  [
    makeOp('op-2', 'venda-2', { revision: 4 }), // editada durante
    makeOp('op-3', 'venda-3'), // nasceu durante
    makeOp('op-4', 'venda-4', { ownerId: 'outra-conta' }),
    makeOp('op-5', 'venda-5', { status: 'bloqueada' }),
    makeOp('op-6', 'venda-6', { status: 'erro' }),
  ],
  'dono-1'
);
check(
  'nova passagem só para pendente do dono nova/editada',
  arrived.length === 2 && arrived.some((o) => o.id === 'op-3') && arrived.some((o) => o.id === 'op-2')
);
check('nada novo = nenhuma passagem extra',
  pendingOpsArrivedDuringSync(initial, initial, 'dono-1').length === 0);

console.log('5) P0-1: reconciliação — registro só local é enfileirado para subir');
const t1 = '2026-12-16T10:00:00.000Z';
let merge = mergeDownloadedRecords({
  local: [{ id: 'orfao', name: 'Venda criada durante o sync', updatedAt: t1 }],
  cloud: [],
  tombstones: [],
  pendingIds: new Set(),
});
check(
  'só local sem operação: mantém e enfileira criar (autocura)',
  merge.merged.length === 1 && merge.enqueueIds.includes('orfao')
);
merge = mergeDownloadedRecords({
  local: [{ id: 'orfao', name: 'Já na fila', updatedAt: t1 }],
  cloud: [],
  tombstones: [],
  pendingIds: new Set(['orfao']),
});
check('só local já pendente: não enfileira de novo', merge.enqueueIds.length === 0);
merge = mergeDownloadedRecords({
  local: [{ id: 'apagado', name: 'Excluído no outro', updatedAt: t1 }],
  cloud: [],
  tombstones: [{ entity: 'venda', entityId: 'apagado', deletedAt: '2026-12-16T11:00:00.000Z' }],
  pendingIds: new Set(),
});
check('tombstone continua apagando, sem enfileirar',
  merge.merged.length === 0 && merge.enqueueIds.length === 0);

console.log('6) P0-2: outra aba — chave de negócio do escopo ativo é reconhecida');
check('chave física de vendas da conta ativa',
  isRecordListStorageKey(physicalKey('u:dono-1', 'nexora-sales'), 'u:dono-1'));
check('chave de outra conta não remonta',
  !isRecordListStorageKey(physicalKey('u:outra', 'nexora-sales'), 'u:dono-1'));
check('fila/meta não remontam (não são lista de registros)',
  !isRecordListStorageKey(physicalKey('u:dono-1', 'nexora-sync-queue'), 'u:dono-1') &&
    !isRecordListStorageKey('nexora:v2:meta', 'u:dono-1'));
check('escopo local idem',
  isRecordListStorageKey(physicalKey('local', 'nexora-clients'), 'local'));

console.log('7) Fiação: trava, fila relida, evento de download, remontagem');
const syncSource = read('src/sync.ts');
const appSource = read('src/App.tsx');
check('syncNow tem trava de concorrência (uma execução por vez)',
  syncSource.includes('syncRunning') && syncSource.includes('syncRerunOwner'));
check('trava entre abas via Web Locks quando disponível',
  syncSource.includes('locks.request') && syncSource.includes("'nexora-sync'"));
check('sync não regrava cópia velha da fila',
  !syncSource.includes('queue = queue.filter') && !syncSource.includes('saveSyncQueue(queue)'));
check('download avisa quando muda dados (evento dedicado)',
  syncSource.includes(SYNC_DATA_CHANGED_EVENT) &&
    syncSource.includes('downloaded + result.updated + result.deleted > 0'));
check('App remonta o conteúdo ao baixar dados de outro aparelho',
  appSource.includes('SYNC_DATA_CHANGED_EVENT') && appSource.includes('setContentNonce'));
check('App trata mudança de outra aba (storage de lista de registros)',
  appSource.includes('isRecordListStorageKey'));
check('download remescla se o local mudou durante a gravação',
  syncSource.includes('remerge') || syncSource.includes('remescla'));

console.log(`\nSync P0: ${passed} passaram, ${failed} falharam.`);
if (failed > 0) process.exit(1);
