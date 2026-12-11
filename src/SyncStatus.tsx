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
  SYNC_ENTITY_LABELS,
  type SyncOperation,
} from './nexoraData';
import { getSyncState, syncNow, type SyncStatusState } from './sync';
import { getCurrentUser } from './auth';
import { isSupabaseConfigured } from './supabase';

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

  async function trySyncNow() {
    setMessage('');
    if (!isSupabaseConfigured()) {
      alert(
        'A sincronização com a nuvem ainda não está configurada.\n\n' +
          `Você tem ${pending} operação(ões) aguardando — elas estão guardadas ` +
          'neste aparelho, na fila de sincronização, e não serão perdidas.\n\n' +
          'Para ligar a nuvem de verdade, crie o projeto Supabase de ' +
          'desenvolvimento e siga o passo a passo do arquivo ' +
          'NEXORA_Configurar_Supabase.md. Depois disso, o botão ' +
          '"Sincronizar agora" vai enviar a fila.'
      );
      return;
    }
    const user = await getCurrentUser();
    if (!user) {
      alert(
        'Você ainda não entrou com sua conta.\n\n' +
          'Vá em "Conta e nuvem" no menu e entre com seu e-mail e senha ' +
          'para sincronizar. Seus dados continuam salvos neste aparelho.'
      );
      return;
    }
    setSyncing(true);
    const result = await syncNow(user.id);
    setSyncing(false);
    if (result.ok) {
      setMessage(
        `Sincronizado: ${result.uploaded} operação(ões) enviada(s)` +
          (result.downloaded > 0 ? `, ${result.downloaded} registro(s) novo(s) baixado(s).` : '.')
      );
    } else {
      setMessage(
        'Sincronização incompleta: ' +
          (result.error || 'algumas operações falharam e continuam na fila para a próxima tentativa.')
      );
    }
  }

  let title: string;
  let titleColor: string;
  let bg: string;
  let border: string;
  if (syncState === 'syncing' || syncing) {
    title = 'Sincronizando...';
    titleColor = '#1d4ed8';
    bg = '#eff6ff';
    border = '#bfdbfe';
  } else if (syncState === 'error') {
    title = 'Erro de sincronização — tentando novamente';
    titleColor = '#b91c1c';
    bg = '#fef2f2';
    border = '#fecaca';
  } else if (syncState === 'offline') {
    title = 'Offline — dados salvos localmente';
    titleColor = '#92400e';
    bg = '#fff8e6';
    border = '#f0d48a';
  } else if (!isSupabaseConfigured()) {
    title = pending > 0 ? `Aguardando sincronização (${pending})` : 'Salvo neste aparelho';
    titleColor = pending > 0 ? '#92400e' : '#166534';
    bg = pending > 0 ? '#fff8e6' : '#eaf7ee';
    border = pending > 0 ? '#f0d48a' : '#bfe6c9';
  } else if (pending > 0) {
    title = `Aguardando sincronização (${pending})`;
    titleColor = '#92400e';
    bg = '#fff8e6';
    border = '#f0d48a';
  } else {
    title = 'Sincronizado com a nuvem';
    titleColor = '#166534';
    bg = '#eaf7ee';
    border = '#bfe6c9';
  }

  return (
    <div
      style={{
        background: bg,
        border: `1px solid ${border}`,
        borderRadius: 10,
        padding: 12,
        marginBottom: 14,
        fontSize: 13,
      }}
    >
      <strong style={{ color: titleColor }}>{title}</strong>
      <p style={{ color: '#64748b', marginTop: 6, lineHeight: 1.45 }}>
        {syncState === 'error'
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
        <p style={{ color: '#b91c1c', marginTop: 8, lineHeight: 1.45, fontWeight: 'bold' }}>
          ⚠ {warning}
        </p>
      )}

      {last.length > 0 && (
        <ul style={{ marginTop: 8, paddingLeft: 18, color: '#475569', lineHeight: 1.6 }}>
          {last.map((op) => (
            <li key={op.id}>
              {SYNC_ENTITY_LABELS[op.entity]} ·{' '}
              {op.operation === 'criar' ? 'criado' : op.operation === 'excluir' ? 'excluído' : 'editado'}
              {op.label ? ` — ${op.label}` : ''}
              {op.status === 'erro' ? ' · falhou, tentando de novo' : ''}
            </li>
          ))}
        </ul>
      )}

      <button
        onClick={trySyncNow}
        disabled={syncing}
        style={{
          marginTop: 10,
          padding: '9px 12px',
          borderRadius: 8,
          border: '1px solid #d5dce7',
          background: '#fff',
          cursor: syncing ? 'wait' : 'pointer',
          width: '100%',
        }}
      >
        {syncing ? 'Sincronizando...' : 'Sincronizar agora'}
      </button>
      {message && (
        <p style={{ color: '#166534', marginTop: 8, fontSize: 12, lineHeight: 1.45 }}>
          {message}
        </p>
      )}
      <p style={{ color: '#94a3b8', marginTop: 8, fontSize: 12, lineHeight: 1.45 }}>
        {!isSupabaseConfigured()
          ? 'Nuvem ainda não configurada. Faça backup em Configurações → Backup e dados.'
          : 'Sincronização com o Supabase de desenvolvimento.'}
      </p>
    </div>
  );
}

export default SyncStatus;
