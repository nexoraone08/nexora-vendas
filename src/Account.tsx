// Conta e nuvem do NEXORA VENDAS (v6).
// Login real com Supabase Auth (e-mail e senha) — mas só quando o projeto
// de desenvolvimento estiver configurado nas variáveis de ambiente.
// Sem configuração, a tela explica honestamente como configurar e o app
// continua funcionando 100% local. Login com Google fica para depois.

import { useEffect, useState } from 'react';
import { isSupabaseConfigured } from './supabase';
import {
  getCurrentUser,
  onAuthChange,
  signIn,
  signUp,
  signOut,
  resetPassword,
  ensureProfile,
  syncPlanFromProfile,
  type AuthUser,
} from './auth';
import {
  syncNow,
  uploadAllLocal,
  downloadFromCloud,
  markMigrated,
  wasMigrated,
  getLastSyncAt,
} from './sync';
import { buildBackup, downloadJsonBackup } from './backup';
import { loadPlanCache, effectivePlanIdFromCache, saveSyncQueue } from './nexoraData';
import { formatBillingDate } from './billingLogic';

const boxStyle = {
  background: '#fff',
  padding: 22,
  borderRadius: 12,
  marginBottom: 22,
  maxWidth: 650,
} as const;

const inputStyle = {
  display: 'block',
  width: '100%',
  padding: 12,
  margin: '8px 0 14px',
  border: '1px solid #ccc',
  borderRadius: 8,
} as const;

