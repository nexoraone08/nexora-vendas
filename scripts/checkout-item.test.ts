// v8.8.3: nome do item do Checkout Asaas respeita o limite de 30
// caracteres nos dois planos (bug real: Profissional recusado).
import {
  ASAAS_ITEM_NAME_MAX,
  checkoutItemDescription,
  checkoutItemName,
} from '../supabase/functions/_shared/checkoutItem.ts';

let passed = 0;
let failed = 0;
function check(label: string, cond: boolean) {
  if (cond) { passed++; } else { failed++; console.error('FALHOU:', label); }
}

for (const label of ['Profissional', 'Premium']) {
  const name = checkoutItemName(label);
  check(`nome ${label} <= ${ASAAS_ITEM_NAME_MAX} caracteres (${name.length})`,
    name.length <= ASAAS_ITEM_NAME_MAX);
  check(`nome ${label} identifica produto e plano`,
    name.includes('NEXORA VENDAS') && name.includes(label));
  check(`descricao ${label} completa`,
    checkoutItemDescription(label).includes(label));
}
check('rotulo gigante e cortado no limite',
  checkoutItemName('X'.repeat(60)).length <= ASAAS_ITEM_NAME_MAX);

console.log(`checkout-item: ${passed} passaram, ${failed} falharam`);
if (failed > 0) throw new Error(`${failed} teste(s) de checkout-item falharam`);
