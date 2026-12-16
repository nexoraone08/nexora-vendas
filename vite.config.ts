import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Service worker próprio, sem dependência nova (v8.8, Etapa 6):
// gera dist/sw.js a partir de src/service-worker.js com precache dos
// arquivos emitidos (app shell + assets com hash) e versão de cache
// derivada do conteúdo — cada build novo é uma versão nova de cache,
// e a antiga é apagada na ativação. Só roda no build; o dev (vite)
// não tem service worker (ver src/pwa.ts).
function nexoraServiceWorker(): Plugin {
  return {
    name: 'nexora-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const emitted = Object.keys(bundle)
        .filter((fileName) => fileName !== 'sw.js')
        .map((fileName) => '/' + fileName);
      const publicFiles = [
        '/manifest.webmanifest',
        '/nexora-icon.svg',
        '/nexora-icon.png',
        '/nexora-icon-192.png',
        '/nexora-icon-maskable-512.png',
        '/apple-touch-icon.png',
        '/nexora-logo-claro.svg',
        '/nexora-logo-escuro.svg',
        '/nexora-simbolo.svg',
      ];
      const precache = [...new Set(['/', '/index.html', ...emitted, ...publicFiles])].sort();
      const version = createHash('sha256')
        .update(precache.join('\n'))
        .digest('hex')
        .slice(0, 12);
      const template = readFileSync(
        resolve(process.cwd(), 'src/service-worker.js'),
        'utf8'
      );
      const source = template
        .replace('__NEXORA_CACHE_VERSION__', version)
        .replace('__NEXORA_PRECACHE__', JSON.stringify(precache, null, 2));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  plugins: [react(), nexoraServiceWorker()],
});
