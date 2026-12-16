// Testes locais de autenticação (v8.7, Etapa 3) — sem rede.
// parseAuthReturn, validações, cooldown, friendlyError/códigos,
// payload de perfil só id/email/name, dedupe do ensureProfile,
// flag de recuperação sem token e plano por escopo/vazio.

import {
  parseAuthReturn,
  validateEmail,
  validateNewPassword,
  resendCooldownRemaining,
  friendlyError,
  authErrorCode,
  buildProfilePayload,
  ensureProfile,
  resetEnsureProfileCache,
  setRecoveryFlag,
  getRecoveryFlag,
  clearRecoveryFlag,
  resolveBootGateView,
  isRecoveryPending,
  BOOT_TIMEOUT_MS,
  syncPlanFromProfile,
  type EnsureProfileDeps,
} from '../src/auth';
import {
  emptyPlanCache,
  effectivePlanIdFromCache,
  loadPlanCache,
  savePlanCache,
} from '../src/nexoraData';
import { setActiveScope, type StorageLike } from '../src/accountScope';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean, detail = '') {
  if (condition) {
    passed += 1;
    console.log('  ok - ' + name);
  } else {
    failed += 1;
    console.log('  FALHOU - ' + name + (detail ? ' (' + detail + ')' : ''));
  }
}

console.log('1) parseAuthReturn');
check('recovery pelo hash', parseAuthReturn('/#access_token=abc&type=recovery').kind === 'recovery');
check('signup pelo hash', parseAuthReturn('/#access_token=abc&type=signup').kind === 'signup');
check('erro otp_expired', parseAuthReturn('/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid').kind === 'error');
check('checkout não é auth', parseAuthReturn('/?checkout=success').kind === 'none');
check('sem retorno é none', parseAuthReturn('/').kind === 'none');
check('token nunca aparece no resultado', !JSON.stringify(parseAuthReturn('/#access_token=segredo&type=recovery')).includes('segredo'));
check('erro traduzido sem inglês cru', !(parseAuthReturn('/#error_code=otp_expired&error_description=Email+link+is+invalid').errorMessage || '').includes('invalid'));

console.log('2) Validações e cooldown');
check('e-mail válido', validateEmail('a@b.com').ok);
check('e-mail inválido', !validateEmail('sem-arroba').ok);
check('e-mail vazio', !validateEmail('').ok);
check('senha curta recusada', !validateNewPassword('123', '123').ok);
check('confirmação diferente recusada', !validateNewPassword('123456', '654321').ok);
check('senha ok', validateNewPassword('123456', '123456').ok);
check('cooldown 60s no envio', resendCooldownRemaining(100000, 100000) === 60);
check('cooldown cai com o tempo', resendCooldownRemaining(100000, 130000) === 30);
check('cooldown zerado depois', resendCooldownRemaining(100000, 200000) === 0);
check('sem envio, sem cooldown', resendCooldownRemaining(null) === 0);

console.log('3) friendlyError e códigos (sem inglês cru)');
check('credenciais', authErrorCode('Invalid login credentials') === 'invalid_credentials');
check('e-mail não confirmado por código', authErrorCode('qualquer', 'email_not_confirmed') === 'email_not_confirmed');
check('rate limit', authErrorCode('For security purposes, you can only request this after 60 seconds') === 'rate_limited');
check('link expirado', authErrorCode('Email link is invalid or has expired') === 'expired_link');
check('senha igual', authErrorCode('New password should be different from the old password') === 'same_password');
check('sessão ausente', authErrorCode('Auth session missing') === 'session_missing');
check('rede', authErrorCode('Failed to fetch') === 'network');
check('mensagem de rate limit em pt-BR', friendlyError('rate limit exceeded').includes('Aguarde'));
check('desconhecido não vaza inglês', !friendlyError('Some weird english failure xyz').includes('xyz'));

console.log('4) Payload de perfil só id/email/name');
const payload = buildProfilePayload({ id: 'u1', email: 'a@b.com', name: 'Ailton' });
check('chaves exatamente id/email/name', JSON.stringify(Object.keys(payload).sort()) === JSON.stringify(['email', 'id', 'name']));
check('sem nome, sem chave name', !('name' in buildProfilePayload({ id: 'u1', email: 'a@b.com', name: '' })));
check('nome pedido vence', buildProfilePayload({ id: 'u1', email: 'a@b.com', name: 'Velho' }, 'Novo').name === 'Novo');

