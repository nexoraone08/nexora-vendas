// Botão "Instalar o NEXORA" (v8.13.0; botão pequeno no topo do
// Painel, à esquerda do sino desde a v8.13.3) — página de venda, Painel
// Inicial e Configurações.
//
// Quem recebe o link pelo WhatsApp instala na tela inicial sem loja:
// se o navegador já ofereceu a instalação (beforeinstallprompt
// guardado em installPwa.ts), um toque abre a janelinha oficial; se
// não ofereceu (iPhone, Samsung, navegador interno do WhatsApp...),
// o botão abre o passo a passo curto daquele aparelho. Quem já
// instalou não vê o convite na página de venda nem no Painel; em
// Configurações vê só o aviso de que já está instalado.
import { useEffect, useState } from 'react';
import { IconCheck, IconInstall, IconX } from './icons';
import {
  canPromptInstall,
  currentInstallPlatform,
  installInstructions,
  isRunningStandalone,
  promptInstall,
  shouldShowInstallInvite,
  subscribeInstallState,
  wasInstalledOnDevice,
} from './installPwa';

type InstallMessage = 'accepted' | 'dismissed' | null;

export default function InstallApp(props: {
  variant: 'sales' | 'settings' | 'dashboard';
}) {
  const [, setTick] = useState(0);
  const [showSteps, setShowSteps] = useState(false);
  const [message, setMessage] = useState<InstallMessage>(null);
  const [busy, setBusy] = useState(false);

  // Reage quando o convite do navegador chega ou a instalação termina.
  useEffect(
    () => subscribeInstallState(() => setTick((tick) => tick + 1)),
    []
  );

  const standalone = isRunningStandalone();
  const installed = wasInstalledOnDevice();
  const canPrompt = canPromptInstall();
  const platform = currentInstallPlatform();
  const instructions = installInstructions(platform);
  // No navegador interno não há instalação: o passo a passo vem
  // aberto, porque é justamente onde a pessoa trava.
  const inAppBrowser = platform === 'whatsapp' || platform === 'interno';
  // No Painel é só o botão à esquerda do sino: o passo a passo abre
  // numa janelinha ao tocar nele, mesmo no navegador interno.
  const stepsOpen =
    showSteps || (inAppBrowser && props.variant !== 'dashboard');

  if (standalone) {
    if (props.variant !== 'settings') return null;
    return (
      <section className="nx-section nx-install" style={{ maxWidth: 680 }}>
        <h2 style={{ marginBottom: 8 }}>Aplicativo instalado</h2>
        <p className="nx-install-done" role="status">
          <IconCheck size={20} />
          Você já está usando o NEXORA como aplicativo neste aparelho.
        </p>
      </section>
    );
  }

  if (
    props.variant !== 'settings' &&
    !shouldShowInstallInvite({
      standalone,
      installedOnDevice: installed,
    })
  ) {
    return null;
  }

  async function handleInstall() {
    if (canPrompt) {
      setBusy(true);
      const outcome = await promptInstall();
      setBusy(false);
      if (outcome === 'accepted') {
        setMessage('accepted');
        setShowSteps(false);
        return;
      }
      // Recusou ou a janelinha não abriu: mostra o caminho manual.
      setMessage(outcome === 'dismissed' ? 'dismissed' : null);
      setShowSteps(true);
      return;
    }
    setShowSteps((open) => !open);
  }

  const body = (
    <>
      <p className="nx-install-text">
        {'Instale o NEXORA na tela inicial e abra como um ' +
          'aplicativo normal, com ícone próprio e tela cheia — sem ' +
          'loja de aplicativos e sem ocupar quase nada de espaço.'}
      </p>
      {props.variant === 'settings' && installed && (
        <p className="nx-install-text" role="status">
          Parece que o NEXORA já foi instalado neste aparelho: procure
          o ícone na tela inicial. Se desinstalou, é só instalar de
          novo pelo botão abaixo.
        </p>
      )}
      <button
        type="button"
        className={
          props.variant === 'sales'
            ? 'nx-sales-btn nx-sales-btn-primary nx-install-btn'
            : 'nx-btn nx-btn-primary nx-install-btn'
        }
        onClick={handleInstall}
        disabled={busy}
        aria-expanded={canPrompt ? undefined : stepsOpen}
      >
        <IconInstall size={20} />
        Instalar o NEXORA
      </button>
      {message === 'accepted' && (
        <p className="nx-install-done" role="status">
          <IconCheck size={20} />
          Instalado! Procure o ícone do NEXORA na tela inicial do seu
          aparelho.
        </p>
      )}
      {message === 'dismissed' && (
        <p className="nx-install-text" role="status">
          Sem problema. Quando quiser, é só seguir o passo a passo
          abaixo.
        </p>
      )}
      {stepsOpen && message !== 'accepted' && (
        <div className="nx-install-steps">
          <h3>{instructions.title}</h3>
          <ol>
            {instructions.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </div>
      )}
    </>
  );

  if (props.variant === 'sales') {
    return (
      <div className="nx-install nx-install-sales">
        <h2 className="nx-install-title">
          <IconInstall size={22} />
          Tenha o NEXORA como aplicativo
        </h2>
        {body}
      </div>
    );
  }

  if (props.variant === 'dashboard') {
    // Só um botão pequeno à esquerda do sino no topo (v8.13.3),
    // sem cartão nem faixa no Painel. Sem convite do navegador
    // (ou se a pessoa recusar), o passo a passo abre numa
    // janelinha ancorada na borda direita do topo, sem sair da tela.
    const popoverOpen = message === 'accepted' || stepsOpen;
    return (
      <div className="nx-install nx-install-topbar">
        <button
          type="button"
          className="nx-btn nx-btn-primary nx-install-btn nx-install-topbar-btn"
          onClick={handleInstall}
          disabled={busy}
          aria-expanded={canPrompt ? undefined : popoverOpen}
          title="Instalar o NEXORA como aplicativo neste aparelho"
        >
          <IconInstall size={17} />
          Instalar o NEXORA
        </button>
        {popoverOpen && (
          <div className="nx-install-popover" role="dialog" aria-label="Instalar o NEXORA">
            <button
              type="button"
              className="nx-install-popover-close"
              onClick={() => {
                setShowSteps(false);
                setMessage(null);
              }}
              aria-label="Fechar passo a passo de instalação"
            >
              <IconX size={16} />
            </button>
            {message === 'accepted' ? (
              <p className="nx-install-done nx-install-popover-note" role="status">
                <IconCheck size={18} />
                Instalado! Procure o ícone do NEXORA na tela inicial.
              </p>
            ) : (
              <>
                {message === 'dismissed' && (
                  <p className="nx-install-text nx-install-popover-note" role="status">
                    Sem problema. Quando quiser, é só seguir o passo a
                    passo abaixo.
                  </p>
                )}
                <div className="nx-install-steps nx-install-popover-steps">
                  <h3>{instructions.title}</h3>
                  <ol>
                    {instructions.steps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <section className="nx-section nx-install" style={{ maxWidth: 680 }}>
      <h2 style={{ marginBottom: 8 }}>Instalar o aplicativo</h2>
      {body}
    </section>
  );
}
