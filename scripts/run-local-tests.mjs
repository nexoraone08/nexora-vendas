// Roda os testes locais da v7 sem Supabase real e sem Asaas real.
// Uso: node scripts/run-local-tests.mjs
// Empacota cada teste com o esbuild (já vem com o Vite) e roda no Node com
// um LocalStorage em memória e um window mínimo.

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const prelude = `
const __store = new Map();
globalThis.localStorage = {
  getItem: (k) => (__store.has(k) ? __store.get(k) : null),
  setItem: (k, v) => { __store.set(k, String(v)); },
  removeItem: (k) => { __store.delete(k); },
  clear: () => { __store.clear(); },
};
globalThis.window = {
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
};
`;

writeFileSync(join('/tmp', 'nexora-v7-test-prelude.mjs'), prelude);

function runTest(entry, outName) {
  const outFile = join('/tmp', outName);
  execFileSync(join(root, 'node_modules', '.bin', 'esbuild'), [
    join(root, 'scripts', entry),
    '--bundle',
    '--platform=node',
    '--format=cjs',
    '--outfile=' + outFile,
    '--banner:js=' + prelude.replace(/\n/g, ' '),
  ], { stdio: 'inherit' });
  execFileSync(process.execPath, [outFile], { stdio: 'inherit' });
}

// 1) Sincronização / backup / conversão local → nuvem (v6, mantido).
runTest('sync-logic.test.ts', 'nexora-v7-test-sync.cjs');
// 2) Máquina de estados da cobrança Asaas (v7.1): trial, carência,
//    cancelamento programado, idempotência e eventos fora de ordem.
runTest('billing-logic.test.ts', 'nexora-v7-test-billing.cjs');
// 3) Resolução do dono do evento Asaas (v7.6): checkoutSession, evento
//    irmão, dono único sem adivinhar entre contas.
runTest('owner-resolution.test.ts', 'nexora-v7-test-owner.cjs');

// 4) Segurança do plano (v8.6, auditoria C1/C2): schemas/migração sem
//    escrita de plano/cobrança para authenticated e frontend sem enviar
//    colunas sensíveis. Verificação estática, sem Supabase ao vivo.
runTest('security-schema.test.ts', 'nexora-v7-test-security.cjs');
