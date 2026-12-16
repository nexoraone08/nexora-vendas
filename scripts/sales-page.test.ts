// Testes estáticos da página de venda (v8.8.6) — sem rede.
// Garante: visual/textos da prévia aprovada, recursos por plano do
// mesmo catálogo da tela de Planos (com nota honesta, sem nota de
// prévia), links jurídicos internos, âncoras sem conflito com a
// rota no hash e botões Entrar/Criar conta no modo certo.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const sales = readFileSync(join(root, 'src/SalesPage.tsx'), 'utf8');
const css = readFileSync(join(root, 'src/sales.css'), 'utf8');
const app = readFileSync(join(root, 'src/App.tsx'), 'utf8');
const account = readFileSync(join(root, 'src/Account.tsx'), 'utf8');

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

console.log('1) Conteúdo aprovado, sem invenção');
for (const label of [
  'Sua caderneta',
  'Testar grátis por 30 dias',
  'Sem cartão. Sem cobrança automática ao fim do teste.',
  'O problema que você conhece',
  'Funciona offline',
  'Como funciona',
  'Planos e preços',
  'Perguntas frequentes',
  'Troque a caderneta pelo controle.',
  'O sistema emite nota fiscal?',
]) {
  check('texto da prévia: ' + label, sales.includes(label));
}
check('sem depoimento inventado', !/depoimento/i.test(sales));
check('sem nota de prévia', !sales.includes('Nota da prévia') && !css.includes('preview-note'));

console.log('2) Planos exatamente como a tela de Planos');
check('usa o catálogo de planos', sales.includes("from './planCatalog'"));
check('renderiza PLAN_CATALOG', sales.includes('PLAN_CATALOG.map'));
check('recursos vêm do catálogo', sales.includes('plan.features.map'));
check('nota honesta exibida', sales.includes('PLAN_HONESTY_NOTE'));
check('sem preço duplicado no código', !sales.includes('R$ 19,90') && !sales.includes('R$ 29,90'));

console.log('3) Fluxo deslogado/logado');
check('botão Entrar', sales.includes('onEnter') && sales.includes('Entrar'));
check('botão Criar conta/teste', sales.includes('onCreateAccount'));
check('logado vai ao Painel', sales.includes('Ir para o Painel Inicial'));
check('App decide entrada com sessão', app.includes('resolveEntryPage'));
check('App renderiza venda em tela cheia', app.includes('page === SALES_PAGE'));
check('escopo local passado ao conteúdo', app.includes("localScope={scope === 'local'}"));
check('Entrar abre modo login', app.includes("setAccountInitialMode('login')"));
check('Criar conta abre modo signup', app.includes("setAccountInitialMode('signup')"));
check('Account aceita initialMode', account.includes('initialMode'));

console.log('4) Links e âncoras');
check('link Termos interno', sales.includes('href="#/termos"'));
check('link Privacidade interno', sales.includes('href="#/privacidade"'));
check('sem âncora que quebra a rota', !/href="#(beneficios|planos|faq|como-funciona)"/.test(sales));
check('seções rolam sem tocar no hash', sales.includes('scrollIntoView'));
check('sem link externo do próprio site', !sales.includes('https://www.nexoravendas.app.br'));

console.log('5) CSS escopado');
check('escopo .nx-sales', css.includes('.nx-sales{'));
check('sem seletor global de seção/rodapé', !/^section\{/m.test(css) && !/^footer\{/m.test(css));
check('responsivo celular', css.includes('@media(max-width:560px)'));

console.log('');
console.log('Página de venda: ' + passed + ' passaram, ' + failed + ' falharam');
if (failed > 0) process.exit(1);
