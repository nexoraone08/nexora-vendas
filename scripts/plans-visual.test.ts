// Testes estáticos da apresentação de Planos (v8.8.2) — sem rede.
// Garante: card atual em destaque, dado uma vez só (sem a antiga lista
// "Detalhes" repetindo o cabeçalho), largura contida/responsiva e
// fluxos/textos honestos intactos.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const plans = readFileSync(join(root, 'src/Plans.tsx'), 'utf8');
const css = readFileSync(join(root, 'src/styles.css'), 'utf8');
const catalog = readFileSync(join(root, 'src/planCatalog.ts'), 'utf8');

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean) {
  if (condition) {
    passed += 1;
    console.log('  ok - ' + name);
  } else {
    failed += 1;
    console.log('  FALHOU - ' + name);
  }
}

console.log('1) Estrutura nova');
check('card de assinatura atual', plans.includes('nx-current-plan'));
check('fatos em grade', plans.includes('nx-plan-facts'));
check('planos em grade contida', plans.includes('nx-plans-grid'));
check('sem lista Detalhes repetida', !plans.includes('Detalhes da sua assinatura'));
check('statusText exibido uma vez', plans.split('statusText(status)').length === 2);
check('próxima cobrança uma vez nos fatos', plans.split('Próxima cobrança').length === 2);

console.log('2) Fluxos e textos intactos');
for (const label of [
  'Atualizar status',
  'Pagar agora / atualizar cartão',
  'Começar teste de 30 dias',
  'Manter minha assinatura',
  'Cancelar assinatura',
  'Como funciona a assinatura',
]) {
  check('texto preservado: ' + label, plans.includes(label));
}
for (const handler of [
  'handleRefresh',
  'handlePayOverdue',
  'handleTrial',
  'handleSubscribe',
  'handleCancel',
  'handleUncancel',
]) {
  check('fluxo preservado: ' + handler, plans.includes(handler));
}
check('preços intactos', catalog.includes('R$ 19,90') && catalog.includes('R$ 29,90'));
check('nota honesta intacta', plans.includes('PLAN_HONESTY_NOTE'));

console.log('3) CSS contido e responsivo');
check('largura contida', css.includes('.nx-plans { max-width: 1080px'));
check('card azul-marinho', css.includes('.nx-current-plan {') && css.includes('#0b1f3a'));
check('grade 3 colunas', css.includes('grid-template-columns: repeat(3, minmax(0, 1fr))'));
check('celular 1 coluna', css.includes('@media (max-width: 900px)'));

console.log('');
console.log('Planos visual: ' + passed + ' passaram, ' + failed + ' falharam');
if (failed > 0) process.exit(1);
