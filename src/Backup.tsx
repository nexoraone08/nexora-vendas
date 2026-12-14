// Tela de Backup e Dados do NEXORA VENDAS (v2).
// Exporta backup completo em JSON, exporta CSVs e restaura um backup JSON.
// Antes de restaurar, baixa automaticamente uma cópia de segurança dos
// dados atuais e pede confirmação explícita. Nada é apagado sem aviso.

import { useRef, useState } from 'react';
import {
  buildBackup,
  backupSummary,
  backupOwnerWarning,
  restampBackupQueue,
  currentSummary,
  restoreBackupAtomically,
  validateBackup,
  downloadJsonBackup,
  downloadTextFile,
  clientsCsv,
  salesCsv,
  receiptsCsv,
  productsCsv,
  ordersCsv,
  type BackupData,
  type BackupSummary,
} from './backup';
import {
  enqueueSyncOperationsBulk,
  isSyncQueueBlocked,
  loadSyncQueue,
  mergeSyncQueues,
  money,
  type SyncEntity,
} from './nexoraData';
import { getActiveScope, ownerIdForScope } from './accountScope';

function Backup() {
  const fileInput = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<BackupData | null>(null);
  const [pendingSummary, setPendingSummary] = useState<BackupSummary | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const current = currentSummary();

  function exportJson() {
    setError('');
    downloadJsonBackup(buildBackup());
    setMessage('Backup completo baixado. Guarde esse arquivo em um lugar seguro.');
  }

  function exportCsv(kind: 'clients' | 'sales' | 'receipts' | 'products' | 'orders') {
    setError('');
    if (kind === 'clients') {
      downloadTextFile('nexora-clientes.csv', clientsCsv(), 'text/csv;charset=utf-8');
    } else if (kind === 'sales') {
      downloadTextFile('nexora-vendas.csv', salesCsv(), 'text/csv;charset=utf-8');
    } else if (kind === 'products') {
      downloadTextFile('nexora-produtos.csv', productsCsv(), 'text/csv;charset=utf-8');
    } else if (kind === 'orders') {
      downloadTextFile('nexora-encomendas.csv', ordersCsv(), 'text/csv;charset=utf-8');
    } else {
      downloadTextFile('nexora-recebimentos.csv', receiptsCsv(), 'text/csv;charset=utf-8');
    }
    setMessage('Arquivo CSV baixado.');
  }

  async function chooseFile(event: React.ChangeEvent<HTMLInputElement>) {
    setError('');
    setMessage('');
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      setError('Não consegui ler este arquivo. Ele precisa ser um backup JSON do NEXORA VENDAS.');
      return;
    }

    const result = validateBackup(parsed);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setPending(result.backup);
    setPendingSummary(backupSummary(result.backup));
  }

  function confirmRestore() {
    if (!pending || !pendingSummary) return;

    // Restauração só no escopo ativo (v8.7). Backup de outra conta/sem
    // dono avisa; recarimbo da fila só depois da confirmação abaixo.
    const activeScope = getActiveScope() ?? 'local';
    const ownerWarning = backupOwnerWarning(pending, activeScope);
    const currentQueue = loadSyncQueue();
    const backupQueue = pending.data.syncQueue as Parameters<typeof mergeSyncQueues>[1];
    const previewMerged = mergeSyncQueues(currentQueue, backupQueue);
    const newPendingFromBackup = previewMerged.length - currentQueue.length;
    // v7.1: o plano NÃO é restaurado do backup. A fonte da verdade do
    // plano é o banco (profiles); restaurar um backup antigo não pode
    // rebaixar (nem subir) o plano de quem pagou. O plano atual é mantido
    // e será reconfirmado no servidor no próximo login/atualização.

    const ok = window.confirm(
      'Restaurar este backup vai SUBSTITUIR os dados atuais do aplicativo.\n\n' +
        `O backup tem: ${pendingSummary.clients} cliente(s), ${pendingSummary.sales} venda(s), ` +
        `${pendingSummary.receipts} recebimento(s), ${pendingSummary.products} produto(s), ` +
        `${pendingSummary.orders} encomenda(s) e ${pendingSummary.credits} crédito(s).\n` +
        `Hoje o aplicativo tem: ${current.clients} cliente(s), ${current.sales} venda(s) e ${current.receipts} recebimento(s).\n\n` +
        // v6: a fila atual NÃO é apagada — as operações pendentes do backup
        // são somadas às atuais, sem duplicar.
        `Operações aguardando sincronização: você tem ${currentQueue.length} pendente(s) hoje; ` +
        `${newPendingFromBackup} do backup serão somadas, sem duplicar e sem apagar as suas.\n` +
        // v7.1: o plano do backup NÃO é restaurado (fonte da verdade = banco).
        'O plano atual NÃO muda com a restauração: ele continua sendo o do servidor.\n' +
        'Na sincronização, registros mais novos da nuvem e exclusões de outro aparelho continuam valendo.\n' +
        (ownerWarning ? ownerWarning + '\n' : '') +
        '\nAntes de substituir, vou baixar uma cópia de segurança dos seus dados atuais.\n\n' +
        'Deseja continuar com a restauração?'
    );
    if (!ok) return;

    // 1) Cópia de segurança dos dados atuais, antes de qualquer mudança.
    downloadJsonBackup(buildBackup(), 'nexora-backup-seguranca');

    // 2) Restauração atômica (v8.8): grava tudo e confere; se algo
    // falhar, volta tudo ao estado anterior. Fila somada sem duplicar,
    // recarimbo só agora, plano nunca tocado.
    const restored = restoreBackupAtomically(pending, {
      restampOwnerId: ownerIdForScope(activeScope),
    });
    if (!restored.ok) {
      setError(restored.error || 'Não consegui restaurar o backup. Nada foi alterado.');
      return;
    }

    // 3) Registros restaurados entram na fila para conversar com a
    // nuvem na próxima sincronização: versão mais nova da nuvem e
    // exclusões mais recentes continuam vencendo (sem ressuscitar
    // apagado nem sobrescrever edição mais nova de outro aparelho).
    const restoredLists: [SyncEntity, unknown[]][] = [
      ['cliente', pending.data.clients],
      ['produto', pending.data.products],
      ['venda', pending.data.sales],
      ['recebimento', pending.data.receipts],
      ['credito', pending.data.credits],
      ['rota', pending.data.routes],
      ['encomenda', pending.data.orders],
    ];
    enqueueSyncOperationsBulk(
      restoredLists.flatMap(([entity, list]) =>
        (list as { id?: unknown; name?: unknown; description?: unknown; clientName?: unknown }[])
          .filter((record) => typeof record.id === 'string')
          .map((record) => ({
            entity,
            operation: 'editar' as const,
            entityId: String(record.id),
            label: String(record.name || record.description || record.clientName || ''),
          }))
      )
    );

    alert(
      'Backup restaurado com sucesso!\n\n' +
        'Uma cópia de segurança dos dados antigos foi baixada antes da restauração.\n' +
        `Suas ${currentQueue.length} operação(ões) pendente(s) foram preservadas.\n` +
        (isSyncQueueBlocked()
          ? 'Atenção: a fila de sincronização está cheia; sincronize ou faça backup antes de novas mudanças.\n'
          : '') +
        'Na próxima sincronização, registros mais novos da nuvem e exclusões ' +
        'feitas em outro aparelho continuam valendo.\n' +
        'O aplicativo vai recarregar para mostrar os dados restaurados.'
    );
    window.location.reload();
  }

  return (
    <div className="nx-page">
      <section className="nx-section">
        <h2 className="nx-page-title">Backup e dados</h2>
        <p className="nx-page-sub">
          Seus dados ficam só neste navegador. Faça backup com frequência:
          se o navegador limpar os dados, só o backup recupera tudo.
        </p>
        <p>
          Hoje você tem: <strong className="nx-strong">{current.clients} cliente(s)</strong>,{' '}
          <strong className="nx-strong">{current.sales} venda(s)</strong>,{' '}
          <strong className="nx-strong">{current.receipts} recebimento(s)</strong>,{' '}
          <strong className="nx-strong">{current.routes} rota(s)</strong>,{' '}
          <strong className="nx-strong">{current.products} produto(s)</strong>,{' '}
          <strong className="nx-strong">{current.orders} encomenda(s)</strong>,{' '}
          <strong className="nx-strong">{current.syncPending} operação(ões) aguardando sincronização</strong> e{' '}
          <strong className="nx-strong">{money(current.creditTotal)} em crédito(s)</strong>.
        </p>

        <h3 className="nx-section-title">Exportar backup completo (JSON)</h3>
        <p className="nx-muted">
          Baixa um único arquivo com clientes, vendas, recebimentos, créditos,
          rotas, produtos, encomendas e configurações. É esse arquivo que você usa para restaurar depois.
          Atenção: o arquivo contém dados pessoais e financeiros dos seus clientes
          (nome, documento, telefone e dívidas) sem senha. Guarde em lugar seguro
          e não compartilhe com quem não deve ver esses dados.
        </p>
        <div className="nx-actions">
          <button className="nx-btn nx-btn-primary" onClick={exportJson}>
            Baixar backup completo (JSON)
          </button>
        </div>
      </section>

      <section className="nx-section">
        <h3 className="nx-section-title">Exportar planilhas (CSV)</h3>
        <p className="nx-muted">
          Um arquivo por tipo, para abrir no Excel ou no Planilhas Google.
        </p>
        <div className="nx-actions">
          <button className="nx-btn nx-btn-ghost" onClick={() => exportCsv('clients')}>
            Clientes (CSV)
          </button>
          <button className="nx-btn nx-btn-ghost" onClick={() => exportCsv('sales')}>
            Vendas (CSV)
          </button>
          <button className="nx-btn nx-btn-ghost" onClick={() => exportCsv('receipts')}>
            Recebimentos (CSV)
          </button>
          <button className="nx-btn nx-btn-ghost" onClick={() => exportCsv('products')}>
            Produtos (CSV)
          </button>
          <button className="nx-btn nx-btn-ghost" onClick={() => exportCsv('orders')}>
            Encomendas (CSV)
          </button>
        </div>
      </section>

      <section className="nx-section">
        <h3 className="nx-section-title">Restaurar backup</h3>
        <p className="nx-muted">
          Escolha um arquivo de backup JSON do NEXORA. Antes de substituir
          qualquer dado, o aplicativo baixa uma cópia de segurança dos seus
          dados atuais e pede sua confirmação.
        </p>
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={chooseFile}
        />
        <div className="nx-actions">
          <button className="nx-btn nx-btn-ghost" onClick={() => fileInput.current?.click()}>
            Escolher arquivo de backup
          </button>
        </div>

        {pending && pendingSummary && (
          <div className="nx-alert-box nx-alert-box--warning">
            <strong className="nx-strong">Backup pronto para restaurar</strong>
            <p>
              Exportado em:{' '}
              {pending.exportedAt
                ? new Date(pending.exportedAt).toLocaleString('pt-BR')
                : 'data não informada'}
            </p>
            <p>
              Contém: {pendingSummary.clients} cliente(s),{' '}
              {pendingSummary.sales} venda(s), {pendingSummary.receipts}{' '}
              recebimento(s), {pendingSummary.routes} rota(s),{' '}
              {pendingSummary.products} produto(s), {pendingSummary.orders}{' '}
              encomenda(s), {pendingSummary.credits} crédito(s) (
              {money(pendingSummary.creditTotal)}).
            </p>
            <p>
              Atenção: a restauração vai substituir os dados atuais. A cópia
              de segurança dos dados atuais será baixada antes. As operações
              aguardando sincronização serão preservadas (somadas às do
              backup, sem duplicar).
              {pendingSummary.plan
                ? ` O plano do backup é "${pendingSummary.plan}" (informativo: o plano não é restaurado).`
                : ''}
            </p>
            {(() => {
              const warning = backupOwnerWarning(
                pending,
                getActiveScope() ?? 'local'
              );
              return warning ? <p>{warning}</p> : null;
            })()}
            <div className="nx-actions">
              <button
                className="nx-btn nx-btn-danger"
                onClick={confirmRestore}
              >
                Confirmar restauração
              </button>
              <button
                className="nx-btn nx-btn-ghost"
                onClick={() => {
                  setPending(null);
                  setPendingSummary(null);
                }}
              >
                Cancelar
              </button>
            </div>
          </div>
        )}

        {error && (
          <p className="nx-alert-box nx-alert-box--danger">{error}</p>
        )}
        {message && (
          <p className="nx-alert-box nx-alert-box--success">{message}</p>
        )}
      </section>
    </div>
  );
}

export default Backup;
