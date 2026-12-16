// Testes locais de rota no hash (v8.8.2) — sem rede.
// F5 reabre na mesma tela, link direto abre na tela, inválida cai no
// Painel Inicial, checkout/recovery têm precedência e parâmetros
// existentes nunca são apagados pela navegação.

import {
  DEFAULT_PAGE,
  PAGE_SLUGS,
  SALES_PAGE,
  hashForPage,
  isAuthHash,
  isKnownPage,
  pageFromHash,
  resolveEntryPage,
  resolveInitialPage,
  urlForPage,
} from '../src/routing';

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

console.log('1) Tela <-> hash');
for (const page of Object.keys(PAGE_SLUGS)) {
  check('ida e volta: ' + page, pageFromHash(hashForPage(page)) === page);
}
check('clientes vira #/clientes', hashForPage('Clientes') === '#/clientes');
check('planos vira #/planos', hashForPage('Planos e assinatura') === '#/planos');
check('tela desconhecida vira início', hashForPage('Nada') === '#/inicio');
check('isKnownPage conhece Clientes', isKnownPage('Clientes'));
check('isKnownPage recusa inventada', !isKnownPage('Inventada'));

console.log('2) Hash -> tela (F5 e link direto)');
check('F5 em #/clientes reabre Clientes', pageFromHash('#/clientes') === 'Clientes');
check('F5 em #/planos reabre Planos', pageFromHash('#/planos') === 'Planos e assinatura');
check('barra no fim tolerada', pageFromHash('#/financeiro/') === 'Financeiro');
check('maiúsculas toleradas', pageFromHash('#/CLIENTES') === 'Clientes');
check('slug inválido é null', pageFromHash('#/nao-existe') === null);
check('hash vazio é null', pageFromHash('') === null);
check('só # é null', pageFromHash('#') === null);
check('#/ sozinho é null', pageFromHash('#/') === null);

console.log('3) Hash de auth não é rota');
check('recovery é auth', isAuthHash('#access_token=abc&type=recovery'));
check('signup é auth', isAuthHash('#access_token=abc&type=signup'));
check('erro de link é auth', isAuthHash('#error=access_denied&error_code=otp_expired'));
check('rota não é auth', !isAuthHash('#/clientes'));
check('vazio não é auth', !isAuthHash(''));
check('auth não vira tela', pageFromHash('#access_token=abc&type=recovery') === null);

console.log('4) Tela inicial com precedências');
check('F5 mantém a tela', resolveInitialPage('#/relatorios', '') === 'Relatórios');
check('sem hash abre início', resolveInitialPage('', '') === DEFAULT_PAGE);
check('hash inválido cai no início', resolveInitialPage('#/xyz', '') === DEFAULT_PAGE);
check(
  'checkout sucesso abre Planos',
  resolveInitialPage('', '?checkout=sucesso') === 'Planos e assinatura'
);
check(
  'checkout cancelado abre Planos',
  resolveInitialPage('', '?checkout=cancelado') === 'Planos e assinatura'
);
check(
  'checkout tem precedência sobre rota',
  resolveInitialPage('#/clientes', '?checkout=expirado') === 'Planos e assinatura'
);
check(
  'recovery abre Conta (gate manda antes)',
  resolveInitialPage('#access_token=abc&type=recovery', '') === 'Conta e nuvem'
);
check(
  'erro de link abre Conta',
  resolveInitialPage('#error=access_denied&error_code=otp_expired', '') === 'Conta e nuvem'
);

console.log('5) Navegação preserva parâmetros');
check(
  'url simples',
  urlForPage('Clientes', '/', '') === '/#/clientes'
);
check(
  'checkout preservado ao navegar',
  urlForPage('Clientes', '/', '?checkout=sucesso') === '/?checkout=sucesso#/clientes'
);
check(
  'caminho preservado',
  urlForPage('Planos e assinatura', '/app', '') === '/app#/planos'
);

console.log('6) Entrada com sessão (v8.8.6: página de venda)');
const signedOutLocal = { signedIn: false, localScope: true };
const signedIn = { signedIn: true, localScope: false };
check('venda vira #/inicio-vendas', hashForPage(SALES_PAGE) === '#/inicio-vendas');
check('deslogado sem rota abre venda', resolveEntryPage('', '', signedOutLocal) === SALES_PAGE);
check('deslogado rota inválida abre venda', resolveEntryPage('#/xyz', '', signedOutLocal) === SALES_PAGE);
check('deslogado #/inicio-vendas abre venda', resolveEntryPage('#/inicio-vendas', '', signedOutLocal) === SALES_PAGE);
check('logado sem rota abre Painel', resolveEntryPage('', '', signedIn) === DEFAULT_PAGE);
check('logado #/inicio-vendas abre venda', resolveEntryPage('#/inicio-vendas', '', signedIn) === SALES_PAGE);
check('deslogado #/inicio explícito abre Painel local', resolveEntryPage('#/inicio', '', signedOutLocal) === DEFAULT_PAGE);
check('deslogado #/termos abre Termos', resolveEntryPage('#/termos', '', signedOutLocal) === 'Termos de Uso');
check('deslogado #/privacidade abre Privacidade', resolveEntryPage('#/privacidade', '', signedOutLocal) === 'Política de Privacidade');
check('deslogado #/conta abre Conta', resolveEntryPage('#/conta', '', signedOutLocal) === 'Conta e nuvem');
check(
  'checkout deslogado continua em Planos',
  resolveEntryPage('', '?checkout=sucesso', signedOutLocal) === 'Planos e assinatura'
);
check(
  'auth deslogado continua em Conta',
  resolveEntryPage('#access_token=abc&type=recovery', '', signedOutLocal) === 'Conta e nuvem'
);
check(
  'sessão expirada (escopo da conta) não cai na venda',
  resolveEntryPage('', '', { signedIn: false, localScope: false }) === DEFAULT_PAGE
);

console.log('');
console.log('Rota/hash: ' + passed + ' passaram, ' + failed + ' falharam');
if (failed > 0) process.exit(1);
