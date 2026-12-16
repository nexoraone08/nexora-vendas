import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { registerServiceWorker } from './pwa';
import { initInstallPromptCapture } from './installPwa';

ReactDOM.createRoot(
  document.getElementById('root')!
).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
// Offline instalável (v8.8): só em produção; dev nunca fica preso em cache.
registerServiceWorker();
// Instalação como aplicativo (v8.13.0): guarda o convite do
// navegador desde a abertura, para o botão "Instalar o NEXORA"
// funcionar mesmo se o evento vier antes de a tela existir.
initInstallPromptCapture();
