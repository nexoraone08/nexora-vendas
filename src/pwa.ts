// Registro do service worker (v8.8, Etapa 6 — offline instalável).
// Só em produção: no dev (vite) o service worker é desregistrado para
// nunca prender o desenvolvimento numa versão velha em cache.
// Quando uma versão nova está pronta, dispara SW_UPDATE_EVENT e o App
// mostra um aviso discreto com "Atualizar agora" — sem atrapalhar o
// uso e sem trocar de versão no meio de um lançamento.

export const SW_UPDATE_EVENT = 'nexora-sw-update';

let waitingWorker: ServiceWorker | null = null;
let reloading = false;

/** Só registra em build de produção, com suporte do navegador. */
export function shouldRegisterServiceWorker(
  isProd: boolean,
  hasServiceWorker: boolean
): boolean {
  return isProd && hasServiceWorker;
}

function announceUpdate(worker: ServiceWorker | null) {
  if (!worker) return;
  waitingWorker = worker;
  try {
    window.dispatchEvent(new Event(SW_UPDATE_EVENT));
  } catch {
    // Sem janela (testes).
  }
}

/** Usuário tocou em "Atualizar agora": ativa a versão nova e recarrega. */
export function applyServiceWorkerUpdate(): void {
  if (!waitingWorker) {
    window.location.reload();
    return;
  }
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });
  waitingWorker.postMessage({ type: 'SKIP_WAITING' });
}

export function registerServiceWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  const isProd = Boolean(
    (import.meta as unknown as { env?: { PROD?: boolean } }).env?.PROD
  );
  if (!shouldRegisterServiceWorker(isProd, true)) {
    // Dev: remove registro antigo (ex.: preview na mesma origem) para o
    // vite dev nunca servir versão velha em cache.
    navigator.serviceWorker
      .getRegistrations()
      .then((registrations) =>
        Promise.all(registrations.map((registration) => registration.unregister()))
      )
      .catch(() => undefined);
    return;
  }

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((registration) => {
        if (registration.waiting && navigator.serviceWorker.controller) {
          announceUpdate(registration.waiting);
        }
        registration.addEventListener('updatefound', () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (
              installing.state === 'installed' &&
              navigator.serviceWorker.controller
            ) {
              announceUpdate(registration.waiting || installing);
            }
          });
        });
        // Procura versão nova de tempos em tempos e ao voltar ao app.
        const checkForUpdate = () => {
          registration.update().catch(() => undefined);
        };
        window.setInterval(checkForUpdate, 60 * 60 * 1000);
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') checkForUpdate();
        });
      })
      .catch(() => {
        // Sem service worker o app continua funcionando online e com
        // os dados locais; só não abre offline a partir do ícone.
      });
  });
}
