// Instalação como aplicativo / PWA (v8.13.0; botão à esquerda do
// sino na v8.13.3): ícones, manifest, botão "Instalar o NEXORA" na página
// de venda, no Painel Inicial e em Configurações, com
// beforeinstallprompt + passo a passo por aparelho, sem incomodar
// quem já instalou, e prévia do link (Open Graph).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  detectInstallPlatform,
  installInstructions,
  isStandaloneDisplay,
  shouldShowInstallInvite,
} from '../src/installPwa.ts';

let passed = 0;
let failed = 0;
function check(label: string, cond: boolean) {
  if (cond) { passed++; } else { failed++; console.error('FALHOU:', label); }
}

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');

// Dimensões reais de um PNG, lidas do cabeçalho IHDR.
function pngSize(p: string): { width: number; height: number } {
  const buf = readFileSync(join(root, p));
  const isPng =
    buf.length > 24 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (!isPng) return { width: 0, height: 0 };
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

// --- Ícones gerados da identidade existente ---
const icon192 = pngSize('public/nexora-icon-192.png');
check('icone 192 existe e mede 192x192',
  icon192.width === 192 && icon192.height === 192);
const maskable = pngSize('public/nexora-icon-maskable-512.png');
check('icone maskable existe e mede 512x512',
  maskable.width === 512 && maskable.height === 512);
const apple = pngSize('public/apple-touch-icon.png');
check('apple-touch-icon existe e mede 180x180',
  apple.width === 180 && apple.height === 180);
const og = pngSize('public/nexora-og.png');
check('imagem de previa (OG) existe e mede 1200x630',
  og.width === 1200 && og.height === 630);

// --- Manifest completo para o convite do Chrome ---
const manifest = JSON.parse(read('public/manifest.webmanifest'));
const icons: { src: string; sizes: string; purpose?: string }[] =
  manifest.icons || [];
check('manifest standalone com nome e start_url',
  manifest.display === 'standalone' &&
    manifest.name === 'NEXORA VENDAS' &&
    manifest.start_url === '/');
check('manifest tem icone 192 purpose any',
  icons.some((i) => i.sizes === '192x192' && i.purpose === 'any' &&
    i.src === '/nexora-icon-192.png'));
check('manifest tem icone 512 purpose any',
  icons.some((i) => i.sizes === '512x512' && i.purpose === 'any'));
check('manifest tem icone maskable',
  icons.some((i) => i.purpose === 'maskable' &&
    i.src === '/nexora-icon-maskable-512.png'));
check('todos os icones do manifest existem em public/',
  icons.every((i) => existsSync(join(root, 'public', i.src))));

// --- Prévia do link no WhatsApp (Open Graph / Twitter) ---
const indexHtml = read('index.html');
check('index tem Open Graph com imagem absoluta da marca',
  indexHtml.includes('property="og:image"') &&
    indexHtml.includes(
      'content="https://www.nexoravendas.app.br/nexora-og.png"') &&
    indexHtml.includes('property="og:image:width" content="1200"') &&
    indexHtml.includes('property="og:image:height" content="630"'));
check('index tem og:title e og:description honestos',
  indexHtml.includes('Sua caderneta virou sistema') &&
    indexHtml.includes('Teste grátis por 30 dias, sem cartão'));
check('index tem Twitter card grande',
  indexHtml.includes('name="twitter:card" content="summary_large_image"') &&
    indexHtml.includes('name="twitter:image"'));
check('index aponta apple-touch-icon 180 e icone 192',
  indexHtml.includes('rel="apple-touch-icon" sizes="180x180"') &&
    indexHtml.includes('href="/apple-touch-icon.png"') &&
    indexHtml.includes('sizes="192x192"'));

// --- Detecção de aparelho/navegador ---
const UA = {
  whatsapp:
    'Mozilla/5.0 (Linux; Android 13; SM-A325M) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 WhatsApp/2.24',
  instagram:
    'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0 ' +
    'Mobile Safari/537.36 Instagram 300.0 Android',
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) ' +
    'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  ipadOs:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
    'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  samsung:
    'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0 Mobile Safari/537.36',
  android:
    'Mozilla/5.0 (Linux; Android 14; moto g84) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36',
  desktop:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/124.0 Safari/537.36',
};
check('detecta navegador interno do WhatsApp',
  detectInstallPlatform(UA.whatsapp) === 'whatsapp');
