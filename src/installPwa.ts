// Instalação do NEXORA VENDAS como aplicativo (PWA) — v8.13.0.
//
// Distribuição pelo WhatsApp antes da Play Store: o cliente recebe o
// link, abre no celular e instala na tela inicial, com ícone, nome e
// tela cheia, sem loja e sem custo. É o mesmo app, na mesma origem:
// login, dados locais por conta e sincronização não mudam nada.
//
// Este módulo guarda o evento `beforeinstallprompt` (o Chrome só o
// dispara uma vez, e pode ser antes de a tela do botão existir) e
// concentra a lógica pura de detecção/instruções, testável sem
// navegador. A captura é ligada no main.tsx, na abertura do app.

export type InstallPlatform =
  | 'whatsapp' // navegador interno do WhatsApp: não instala
  | 'interno' // outro navegador interno (Instagram/Facebook): idem
  | 'ios' // iPhone/iPad: instalação manual pelo Safari
  | 'samsung' // Samsung Internet
  | 'android' // Android com Chrome (ou compatível)
  | 'desktop' // computador
  | 'outro';

export const INSTALLED_STORAGE_KEY = 'nexora-pwa-installed';

/** Qual aparelho/navegador é este, só pelo user agent (+ toque). */
export function detectInstallPlatform(
  userAgent: string,
  maxTouchPoints = 0
): InstallPlatform {
  const ua = userAgent || '';
  if (/WhatsApp/i.test(ua)) return 'whatsapp';
  if (/Instagram|FBAN|FBAV|FB_IAB/i.test(ua)) return 'interno';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  // iPadOS recente se apresenta como Mac, mas tem toque.
  if (/Macintosh/i.test(ua) && maxTouchPoints > 1) return 'ios';
  if (/SamsungBrowser/i.test(ua)) return 'samsung';
  if (/Android/i.test(ua)) return 'android';
  if (/Windows|Macintosh|Linux|X11|CrOS/i.test(ua)) return 'desktop';
  return 'outro';
}

/** Já está rodando como aplicativo instalado (tela cheia, sem barra)? */
export function isStandaloneDisplay(
  standaloneMedia: boolean,
  navigatorStandalone: boolean | undefined
): boolean {
  return standaloneMedia || navigatorStandalone === true;
}

/**
 * Mostra o convite de instalação? Quem já instalou (rodando como
 * app, ou instalação registrada neste aparelho) não é incomodado.
 * Em Configurações o chamador pode forçar a exibição do status.
 */
export function shouldShowInstallInvite(input: {
  standalone: boolean;
  installedOnDevice: boolean;
}): boolean {
  return !input.standalone && !input.installedOnDevice;
}

export type InstallInstructions = {
  title: string;
  steps: string[];
};

/** Passo a passo curto, na linguagem do cliente, por aparelho. */
export function installInstructions(
  platform: InstallPlatform
): InstallInstructions {
  switch (platform) {
    case 'whatsapp':
      return {
        title: 'Primeiro, abra no Chrome',
        steps: [
          'Você abriu o link dentro do WhatsApp, e por aqui não dá para instalar.',
          'Toque nos três pontinhos (⋮) no canto superior da tela.',
          'Toque em "Abrir no Chrome". Se essa opção não aparecer, copie o link e cole no Chrome.',
          'No Chrome, toque em "Instalar o NEXORA" nesta página.',
        ],
      };
    case 'interno':
      return {
        title: 'Primeiro, abra no navegador',
        steps: [
          'Você abriu o link dentro de outro aplicativo, e por aqui não dá para instalar.',
          'Toque nos três pontinhos (⋮) no canto superior da tela.',
          'Toque em "Abrir no Chrome" (ou "Abrir no navegador"). Se essa opção não aparecer, copie o link e cole no Chrome.',
          'No Chrome, toque em "Instalar o NEXORA" nesta página.',
        ],
      };
    case 'ios':
      return {
        title: 'Instalar no iPhone ou iPad',
        steps: [
          'Abra esta página no Safari (se abriu em outro navegador, copie o link e cole no Safari).',
          'Toque no botão Compartilhar (o quadrado com a seta para cima).',
          'Role e toque em "Adicionar à Tela de Início".',
          'Toque em "Adicionar". O ícone do NEXORA aparece na tela inicial.',
        ],
      };
    case 'samsung':
      return {
        title: 'Instalar no Samsung Internet',
        steps: [
          'Toque no menu do navegador (☰ ou ⋮), na parte de baixo ou no canto da tela.',
          'Toque em "Adicionar página a" e depois em "Tela inicial" (em alguns aparelhos aparece "Instalar aplicativo").',
          'Confirme em "Adicionar" ou "Instalar". O ícone do NEXORA aparece na tela inicial.',
        ],
      };
    case 'android':
      return {
        title: 'Instalar no Android',
        steps: [
          'Toque nos três pontinhos (⋮) no canto superior do Chrome.',
          'Toque em "Instalar aplicativo" (em alguns aparelhos: "Adicionar à tela inicial").',
          'Confirme em "Instalar". O ícone do NEXORA aparece na tela inicial.',
        ],
      };
    case 'desktop':
      return {
        title: 'Instalar no computador',
        steps: [
          'Clique no ícone de instalar na barra de endereço do navegador, se ele aparecer.',
          'Ou abra o menu do navegador (⋮) e clique em "Instalar NEXORA VENDAS" (em alguns: "Salvar e compartilhar" → "Instalar página como aplicativo").',
          'Confirme em "Instalar". O NEXORA abre em janela própria, como um programa.',
        ],
      };
    default:
      return {
        title: 'Instalar o NEXORA',
        steps: [
          'Abra o menu do seu navegador.',
          'Procure "Instalar aplicativo" ou "Adicionar à tela inicial" e confirme.',
          'Se não encontrar, abra este link no Chrome (Android) ou no Safari (iPhone) e tente de novo.',
        ],
      };
  }
}

