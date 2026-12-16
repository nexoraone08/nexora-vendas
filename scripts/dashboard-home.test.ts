// Painel Inicial v8.13.1 (correção do Ailton): botões de ação
// rápida depois do herói A Receber e dos indicadores, acima de
// Desempenho das Vendas e Maiores Devedores; botão de instalação
// pequeno à esquerda do sino no topo (v8.13.3), sem cartão/faixa
// visível para quem está logado; sino de avisos maior.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

let passed = 0;
let failed = 0;
function check(label: string, cond: boolean) {
  if (cond) { passed++; } else { failed++; console.error('FALHOU:', label); }
}

const root = process.cwd();
const app = readFileSync(join(root, 'src/App.tsx'), 'utf8');
const styles = readFileSync(join(root, 'src/styles.css'), 'utf8');

const greetingAt = app.indexOf('nx-greeting');
const quickAt = app.indexOf('className="nx-quick-actions"');
const heroAt = app.indexOf('className="nx-hero"');
const indicatorsAt = app.indexOf('className="nx-indicators"');
const chartAt = app.indexOf('<Card title="Desempenho das Vendas"');
const debtorsAt = app.indexOf('<Card title="Maiores Devedores"');
const installAt = app.indexOf('<InstallApp variant="dashboard" />');

check('acoes rapidas existem no Painel', quickAt > 0);
check('acoes rapidas nao ficam logo abaixo da saudacao',
  greetingAt > 0 && heroAt > greetingAt && quickAt > heroAt);
check('acoes rapidas depois do heroi A Receber',
  heroAt > 0 && quickAt > heroAt);
check('acoes rapidas depois dos indicadores',
  indicatorsAt > 0 && quickAt > indicatorsAt);
check('acoes rapidas acima de Desempenho das Vendas',
  chartAt > 0 && quickAt < chartAt);
check('acoes rapidas acima de Maiores Devedores',
  debtorsAt > 0 && quickAt < debtorsAt);
check('topo do Painel: Instalar antes do sino, sino perto da data',
  installAt > greetingAt && installAt < heroAt &&
    installAt < app.indexOf('className="nx-bell"') &&
    app.indexOf('className="nx-bell"') <
      app.indexOf('nx-topbar-divider') &&
    app.indexOf('nx-topbar-divider') <
      app.indexOf('nx-topbar-date') &&
    installAt < app.indexOf('className="nx-dashboard"'));

const quickSection = app.slice(quickAt, chartAt);
for (const label of [
  'Nova Venda',
  'Novo Cliente',
  'Registrar Pagamento',
  'Cobrar Cliente',
  'Consultar Extrato',
]) {
  check(`acao rapida "${label}" na fileira de acoes rapidas`,
    quickSection.includes(label));
}
check('cinco botoes de acao rapida, sem duplicar no rodape',
  (app.match(/nx-quick-action qa-/g) || []).length === 5);
check('atalhos continuam para as mesmas telas',
  quickSection.includes("navigate('Nova venda')") &&
    quickSection.includes("navigate('Clientes')") &&
    quickSection.includes("navigate('Financeiro')") &&
    quickSection.includes("navigate('Rotas e Cobranças')") &&
    quickSection.includes("navigate('Extrato do cliente')"));
check('contadores de clientes continuam no rodape',
  app.includes('Clientes Cadastrados') &&
    app.includes('Clientes Devedores') &&
    app.indexOf('Clientes Cadastrados') > indicatorsAt);

check('sino com icone maior (30px)',
  app.includes('<IconBell size={30} />'));
check('sino com area de toque de 56px',
  styles.includes('.content button.nx-bell') &&
    /button\.nx-bell \{[^}]*width: 56px;[^}]*height: 56px;/s.test(styles));
check('contador do sino legivel (25px, fonte 13)',
  /\.nx-bell-badge \{[^}]*min-width: 25px;[^}]*height: 25px;[^}]*font-size: 13px;/s
    .test(styles));
check('sino continua abrindo a central de avisos com rotulo acessivel',
  app.includes("onClick={() => navigate('Avisos')}") &&
    app.includes('abrir central de avisos') &&
    app.includes('nx-bell-badge'));
check('acoes rapidas no celular em 3 colunas',
  /@media \(max-width: 640px\) \{[^}]*\.nx-quick-actions \{\s*grid-template-columns: repeat\(3, 1fr\);/s
    .test(styles));

console.log(`dashboard-home: ${passed} passaram, ${failed} falharam`);
if (failed > 0) throw new Error(`${failed} teste(s) do Painel falharam`);
