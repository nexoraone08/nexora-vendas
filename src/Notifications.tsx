// Central de avisos (v8.10.0) + ativação de notificação no aparelho.
// Os avisos vêm prontos de buildNotices (src/notices.ts), só com
// dados reais. Sem aviso real, a tela mostra o estado vazio honesto.

import { useState } from 'react';
import {
  currentNotificationSupport,
  notificationPermission,
  notificationSupportHint,
  requestNotificationPermission,
  showLocalNotification,
  type Notice,
  type NotificationPermissionState,
} from './notices';
import {
  IconBell,
  IconCalendar,
  IconCheckCircle,
  IconClients,
  IconPlans,
} from './icons';
import Button from './components/Button';
import { showToast } from './components/Toast';

const KIND_ICON: Record<Notice['kind'], typeof IconBell> = {
  'cobranca-cliente': IconClients,
  visita: IconCalendar,
  assinatura: IconPlans,
  'teste-gratis': IconPlans,
};

const SEVERITY_LABEL: Record<Notice['severity'], string> = {
  urgente: 'Urgente',
  atencao: 'Atenção',
  info: 'Aviso',
};

export function NoticesScreen({
  notices,
  onNavigate,
}: {
  notices: Notice[];
  onNavigate: (page: string) => void;
}) {
  return (
    <>
      <header className="topbar">
        <div>
          <h1>Avisos</h1>
          <p>
            {notices.length === 0
              ? 'Nenhum aviso no momento.'
              : notices.length === 1
                ? '1 aviso dos seus dados reais.'
                : `${notices.length} avisos dos seus dados reais.`}
          </p>
        </div>
      </header>

      {notices.length === 0 ? (
        <section className="nx-section" style={{ maxWidth: 680 }}>
          <div className="nx-empty">
            <IconCheckCircle size={28} />
            <strong>Tudo em dia</strong>
            <p>
              Nenhum cliente com saldo em aberto, nenhuma visita pendente de
              hoje e nada vencendo na sua assinatura. Quando houver algo
              real para avisar, aparece aqui e no sino.
            </p>
          </div>
        </section>
      ) : (
        <section className="nx-notice-list" aria-label="Lista de avisos">
          {notices.map((notice) => {
            const Icon = KIND_ICON[notice.kind];
            return (
              <article
                key={notice.id}
                className={`nx-notice nx-notice--${notice.severity}`}
              >
                <span className="nx-notice-icon" aria-hidden="true">
                  <Icon size={22} />
                </span>
                <div className="nx-notice-main">
                  <div className="nx-notice-head">
                    <strong>{notice.title}</strong>
                    <span
                      className={`nx-notice-badge nx-notice-badge--${notice.severity}`}
                    >
                      {SEVERITY_LABEL[notice.severity]}
                    </span>
                  </div>
                  <p>{notice.body}</p>
                  <Button
                    variant="secondary"
                    size="small"
                    onClick={() => onNavigate(notice.page)}
                  >
                    {notice.actionLabel}
                  </Button>
                </div>
              </article>
            );
          })}
        </section>
      )}
    </>
  );
}

/**
 * Seção de Configurações: ativar notificação neste aparelho.
 * A permissão só é pedida no clique. Push com o app fechado exige
 * servidor VAPID (etapa seguinte) — o texto abaixo diz isso sem
 * prometer o que ainda não existe.
 */
export function NotificationSettings() {
  const [permission, setPermission] = useState<NotificationPermissionState>(
    () => notificationPermission()
  );
  const [busy, setBusy] = useState(false);
  const hint = notificationSupportHint(currentNotificationSupport());

  async function activate() {
    setBusy(true);
    try {
      const result = await requestNotificationPermission();
      setPermission(result);
      if (result === 'granted') {
        const shown = await showLocalNotification(
          'NEXORA VENDAS',
          'Notificações ativadas neste aparelho. Os avisos reais aparecem na central de avisos (sino).'
        );
        showToast(
          shown
            ? 'Notificações ativadas neste aparelho.'
            : 'Permissão concedida, mas não consegui mostrar a notificação de teste neste aparelho.'
        );
      } else if (result === 'denied') {
        showToast(
          'Notificação bloqueada neste navegador. Para liberar, abra as permissões do site no navegador e permita notificações.',
          'error'
        );
      } else if (result === 'unsupported') {
        showToast(
          'Este navegador não suporta notificações. Os avisos dentro do app continuam funcionando.',
          'error'
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    setBusy(true);
    try {
      const shown = await showLocalNotification(
        'NEXORA VENDAS — teste',
        'Notificação de teste deste aparelho. Toque para abrir a central de avisos.'
      );
      showToast(
        shown
          ? 'Notificação de teste enviada para este aparelho.'
          : 'Não consegui mostrar a notificação de teste neste aparelho.',
        shown ? 'info' : 'error'
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="nx-section" style={{ maxWidth: 680 }}>
      <h2 style={{ marginBottom: 8 }}>Notificações neste aparelho</h2>
      <p style={{ marginBottom: 16 }}>
        Ative para receber avisos do NEXORA neste celular/computador. Os
        avisos de verdade (cliente com saldo em aberto, visitas de hoje,
        assinatura Pix vencendo, fim do teste grátis) ficam na central de
        avisos, no sino. Aviso com o app totalmente fechado ainda depende
        da próxima etapa (servidor de push) e não é prometido aqui.
      </p>

      {hint ? (
        <p style={{ marginBottom: 16 }}>{hint}</p>
      ) : permission === 'granted' ? (
        <p style={{ color: '#16834a', marginBottom: 16 }}>
          Notificações ativadas neste aparelho.
        </p>
      ) : permission === 'denied' ? (
        <p style={{ marginBottom: 16 }}>
          As notificações estão bloqueadas para este site neste navegador.
          Para liberar, abra as permissões do site (cadeado/ícone ao lado do
          endereço) e permita notificações; depois volte aqui.
        </p>
      ) : permission === 'unsupported' ? (
        <p style={{ marginBottom: 16 }}>
          Este navegador não suporta notificações. Os avisos dentro do app
          continuam funcionando normalmente.
        </p>
      ) : null}

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        {permission !== 'granted' && permission !== 'unsupported' && (
          <Button variant="primary" onClick={activate} disabled={busy}>
            <IconBell size={18} />
            Ativar notificações neste aparelho
          </Button>
        )}
        {permission === 'granted' && (
          <Button variant="secondary" onClick={sendTest} disabled={busy}>
            <IconBell size={18} />
            Enviar notificação de teste
          </Button>
        )}
      </div>
    </section>
  );
}
