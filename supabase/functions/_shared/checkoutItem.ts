// Item do Checkout Asaas (v8.8.3).
// A Asaas limita items[].name a 30 caracteres: "NEXORA VENDAS — Plano
// Profissional" tinha 34 e o Checkout do Profissional era recusado
// (o Premium, com 29, passava). Nome curto nos dois planos; a descrição
// pode ser longa e mantém o texto completo.
export const ASAAS_ITEM_NAME_MAX = 30;

export function checkoutItemName(planLabel: string): string {
  const name = `NEXORA VENDAS ${planLabel}`;
  return name.length <= ASAAS_ITEM_NAME_MAX
    ? name
    : name.slice(0, ASAAS_ITEM_NAME_MAX).trimEnd();
}

export function checkoutItemDescription(planLabel: string): string {
  return `NEXORA VENDAS — Plano ${planLabel} (mensal)`;
}