check('detecta outro navegador interno',
  detectInstallPlatform(UA.instagram) === 'interno');
check('detecta iPhone',
  detectInstallPlatform(UA.iphone) === 'ios');
check('detecta iPadOS disfarcado de Mac pelo toque',
  detectInstallPlatform(UA.ipadOs, 5) === 'ios' &&
    detectInstallPlatform(UA.ipadOs, 0) === 'desktop');
check('detecta Samsung Internet antes do Android generico',
  detectInstallPlatform(UA.samsung) === 'samsung');
check('detecta Android com Chrome',
  detectInstallPlatform(UA.android) === 'android');
check('detecta computador',
  detectInstallPlatform(UA.desktop) === 'desktop');
check('user agent vazio cai no generico',
  detectInstallPlatform('') === 'outro');

// --- Passo a passo por aparelho ---
const whats = installInstructions('whatsapp');
check('WhatsApp: manda abrir no Chrome primeiro',
  whats.title.includes('Chrome') &&
    whats.steps.some((s) => s.includes('Abrir no Chrome')) &&
    whats.steps.some((s) => s.includes('dentro do WhatsApp')));
const ios = installInstructions('ios');
check('iPhone: Safari -> Compartilhar -> Tela de Inicio',
  ios.steps.some((s) => s.includes('Safari')) &&
    ios.steps.some((s) => s.includes('Compartilhar')) &&
    ios.steps.some((s) => s.includes('Adicionar à Tela de Início')));
const samsung = installInstructions('samsung');
check('Samsung: Adicionar pagina a -> Tela inicial',
  samsung.steps.some((s) => s.includes('Adicionar página a')) &&
    samsung.steps.some((s) => s.includes('Tela inicial')));
const android = installInstructions('android');
check('Android: menu -> Instalar aplicativo',
  android.steps.some((s) => s.includes('Instalar aplicativo')));
const desktop = installInstructions('desktop');
check('computador: instalar pela barra de endereco/menu',
  desktop.steps.some((s) => s.includes('barra de endereço')));
check('todas as plataformas tem titulo e passos',
  (['whatsapp', 'interno', 'ios', 'samsung', 'android', 'desktop', 'outro'] as const)
    .every((p) => {
      const i = installInstructions(p);
      return i.title.length > 0 && i.steps.length >= 3;
    }));

// --- Sem incomodar quem já instalou ---
check('rodando como app (standalone) nao convida',
  isStandaloneDisplay(true, undefined) === true &&
    isStandaloneDisplay(false, true) === true &&
    isStandaloneDisplay(false, false) === false &&
    isStandaloneDisplay(false, undefined) === false);
check('convite some para quem ja instalou',
  shouldShowInstallInvite({ standalone: true, installedOnDevice: false }) === false &&
    shouldShowInstallInvite({ standalone: false, installedOnDevice: true }) === false &&
    shouldShowInstallInvite({ standalone: false, installedOnDevice: false }) === true);

// --- Fiação no app (verificação estática) ---
const installPwa = read('src/installPwa.ts');
const installApp = read('src/InstallApp.tsx');
const main = read('src/main.tsx');
const salesPage = read('src/SalesPage.tsx');
const app = read('src/App.tsx');
const vite = read('vite.config.ts');
const styles = read('src/styles.css');
const salesCss = read('src/sales.css');

check('captura do beforeinstallprompt ligada na abertura',
  main.includes('initInstallPromptCapture()') &&
    installPwa.includes("addEventListener('beforeinstallprompt'") &&
    installPwa.includes('event.preventDefault()'));
