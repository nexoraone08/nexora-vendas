// Catálogo de planos exibido ao cliente (v8.8, Etapa 6).
// Texto HONESTO: só promete o que existe hoje. IA e backup automático
// foram removidos porque não existem; nenhuma função essencial é
// bloqueada por plano nesta etapa e a sincronização na nuvem continua
// em todos os planos (decisão aprovada). Preços aprovados, sem mudança:
// Gratuito R$ 0, Profissional R$ 19,90/mês, Premium R$ 29,90/mês.

import type { PlanId } from './nexoraData';

export type PlanCatalogEntry = {
  id: PlanId;
  name: string;
  price: string;
  priceNote: string;
  features: string[];
  highlight: boolean;
};

export const PLAN_CATALOG: PlanCatalogEntry[] = [
  {
    id: 'gratuito',
    name: 'Gratuito',
    price: 'R$ 0',
    priceNote: 'para sempre',
    features: [
      'Clientes, vendas, recebimentos e dívidas',
      'Rotas, produtos, encomendas e relatórios',
      'Cobrança e recibo por WhatsApp',
      'Funciona offline neste aparelho',
      'Backup manual e exportação dos seus dados',
      'Sincronização na nuvem com sua conta',
    ],
    highlight: false,
  },
  {
    id: 'profissional',
    name: 'Profissional',
    price: 'R$ 19,90',
    priceNote: 'por mês',
    features: [
      'Tudo do Gratuito, sem bloquear o essencial',
      'Assinatura mensal com renovação automática',
      '7 dias de carência se o pagamento atrasar',
      'Cancele quando quiser e use até o fim do período pago',
      'Você apoia o desenvolvimento do NEXORA VENDAS',
    ],
    highlight: true,
  },
  {
    id: 'premium',
    name: 'Premium',
    price: 'R$ 29,90',
    priceNote: 'por mês',
    features: [
      'Tudo do Profissional',
      'Suporte pelo WhatsApp',
      'Você apoia ainda mais o desenvolvimento do NEXORA VENDAS',
    ],
    highlight: false,
  },
];

/**
 * Aviso honesto exibido junto aos planos: hoje os recursos do app são
 * os mesmos em todos os planos; assinar é apoiar o produto e garantir
 * a continuidade, sem promessa de recurso que ainda não existe.
 */
export const PLAN_HONESTY_NOTE =
  'Hoje, todos os recursos do aplicativo estão disponíveis em todos os ' +
  'planos, inclusive no Gratuito — nada essencial é bloqueado. Assinar ' +
  'um plano pago apoia o desenvolvimento e a manutenção do NEXORA ' +
  'VENDAS. Recursos futuros só serão anunciados quando existirem de verdade.';
