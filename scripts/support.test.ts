// Suporte oficial fixo (v8.8.4): número vem do ambiente de publicação,
// igual para todos; sem configurar, sem botão; cliente não edita.
// Número abaixo é fictício, só para teste.
import {
  SUPPORT_MESSAGE,
  normalizeSupportPhone,
  officialSupportLink,
  supportWhatsAppLink,
} from '../src/support.ts';

let passed = 0;
let failed = 0;
function check(label: string, cond: boolean) {
  if (cond) { passed++; } else { failed++; console.error('FALHOU:', label); }
}

check('sem numero configurado nao ha link', supportWhatsAppLink('') === null);
check('undefined nao ha link', supportWhatsAppLink(undefined) === null);
check('null nao ha link', supportWhatsAppLink(null) === null);
check('numero curto demais nao ha link', supportWhatsAppLink('988887777') === null);
check('texto sem digitos nao ha link', supportWhatsAppLink('abc') === null);
check('ambiente de teste sem variavel nao ha link', officialSupportLink() === null);

const link = supportWhatsAppLink('5591988887777');
check('numero valido gera link wa.me', !!link && link.startsWith('https://wa.me/5591988887777?text='));
check('mensagem inicial fixa no link',
  !!link && decodeURIComponent(link.split('?text=')[1]) === SUPPORT_MESSAGE);
check('formatacao com parenteses/espacos/hifen normaliza',
  normalizeSupportPhone('+55 (91) 98888-7777') === '5591988887777');
check('fixo com DDD (12 digitos) aceito', normalizeSupportPhone('559132221111') === '559132221111');
check('longo demais recusado', normalizeSupportPhone('55919888877770000') === '');

console.log(`support: ${passed} passaram, ${failed} falharam`);
if (failed > 0) throw new Error(`${failed} teste(s) de suporte falharam`);
