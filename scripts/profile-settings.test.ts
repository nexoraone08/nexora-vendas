// Testes do perfil v8.12.4 — botão "Salvar informações" (rascunho,
// nada salva ao digitar), nome da empresa, foto local reduzida e fim
// do botão flutuante do WhatsApp. Lógica pura + verificações
// estáticas das telas. Sem rede, sem navegador real.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  EMPTY_PROFILE,
  PROFILE_PHOTO_MAX_CHARS,
  centerCropRect,
  estimateDataUrlBytes,
  isProfileDirty,
  isValidProfilePhotoDataUrl,
  normalizeProfileForSave,
  profileDisplayName,
  profileInitial,
  profileSubtitle,
  sanitizeProfileSettings,
  validateProfilePhotoFile,
  type ProfileSettings,
} from '../src/profileSettings';
import { loadProfile, saveProfile } from '../src/nexoraData';
import { setActiveScope } from '../src/accountScope';

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const app = read('src/App.tsx');
const screen = read('src/SettingsProfile.tsx');
const styles = read('src/styles.css');
const legal = read('src/legal.tsx');
const doc = read('docs/NEXORA_Perfil_v8-12.md');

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

const profile = (patch: Partial<ProfileSettings>): ProfileSettings => ({
  ...EMPTY_PROFILE,
  ...patch,
});
// Data URL pequeno e válido (conteúdo fictício, só formato).
const PHOTO = 'data:image/jpeg;base64,' + 'QUJD'.repeat(40);

console.log('1) Formato antigo e dados corrompidos');
check(
  'perfil antigo só com nome ganha empresa/foto vazias',
  JSON.stringify(sanitizeProfileSettings({ name: 'Ailton' })) ===
    JSON.stringify({ name: 'Ailton', businessName: '', photoDataUrl: null })
);
check(
  'lixo vira perfil vazio, sem quebrar',
  JSON.stringify(sanitizeProfileSettings('quebrado')) ===
    JSON.stringify(EMPTY_PROFILE) &&
    JSON.stringify(sanitizeProfileSettings(null)) ===
      JSON.stringify(EMPTY_PROFILE)
);
check(
  'tipos errados são descartados',
  sanitizeProfileSettings({ name: 42, businessName: {}, photoDataUrl: 7 })
    .name === ''
);
check(
  'nome muito longo é cortado no teto',
  sanitizeProfileSettings({ name: 'a'.repeat(200) }).name.length === 80
);

console.log('2) Foto guardada: só imagem pequena e válida');
check('jpeg pequeno é aceito', isValidProfilePhotoDataUrl(PHOTO));
check(
  'png/webp também',
  isValidProfilePhotoDataUrl('data:image/png;base64,QUJD') &&
    isValidProfilePhotoDataUrl('data:image/webp;base64,QUJD')
);
check(
  'svg/html/remoto não entram como foto',
  !isValidProfilePhotoDataUrl('data:image/svg+xml;base64,PHN2Zz4=') &&
    !isValidProfilePhotoDataUrl('data:text/html;base64,PGI+') &&
    !isValidProfilePhotoDataUrl('https://exemplo.com/foto.jpg')
);
check(
  'foto acima do teto é descartada',
  !isValidProfilePhotoDataUrl(
    'data:image/jpeg;base64,' + 'A'.repeat(PROFILE_PHOTO_MAX_CHARS)
  ) &&
    sanitizeProfileSettings({
      photoDataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(PROFILE_PHOTO_MAX_CHARS),
    }).photoDataUrl === null
);
check(
  'base64 com caractere inválido é recusado',
  !isValidProfilePhotoDataUrl('data:image/jpeg;base64,QUJD!!!')
);
check(
  'estimativa de bytes do data URL',
  estimateDataUrlBytes('data:image/jpeg;base64,QUJD') === 3 &&
    estimateDataUrlBytes('sem-virgula') === 0
);

console.log('3) Arquivo escolhido e recorte quadrado');
check(
  'jpg/png/webp/gif até 12 MB passam',
  validateProfilePhotoFile({ type: 'image/jpeg', size: 1024 }) === null &&
    validateProfilePhotoFile({ type: 'image/png', size: 12 * 1024 * 1024 }) ===
      null
);
check(
  'não-imagem e arquivo gigante são recusados com recado claro',
  (validateProfilePhotoFile({ type: 'application/pdf', size: 10 }) ?? '')
    .includes('imagem') &&
    (validateProfilePhotoFile({ type: 'image/jpeg', size: 13 * 1024 * 1024 }) ??
      '').includes('12 MB')
);
check(
  'recorte central de foto larga',
  JSON.stringify(centerCropRect(1200, 800)) ===
    JSON.stringify({ sx: 200, sy: 0, size: 800 })
);
check(
  'recorte central de foto alta',
  JSON.stringify(centerCropRect(600, 1000)) ===
    JSON.stringify({ sx: 0, sy: 200, size: 600 })
);
check(
  'quadrada não corta nada e dimensão inválida não quebra',
  JSON.stringify(centerCropRect(500, 500)) ===
    JSON.stringify({ sx: 0, sy: 0, size: 500 }) &&
    centerCropRect(0, 0).size === 1
);

