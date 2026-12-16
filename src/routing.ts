// Rota da tela atual no hash do endereço (v8.8.2).
//
// Causa do bug relatado pelo Ailton: a tela atual vivia só em estado
// React (useState), sem registro no endereço. Ao apertar F5, o app
// renascia sempre no Painel Inicial.
//
// Correção sem biblioteca de rotas: cada tela tem um slug no hash
// (#/clientes, #/planos, ...). F5 reabre na mesma tela, link direto
// abre na tela, voltar/avançar do navegador troca de tela e tela
// inválida cai no Painel Inicial.
//
// Precedências (nunca apagar parâmetro existente):
// - Retorno de auth no hash (#access_token=...&type=recovery etc.)
//   NÃO é rota: o gate de boot/recuperação (v8.8.1) manda, e a
//   navegação não sobrescreve esse hash.
// - Retorno do Checkout Asaas (?checkout=sucesso|cancelado|expirado)
//   abre em Planos e assinatura, onde a mensagem é exibida, e o
//   parâmetro é preservado ao navegar.

export const DEFAULT_PAGE = 'Visão geral';

/** Página de venda pública (v8.8.6), fora do menu do app. */
export const SALES_PAGE = 'Página de venda';

/** Tela interna -> slug no hash. As chaves internas não mudam. */
export const PAGE_SLUGS: Record<string, string> = {
  'Visão geral': 'inicio',
  'Nova venda': 'nova-venda',
  Vendas: 'vendas',
  Clientes: 'clientes',
  'Rotas e Cobranças': 'rotas',
  'Extrato do cliente': 'extrato',
  Produtos: 'produtos',
  Encomendas: 'encomendas',
  Relatórios: 'relatorios',
  Financeiro: 'financeiro',
  'Planos e assinatura': 'planos',
  'Conta e nuvem': 'conta',
  Configurações: 'configuracoes',
  // Central de avisos (v8.10.0): sino + tela de avisos reais.
  Avisos: 'avisos',
  // Assistente de IA (v8.11.0): conversa por texto/áudio com confirmação.
  'Assistente IA': 'assistente',
  // Páginas jurídicas públicas (v8.8.5): fora do menu, acessíveis
  // sem login e logado pelos links discretos e pelo endereço direto.
  'Termos de Uso': 'termos',
  'Política de Privacidade': 'privacidade',
  // Página de venda pública (v8.8.6): fora do menu; é a entrada de
  // quem abre o site deslogado e abre direto pelo endereço.
  [SALES_PAGE]: 'inicio-vendas',
};

const SLUG_PAGES: Record<string, string> = Object.fromEntries(
  Object.entries(PAGE_SLUGS).map(([page, slug]) => [slug, page])
);

export function isKnownPage(page: string): boolean {
  return Object.prototype.hasOwnProperty.call(PAGE_SLUGS, page);
}

/** Hash da tela, ex.: '#/clientes'. Tela desconhecida -> Painel Inicial. */
export function hashForPage(page: string): string {
  return '#/' + (PAGE_SLUGS[page] || PAGE_SLUGS[DEFAULT_PAGE]);
}

/**
 * O hash é retorno de autenticação (link de e-mail), não rota?
 * Ex.: '#access_token=...&type=recovery', '#error=access_denied&...'.
 */
export function isAuthHash(hash: string): boolean {
  const raw = (hash || '').replace(/^#/, '');
  if (!raw || raw.startsWith('/')) return false;
  const params = new URLSearchParams(raw);
  return (
    params.has('access_token') ||
    params.has('refresh_token') ||
    params.has('error') ||
    params.has('error_code') ||
    params.has('type')
  );
}

/**
 * Tela correspondente ao hash, ou null se o hash não é uma rota
 * conhecida (vazio, retorno de auth ou slug inválido).
 */
export function pageFromHash(hash: string): string | null {
  const raw = (hash || '').trim();
  if (!raw.startsWith('#/')) return null;
  const slug = raw
    .slice(2)
    .split(/[/?#]/)[0]
    .trim()
    .toLowerCase();
  if (!slug) return null;
  return SLUG_PAGES[slug] || null;
}

/**
 * Tela inicial ao abrir/recarregar (F5), com precedências:
 * 1. Retorno do Checkout (?checkout=...) -> Planos e assinatura.
 * 2. Retorno de auth no hash -> Conta e nuvem (o gate de
 *    recuperação/erro, quando aplicável, aparece antes do app).
 * 3. Rota conhecida no hash -> essa tela.
 * 4. Qualquer outra coisa -> Painel Inicial.
 */
export function resolveInitialPage(hash: string, search: string): string {
  const params = new URLSearchParams((search || '').replace(/^\?/, ''));
  if (params.has('checkout')) return 'Planos e assinatura';
  if (isAuthHash(hash)) return 'Conta e nuvem';
  return pageFromHash(hash) || DEFAULT_PAGE;
}

/**
 * Tela de entrada já sabendo a sessão (v8.8.6):
 * - Logado: como hoje (sem rota -> Painel Inicial).
 * - Deslogado no escopo local, abrindo o site sem rota conhecida:
 *   página de venda, com botões para entrar/criar conta.
 * - Rota explícita (#/inicio, #/termos, #/inicio-vendas...),
 *   retorno de Checkout e retorno de auth mantêm a precedência de
 *   resolveInitialPage — nada disso é desviado para a venda.
 * - Deslogado fora do escopo local (ex.: sessão expirada vendo os
 *   dados da conta neste aparelho): como hoje, sem esconder os dados.
 */
export function resolveEntryPage(
  hash: string,
  search: string,
  session: { signedIn: boolean; localScope: boolean }
): string {
  const resolved = resolveInitialPage(hash, search);
  if (session.signedIn || !session.localScope) return resolved;
  const params = new URLSearchParams((search || '').replace(/^\?/, ''));
  if (params.has('checkout')) return resolved;
  if (isAuthHash(hash)) return resolved;
  if (pageFromHash(hash)) return resolved;
  return SALES_PAGE;
}

/**
 * URL completa ao navegar: preserva caminho e parâmetros existentes
 * (?checkout=... continua lá) e troca só o hash pela rota da tela.
 */
export function urlForPage(page: string, pathname: string, search: string): string {
  return (pathname || '/') + (search || '') + hashForPage(page);
}
