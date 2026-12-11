// Roda os testes locais da v6 sem Supabase real.
// Uso: node scripts/run-local-tests.mjs
// Empacota o teste com o esbuild (já vem com o Vite) e roda no Node com
// um LocalStorage em memória e um window mínimo.

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outFile = join('/tmp', 'nexora-v6-test.cjs');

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

writeFileSync(join('/tmp', 'nexora-v6-test-prelude.mjs'), prelude);

execFileSync(join(root, 'node_modules', '.bin', 'esbuild'), [
  join(root, 'scripts', 'sync-logic.test.ts'),
  '--bundle',
  '--platform=node',
  '--format=cjs',
  '--outfile=' + outFile,
  '--banner:js=' + prelude.replace(/\n/g, ' '),
], { stdio: 'inherit' });

execFileSync(process.execPath, [outFile], { stdio: 'inherit' });
