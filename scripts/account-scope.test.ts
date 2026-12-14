// Testes locais da separação de contas (v8.7, Etapa 2) — sem rede.
// Escopos, tabela de boot, adoção (cópia/união/conflito/quota/mover),
// recusa, órfãos e isolamento de chaves.

import {
  adoptScopeData,
  clearTransient,
  describeSummary,
  findOrphanRecords,
  getActiveScope,
  hasPersistedSupabaseSession,
  legacySummary,
  loadMeta,
  ownerIdForScope,
  physicalKey,
  readRaw,
  resolveBootScope,
  scopeForUser,
  setActiveScope,
  summarizeScope,
  updateMeta,
  writeRaw,
  type StorageLike,
} from '../src/accountScope';
import { readStorage, writeStorage } from '../src/nexoraData';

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

function memoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
  };
}

console.log('1) Chaves físicas e isolamento');
check('legacy usa chave atual intacta', physicalKey('legacy', 'nexora-clients') === 'nexora-clients');
check('local usa nexora:v2:local:', physicalKey('local', 'nexora-clients') === 'nexora:v2:local:nexora-clients');
check('conta usa nexora:v2:u:<id>:', physicalKey('u:abc', 'nexora-sales') === 'nexora:v2:u:abc:nexora-sales');
check('dono só em escopo de conta', ownerIdForScope('u:abc') === 'abc' && ownerIdForScope('local') === null && ownerIdForScope('legacy') === null);
check('scopeForUser', scopeForUser('xyz') === 'u:xyz');

const store = memoryStorage();
writeRaw('u:a', 'nexora-clients', JSON.stringify([{ id: 'c1', name: 'Da conta A' }]), store);
writeRaw('u:b', 'nexora-clients', JSON.stringify([{ id: 'c2', name: 'Da conta B' }]), store);
writeRaw('legacy', 'nexora-clients', JSON.stringify([{ id: 'c0', name: 'Antigo' }]), store);
check('conta A não vê cliente da B', (readRaw('u:a', 'nexora-clients', store) || '').includes('conta A'));
check('legado intacto nas chaves antigas', store.map.get('nexora-clients')?.includes('Antigo') === true);
check('resumo por escopo conta certo', summarizeScope('u:a', store).counts.clients === 1);
check('meta não guarda dado de negócio', (() => {
  updateMeta({ everLoggedIn: true }, store);
  const raw = store.map.get('nexora:v2:meta') || '';
  return raw.includes('everLoggedIn') && !raw.includes('conta A');
})());

console.log('2) Tabela de boot');
check('sessão X -> u:X', resolveBootScope({ sessionUserId: 'x', legacyHasData: true, everLoggedIn: false, persistedScope: null }).scope === 'u:x');
check('sem sessão + legado + nunca logou -> legacy', resolveBootScope({ sessionUserId: null, legacyHasData: true, everLoggedIn: false, persistedScope: null }).scope === 'legacy');
check('sem sessão + legado + já logou -> local', resolveBootScope({ sessionUserId: null, legacyHasData: true, everLoggedIn: true, persistedScope: 'u:x' }).scope === 'local');
check('sem sessão sem legado -> local', resolveBootScope({ sessionUserId: null, legacyHasData: false, everLoggedIn: false, persistedScope: null }).scope === 'local');
check('logout explícito -> local', resolveBootScope({ sessionUserId: null, legacyHasData: true, everLoggedIn: false, persistedScope: 'u:x', explicitLogout: true }).scope === 'local');
const expired = resolveBootScope({ sessionUserId: null, legacyHasData: false, everLoggedIn: true, persistedScope: 'u:x', sessionExpired: true });
check('expiração mantém escopo com banner', expired.scope === 'u:x' && expired.showExpiredBanner);
check('offline com sessão persistida mantém escopo', resolveBootScope({ sessionUserId: null, legacyHasData: false, everLoggedIn: true, persistedScope: 'u:x', offlinePersistedSession: true }).scope === 'u:x');
check('offline sem escopo de conta -> local', resolveBootScope({ sessionUserId: null, legacyHasData: false, everLoggedIn: true, persistedScope: 'local', offlinePersistedSession: true }).scope === 'local');

console.log('3) Detecção de legado por conteúdo');
const legacyStore = memoryStorage();
writeRaw('legacy', 'nexora-support', JSON.stringify({ phone: '5591' }), legacyStore);
writeRaw('legacy', 'nexora-profile', JSON.stringify({ name: '' }), legacyStore);
check('só suporte/perfil padrão não conta como dado', legacySummary(legacyStore).hasData === false);
writeRaw('legacy', 'nexora-sales', JSON.stringify([{ id: 's1' }]), legacyStore);
check('venda antiga conta como dado', legacySummary(legacyStore).hasData === true);
check('descrição com contagens', describeSummary(legacySummary(legacyStore)).includes('1 venda'));

