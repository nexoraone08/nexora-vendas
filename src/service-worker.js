// Service worker do NEXORA VENDAS (v8.8, Etapa 6 — offline instalável).
// Gerado no build pelo plugin em vite.config.ts: os marcadores abaixo
// são substituídos pela versão do cache (hash dos arquivos) e pela
// lista de precache (app shell + assets com hash + ícones/manifest).
//
// Regras de segurança (não mudar sem revisão):
// - NUNCA cachear API/autenticação/dados de conta: só GET da mesma
//   origem e só arquivos estáticos do próprio app entram no cache.
//   Supabase/Asaas são outra origem -> passam direto, sem cache.
// - Navegação: rede primeiro; sem rede, abre o app shell do precache
//   (o vendedor na rua abre o app offline; os dados são do
//   LocalStorage, offline-first como sempre).
// - Assets com hash (/assets/*): cache primeiro (imutáveis por versão).
// - Ícones/manifest: cache com revalidação em segundo plano.
// - Atualização segura: a versão nova espera; o app avisa e só troca
//   quando o usuário toca em "Atualizar agora" (SKIP_WAITING). Ao
//   ativar, apaga os caches das versões antigas — nunca prende o
//   usuário numa versão velha nem mistura shell novo com asset velho.

const CACHE_VERSION = '__NEXORA_CACHE_VERSION__';
const PRECACHE_URLS = __NEXORA_PRECACHE__;
const CACHE_NAME = 'nexora-shell-' + CACHE_VERSION;

// Classificação pura (testada em scripts/etapa6.test.ts lendo este
// arquivo): decide o que pode entrar no cache.
function classifyRequest(requestUrl, method, mode, origin) {
  if (method !== 'GET') return 'bypass';
  let url;
  try {
    url = new URL(requestUrl);
  } catch (err) {
    return 'bypass';
  }
  if (url.origin !== origin) return 'bypass';
  const path = url.pathname;
  if (
    path.startsWith('/rest/') ||
    path.startsWith('/auth/') ||
    path.startsWith('/functions/') ||
    path.startsWith('/realtime/') ||
    path.startsWith('/storage/')
  ) {
    return 'bypass';
  }
  if (mode === 'navigate') return 'navigation';
  if (path.startsWith('/assets/')) return 'asset';
  if (
    path === '/manifest.webmanifest' ||
    /\.(?:png|svg|ico|webp|jpg|jpeg|woff2?)$/.test(path)
  ) {
    return 'static';
  }
  return 'bypass';
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('nexora-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Notificações (v8.10.0): clique na notificação local/de teste abre o
// app na central de avisos (ou foca a janela já aberta, navegando
// para lá). Só caminhos da própria origem são aceitos.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawUrl =
    event.notification.data && typeof event.notification.data.url === 'string'
      ? event.notification.data.url
      : '/#/avisos';
  let targetUrl;
  try {
    const parsed = new URL(rawUrl, self.location.origin);
    targetUrl =
      parsed.origin === self.location.origin
        ? parsed.href
        : self.location.origin + '/#/avisos';
  } catch (err) {
    targetUrl = self.location.origin + '/#/avisos';
  }
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clients) => {
        for (const client of clients) {
          if ('focus' in client) {
            if ('navigate' in client) {
              return client.navigate(targetUrl).then((navigated) => {
                const target = navigated || client;
                return target.focus();
              }).catch(() => client.focus());
            }
            return client.focus();
          }
        }
        if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
        return undefined;
      })
  );
});

// Push com o app fechado (etapa seguinte): este handler já sabe
// mostrar o payload, mas NADA chega aqui sem servidor de push com
// chaves VAPID + inscrição do aparelho guardada no banco + Edge
// Function enviando. Nesta versão só existe notificação local
// (app aberto/em segundo plano), pedida em Configurações.
self.addEventListener('push', (event) => {
  let title = 'NEXORA VENDAS';
  let body = 'Você tem um aviso novo. Toque para abrir a central de avisos.';
  let url = '/#/avisos';
  try {
    if (event.data) {
      const payload = event.data.json();
      if (payload && typeof payload.title === 'string' && payload.title) {
        title = payload.title;
      }
      if (payload && typeof payload.body === 'string' && payload.body) {
        body = payload.body;
      }
      if (payload && typeof payload.url === 'string' && payload.url) {
        url = payload.url;
      }
    }
  } catch (err) {
    // Payload inválido: mostra o aviso genérico honesto acima.
  }
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/nexora-icon.png',
      badge: '/nexora-icon.png',
      tag: 'nexora-aviso',
      lang: 'pt-BR',
      data: { url },
    })
  );
});

self.addEventListener('fetch', (event) => {
  const kind = classifyRequest(
    event.request.url,
    event.request.method,
    event.request.mode,
    self.location.origin
  );
  if (kind === 'bypass') return;

  if (kind === 'navigation') {
    event.respondWith(
      fetch(event.request).catch(() =>
        caches.match('/index.html', { ignoreSearch: true })
      )
    );
    return;
  }

  if (kind === 'asset') {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return response;
        });
      })
    );
    return;
  }

  // static: stale-while-revalidate
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const network = fetch(event.request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