check('appinstalled registra e esconde o convite',
  installPwa.includes("addEventListener('appinstalled'") &&
    installPwa.includes('nexora-pwa-installed'));
check('botao usa o prompt guardado e cai no passo a passo',
  installApp.includes('promptInstall()') &&
    installApp.includes('installInstructions(platform)') &&
    installApp.includes('Instalar o NEXORA'));
check('navegador interno abre o passo a passo direto',
  installApp.includes("platform === 'whatsapp'") &&
    installApp.includes('stepsOpen'));
check('pagina de venda mostra o cartao de instalacao',
  salesPage.includes('<InstallApp variant="sales" />'));
check('Configuracoes mostra a secao de instalacao',
  app.includes('<InstallApp variant="settings" />'));
check('topo do Painel: Instalar, sino, divisor e data (v8.13.3)',
  app.includes('<InstallApp variant="dashboard" />') &&
    installApp.includes("'dashboard'") &&
    installApp.includes('nx-install-topbar') &&
    app.indexOf('<InstallApp variant="dashboard" />') <
      app.indexOf('className="nx-bell"') &&
    app.indexOf('className="nx-bell"') <
      app.indexOf('nx-topbar-divider') &&
    app.indexOf('nx-topbar-divider') <
      app.indexOf('nx-topbar-date'));
check('nada de cartao ou faixa de instalacao no corpo do Painel',
  !installApp.includes('nx-install-dashboard') &&
    !installApp.includes('nx-install-strip') &&
    app.indexOf('<InstallApp variant="dashboard" />') <
      app.indexOf('className="nx-dashboard"'));
check('botao do topo e pequeno e diz Instalar o NEXORA',
  installApp.includes('nx-install-topbar-btn') &&
    installApp.includes('Instalar o NEXORA'));
check('passo a passo do Painel abre em janelinha, nao sozinho',
  installApp.includes('nx-install-popover') &&
    installApp.includes("props.variant !== 'dashboard'"));
check('botao do topo some para quem ja instalou',
  installApp.includes("props.variant !== 'settings'") &&
    installApp.includes('shouldShowInstallInvite'));
check('quem ja instalou ve aviso, nao convite, em Configuracoes',
  installApp.includes('Aplicativo instalado') &&
    installApp.includes('shouldShowInstallInvite'));
check('icones novos no precache do service worker',
  vite.includes("'/nexora-icon-192.png'") &&
    vite.includes("'/nexora-icon-maskable-512.png'") &&
    vite.includes("'/apple-touch-icon.png'"));
check('estilos do botao do topo e dos passos existem',
  styles.includes('.nx-install-steps') &&
    styles.includes('.nx-install-topbar') &&
    salesCss.includes('.nx-install-sales'));
check('sem estilos de cartao/faixa de instalacao no Painel',
  !styles.includes('.nx-install-dashboard') &&
    !styles.includes('.nx-install-strip') &&
    /button\.nx-install-topbar-btn \{[^}]*min-height: 38px;[^}]*white-space: nowrap;/s
      .test(styles) &&
    /\.nx-install-popover \{[^}]*position: absolute;[^}]*z-index: 60;/s
      .test(styles));
check('janelinha ancora na borda direita do topo, sem sair da tela',
  /\.nx-topbar-right \{[^}]*position: relative;/s.test(styles) &&
    /\.nx-install-topbar \{(?![^}]*position:)/s.test(styles) &&
    /\.nx-install-popover \{[^}]*right: 0;[^}]*width: min\(330px, calc\(100vw - 32px\)\);/s
      .test(styles));
check('instalacao nao toca login/dados/sync',
  !/supabase|localStorage\.setItem\('nexora-(clients|sales|receipts)/i
    .test(installPwa) &&
    !installApp.includes('supabase'));

console.log(`install-pwa: ${passed} passaram, ${failed} falharam`);
if (failed > 0) throw new Error(`${failed} teste(s) de instalação falharam`);
