// Conta e nuvem do NEXORA VENDAS (v6; v8.7 Etapas 2+3).
// Login real com Supabase Auth (e-mail e senha), confirmação de e-mail,
// recuperação de senha, migração e sincronização — tudo no escopo da
// conta ativa. Quem orquestra sessão/escopo é o App (listener central);
// esta tela recebe o usuário e os avisos por props.

import { useEffect, useState } from 'react';
import { isSupabaseConfigured } from './supabase';
import { LegalLinks } from './legal';
import { SUPPORT_EMAIL } from './support';
import SupportDialog from './SupportDialog';
import PasswordField from './components/PasswordField';
import {
  signIn,
  signUp,
  signOut,
  resetPassword,
  resendConfirmation,
  ensureProfile,
  syncPlanFromProfile,
  validateEmail,
  resendCooldownRemaining,
  NEUTRAL_RESET_MESSAGE,
  NEUTRAL_SIGNUP_MESSAGE,
  type AuthUser,
  type AuthErrorCode,
} from './auth';
import {
  syncNow,
  uploadAllLocal,
  downloadFromCloud,
  markMigrated,
  wasMigrated,
  getLastSyncAt,
  queueAfterMigration,
} from './sync';
import { buildBackup, downloadJsonBackup } from './backup';
import {
  loadPlanCache,
  effectivePlanIdFromCache,
  loadSyncQueue,
  saveSyncQueue,
  discardSyncOperation,
  retrySyncOperation,
  SYNC_ENTITY_LABELS,
  type SyncOperation,
} from './nexoraData';
import { getActiveScope, ownerIdForScope } from './accountScope';
import { formatBillingDate } from './billingLogic';

export type AccountProps = {
  user: AuthUser | null;
  /** Erro persistente do ensureProfile (banner com tentar de novo). */
  ensureError?: string;
  emailMismatch?: boolean;
  onRetryEnsure?: () => void;
  /** Logout com confirmação de pendentes (App orquestra escopo). */
  onLogoutRequest?: () => Promise<void>;
  /** Aviso vindo do App (retorno de confirmação, troca de conta...). */
  notice?: string;
  /** Modo inicial do formulário (v8.8.6: botões da página de venda). */
  initialMode?: 'login' | 'signup';
};