console.log('5) ensureProfile: dedupe, mismatch, nome só quando pedido, retry');
async function runEnsureTests() {
  resetEnsureProfileCache();
  let upserts = 0;
  let updates = 0;
  const deps: EnsureProfileDeps = {
    upsert: async () => { upserts += 1; return { error: null }; },
    select: async (id) => ({ data: { id, email: 'a@b.com', name: 'Ailton' }, error: null }),
    updateName: async () => { updates += 1; return { error: null }; },
  };
  const user = { id: 'u-ensure', email: 'a@b.com', name: 'Ailton' };
  const [r1, r2] = await Promise.all([
    ensureProfile(user, undefined, { deps }),
    ensureProfile(user, undefined, { deps }),
  ]);
  check('ensure ok nas duas chamadas', r1.ok && r2.ok);
  check('dedupe: um upsert só', upserts === 1, 'upserts=' + upserts);
  const r3 = await ensureProfile(user, undefined, { deps });
  check('já garantido nesta carga não repete', r3.ok && upserts === 1);
  check('nome não atualiza sem pedido', updates === 0);
  await ensureProfile(user, 'Outro Nome', { deps });
  check('nome atualiza quando pedido e mudou', updates === 1);

  resetEnsureProfileCache();
  const mismatchDeps: EnsureProfileDeps = {
    upsert: async () => ({ error: null }),
    select: async (id) => ({ data: { id, email: 'outro@b.com', name: '' }, error: null }),
    updateName: async () => ({ error: null }),
  };
  const mismatch = await ensureProfile({ id: 'u-mismatch', email: 'a@b.com', name: '' }, undefined, { deps: mismatchDeps });
  check('e-mail divergente avisa sem falhar', mismatch.ok && mismatch.emailMismatch);

  resetEnsureProfileCache();
  let attempts = 0;
  const flakyDeps: EnsureProfileDeps = {
    upsert: async () => {
      attempts += 1;
      return attempts === 1
        ? { error: { message: 'Failed to fetch' } }
        : { error: null };
    },
    select: async (id) => ({ data: { id, email: 'a@b.com', name: '' }, error: null }),
    updateName: async () => ({ error: null }),
  };
  const flakyUser = { id: 'u-flaky', email: 'a@b.com', name: '' };
  const first = await ensureProfile(flakyUser, undefined, { deps: flakyDeps });
  check('falha retorna erro em pt-BR', !first.ok && (first.error || '').includes('conexão'));
  const second = await ensureProfile(flakyUser, undefined, { deps: flakyDeps });
  check('retry limpa dedupe e tenta de verdade', second.ok && attempts === 2);

  resetEnsureProfileCache();
  const noRowDeps: EnsureProfileDeps = {
    upsert: async () => ({ error: null }),
    select: async () => ({ data: null, error: null }),
    updateName: async () => ({ error: null }),
  };
  const noRow = await ensureProfile({ id: 'u-norow', email: 'a@b.com', name: '' }, undefined, { deps: noRowDeps });
  check('linha ausente é erro visível', !noRow.ok);
}

console.log('6) Flag de recuperação sem token');
const flagMap = new Map<string, string>();
const flagStore: StorageLike = {
  getItem: (k) => flagMap.get(k) ?? null,
  setItem: (k, v) => { flagMap.set(k, v); },
  removeItem: (k) => { flagMap.delete(k); },
};
setRecoveryFlag('u1', flagStore);
const flag = getRecoveryFlag(flagStore);
check('flag guarda userId', flag?.userId === 'u1');
check('flag não guarda token', ![...flagMap.values()].join('').includes('token'));
clearRecoveryFlag(flagStore);
check('flag limpa', getRecoveryFlag(flagStore) === null);

console.log('7) Plano por escopo, vazio sem confirmação e carência');
const empty = emptyPlanCache();
check('cache vazio tem lastPaymentAt/currentPeriodStart null', empty.lastPaymentAt === null && empty.currentPeriodStart === null);
setActiveScope('u:plano-a');
savePlanCache({ ...empty, plan: 'premium', planStatus: 'ativo', currentPeriodEnd: '2999-01-01T00:00:00.000Z' });
check('plano da conta A', loadPlanCache().plan === 'premium');
setActiveScope('u:plano-b');
check('conta B não herda plano da A', loadPlanCache().plan === 'gratuito');
setActiveScope('local');
check('local não herda plano', loadPlanCache().plan === 'gratuito');
const graceCache = {
  ...empty,
  plan: 'premium' as const,
  planStatus: 'em_carencia' as const,
  currentPeriodEnd: '2026-12-01T00:00:00.000Z',
  graceEndsAt: '2026-12-20T00:00:00.000Z',
};
check('carência mantém acesso até graceEndsAt', effectivePlanIdFromCache(graceCache, new Date('2026-12-14T00:00:00.000Z')) === 'premium');
check('depois da carência volta gratuito', effectivePlanIdFromCache(graceCache, new Date('2026-12-21T00:00:00.000Z')) === 'gratuito');