console.log('4) Adoção legado -> conta (cópia, arquivo congelado)');
const adoptStore = memoryStorage();
writeRaw('legacy', 'nexora-clients', JSON.stringify([{ id: 'c1', name: 'Maria' }, { id: 'c2', name: 'João' }]), adoptStore);
writeRaw('legacy', 'nexora-sales', JSON.stringify([{ id: 's1', clientId: 'c1' }]), adoptStore);
writeRaw('legacy', 'nexora-profile', JSON.stringify({ name: 'Ailton' }), adoptStore);
writeRaw('legacy', 'nexora-support', JSON.stringify({ phone: '5591999' }), adoptStore);
writeRaw('legacy', 'nexora-plan-cache', JSON.stringify({ plan: 'premium' }), adoptStore);
writeRaw('legacy', 'nexora-plan', JSON.stringify('premium'), adoptStore);
writeRaw('legacy', 'nexora-cloud-migrated', '1', adoptStore);
writeRaw('legacy', 'nexora-last-sync', '2026-01-01', adoptStore);
writeRaw('legacy', 'nexora-sync-queue', JSON.stringify([{ id: 'op1', entity: 'venda', entityId: 's1', ownerId: null, status: 'pendente' }]), adoptStore);
const adopted = adoptScopeData({ from: 'legacy', to: 'u:dono', storage: adoptStore });
check('adoção ok', adopted.ok, adopted.error || '');
check('clientes copiados', summarizeScope('u:dono', adoptStore).counts.clients === 2);
check('legado permanece intacto', summarizeScope('legacy', adoptStore).counts.clients === 2);
check('perfil adotado', (readRaw('u:dono', 'nexora-profile', adoptStore) || '').includes('Ailton'));
check('suporte adotado', (readRaw('u:dono', 'nexora-support', adoptStore) || '').includes('5591999'));
check('plano/cache NÃO adotados', readRaw('u:dono', 'nexora-plan-cache', adoptStore) === null && readRaw('u:dono', 'nexora-plan', adoptStore) === null);
check('migrado/last-sync NÃO adotados', readRaw('u:dono', 'nexora-cloud-migrated', adoptStore) === null && readRaw('u:dono', 'nexora-last-sync', adoptStore) === null);
check('fila recarimbada para o dono', (readRaw('u:dono', 'nexora-sync-queue', adoptStore) || '').includes('"ownerId":"dono"'));

console.log('5) Adoção com destino não-vazio: união por id, destino vence');
writeRaw('u:dono', 'nexora-clients', JSON.stringify([{ id: 'c1', name: 'Maria da conta' }, { id: 'c9', name: 'Novo' }]), adoptStore);
const union = adoptScopeData({ from: 'legacy', to: 'u:dono', storage: adoptStore });
const unionClients = JSON.parse(readRaw('u:dono', 'nexora-clients', adoptStore) || '[]') as { id: string; name: string }[];
check('união tem 3 clientes', unionClients.length === 3, JSON.stringify(unionClients));
check('conflito contado', union.conflicts >= 1, 'conflicts=' + union.conflicts);
check('destino venceu o conflito', unionClients.find((c) => c.id === 'c1')?.name === 'Maria da conta');

console.log('6) Recusa/decidir depois: nada mistura, nada apaga');
const refuseStore = memoryStorage();
writeRaw('legacy', 'nexora-clients', JSON.stringify([{ id: 'c1' }]), refuseStore);
updateMeta({ legacyDecision: 'later' }, refuseStore);
check('decisão registrada na meta', loadMeta(refuseStore).legacyDecision === 'later');
check('legado continua lá', summarizeScope('legacy', refuseStore).counts.clients === 1);
check('conta continua vazia', summarizeScope('u:quem', refuseStore).counts.clients === 0);

console.log('7) Dados locais -> conta: mover (copia, verifica, limpa)');
const moveStore = memoryStorage();
writeRaw('local', 'nexora-clients', JSON.stringify([{ id: 'c1', name: 'Local' }]), moveStore);
writeRaw('local', 'nexora-sync-queue', JSON.stringify([{ id: 'op1', entityId: 'c1', ownerId: null }]), moveStore);
const moved = adoptScopeData({ from: 'local', to: 'u:dono', move: true, storage: moveStore });
check('mover ok', moved.ok && moved.moved);
check('destino recebeu', summarizeScope('u:dono', moveStore).counts.clients === 1);
check('local limpo depois de verificar', summarizeScope('local', moveStore).counts.clients === 0);
check('fila movida recarimbada', (readRaw('u:dono', 'nexora-sync-queue', moveStore) || '').includes('"ownerId":"dono"'));