function Account(props: AccountProps) {
  const configured = isSupabaseConfigured();
  const user = props.user;
  const [mode, setMode] = useState<'login' | 'signup' | 'reset'>(
    props.initialMode ?? 'login'
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState<AuthErrorCode | ''>('');
  const [awaitingConfirmation, setAwaitingConfirmation] = useState(false);
  const [lastResendAt, setLastResendAt] = useState<number | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [migrated, setMigrated] = useState(wasMigrated());
  const [showSupportDialog, setShowSupportDialog] = useState(false);
  const [lastSync, setLastSync] = useState(getLastSyncAt());
  const [queue, setQueue] = useState<SyncOperation[]>(() => loadSyncQueue());

  const planCache = loadPlanCache();
  const plan = effectivePlanIdFromCache(planCache);
  const activeScope = getActiveScope();
  const activeOwner = activeScope ? ownerIdForScope(activeScope) : null;
  const blockedOps = queue.filter(
    (op) =>
      op.status === 'bloqueada' ||
      (activeOwner !== null && (op.ownerId ?? null) !== activeOwner)
  );

  useEffect(() => {
    if (!lastResendAt) return;
    const tick = () => setCooldown(resendCooldownRemaining(lastResendAt));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [lastResendAt]);

  useEffect(() => {
    function refresh() {
      setQueue(loadSyncQueue());
      setLastSync(getLastSyncAt());
      setMigrated(wasMigrated());
    }
    window.addEventListener('nexora-sync-changed', refresh);
    return () => window.removeEventListener('nexora-sync-changed', refresh);
  }, []);

  async function handleResend() {
    if (cooldown > 0) return;
    const check = validateEmail(email);
    if (!check.ok) {
      setError(check.error || 'Informe um e-mail válido.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await resendConfirmation(email);
      if (result.ok) {
        setLastResendAt(Date.now());
        setMessage(
          'Se existir uma conta aguardando confirmação com este e-mail, reenviamos o link. Confira a caixa de entrada e o spam.'
        );
      } else {
        setError(result.error || 'Não consegui reenviar agora.');
        setErrorCode(result.code || '');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleAuth(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    setErrorCode('');
    setMessage('');
    const emailCheck = validateEmail(email);
    if (!emailCheck.ok) {
      setError(emailCheck.error || 'Informe um e-mail válido.');
      return;
    }
    if (mode !== 'reset' && !password) {
      setError('Informe sua senha.');
      return;
    }
    if (mode === 'signup' && password.length < 6) {
      setError('A senha precisa ter pelo menos 6 caracteres.');
      return;
    }
    if (mode === 'signup' && password !== confirmPassword) {
      setError(
        'As senhas não são iguais. Confira a senha e a confirmação e tente de novo.'
      );
      return;
    }
    setBusy(true);
    try {
      if (mode === 'reset') {
        const result = await resetPassword(email);
        if (result.ok) {
          setMessage(NEUTRAL_RESET_MESSAGE);
          setLastResendAt(Date.now());
        } else {
          setError(result.error || 'Não consegui enviar o e-mail de recuperação.');
          setErrorCode(result.code || '');
        }
        return;
      }
      const result =
        mode === 'signup'
          ? await signUp(email, password, name)
          : await signIn(email, password);
      if (!result.ok) {
        setError(result.error);
        setErrorCode(result.code);
        if (result.code === 'email_not_confirmed') {
          setAwaitingConfirmation(true);
        }
        return;
      }
      if (mode === 'signup') {
        if (result.needsConfirmation) {
          // Sem sessão: aguardando confirmação, sem fingir login.
          setAwaitingConfirmation(true);
          setMessage(NEUTRAL_SIGNUP_MESSAGE);
          setLastResendAt(Date.now());
        } else {
          setMessage(
            result.profileError
              ? 'Conta criada e login feito. Não consegui confirmar seu perfil na nuvem agora; veja o aviso acima e tente de novo.'
              : 'Conta criada! Login feito com sucesso.'
          );
        }
      } else {
        setMessage('Login feito com sucesso.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    setBusy(true);
    try {
      if (props.onLogoutRequest) await props.onLogoutRequest();
      else await signOut();
      setMessage('Você saiu da conta. Seus dados continuam guardados neste aparelho, separados por conta.');
    } finally {
      setBusy(false);
    }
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
    try {
      // Perfil garantido antes da migração; falha aborta sem enviar nada.
      const ensured = await ensureProfile(user, undefined, { force: true });
      if (!ensured.ok) {
        setError(
          'Migração cancelada: ' +
            (ensured.error || 'não consegui confirmar seu perfil na nuvem.')
        );
        return;
      }
      downloadJsonBackup(buildBackup(), 'nexora-backup-antes-migracao');
      const result = await uploadAllLocal(user.id);
      if (result.failed > 0) {
        const detail = result.failures
          .slice(0, 5)
          .map((f) => `${f.entity}${f.label ? ` "${f.label}"` : ''}: ${f.error}`)
          .join(' ');
        setError(
          `Migração parcial: ${result.uploaded} registro(s) enviado(s), ${result.failed} não enviado(s). ${detail} ` +
            'Nada foi apagado deste aparelho e a fila foi mantida. Resolva as pendências e tente de novo.'
        );
        return;
      }
      await syncPlanFromProfile(user);
      markMigrated();
      setMigrated(true);
      // Limpa só operações cobertas pelo envio, só sem falhas.
      saveSyncQueue(queueAfterMigration(loadSyncQueue(), user.id, result.failed));
      setQueue(loadSyncQueue());
      setMessage(
        `Migração concluída: ${result.uploaded} registro(s) enviado(s) para a nuvem, sem duplicar.`
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSync() {
    if (!user) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await syncNow(user.id);
      setLastSync(getLastSyncAt());
      setQueue(loadSyncQueue());
      if (result.ok) {
        setMessage(
          `Sincronizado: ${result.uploaded} operação(ões) enviada(s), ${result.downloaded} registro(s) novo(s), ` +
            `${result.updated} atualizado(s) e ${result.deleted} exclusão(ões) de outro aparelho aplicada(s).` +
            (result.conflictsKeptLocal > 0
              ? ` ${result.conflictsKeptLocal} registro(s) tinham versão mais nova neste aparelho e foram mantidos para enviar (última edição vence).`
              : '')
        );
      } else {
        setError(
          `Sincronização incompleta: ${result.uploaded} enviada(s), ${result.failed} falharam, ${result.blocked} bloqueada(s). ` +
            (result.error || 'As operações que falharam continuam na fila.')
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleDownload() {
    if (!user) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await downloadFromCloud(user.id);
      if (result.error) {
        setError('Não consegui baixar da nuvem: ' + result.error);
        return;
      }
      setMessage(
        `Download concluído: ${result.downloaded} registro(s) novo(s), ${result.updated} atualizado(s) ` +
          `e ${result.deleted} exclusão(ões) de outro aparelho aplicada(s). ` +
          (result.conflictsKeptLocal > 0
            ? `${result.conflictsKeptLocal} tinham versão mais nova neste aparelho e foram mantidos (última edição vence).`
            : '')
      );
    } finally {
      setBusy(false);
    }
  }

  function blockedReason(op: SyncOperation): string {
    if (op.blockedReason) return op.blockedReason;
    if (activeOwner !== null && (op.ownerId ?? null) !== activeOwner) {
      return op.ownerId
        ? 'Esta operação pertence a outra conta e não pode ser enviada por esta.'
        : 'Esta operação foi criada sem conta e não pode ser enviada por esta conta.';
    }
    return 'Operação bloqueada.';
  }

  if (!configured) {
    return (
      <div className="nx-page">
        <section className="nx-section">
          <h2 className="nx-page-title">Conta e nuvem</h2>
          <p className="nx-page-sub">
            A nuvem ainda não está configurada neste aparelho. Seus dados
            continuam só aqui, e o aplicativo funciona normalmente offline.
          </p>
          <p className="nx-muted">
            Para ligar a nuvem de verdade, crie o projeto Supabase de
            DESENVOLVIMENTO e configure as variáveis de ambiente, seguindo o
            passo a passo do arquivo{' '}
            <strong className="nx-strong">docs/NEXORA_Auth_Runbook.md</strong>. Depois de
            configurar e recarregar o app, esta tela mostra o login.
          </p>
          <p className="nx-muted">
            Enquanto isso, faça backup com frequência em Configurações →
            Backup e dados — é a sua proteção principal.
          </p>
        </section>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="nx-page">
        <section className="nx-section">
          <h2 className="nx-page-title">Conta e nuvem</h2>
          <p className="nx-page-sub">
            Entre com sua conta para sincronizar seus dados com a nuvem.
            Sem login, o aplicativo continua funcionando só neste aparelho,
            com os dados locais separados dos dados das contas.
          </p>
          {props.notice && (
            <p className="nx-alert-box nx-alert-box--warning">{props.notice}</p>
          )}
          <div className="nx-actions">
            <button
              type="button"
              className={mode === 'login' ? 'nx-btn nx-btn-primary' : 'nx-btn nx-btn-ghost'}
              onClick={() => { setMode('login'); setError(''); setMessage(''); }}
            >
              Entrar
            </button>
            <button
              type="button"
              className={mode === 'signup' ? 'nx-btn nx-btn-primary' : 'nx-btn nx-btn-ghost'}
              onClick={() => { setMode('signup'); setError(''); setMessage(''); }}
            >
              Criar conta
            </button>
            <button
              type="button"
              className={mode === 'reset' ? 'nx-btn nx-btn-primary' : 'nx-btn nx-btn-ghost'}
              onClick={() => { setMode('reset'); setError(''); setMessage(''); }}
            >
              Esqueci a senha
            </button>
          </div>

          <form onSubmit={handleAuth}>
            <div className="nx-form-grid">
              {mode === 'signup' && (
                <div className="nx-field">
                  <label className="nx-label" htmlFor="account-name">Seu nome</label>
                  <input
                    className="nx-input"
                    id="account-name"
                    type="text"
                    autoComplete="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Ex.: Ailton"
                  />
                </div>
              )}
              <div className="nx-field">
                <label className="nx-label" htmlFor="account-email">E-mail</label>
                <input
                  className="nx-input"
                  id="account-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="voce@email.com"
                />
              </div>
              {mode !== 'reset' && (
                <PasswordField
                  id="account-password"
                  label="Senha"
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={setPassword}
                  placeholder="Pelo menos 6 caracteres"
                />
              )}
              {mode === 'signup' && (
                <PasswordField
                  id="account-password-confirmation"
                  label="Confirmar senha"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={setConfirmPassword}
                  placeholder="Repita a senha"
                />
              )}
            </div>
            <div className="nx-actions">
              <button type="submit" className="nx-btn nx-btn-primary" disabled={busy}>
                {busy
                  ? 'Aguarde...'
                  : mode === 'login'
                    ? 'Entrar'
                    : mode === 'signup'
                      ? 'Criar conta'
                      : 'Enviar e-mail de recuperação'}
              </button>
            </div>
          </form>

          {awaitingConfirmation && (
            <div className="nx-alert-box nx-alert-box--warning">
              <strong className="nx-strong">Aguardando confirmação do e-mail</strong>
              <p>
                Abra o link que enviamos para confirmar sua conta e depois
                entre com e-mail e senha. Não chegou? Confira o spam ou
                reenvie a confirmação.
              </p>
              <div className="nx-actions">
                <button
                  type="button"
                  className="nx-btn nx-btn-ghost"
                  onClick={handleResend}
                  disabled={busy || cooldown > 0}
                >
                  {cooldown > 0
                    ? `Reenviar confirmação (${cooldown}s)`
                    : 'Reenviar confirmação'}
                </button>
                <button
                  type="button"
                  className="nx-btn nx-btn-ghost"
                  onClick={() => { setMode('login'); setAwaitingConfirmation(false); }}
                >
                  Já confirmei, entrar
                </button>
              </div>
              <p className="nx-muted">
                Não recebeu o e-mail?{' '}
                <button
                  type="button"
                  className="nx-btn nx-btn-ghost"
                  onClick={handleResend}
                  disabled={busy || cooldown > 0}
                >
                  Não recebi — reenviar
                </button>
              </p>
            </div>
          )}

          {errorCode === 'email_not_confirmed' && !awaitingConfirmation && (
            <div className="nx-actions">
              <button
                type="button"
                className="nx-btn nx-btn-ghost"
                onClick={handleResend}
                disabled={busy || cooldown > 0}
              >
                {cooldown > 0
                  ? `Reenviar confirmação (${cooldown}s)`
                  : 'Reenviar confirmação'}
              </button>
            </div>
          )}

          <p className="nx-muted">
            Sua senha fica guardada com criptografia no Supabase, nunca no
            aplicativo. Login com Google chega numa próxima etapa.
          </p>
          <LegalLinks />
          {error && <p className="nx-alert-box nx-alert-box--danger">{error}</p>}
          {message && <p className="nx-alert-box nx-alert-box--success">{message}</p>}
        </section>
      </div>
    );
  }

  return (
    <div className="nx-page">
      <section className="nx-section">
        <h2 className="nx-page-title">Conta e nuvem</h2>
        <p>
          Logado como: <strong className="nx-strong">{user.email}</strong>
        </p>
        {props.notice && (
          <p className="nx-alert-box nx-alert-box--warning">{props.notice}</p>
        )}
        {props.ensureError && (
          <div className="nx-alert-box nx-alert-box--danger">
            <p>
              Não consegui confirmar seu perfil na nuvem: {props.ensureError}{' '}
              Você pode continuar usando o aplicativo neste aparelho.
            </p>
            {props.onRetryEnsure && (
              <button type="button" className="nx-btn nx-btn-ghost" onClick={props.onRetryEnsure}>
                Tentar de novo
              </button>
            )}
          </div>
        )}
        {props.emailMismatch && (
          <p className="nx-alert-box nx-alert-box--warning">
            O e-mail do seu perfil na nuvem é diferente do e-mail desta
            sessão. Nada foi alterado automaticamente; fale com o suporte
            pelo e-mail{' '}
            <button
              type="button"
              className="nx-support-inline"
              onClick={() => setShowSupportDialog(true)}
            >
              {SUPPORT_EMAIL}
            </button>{' '}
            se isso não
            estiver certo.
          </p>
        )}
        <p className="nx-muted">
          Plano atual: <span className="nx-badge nx-badge--info">{plan}</span>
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
        <div className="nx-actions">
          <button type="button" className="nx-btn nx-btn-primary" onClick={handleSync} disabled={busy}>
            {busy ? 'Aguarde...' : 'Sincronizar agora'}
          </button>
          <button type="button" className="nx-btn nx-btn-ghost" onClick={handleMigrate} disabled={busy}>
            Enviar meus dados para a nuvem (migração)
          </button>
          <button type="button" className="nx-btn nx-btn-ghost" onClick={handleDownload} disabled={busy}>
            Baixar dados da nuvem
          </button>
          <button type="button" className="nx-btn nx-btn-ghost" onClick={handleLogout} disabled={busy}>
            Sair da conta
          </button>
        </div>
        <p className="nx-muted">
          A migração baixa primeiro um backup completo dos seus dados atuais
          e depois envia tudo para a nuvem, sem duplicar (mesmo id). Se
          algum envio falhar, nada é apagado deste aparelho.
        </p>
        {error && <p className="nx-alert-box nx-alert-box--danger">{error}</p>}
        {message && <p className="nx-alert-box nx-alert-box--success">{message}</p>}
      </section>

      {blockedOps.length > 0 && (
        <section className="nx-section">
          <h3 className="nx-section-title">
            Operações bloqueadas ({blockedOps.length})
          </h3>
          <p className="nx-muted">
            Estas operações não podem ser enviadas por esta conta e ficam
            guardadas neste aparelho, sem travar o restante da
            sincronização. Remover da fila nunca apaga o registro.
          </p>
          <ul className="nx-list">
            {blockedOps.map((op) => (
              <li key={op.id} className="nx-list-item">
                <strong className="nx-strong">
                  {SYNC_ENTITY_LABELS[op.entity]}
                  {op.label ? ` — ${op.label}` : ''}
                </strong>
                <p className="nx-muted">{blockedReason(op)}</p>
                <div className="nx-actions">
                  <button
                    type="button"
                    className="nx-btn nx-btn-ghost"
                    disabled={busy}
                    onClick={() => {
                      retrySyncOperation(op.id);
                      setQueue(loadSyncQueue());
                      void handleSync();
                    }}
                  >
                    Tentar de novo
                  </button>
                  <button
                    type="button"
                    className="nx-btn nx-btn-ghost"
                    disabled={busy}
                    onClick={handleDownload}
                  >
                    Baixar da nuvem
                  </button>
                  <button
                    type="button"
                    className="nx-btn nx-btn-ghost"
                    onClick={() => downloadJsonBackup(buildBackup())}
                  >
                    Exportar backup
                  </button>
                  <button
                    type="button"
                    className="nx-btn nx-btn-ghost"
                    onClick={() => {
                      const ok = window.confirm(
                        'Remover esta operação da fila? O registro NÃO é apagado do aparelho.'
                      );
                      if (!ok) return;
                      discardSyncOperation(op.id, blockedReason(op));
                      setQueue(loadSyncQueue());
                    }}
                  >
                    Remover da fila
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <SupportDialog
        open={showSupportDialog}
        onClose={() => setShowSupportDialog(false)}
      />
    </div>
  );
}

export default Account;