console.log('4) Rascunho x salvo (o botão Salvar manda)');
check(
  'sem alteração não está sujo',
  !isProfileDirty(profile({ name: 'Ailton' }), profile({ name: 'Ailton' }))
);
check(
  'só espaços nas pontas não contam como alteração',
  !isProfileDirty(profile({ name: 'Ailton' }), profile({ name: '  Ailton  ' }))
);
check(
  'nome/empresa/foto novos marcam alteração',
  isProfileDirty(profile({}), profile({ name: 'Ailton' })) &&
    isProfileDirty(profile({}), profile({ businessName: 'Loja' })) &&
    isProfileDirty(profile({}), profile({ photoDataUrl: PHOTO })) &&
    isProfileDirty(profile({ photoDataUrl: PHOTO }), profile({}))
);
check(
  'salvar apara espaços e mantém a foto válida',
  JSON.stringify(
    normalizeProfileForSave(
      profile({ name: '  Ailton ', businessName: ' Loja ', photoDataUrl: PHOTO })
    )
  ) ===
    JSON.stringify({ name: 'Ailton', businessName: 'Loja', photoDataUrl: PHOTO })
);

console.log('5) Nome no menu e inicial do avatar');
check(
  'empresa é o título; pessoa vira subtítulo',
  profileDisplayName(profile({ name: 'Ailton', businessName: 'Variedades' })) ===
    'Variedades' &&
    profileSubtitle(profile({ name: 'Ailton', businessName: 'Variedades' })) ===
      'Ailton'
);
check(
  'sem empresa, título é a pessoa; sem nada, Meu negócio',
  profileDisplayName(profile({ name: 'Ailton' })) === 'Ailton' &&
    profileDisplayName(profile({})) === 'Meu negócio' &&
    profileSubtitle(profile({ name: 'Ailton' })) === 'Administrador'
);
check(
  'inicial vem da empresa, senão da pessoa, senão N',
  profileInitial(profile({ name: 'ailton', businessName: 'variedades' })) ===
    'V' &&
    profileInitial(profile({ name: 'ailton' })) === 'A' &&
    profileInitial(profile({})) === 'N'
);

console.log('6) Guardar por conta neste aparelho');
setActiveScope('u:perfil-teste-a');
check(
  'salvar grava e ler devolve o mesmo perfil',
  saveProfile(
    profile({ name: 'Ailton', businessName: 'Loja', photoDataUrl: PHOTO })
  ) &&
    JSON.stringify(loadProfile()) ===
      JSON.stringify({ name: 'Ailton', businessName: 'Loja', photoDataUrl: PHOTO })
);
setActiveScope('u:perfil-teste-b');
check(
  'outra conta no mesmo aparelho não vê a foto/nome da primeira',
  JSON.stringify(loadProfile()) === JSON.stringify(EMPTY_PROFILE)
);
setActiveScope('u:perfil-teste-a');
check(
  'voltar para a conta restaura o perfil dela',
  loadProfile().businessName === 'Loja' && loadProfile().photoDataUrl === PHOTO
);
check(
  'remover a foto e salvar limpa só a foto',
  saveProfile(profile({ name: 'Ailton', businessName: 'Loja' })) &&
    loadProfile().photoDataUrl === null &&
    loadProfile().name === 'Ailton'
);

console.log('7) Tela: botão Salvar, confirmação e foto');
check(
  'botão claro Salvar informações, desabilitado sem alteração',
  screen.includes('Salvar informações') &&
    screen.includes('disabled={!dirty || processingPhoto}')
);
check(
  'aviso de não salvo e confirmação de salvo',
  screen.includes('Alterações ainda não salvas') &&
    screen.includes('Informações salvas') &&
    screen.includes('Desfazer alterações')
);
check(
  'escolher/trocar/remover foto do aparelho',
  screen.includes('Escolher foto') &&
    screen.includes('Trocar foto') &&
    screen.includes('Remover foto') &&
    screen.includes('type="file"') &&
    screen.includes('processProfilePhotoFile')
);
check(
  'campos nome e empresa',
  screen.includes('Seu nome') && screen.includes('Nome da empresa ou negócio')
);
check(
  'App não salva mais ao digitar (sem efeito automático do perfil)',
  !app.includes("writeStorage('nexora-profile', profile)") &&
    app.includes('saveProfile(normalized)') &&
    app.includes("showToast('Informações salvas.')")
);
check(
  'foto salva aparece no menu lateral e na saudação',
  (app.match(/profile\.photoDataUrl/g) ?? []).length >= 2 &&
    app.includes('profileDisplayName(profile)')
);
check(
  'estilos da foto redonda e do estado salvo',
  styles.includes('.nx-profile-photo') &&
    styles.includes('.nx-profile-saved') &&
    styles.includes('.avatar img') &&
    styles.includes('.nx-greeting-avatar img')
);

