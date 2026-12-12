// Toast do NEXORA VENDAS (Etapa 0, proposta §3.2).
// Substitui o alert() do navegador no Dashboard. Confirmações e erros
// importantes continuam visíveis e claros: o toast de erro fica 6 segundos
// na tela e pode ser fechado com o botão ×. Não trava a tela como o alert().
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { IconAlert, IconCheck, IconX } from '../icons';

type ToastTone = 'success' | 'error' | 'info';

type ToastItem = {
  id: number;
  tone: ToastTone;
  message: string;
};

type ToastApi = {
  showToast: (message: string, tone?: ToastTone) => void;
};

const ToastContext = createContext<ToastApi>({ showToast: () => undefined });

export function useToast(): ToastApi {
  return useContext(ToastContext);
}

/** Mostra um toast de qualquer lugar do app (dispara um evento que o
 *  ToastProvider escuta). Evita reestruturar o App só para o Dashboard. */
export function showToast(message: string, tone: ToastTone = 'info') {
  window.dispatchEvent(new CustomEvent('nexora-toast', { detail: { message, tone } }));
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const showToastInternal = useCallback((message: string, tone: ToastTone = 'info') => {
    const id = nextId.current;
    nextId.current += 1;
    setToasts((current) => [...current, { id, tone, message }]);
    // Erro fica mais tempo na tela (6s) para continuar bem visível.
    const duration = tone === 'error' ? 6000 : 4000;
    window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id));
    }, duration);
  }, []);

  useEffect(() => {
    function onToast(event: Event) {
      const detail = (event as CustomEvent<{ message: string; tone: ToastTone }>).detail;
      if (detail?.message) showToastInternal(detail.message, detail.tone ?? 'info');
    }
    window.addEventListener('nexora-toast', onToast);
    return () => window.removeEventListener('nexora-toast', onToast);
  }, [showToastInternal]);

  function dismiss(id: number) {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div className="nx-toast-region" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`nx-toast nx-toast-${toast.tone}`}>
            {toast.tone === 'error' ? <IconAlert size={18} /> : toast.tone === 'success' ? <IconCheck size={18} /> : <IconAlert size={18} />}
            <span>{toast.message}</span>
            <button type="button" onClick={() => dismiss(toast.id)} aria-label="Fechar aviso">
              <IconX size={16} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
