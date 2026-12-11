// Tela de Backup e Dados do NEXORA VENDAS (v2).
// Exporta backup completo em JSON, exporta CSVs e restaura um backup JSON.
// Antes de restaurar, baixa automaticamente uma cópia de segurança dos
// dados atuais e pede confirmação explícita. Nada é apagado sem aviso.

import { useRef, useState } from 'react';
import {
  buildBackup,
  backupSummary,
  currentSummary,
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
  loadSyncQueue,
  mergeSyncQueues,
  saveSyncQueue,
  loadPlanId,
  savePlanId,
  money,
  type PlanId,
} from './nexoraData';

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

    const currentQueue = loadSyncQueue();
    const backupQueue = pending.data.syncQueue as Parameters<typeof mergeSyncQueues>[1];
    const mergedQueue = mergeSyncQueues(currentQueue, backupQueue);
    const newPendingFromBackup = mergedQueue.length - currentQueue.length;
    const backupPlan = pendingSummary.plan as PlanId | undefined;
    const currentPlan = loadPlanId();
    const planChanges = backupPlan && backupPlan !== currentPlan;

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
        (planChanges
          ? `Plano: o backup é do plano "${backupPlan}" e o atual é "${currentPlan}". Confirmando, o plano passa a ser "${backupPlan}".\n`
          : '') +
        '\nAntes de substituir, vou baixar uma cópia de segurança dos seus dados atuais.\n\n' +
        'Deseja continuar com a restauração?'
    );
    if (!ok) return;

    // 1) Cópia de segurança dos dados atuais, antes de qualquer mudança.
    downloadJsonBackup(buildBackup(), 'nexora-backup-seguranca');

    // 2) Substitui os dados pelo backup validado.
    localStorage.setItem('nexora-clients', JSON.stringify(pending.data.clients));
    localStorage.setItem('nexora-sales', JSON.stringify(pending.data.sales));
    localStorage.setItem('nexora-receipts', JSON.stringify(pending.data.receipts));
    localStorage.setItem('nexora-credits', JSON.stringify(pending.data.credits));
    localStorage.setItem('nexora-routes', JSON.stringify(pending.data.routes));
    localStorage.setItem('nexora-products', JSON.stringify(pending.data.products));
    localStorage.setItem('nexora-orders', JSON.stringify(pending.data.orders));
    // v6: mescla a fila (não sobrescreve): nenhuma operação pendente se perde.
    saveSyncQueue(mergedQueue);
    if (pending.data.support !== null) {
      localStorage.setItem('nexora-support', JSON.stringify(pending.data.support));
    }
    if (pending.data.profile !== null) {
      localStorage.setItem('nexora-profile', JSON.stringify(pending.data.profile));
    }
    // v6: o plano só muda porque a restauração foi confirmada com o aviso acima.
    if (planChanges && backupPlan) {
      savePlanId(backupPlan);
    }

    alert(
      'Backup restaurado com sucesso!\n\n' +
        'Uma cópia de segurança dos dados antigos foi baixada antes da restauração.\n' +
        `Suas ${currentQueue.length} operação(ões) pendente(s) foram preservadas.\n` +
        'O aplicativo vai recarregar para mostrar os dados restaurados.'
    );
    window.location.reload();
  }

  const sectionStyle = {
    background: '#fff',
    padding: 22,
    borderRadius: 12,
    marginBottom: 22,
    maxWidth: 650,
  } as const;

  const buttonStyle = {
    padding: '11px 16px',
    cursor: 'pointer',
    marginRight: 8,
    marginBottom: 8,
  } as const;

  return (
    <div>
      <section style={sectionStyle}>
        <h2 style={{ marginBottom: 8 }}>Backup e dados</h2>
        <p style={{ marginBottom: 16 }}>
          Seus dados ficam só neste navegador. Faça backup com frequência:
          se o navegador limpar os dados, só o backup recupera tudo.
        </p>
        <p style={{ marginBottom: 16 }}>
          Hoje você tem: <strong>{current.clients} cliente(s)</strong>,{' '}
          <strong>{current.sales} venda(s)</strong>,{' '}
          <strong>{current.receipts} recebimento(s)</strong>,{' '}
          <strong>{current.routes} rota(s)</strong>,{' '}
          <strong>{current.products} produto(s)</strong>,{' '}
          <strong>{current.orders} encomenda(s)</strong>,{' '}
          <strong>{current.syncPending} operação(ões) aguardando sincronização</strong> e{' '}
          <strong>{money(current.creditTotal)} em crédito(s)</strong>.
        </p>

        <h3 style={{ marginBottom: 10 }}>Exportar backup completo (JSON)</h3>
        <p style={{ marginBottom: 12 }}>
          Baixa um único arquivo com clientes, vendas, recebimentos, créditos,
          rotas, produtos, encomendas e configurações. É esse arquivo que você usa para restaurar depois.
        </p>
        <button className="new-sale" onClick={exportJson}>
          Baixar backup completo (JSON)
        </button>
      </section>

      <section style={sectionStyle}>
        <h3 style={{ marginBottom: 10 }}>Exportar planilhas (CSV)</h3>
        <p style={{ marginBottom: 12 }}>
          Um arquivo por tipo, para abrir no Excel ou no Planilhas Google.
        </p>
        <button style={buttonStyle} onClick={() => exportCsv('clients')}>
          Clientes (CSV)
        </button>
        <button style={buttonStyle} onClick={() => exportCsv('sales')}>
          Vendas (CSV)
        </button>
        <button style={buttonStyle} onClick={() => exportCsv('receipts')}>
          Recebimentos (CSV)
        </button>
        <button style={buttonStyle} onClick={() => exportCsv('products')}>
          Produtos (CSV)
        </button>
        <button style={buttonStyle} onClick={() => exportCsv('orders')}>
          Encomendas (CSV)
        </button>
      </section>

      <section style={sectionStyle}>
        <h3 style={{ marginBottom: 10 }}>Restaurar backup</h3>
        <p style={{ marginBottom: 12 }}>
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
        <button style={buttonStyle} onClick={() => fileInput.current?.click()}>
          Escolher arquivo de backup
        </button>

        {pending && pendingSummary && (
          <div
            style={{
              background: '#fff8e6',
              border: '1px solid #f0d48a',
              padding: 16,
              borderRadius: 8,
              marginTop: 12,
            }}
          >
            <strong>Backup pronto para restaurar</strong>
            <p style={{ marginTop: 8 }}>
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
            <p style={{ color: '#b45309', marginTop: 8 }}>
              Atenção: a restauração vai substituir os dados atuais. A cópia
              de segurança dos dados atuais será baixada antes. As operações
              aguardando sincronização serão preservadas (somadas às do
              backup, sem duplicar).
              {pendingSummary.plan
                ? ` O plano do backup é "${pendingSummary.plan}".`
                : ''}
            </p>
            <button
              className="new-sale"
              style={{ marginTop: 10 }}
              onClick={confirmRestore}
            >
              Confirmar restauração
            </button>
            <button
              style={{ ...buttonStyle, marginLeft: 8 }}
              onClick={() => {
                setPending(null);
                setPendingSummary(null);
              }}
            >
              Cancelar
            </button>
          </div>
        )}

        {error && (
          <p style={{ color: '#dc2626', marginTop: 12 }}>{error}</p>
        )}
        {message && (
          <p style={{ color: '#16834a', marginTop: 12 }}>{message}</p>
        )}
      </section>
    </div>
  );
}

export default Backup;