console.log('8) Sem flutuante do WhatsApp; suporte por e-mail na barra de opções e no Mais (v8.12.3)');
check(
  'nenhum botão flutuante do WhatsApp no App nem no CSS',
  !app.includes('nx-whatsapp-float') &&
    !app.includes('showWhatsappFab') &&
    !styles.includes('nx-whatsapp-float')
);
check(
  'flutuante da IA continua',
  app.includes('nx-ai-fab') && styles.includes('.nx-ai-fab')
);
check(
  'suporte oficial é item clicável da barra de opções (grupo Ajuda)',
  app.includes('className="nx-support-nav"') &&
    app.includes('<div className="nav-group">Ajuda</div>') &&
    app.includes('Suporte por e-mail') &&
    !app.includes('Suporte WhatsApp') &&
    styles.includes('.sidebar nav button.nx-support-nav')
);
check(
  'suporte oficial aparece no menu Mais do celular',
  app.includes('className="nx-more-support"') &&
    app.includes('setShowMore(false);') &&
    app.includes('setShowSupportDialog(true)') &&
    styles.includes('.nx-more-sheet button.nx-more-support')
);
check(
  'sem card solto abaixo do perfil: suporte mora nas opções',
  !app.includes('nx-support-card')
);
check(
  'suporte oficial continua em Configurações → Ajuda e suporte',
  app.includes('Ajuda e suporte') && app.includes('Suporte por e-mail') && app.includes('SUPPORT_EMAIL')
);
check(
  'privacidade e documento contam a verdade da foto local',
  legal.includes('não é enviada ao nosso servidor') &&
    doc.includes('ainda não sincroniza')
);

console.log('9) Foto/inicial clicável abre a troca de imagem (v8.12.3)');
check(
  'saudacao e menu lateral: foto/inicial e botao Trocar foto',
  (app.match(/nx-avatar-button/g) ?? []).length >= 2 &&
    (app.match(/title="Trocar foto"/g) ?? []).length >= 2 &&
    app.includes('aria-label="Trocar foto de perfil ou da empresa"') &&
    !app.includes('nx-avatar-badge')
);
check(
  'clique abre direto a escolha da imagem do aparelho',
  app.includes('profilePhotoInputRef.current?.click()') &&
    app.includes('onChooseProfilePhotoFromAvatar') &&
    app.includes('accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif"')
);
check(
  'reaproveita recorte, rascunho, previa e salvar de Configuracoes',
  app.includes('processProfilePhotoFile(file)') &&
    app.includes('changeProfileDraft({ ...profileDraft, photoDataUrl })') &&
    app.includes("navigate('Configurações')") &&
    app.includes('Confira a prévia e toque em Salvar informações')
);
check(
  'cursor de clique e foco visivel no avatar, sem selo por cima da foto',
  styles.includes('.nx-avatar-button') &&
    styles.includes('cursor: pointer') &&
    !styles.includes('.nx-avatar-badge') &&
    styles.includes('button.nx-avatar-button:focus-visible')
);

console.log('10) Avatar circulo perfeito, maior, sem selo (v8.12.4)');
check(
  'regra do avatar vence o padding generico de .content button',
  styles.includes('.content button.nx-avatar-button') &&
    styles.includes('padding: 0;') &&
    styles.includes('border-radius: 50%;')
);
check(
  'circulo perfeito: largura igual altura, aspect-ratio e sem encolher',
  styles.includes('aspect-ratio: 1 / 1') &&
    styles.includes('flex-shrink: 0') &&
    styles.includes('width: 64px') &&
    styles.includes('height: 64px') &&
    styles.includes('flex: 0 0 64px')
);
check(
  'foto cobre o circulo inteiro sem esticar',
  styles.includes('button.nx-avatar-button > img') &&
    styles.includes('position: absolute') &&
    styles.includes('inset: 0') &&
    styles.includes('object-fit: cover')
);
check(
  'menu lateral 48px e saudacao celular 56px, quadrados',
  styles.includes('width: 48px') &&
    styles.includes('flex: 0 0 48px') &&
    styles.includes('flex-basis: 56px')
);
check(
  'sem selo de camera por cima da foto; clique continua',
  !app.includes('nx-avatar-badge') &&
    !styles.includes('.nx-avatar-badge') &&
    (app.match(/title="Trocar foto"/g) ?? []).length >= 2
);
check(
  'configuracoes: foto 96px quadrada com imagem cobrindo o circulo',
  styles.includes('.nx-profile-photo') &&
    styles.includes('flex: 0 0 96px') &&
    styles.includes('.nx-profile-photo img')
);

console.log(`\nPerfil v8.12.4: ${passed} passaram, ${failed} falharam.`);
if (failed > 0) process.exit(1);