console.log('8) Campo de senha: olhinho e confirmação (v8.8.5)');
{
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');
  const field = read('src/components/PasswordField.tsx');
  const account = read('src/Account.tsx');
  const app = read('src/App.tsx');
  check('olhinho alterna mostrar/ocultar com aria-label pt-BR',
    field.includes("aria-label={visible ? 'Ocultar senha' : 'Mostrar senha'}") &&
    field.includes("type={visible ? 'text' : 'password'}"));
  check('botão do olhinho não envia o formulário', field.includes('type="button"'));
  check('login/cadastro usam o campo com olhinho',
    account.includes('id="account-password"') && account.includes('PasswordField'));
  check('cadastro pede confirmar senha',
    account.includes('label="Confirmar senha"') &&
    account.includes('id="account-password-confirmation"'));
  check('cadastro recusa senhas diferentes sem enviar',
    account.includes('password !== confirmPassword') &&
    account.includes('As senhas não são iguais'));
  check('redefinição mantém confirmar nova senha com olhinho',
    app.includes('label="Nova senha"') &&
    app.includes('label="Confirmar nova senha"') &&
    app.includes('validateNewPassword(password, confirmation)'));
}

console.log('9) Gate de boot/recuperação (bug v8.8.1: carregamento eterno)');
// Caminho que travava: sessão de recovery, ready=true, scope=null.
check(
  'recovery sem scope abre gate, não loading',
  resolveBootGateView({ ready: true, hasScope: false, hasRecoveryUser: true, hasLinkError: false, bootTimedOut: false }) === 'recovery'
);
check(
  'recovery vence timeout e link-error',
  resolveBootGateView({ ready: false, hasScope: false, hasRecoveryUser: true, hasLinkError: true, bootTimedOut: true }) === 'recovery'
);
// F5 na tela de nova senha: sem evento novo, flag do mesmo usuário reabre.
check(
  'F5: flag do mesmo usuário mantém recovery',
  isRecoveryPending({ event: 'INITIAL_SESSION', snapshotKind: 'none', flag: { userId: 'u1', at: '' }, userId: 'u1' })
);
check(
  'flag de outro usuário não abre recovery',
  !isRecoveryPending({ event: 'INITIAL_SESSION', snapshotKind: 'none', flag: { userId: 'u2', at: '' }, userId: 'u1' })
);
check(
  'evento PASSWORD_RECOVERY abre recovery',
  isRecoveryPending({ event: 'PASSWORD_RECOVERY', snapshotKind: 'none', flag: null, userId: 'u1' })
);
check(
  'retorno type=recovery abre recovery',
  isRecoveryPending({ event: 'INITIAL_SESSION', snapshotKind: 'recovery', flag: null, userId: 'u1' })
);
check(
  'login normal não abre recovery',
  !isRecoveryPending({ event: 'SIGNED_IN', snapshotKind: 'none', flag: null, userId: 'u1' })
);
// Link expirado/reusado: tela de erro com pedir outro, antes do app.
check(
  'link expirado mostra link-error mesmo com scope pronto',
  resolveBootGateView({ ready: true, hasScope: true, hasRecoveryUser: false, hasLinkError: true, bootTimedOut: false }) === 'link-error'
);
// Timeout do gate: loading só até o prazo, depois erro com saída.
check('timeout de boot é finito e razoável', BOOT_TIMEOUT_MS > 0 && BOOT_TIMEOUT_MS <= 30000);
check(
  'boot sem resolver antes do prazo é loading',
  resolveBootGateView({ ready: false, hasScope: false, hasRecoveryUser: false, hasLinkError: false, bootTimedOut: false }) === 'loading'
);
check(
  'boot sem resolver após o prazo é boot-error, nunca loading eterno',
  resolveBootGateView({ ready: false, hasScope: false, hasRecoveryUser: false, hasLinkError: false, bootTimedOut: true }) === 'boot-error'
);
check(
  'ready sem scope após prazo também sai do loading',
  resolveBootGateView({ ready: true, hasScope: false, hasRecoveryUser: false, hasLinkError: false, bootTimedOut: true }) === 'boot-error'
);
check(
  'boot normal resolvido é app',
  resolveBootGateView({ ready: true, hasScope: true, hasRecoveryUser: false, hasLinkError: false, bootTimedOut: false }) === 'app'
);

async function runPlanGuardTest() {
  setActiveScope('local');
  const plan = await syncPlanFromProfile({ id: 'outra-conta', email: 'a@b.com', name: '' });
  check('syncPlan fora do escopo da conta não escreve plano', plan === 'gratuito' && loadPlanCache().plan === 'gratuito');
}

runEnsureTests()
  .then(runPlanGuardTest)
  .then(() => {
    console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
    if (failed > 0) process.exit(1);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