// ---------------------------------------------------------------------
// Captura do convite do navegador (beforeinstallprompt / appinstalled)
// ---------------------------------------------------------------------

export type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installedOnDevice = false;
let captureStarted = false;
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // Ouvinte quebrado não derruba os outros.
    }
  });
}

function readInstalledFlag(): boolean {
  try {
    return (
      typeof localStorage !== 'undefined' &&
      localStorage.getItem(INSTALLED_STORAGE_KEY) === '1'
    );
  } catch {
    return false;
  }
}

function saveInstalledFlag() {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(INSTALLED_STORAGE_KEY, '1');
    }
  } catch {
    // Sem armazenamento: o convite pode reaparecer, sem quebrar nada.
  }
}

/**
 * Liga a captura uma única vez, na abertura do app (main.tsx), para
 * não perder o evento se ele vier antes de o botão ser montado.
 */
export function initInstallPromptCapture(): void {
  if (captureStarted || typeof window === 'undefined') return;
  captureStarted = true;
  installedOnDevice = readInstalledFlag();
  window.addEventListener('beforeinstallprompt', (event) => {
    // Segura o convite automático: quem chama é o botão do app,
    // na hora em que a pessoa tocar.
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    installedOnDevice = true;
    saveInstalledFlag();
    notify();
  });
}

/** O navegador já ofereceu a instalação com um toque? */
export function canPromptInstall(): boolean {
  return deferredPrompt !== null;
}

/** Instalação já registrada neste aparelho (evento appinstalled). */
export function wasInstalledOnDevice(): boolean {
  return installedOnDevice || readInstalledFlag();
}

/** Assina mudanças (convite chegou / instalou). Devolve o cancelamento. */
export function subscribeInstallState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Abre a janelinha oficial de instalação do navegador.
 * Devolve 'accepted', 'dismissed' ou 'unavailable' (sem convite
 * guardado — aí a tela mostra o passo a passo manual).
 */
export async function promptInstall(): Promise<
  'accepted' | 'dismissed' | 'unavailable'
> {
  const event = deferredPrompt;
  if (!event) return 'unavailable';
  // O evento só pode ser usado uma vez.
  deferredPrompt = null;
  notify();
  try {
    await event.prompt();
    const choice = await event.userChoice;
    if (choice.outcome === 'accepted') {
      installedOnDevice = true;
      saveInstalledFlag();
      notify();
      return 'accepted';
    }
    return 'dismissed';
  } catch {
    return 'unavailable';
  }
}

/** Está rodando como aplicativo instalado agora? (lê do navegador) */
export function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  let media = false;
  try {
    media = window.matchMedia('(display-mode: standalone)').matches;
  } catch {
    media = false;
  }
  const navStandalone = (
    window.navigator as Navigator & { standalone?: boolean }
  ).standalone;
  return isStandaloneDisplay(media, navStandalone);
}

/** Plataforma deste aparelho (lê do navegador). */
export function currentInstallPlatform(): InstallPlatform {
  if (typeof navigator === 'undefined') return 'outro';
  return detectInstallPlatform(
    navigator.userAgent || '',
    navigator.maxTouchPoints || 0
  );
}
