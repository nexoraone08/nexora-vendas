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
  get length() { return __store.size; },
  key: (i) => [...__store.keys()][i] ?? null,
};
globalThis.CustomEvent = class CustomEvent {
  constructor(type, init) { this.type = type; this.detail = init?.detail; }
};
globalThis.Event = class Event { constructor(type) { this.type = type; } };
globalThis.navigator = { onLine: true };
globalThis.window = {
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
  location: { pathname: '/', search: '', hash: '', origin: 'http://localhost' },
  history: { replaceState: () => {} },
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

// 4) Separação de contas (v8.7, Etapa 2): escopos, boot, adoção, órfãos.
runTest('account-scope.test.ts', 'nexora-v7-test-scope.cjs');
// 5) Autenticação (v8.7, Etapa 3): retorno de link, validações,
//    ensureProfile com dedupe, flag de recuperação, plano por escopo.
runTest('auth-logic.test.ts', 'nexora-v7-test-auth.cjs');

// 6) Segurança do plano (v8.6, auditoria C1/C2): schemas/migração sem
//    escrita de plano/cobrança para authenticated e frontend sem enviar
//    colunas sensíveis. Verificação estática, sem Supabase ao vivo.
runTest('security-schema.test.ts', 'nexora-v7-test-security.cjs');

// 7) Etapa 6 / v8.8: offline instalável, sync entre aparelhos,
// centavos, dado corrompido, backup forte/atômico, planos honestos.
runTest('etapa6.test.ts', 'nexora-v7-test-etapa6.cjs');

// 8) Rota no hash (v8.8.2): F5 na mesma tela, link direto, inválida
// no Painel Inicial, precedência checkout/recovery.
runTest('routing.test.ts', 'nexora-v7-test-routing.cjs');

// 9) Planos visual (v8.8.2): card atual, sem repetição, fluxos intactos.
runTest('plans-visual.test.ts', 'nexora-v7-test-plans.cjs');

// 10) Item do Checkout (v8.8.3): nome <= 30 caracteres nos dois planos.
runTest('checkout-item.test.ts', 'nexora-v7-test-checkout-item.cjs');

// 11) Suporte oficial por e-mail (v8.12.2): contato@nexoravendas.app.br,
// sem numero pessoal e sem variavel de ambiente.
runTest('support.test.ts', 'nexora-v7-test-support.cjs');

// 12) Página de venda (v8.8.6): entrada deslogada, planos do
// catálogo real, links jurídicos e âncoras sem conflito de rota.
runTest('sales-page.test.ts', 'nexora-v7-test-sales.cjs');

// 13) Pix v8.9: documento, liberação só no RECEIVED, tela/função/legal.
runTest('pix.test.ts', 'nexora-v7-test-pix.cjs');

// 14) Notificações v8.10.0: central de avisos com dados reais, sino,
// permissão só no clique, service worker (clique + push preparado).
runTest('notifications.test.ts', 'nexora-v7-test-notifications.cjs');

// 15) Auditoria v8.10.1: e-mail forjado (A1), upgrade Pix (A2),
// textos honestos da oferta.
runTest('audit-v8-10-1.test.ts', 'nexora-v7-test-audit.cjs');

// 16) Assistente de IA v8.11.0: cota por plano, lista fechada de ações,
// confirmação contra dados reais, execução igual às telas, limites.
runTest('ai-assistant.test.ts', 'nexora-v7-test-ai.cjs');

// 17) Perfil v8.12.2: botão Salvar informações (rascunho), empresa,
// foto local reduzida por conta, sem flutuante do WhatsApp e com
// suporte oficial por e-mail na barra de opções + menu Mais.
runTest('profile-settings.test.ts', 'nexora-v7-test-profile.cjs');

// 18) Instalação como aplicativo v8.13.0: ícones 192/maskable/180,
// manifest, botão Instalar (beforeinstallprompt + passo a passo por
// aparelho, incl. navegador interno do WhatsApp) e prévia do link.
runTest('install-pwa.test.ts', 'nexora-v7-test-install.cjs');

// 19) Painel Inicial v8.13.0: ações rápidas primeiro, abaixo da
// saudação; sino de avisos maior com contador legível.
runTest('dashboard-home.test.ts', 'nexora-v7-test-dashboard.cjs');

// 20) Sync P0 v8.14.0: edição durante o sync não se perde (fila
// relida, revisão, reconciliação, trava) e tela velha não sobrescreve
// o download (evento de dados baixados + outra aba remontam).
runTest('sync-p0.test.ts', 'nexora-v7-test-sync-p0.cjs');
