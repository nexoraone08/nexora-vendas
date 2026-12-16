// Janelinha do suporte oficial por e-mail (v8.12.3).
//
// Antes, tocar em "Suporte por e-mail" abria direto o link mailto.
// Em aparelho sem aplicativo de e-mail configurado (caso do notebook
// do Ailton), o navegador abria uma tela em branco e a pessoa ficava
// sem caminho. Agora o clique abre esta janela do próprio app, com
// três saídas que funcionam em qualquer aparelho:
//   1. Copiar e-mail (colar onde quiser);
//   2. Abrir no Gmail (escrever pelo navegador, já endereçado);
//   3. Abrir no meu aplicativo de e-mail (mailto de antes).
import { useEffect, useRef, useState } from 'react';
import { IconCheck, IconMail } from './icons';
import { SUPPORT_EMAIL, supportEmailLink, supportGmailLink } from './support';

type CopyState = 'idle' | 'copied' | 'failed';

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Sem permissão de área de transferência: tenta o caminho antigo.
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export default function SupportDialog(props: {
  open: boolean;
  onClose: () => void;
}) {
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const closeRef = useRef<HTMLButtonElement>(null);

  // Cada abertura começa limpa, sem o "copiado" da vez anterior.
  useEffect(() => {
    if (props.open) {
      setCopyState('idle');
      closeRef.current?.focus();
    }
  }, [props.open]);

  useEffect(() => {
    if (!props.open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') props.onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [props.open, props.onClose]);

  if (!props.open) return null;

  async function handleCopy() {
    const ok = await copyText(SUPPORT_EMAIL);
    setCopyState(ok ? 'copied' : 'failed');
  }

  return (
    <div
      className="nx-support-overlay"
      onClick={props.onClose}
      role="presentation"
    >
      <div
        className="nx-support-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="nx-support-dialog-title"
        onClick={(event) => event.stopPropagation()}
      >
        <button
          ref={closeRef}
          type="button"
          className="nx-support-dialog-close"
          onClick={props.onClose}
          aria-label="Fechar"
        >
          ×
        </button>
        <span className="nx-support-dialog-icon" aria-hidden="true">
          <IconMail size={26} />
        </span>
        <h2 id="nx-support-dialog-title">Suporte por e-mail</h2>
        <p>
          Fale com a gente pelo e-mail oficial. Escolha como quer
          escrever:
        </p>
        <input
          className="nx-support-dialog-email"
          type="text"
          readOnly
          value={SUPPORT_EMAIL}
          aria-label="E-mail oficial de suporte"
          onFocus={(event) => event.target.select()}
        />
        <div className="nx-support-dialog-actions">
          <button
            type="button"
            className="nx-btn nx-btn-secondary"
            onClick={handleCopy}
          >
            {copyState === 'copied' ? (
              <>
                <IconCheck size={19} /> E-mail copiado!
              </>
            ) : (
              'Copiar e-mail'
            )}
          </button>
          <a
            className="nx-btn nx-btn-primary"
            href={supportGmailLink()}
            target="_blank"
            rel="noopener noreferrer"
          >
            Abrir no Gmail
          </a>
          <a className="nx-btn nx-btn-secondary" href={supportEmailLink()}>
            Abrir no meu aplicativo de e-mail
          </a>
        </div>
        {copyState === 'failed' && (
          <p className="nx-support-dialog-note" role="status">
            Não consegui copiar sozinho. Toque no e-mail acima para
            selecionar e copie manualmente.
          </p>
        )}
        <p className="nx-support-dialog-note">
          Se o seu aplicativo de e-mail abrir em branco, use Copiar
          e-mail ou Abrir no Gmail.
        </p>
      </div>
    </div>
  );
}