console.log('8) Quota simulada: rollback, origem intacta');
const quotaBase = memoryStorage();
writeRaw('legacy', 'nexora-clients', JSON.stringify([{ id: 'c1' }]), quotaBase);
writeRaw('legacy', 'nexora-sales', JSON.stringify([{ id: 's1', clientId: 'c1' }]), quotaBase);
writeRaw('u:dono', 'nexora-clients', JSON.stringify([{ id: 'c9' }]), quotaBase);
let writes = 0;
const quotaStore: StorageLike = {
  getItem: (k) => quotaBase.getItem(k),
  removeItem: (k) => quotaBase.removeItem(k),
  setItem: (k, v) => {
    writes += 1;
    if (writes === 2) throw new Error('QuotaExceededError: quota exceeded');
    quotaBase.setItem(k, v);
  },
};
const quota = adoptScopeData({ from: 'legacy', to: 'u:dono', storage: quotaStore });
check('quota devolve erro', quota.ok === false && Boolean(quota.error));
check('destino restaurado (rollback)', (readRaw('u:dono', 'nexora-clients', quotaBase) || '').includes('c9'));
check('origem intacta na quota', summarizeScope('legacy', quotaBase).counts.clients === 1);

console.log('9) Órfãos (findOrphanRecords)');
const orphans = findOrphanRecords({
  clients: [{ id: 'c1' }],
  products: [{ id: 'p1' }],
  sales: [
    { id: 's1', clientId: 'c1', productId: 'p1', description: 'Ok' },
    { id: 's2', clientId: 'OFFLINE', description: 'Cliente de outra conta' },
  ],
  receipts: [{ id: 'r1', clientId: 'c1', allocations: [{ saleId: 'sumiu' }] }],
  credits: [{ id: 'cr1', clientId: 'ninguem' }],
  orders: [{ id: 'o1', clientId: 'c1', productId: 'pX', description: 'Encomenda' }],
  routes: [{ id: 'rt1', name: 'Rota', visits: [{ clientId: 'c1' }, { clientId: 'fora' }] }],
});
check('venda órfã de cliente detectada', orphans.some((o) => o.entity === 'venda' && o.missing === 'cliente' && o.missingId === 'OFFLINE'));
check('recebimento órfão de venda detectado', orphans.some((o) => o.entity === 'recebimento' && o.missing === 'venda'));
check('crédito órfão detectado', orphans.some((o) => o.entity === 'credito'));
check('encomenda órfã de produto detectada', orphans.some((o) => o.entity === 'encomenda' && o.missing === 'produto'));
check('rota órfã detectada', orphans.some((o) => o.entity === 'rota'));
check('registro ok não é órfão', !orphans.some((o) => o.id === 's1'));

console.log('10) Transitórias e sessão persistida');
const transientStore = memoryStorage();
writeRaw('u:a', 'nexora-sale-prefill', '{"clientId":"c1"}', transientStore);
writeRaw('u:a', 'nexora-clients', '[]', transientStore);
clearTransient('u:a', transientStore);
check('transitória limpa no logout', readRaw('u:a', 'nexora-sale-prefill', transientStore) === null);
check('dado de negócio não é transitório', readRaw('u:a', 'nexora-clients', transientStore) === '[]');
const sessionStore = memoryStorage();
check('sem sessão persistida', hasPersistedSupabaseSession(sessionStore) === false);
sessionStore.setItem('sb-projeto-auth-token', 'valor-que-nao-leio');
check('sessão persistida detectada pelo nome da chave', hasPersistedSupabaseSession(sessionStore) === true);

console.log('11) Helpers resolvem escopo ativo');
setActiveScope('u:ativo');
writeStorage('nexora-clients', [{ id: 'c1', name: 'Ativo' }]);
check('gravou na chave da conta ativa', (localStorage.getItem('nexora:v2:u:ativo:nexora-clients') || '').includes('Ativo'));
check('não gravou na chave legada', localStorage.getItem('nexora-clients') === null);
setActiveScope('local');
check('troca de escopo não vaza dado', readStorage<unknown[]>('nexora-clients', []).length === 0);
check('escopo ativo em memória', getActiveScope() === 'local');

console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
if (failed > 0) process.exit(1);