function Account() {
  const configured = isSupabaseConfigured();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [mode, setMode] = useState<'login' | 'signup' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [migrated, setMigrated] = useState(wasMigrated());
  const [lastSync, setLastSync] = useState(getLastSyncAt());
  // v7.1: plano vindo do banco (cache), não só do aparelho.
  const planCache = loadPlanCache();
  const plan = effectivePlanIdFromCache(planCache);

  useEffect(() => {
    if (!configured) {
      setChecking(false);
      return;
    }
    let alive = true;
    getCurrentUser().then((u) => {
      if (alive) {
        setUser(u);
        setChecking(false);
      }
    });
    const off = onAuthChange((u) => {
      if (alive) setUser(u);
    });
    return () => {
      alive = false;
      off();
    };
  }, [configured]);

  async function handleAuth() {
    setError('');
    setMessage('');
    if (!email.trim() || !password) {
      setError('Informe e-mail e senha.');
      return;
    }
    if (mode === 'signup' && password.length < 6) {
      setError('A senha precisa ter pelo menos 6 caracteres.');
      return;
    }
    setBusy(true);
    if (mode === 'reset') {
      const result = await resetPassword(email);
      setBusy(false);
      if (result.ok) setMessage('E-mail de recuperação enviado. Confira sua caixa de entrada (e o spam).');
      else setError(result.error || 'Não consegui enviar o e-mail de recuperação.');
      return;
    }
    const result = mode === 'signup'
      ? await signUp(email, password, name)
      : await signIn(email, password);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    if (result.user) {
      setUser(result.user);
      if (mode === 'signup') {
        setMessage('Conta criada! Se o Supabase pedir confirmação de e-mail, confirme pelo link enviado e depois entre novamente.');
      } else {
        setMessage('Login feito com sucesso.');
      }
    }
  }

  async function handleLogout() {
    await signOut();
    setUser(null);
    setMessage('Você saiu da conta. Seus dados continuam salvos neste aparelho.');
  }

  async function handleMigrate() {
    if (!user) return;
    const ok = window.confirm(
      'Enviar seus dados deste aparelho para a nuvem (migração)?\n\n' +
        'Antes de enviar, vou baixar um backup completo dos seus dados atuais.\n' +
        'Os dados continuam também neste aparelho, para usar offline.\n\n' +
        'Deseja continuar?'
    );
    if (!ok) return;
    setBusy(true);
    setError('');
    setMessage('');
    // 1) Backup local antes de qualquer envio (segurança primeiro).
    downloadJsonBackup(buildBackup(), 'nexora-backup-antes-migracao');
    // 2) Envio completo, na ordem certa (clientes/produtos antes de vendas).
    const result = await uploadAllLocal(user.id);
    setBusy(false);
    if (result.failed > 0) {
      setError(
        `Migração parcial: ${result.uploaded} registro(s) enviado(s), ${result.failed} falharam (${result.error || 'erro'}). ` +
          'Nada foi apagado deste aparelho. Tente de novo quando a internet estiver estável.'
      );
      return;
    }
    await ensureProfile(user);
    await syncPlanFromProfile(user);
    markMigrated();
    setMigrated(true);
    setMessage(
      `Migração concluída: ${result.uploaded} registro(s) enviado(s) para a nuvem, sem duplicar. ` +
        'A fila de sincronização foi limpa porque todos os registros já estão na nuvem.'
    );
    // A fila foi coberta pelo envio completo: limpa com segurança.
    saveSyncQueue([]);
    window.location.reload();
  }

  async function handleSync() {
    if (!user) return;
    setBusy(true);
    setError('');
    setMessage('');
    const result = await syncNow(user.id);
    setBusy(false);
    setLastSync(getLastSyncAt());
    if (result.ok) {
      setMessage(
        `Sincronizado: ${result.uploaded} operação(ões) enviada(s), ${result.downloaded} registro(s) novo(s) baixado(s).` +
          (result.conflictsKeptLocal > 0
            ? ` ${result.conflictsKeptLocal} registro(s) já existiam neste aparelho e foram mantidos (regra: o local vence no download).`
            : '')
      );
    } else {
      setError(
        `Sincronização incompleta: ${result.uploaded} enviada(s), ${result.failed} falharam. ` +
          (result.error || 'As operações que falharam continuam na fila e serão tentadas de novo.')
      );
    }
  }

  async function handleDownload() {
    if (!user) return;
    setBusy(true);
    setError('');
    setMessage('');
    const result = await downloadFromCloud(user.id);
    setBusy(false);
    if (result.error) {
      setError('Não consegui baixar da nuvem: ' + result.error);
      return;
    }
    setMessage(
      `Download concluído: ${result.downloaded} registro(s) novo(s) da nuvem. ` +
        (result.conflictsKeptLocal > 0
          ? `${result.conflictsKeptLocal} já existiam neste aparelho e foram mantidos. `
          : '') +
        'O aplicativo vai recarregar para mostrar os dados.'
    );
    window.location.reload();
  }

  if (checking) {
    return (
      <div style={boxStyle}>
        <p>Verificando sua conta...</p>
      </div>
    );
  }

  if (!configured) {
    return (
      <div>
        <div style={boxStyle}>
          <h2 style={{ marginBottom: 8 }}>Conta e nuvem</h2>
          <p style={{ lineHeight: 1.6, color: '#475569' }}>
            A nuvem ainda não está configurada neste aparelho. Seus dados
            continuam só aqui, e o aplicativo funciona normalmente offline.
          </p>
          <p style={{ lineHeight: 1.6, color: '#475569', marginTop: 10 }}>
            Para ligar a nuvem de verdade, crie o projeto Supabase de
            DESENVOLVIMENTO e configure as variáveis de ambiente, seguindo o
            passo a passo do arquivo{' '}
            <strong>NEXORA_Configurar_Supabase.md</strong>. Depois de
            configurar e recarregar o app, esta tela mostra o login.
          </p>
          <p style={{ lineHeight: 1.6, color: '#475569', marginTop: 10 }}>
            Enquanto isso, faça backup com frequência em Configurações →
            Backup e dados — é a sua proteção principal.
          </p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div>
        <div style={boxStyle}>
          <h2 style={{ marginBottom: 8 }}>Conta e nuvem</h2>
          <p style={{ lineHeight: 1.6, color: '#475569' }}>
            Entre com sua conta para sincronizar seus dados com a nuvem.
            Sem login, o aplicativo continua funcionando só neste aparelho.
          </p>
          <div style={{ marginTop: 16 }}>
            <button
              className="new-sale"
              style={{ marginRight: 8, marginBottom: 8 }}
              onClick={() => { setMode('login'); setError(''); setMessage(''); }}
            >
              Entrar
            </button>
            <button
              style={{ padding: '11px 16px', marginRight: 8, marginBottom: 8, cursor: 'pointer' }}
              onClick={() => { setMode('signup'); setError(''); setMessage(''); }}
            >
              Criar conta
            </button>
            <button
              style={{ padding: '11px 16px', marginBottom: 8, cursor: 'pointer' }}
              onClick={() => { setMode('reset'); setError(''); setMessage(''); }}
            >
              Esqueci a senha
            </button>
          </div>

          {mode === 'signup' && (
            <>
              <label htmlFor="account-name">Seu nome</label>
              <input
                id="account-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex.: Ailton"
                style={inputStyle}
              />
            </>
          )}
          <label htmlFor="account-email">E-mail</label>
          <input
            id="account-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="voce@email.com"
            style={inputStyle}
          />
          {mode !== 'reset' && (
            <>
              <label htmlFor="account-password">Senha</label>
              <input
                id="account-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Pelo menos 6 caracteres"
                style={inputStyle}
              />
            </>
          )}
          <button className="new-sale" onClick={handleAuth} disabled={busy}>
            {busy
              ? 'Aguarde...'
              : mode === 'login'
                ? 'Entrar'
                : mode === 'signup'
                  ? 'Criar conta'
                  : 'Enviar e-mail de recuperação'}
          </button>
          <p style={{ color: '#64748b', marginTop: 12, lineHeight: 1.5, fontSize: 14 }}>
            Sua senha fica guardada com criptografia no Supabase, nunca no
            aplicativo. Login com Google chega numa próxima etapa.
          </p>
          {error && <p style={{ color: '#dc2626', marginTop: 12 }}>{error}</p>}
          {message && <p style={{ color: '#16834a', marginTop: 12 }}>{message}</p>}
        </div>
      </div>
    );
  }

  return (
    <div>
      <div style={boxStyle}>
        <h2 style={{ marginBottom: 8 }}>Conta e nuvem</h2>
        <p style={{ lineHeight: 1.6 }}>
          Logado como: <strong>{user.email}</strong>
        </p>
        <p style={{ lineHeight: 1.6, color: '#64748b', marginTop: 6 }}>
          Plano atual: <strong>{plan}</strong>
          {planCache.planStatus === 'trial' && planCache.trialEndsAt
            ? ` (teste grátis até ${formatBillingDate(planCache.trialEndsAt)})`
            : ''}
          {planCache.planStatus === 'em_carencia'
            ? ' · Pagamento atrasado — você está nos 7 dias de carência. Veja em Planos e assinatura.'
            : ''}
          {planCache.planStatus === 'cancelado_programado' && planCache.currentPeriodEnd
            ? ` · Cancelamento programado — acesso pago até ${formatBillingDate(planCache.currentPeriodEnd)}.`
            : ''}
          {migrated ? ' · Dados já migrados para a nuvem.' : ' · Dados ainda não migrados para a nuvem.'}
          {lastSync ? ` · Última sincronização: ${new Date(lastSync).toLocaleString('pt-BR')}.` : ''}
        </p>
        <div style={{ marginTop: 16 }}>
          <button className="new-sale" style={{ marginRight: 8, marginBottom: 8 }} onClick={handleSync} disabled={busy}>
            {busy ? 'Aguarde...' : 'Sincronizar agora'}
          </button>
          <button style={{ padding: '11px 16px', marginRight: 8, marginBottom: 8, cursor: 'pointer' }} onClick={handleMigrate} disabled={busy}>
            Enviar meus dados para a nuvem (migração)
          </button>
          <button style={{ padding: '11px 16px', marginRight: 8, marginBottom: 8, cursor: 'pointer' }} onClick={handleDownload} disabled={busy}>
            Baixar dados da nuvem
          </button>
          <button style={{ padding: '11px 16px', marginBottom: 8, cursor: 'pointer' }} onClick={handleLogout} disabled={busy}>
            Sair da conta
          </button>
        </div>
        <p style={{ color: '#64748b', marginTop: 12, lineHeight: 1.5, fontSize: 14 }}>
          A migração baixa primeiro um backup completo dos seus dados atuais
          e depois envia tudo para a nuvem, sem duplicar (mesmo id). Se
          algum envio falhar, nada é apagado deste aparelho.
        </p>
        {error && <p style={{ color: '#dc2626', marginTop: 12 }}>{error}</p>}
        {message && <p style={{ color: '#16834a', marginTop: 12 }}>{message}</p>}
      </div>
    </div>
  );
}

export default Account;
