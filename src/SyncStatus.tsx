// Indicador de sincronização do NEXORA VENDAS (v6).
// Estados claros: Sincronizado, Aguardando sincronização (N),
// Sincronizando..., Erro de sincronização, Offline e Nuvem não configurada.
// O botão "Sincronizar agora" envia a fila de verdade quando o Supabase
// está configurado e o usuário está logado; sem configuração, explica
// honestamente que a nuvem ainda não está ligada. Nada é enviado sem
// confirmação de sucesso: só sai da fila o que o Supabase confirmou.

import { useEffect, useState } from 'react';
import {
  loadSyncQueue,
  pendingSyncCount,
  syncQueueWarning,
  isSyncQueueBlocked,
  discardSyncOperation,
  retrySyncOperation,
  SYNC_ENTITY_LABELS,
  type SyncOperation,
} from './nexoraData';
import { getActiveScope, ownerIdForScope } from './accountScope';
import { buildBackup, downloadJsonBackup } from './backup';
import { getSyncState, syncNow, type SyncStatusState } from './sync';
import { getCurrentUser } from './auth';
import { isSupabaseConfigured } from './supabase';
import { showToast } from './components/Toast';

function SyncStatus() {
  const [queue, setQueue] = useState<SyncOperation[]>(() => loadSyncQueue());
  const [syncState, setSyncState] = useState<SyncStatusState>('not-configured');
  const [syncError, setSyncError] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    function refresh() {
      setQueue(loadSyncQueue());
      const s = getSyncState();
      setSyncState(s.state);
      setSyncError(s.error);
    }
    refresh();
    window.addEventListener('nexora-sync-changed', refresh);
    window.addEventListener('nexora-sync-status', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('nexora-sync-changed', refresh);
      window.removeEventListener('nexora-sync-status', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  const pending = pendingSyncCount(queue);
  const warning = syncQueueWarning(queue);
  const blocked = isSyncQueueBlocked();
  const last = queue.slice(-5).reverse();
  // Bloqueadas + operações de outro dono: visíveis, com motivo e ações.
  // Nunca mostrar "Sincronizado" enquanto houver alguma.
  const activeScope = getActiveScope();
  const activeOwner = activeScope ? ownerIdForScope(activeScope) : null;
  const blockedOps = queue.filter(
    (op) =>
      op.status === 'bloqueada' ||
      (activeOwner !== null && (op.ownerId ?? null) !== activeOwner)
  );

  function blockedReason(op: SyncOperation): string {
    if (op.blockedReason) return op.blockedReason;
    if (activeOwner !== null && (op.ownerId ?? null) !== activeOwner) {
      return op.ownerId
        ? 'Esta operação pertence a outra conta e não pode ser enviada por esta.'
        : 'Esta operação foi criada sem conta e não pode ser enviada por esta conta.';
    }
    return 'Operação bloqueada.';
  }

  function handleRetry(op: SyncOperation) {
    retrySyncOperation(op.id);
    setQueue(loadSyncQueue());
    void trySyncNow();
  }

  function handleDiscard(op: SyncOperation) {
    const ok = window.confirm(
      'Remover esta operação da fila de sincronização?\n\n' +
        'O registro NÃO é apagado do aparelho — só a operação sai da fila ' +
        'e não volta nem por restauração de backup.\n\nDeseja continuar?'
    );
    if (!ok) return;
    discardSyncOperation(op.id, blockedReason(op));
    setQueue(loadSyncQueue());
    setMessage('Operação removida da fila. O registro continua neste aparelho.');
  }

  function handleExportBackup() {
    downloadJsonBackup(buildBackup());
    setMessage('Backup baixado com os dados e a fila desta conta.');
  }

  async function trySyncNow() {
    setMessage('');
    if (!isSupabaseConfigured()) {
      showToast(
        'A sincronização com a nuvem ainda não está configurada.\n\n' +
          `Você tem ${pending} operação(ões) aguardando — elas estão guardadas ` +
          'neste aparelho, na fila de sincronização, e não serão perdidas.\n\n' +
          'Para ligar a nuvem de verdade, crie o projeto Supabase de ' +
          'desenvolvimento e siga o passo a passo do arquivo ' +
          'NEXORA_Configurar_Supabase.md. Depois disso, o botão ' +
          '"Sincronizar agora" vai enviar a fila.',
        'error'
      );
      return;
    }
    const user = await getCurrentUser();
    if (user && activeOwner !== null && user.id !== activeOwner) {
      showToast(
        'A sessão atual é de outra conta. Saia e entre de novo para sincronizar esta conta.',
        'error'
      );
      return;
    }
    if (!user) {
      showToast(
        'Você ainda não entrou com sua conta.\n\n' +
          'Vá em "Conta e nuvem" no menu e entre com seu e-mail e senha ' +
          'para sincronizar. Seus dados continuam salvos neste aparelho.',
        'error'
      );
      return;
    }
    setSyncing(true);
    const result = await syncNow(user.id);
    setSyncing(false);
    if (result.ok) {
      setMessage(
        `Sincronizado: ${result.uploaded} operação(ões) enviada(s), ${result.downloaded} novo(s), ` +
          `${result.updated} atualizado(s), ${result.deleted} exclusão(ões) aplicada(s).`
      );
    } else {
      setMessage(
        'Sincronização incompleta: ' +
          (result.error || 'algumas operações falharam e continuam na fila para a próxima tentativa.')
      );
    }
  }

  let title: string;
  let boxClass: string;
  let badgeClass: string;
  if (syncState === 'syncing' || syncing) {
    title = 'Sincronizando...';
    boxClass = 'nx-info-box';
    badgeClass = 'nx-badge nx-badge--info';
  } else if (blockedOps.length > 0) {
    title = `Sincronização com pendências bloqueadas (${blockedOps.length})`;
    boxClass = 'nx-alert-box nx-alert-box--danger';
    badgeClass = 'nx-badge nx-badge--danger';
  } else if (syncState === 'error') {
    title = 'Erro de sincronização — tentando novamente';
    boxClass = 'nx-alert-box nx-alert-box--danger';
    badgeClass = 'nx-badge nx-badge--danger';
  } else if (syncState === 'offline') {
    title = 'Offline — dados salvos localmente';
    boxClass = 'nx-alert-box nx-alert-box--warning';
    badgeClass = 'nx-badge nx-badge--warning';
  } else if (!isSupabaseConfigured()) {
    title = pending > 0 ? `Aguardando sincronização (${pending})` : 'Salvo neste aparelho';
    boxClass = pending > 0 ? 'nx-alert-box nx-alert-box--warning' : 'nx-alert-box nx-alert-box--success';
    badgeClass = pending > 0 ? 'nx-badge nx-badge--warning' : 'nx-badge nx-badge--success';
  } else if (pending > 0) {
    title = `Aguardando sincronização (${pending})`;
    boxClass = 'nx-alert-box nx-alert-box--warning';
    badgeClass = 'nx-badge nx-badge--warning';
  } else {
    title = 'Sincronizado com a nuvem';
    boxClass = 'nx-alert-box nx-alert-box--success';
    badgeClass = 'nx-badge nx-badge--success';
  }

  return (
    <div className={boxClass} style={{ marginBottom: 14 }}>
      <span className={badgeClass}>{title}</span>
      <p className="nx-muted">
        {blockedOps.length > 0
          ? 'Algumas operações não podem ser enviadas por esta conta e ficam guardadas neste aparelho. Veja o motivo abaixo; o restante sincroniza normalmente.'
          : syncState === 'error'
          ? `Falha ao enviar: ${syncError || 'erro de conexão'}. As operações que falharam continuam na fila.`
          : syncState === 'offline'
            ? 'Sem internet no momento. Continue trabalhando: tudo fica salvo neste aparelho e sincroniza quando a internet voltar.'
            : pending > 0
              ? 'Suas mudanças estão salvas neste aparelho e aguardam a nuvem.'
              : !isSupabaseConfigured()
                ? 'Nenhuma operação pendente. Seus dados estão salvos neste aparelho.'
                : 'Nenhuma operação pendente. Seus dados estão sincronizados.'}
      </p>

      {(warning || blocked) && (
        <p className="nx-alert-box nx-alert-box--danger">
          ⚠ {warning}
        </p>
      )}

      {last.length > 0 && (
        <ul className="nx-list">
          {last.map((op) => (
            <li key={op.id} className="nx-list-item">
              {SYNC_ENTITY_LABELS[op.entity]} ·{' '}
              {op.operation === 'criar' ? 'criado' : op.operation === 'excluir' ? 'excluído' : 'editado'}
              {op.label ? ` — ${op.label}` : ''}
              {op.status === 'erro' ? ' · falhou, tentando de novo' : ''}
            </li>
          ))}
        </ul>
      )}

      {blockedOps.length > 0 && (
        <div>
          <ul className="nx-list">
            {blockedOps.map((op) => (
              <li key={op.id} className="nx-list-item">
                <strong className="nx-strong">
                  {SYNC_ENTITY_LABELS[op.entity]}
                  {op.label ? ` — ${op.label}` : ''}
                </strong>
                <p className="nx-muted">{blockedReason(op)}</p>
                <div className="nx-actions">
                  <button className="nx-btn nx-btn-ghost" onClick={() => handleRetry(op)}>
                    Tentar de novo
                  </button>
                  <button className="nx-btn nx-btn-ghost" onClick={handleExportBackup}>
                    Exportar backup
                  </button>
                  <button className="nx-btn nx-btn-ghost" onClick={() => handleDiscard(op)}>
                    Remover da fila
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <p className="nx-muted">
            Remover da fila nunca apaga o registro. Para baixar os dados da
            nuvem, use Conta e nuvem → Baixar dados da nuvem.
          </p>
        </div>
      )}

      <button
        className="nx-btn nx-btn-primary"
        onClick={trySyncNow}
        disabled={syncing}
        style={{ width: '100%' }}
      >
        {syncing ? 'Sincronizando...' : 'Sincronizar agora'}
      </button>
      {message && (
        <p className="nx-info-box">
          {message}
        </p>
      )}
      <p className="nx-muted">
        {!isSupabaseConfigured()
          ? 'Nuvem ainda não configurada. Faça backup em Configurações → Backup e dados.'
          : 'Sincronização com o Supabase de desenvolvimento.'}
      </p>
    </div>
  );
}

export default SyncStatus;
