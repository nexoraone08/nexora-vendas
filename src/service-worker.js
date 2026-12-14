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
