// Testes do assistente de IA v8.11.0 — lógica pura (cota, proposta,
// confirmação, limites) + execução contra dados reais de mentira +
// verificações estáticas (chave só no servidor, lista fechada, RLS da
// cota, privacidade). Sem rede, sem fornecedor de IA real.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AI_QUOTAS,
  aiPeriodKey,
  aiQuotaLabel,
  aiQuotaState,
  effectiveAiPlan,
  isAiReadOnly,
  normalizeAiName,
  resolveByName,
  validateAiProposal,
} from '../src/aiLogic';
import {
  executeAiProposal,
  prepareAiProposal,
  type AiData,
} from '../src/aiActions';
import { hashForPage, pageFromHash } from '../src/routing';
import {
  AI_SPEECH_PITCH,
  AI_SPEECH_RATE,
  AI_VOICE_AUTO,
  loadSavedVoiceURI,
  loadSpeakReplies,
  pickVoice,
  portugueseVoices,
  rankVoices,
  saveSpeakReplies,
  saveVoiceURI,
  scoreVoice,
  speechChunks,
  speechText,
  voiceLabel,
  type VoiceLike,
} from '../src/aiVoice';

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean) {
  if (condition) {
    passed += 1;
    console.log('  ok - ' + name);
  } else {
    failed += 1;
    console.log('  FALHOU - ' + name);
  }
}

const now = new Date('2026-12-16T15:00:00.000Z'); // 12h em Brasília

console.log('1) Cota por plano');
check('gratuito 15 uma vez', AI_QUOTAS.gratuito === 15);
check('profissional 100/mês', AI_QUOTAS.profissional === 100);
check('premium 300/mês', AI_QUOTAS.premium === 300);
check('período gratuito é total', aiPeriodKey('gratuito', now) === 'total');
check('período pago é AAAA-MM (Brasília)', aiPeriodKey('premium', now) === '2026-12');
check(
  'virada do mês em Brasília',
  aiPeriodKey('profissional', new Date('2027-01-01T02:30:00.000Z')) === '2026-12'
);
const quota = aiQuotaState('profissional', 97, now);
check('restante calculado', quota.remaining === 3 && quota.monthly);
check('uso acima da cota não fica negativo', aiQuotaState('premium', 999, now).remaining === 0);
check('rótulo mensal honesto', aiQuotaLabel(quota).includes('3 de 100'));
check(
  'rótulo gratuito encerrado',
  aiQuotaLabel(aiQuotaState('gratuito', 15, now)).includes('encerrados')
);

console.log('2) Plano efetivo para a cota');
check(
  'trial vigente vale profissional',
  effectiveAiPlan(
    { plan: 'profissional', plan_status: 'trial', trial_ends_at: '2027-01-14T00:00:00Z' },
    now
  ) === 'profissional'
);
check(
  'trial vencido vale gratuito',
  effectiveAiPlan(
    { plan: 'profissional', plan_status: 'trial', trial_ends_at: '2026-12-01T00:00:00Z' },
    now
  ) === 'gratuito'
);
check(
  'ativo vigente vale premium',
  effectiveAiPlan(
    { plan: 'premium', plan_status: 'ativo', current_period_end: '2027-01-16T00:00:00Z' },
    now
  ) === 'premium'
);
check(
  'carência vigente mantém plano',
  effectiveAiPlan(
    { plan: 'profissional', plan_status: 'em_carencia', grace_ends_at: '2026-12-22T00:00:00Z' },
    now
  ) === 'profissional'
);
check(
  'inadimplente vale gratuito',
  effectiveAiPlan({ plan: 'premium', plan_status: 'inadimplente' }, now) === 'gratuito'
);

console.log('3) Lista fechada de ações');
for (const forbidden of [
  'apagar_cliente',
  'excluir_venda',
  'mudar_plano',
  'cancelar_assinatura',
  'enviar_whatsapp',
  'executar_sql',
]) {
  check(`ação proibida recusada: ${forbidden}`, !validateAiProposal({ type: forbidden, fields: {} }).ok);
}
const stripped = validateAiProposal({
  type: 'cadastrar_cliente',
  fields: { name: 'Ana', document: '123', cpf: '123', plan: 'premium' },
});
check(
  'campo fora da lista é descartado (documento/plano)',
  stripped.ok &&
    !('document' in stripped.proposal.fields) &&
    !('cpf' in stripped.proposal.fields) &&
    !('plan' in stripped.proposal.fields)
);
check(
  'venda sem preço recusada',
  !validateAiProposal({
    type: 'lancar_venda',
    fields: { clientName: 'Maria', description: 'Blusa' },
  }).ok
);
check(
  'recebimento negativo recusado',
  !validateAiProposal({
    type: 'registrar_recebimento',
    fields: { clientName: 'Maria', amount: -5 },
  }).ok
);
const saleOk = validateAiProposal({
  type: 'lancar_venda',
  fields: { clientName: 'Maria', description: 'Blusa', unitPrice: 50 },
});
check(
  'venda válida: quantidade 1, recebido 0, método Pix',
  saleOk.ok &&
    saleOk.proposal.fields.quantity === 1 &&
    saleOk.proposal.fields.received === 0 &&
    saleOk.proposal.fields.paymentMethod === 'Pix'
);
check('saldo é leitura', isAiReadOnly('consultar_saldo'));
check('venda não é leitura', !isAiReadOnly('lancar_venda'));

console.log('4) Resolução de nome sem chute');
const people = [{ name: 'Maria Silva' }, { name: 'Maria Souza' }, { name: 'João Pedro' }];
check('normaliza acento', normalizeAiName('João  Pedro') === 'joao pedro');
const exact = resolveByName(people, 'joao pedro');
check('exato sem acento resolve', exact.ok && exact.item.name === 'João Pedro');
const ambiguous = resolveByName(people, 'Maria');
check(
  'ambíguo não chuta',
  !ambiguous.ok && ambiguous.reason === 'ambiguous' && ambiguous.candidates.length === 2
);
check('inexistente', !resolveByName(people, 'Carlos').ok);

// Dados de mentira para prepare/execute.
let idSeq = 0;
const newId = () => `novo-${++idSeq}`;
function baseData(): AiData {
  return {
    clients: [
      { id: 'c-maria', name: 'Maria Silva', phone: '', address: '', city: 'Belém', locality: 'Centro', notes: '' },
      { id: 'c-joao', name: 'João Pedro', phone: '', address: '', city: '', locality: '', notes: '' },
    ],
    sales: [
      {
        id: 'v1', clientId: 'c-maria', clientName: 'Maria Silva', description: 'Blusa',
        quantity: 1, unitPrice: 80, total: 80, received: 30, balance: 50,
        paymentMethod: 'Pix', status: 'Parcial', createdAt: '2026-12-10T12:00:00.000Z',
      },
      {
        id: 'v2', clientId: 'c-maria', clientName: 'Maria Silva', description: 'Calça',
        quantity: 1, unitPrice: 100, total: 100, received: 0, balance: 100,
        paymentMethod: 'Pix', status: 'Pendente', createdAt: '2026-12-12T12:00:00.000Z',
      },
    ],
    receipts: [],
    credits: [],
    routes: [
      {
        id: 'r1', name: 'Centro', city: 'Belém', locality: '', date: '2026-12-17',
        visits: [{ clientId: 'c-maria', status: 'pendente' }],
        createdAt: '2026-12-10T12:00:00.000Z', updatedAt: '2026-12-10T12:00:00.000Z',
      },
    ],
  };
}

console.log('5) Confirmação contra dados reais');
const preparedSale = prepareAiProposal(
  { type: 'lancar_venda', fields: { clientName: 'Maria Silva', description: 'Saia', unitPrice: 50 } },
  baseData(),
  now
);
check(
  'cartão de venda mostra cliente, total e saldo',
  preparedSale.ok &&
    preparedSale.title.includes('venda') &&
    preparedSale.lines.some((l) => l.includes('Maria Silva')) &&
    preparedSale.lines.some((l) => l.includes('50'))
);
check(
  'cliente inexistente não prepara',
  !prepareAiProposal(
    { type: 'lancar_venda', fields: { clientName: 'Carlos', description: 'Saia', unitPrice: 50 } },
    baseData(),
    now
  ).ok
);
const dupData = baseData();
dupData.clients.push({ id: 'c-maria2', name: 'Maria Souza' });
const ambiguousPrepared = prepareAiProposal(
  { type: 'consultar_saldo', fields: { clientName: 'Maria' } },
  dupData,
  now
);
check(
  'ambíguo pergunta em vez de chutar',
  !ambiguousPrepared.ok && ambiguousPrepared.error.includes('mais de um cliente')
);

console.log('6) Consultas com número real');
const saldo = prepareAiProposal(
  { type: 'consultar_saldo', fields: { clientName: 'Maria Silva' } },
  baseData(),
  now
);
check(
  'saldo real 150 em 2 vendas',
  saldo.ok && saldo.readOnly && (saldo.answer || '').includes('150')
);
const relatorio = prepareAiProposal(
  { type: 'consultar_relatorio', fields: { period: 'mes' } },
  baseData(),
  now
);
check(
  'relatório do mês com vendas e aberto reais',
  relatorio.ok && (relatorio.answer || '').includes('180') && (relatorio.answer || '').includes('150')
);
check(
  'consulta não executa',
  !executeAiProposal(
    { type: 'consultar_saldo', fields: { clientName: 'Maria Silva' } },
    baseData(),
    { now, newId }
  ).ok
);

console.log('7) Execução igual às telas');
const created = executeAiProposal(
  { type: 'cadastrar_cliente', fields: { name: 'Carlos', city: 'Belém' } },
  baseData(),
  { now, newId }
);
check(
  'cadastra cliente + sync criar',
  created.ok &&
    created.result.data.clients.length === 3 &&
    created.result.syncOps.some((op) => op.entity === 'cliente' && op.operation === 'criar')
);

const renamed = executeAiProposal(
  { type: 'editar_cliente', fields: { clientName: 'Maria Silva', name: 'Maria S. Silva' } },
  baseData(),
  { now, newId }
);
check(
  'renomear propaga clientName nas vendas',
  renamed.ok &&
    renamed.result.data.sales.every((s) => s.clientName === 'Maria S. Silva') &&
    renamed.result.changedKeys.includes('nexora-sales')
);

const fiado = executeAiProposal(
  { type: 'lancar_venda', fields: { clientName: 'João Pedro', description: 'Camisa', unitPrice: 60 } },
  baseData(),
  { now, newId }
);
check(
  'venda fiada pendente com saldo total',
  fiado.ok &&
    fiado.result.data.sales[0].status === 'Pendente' &&
    fiado.result.data.sales[0].balance === 60
);

const excessSale = executeAiProposal(
  {
    type: 'lancar_venda',
    fields: { clientName: 'João Pedro', description: 'Camisa', unitPrice: 60, received: 100 },
  },
  baseData(),
  { now, newId }
);
check(
  'excedente da venda vira crédito',
  excessSale.ok &&
    excessSale.result.data.sales[0].status === 'Paga' &&
    excessSale.result.data.credits.reduce((s, c) => s + c.amount, 0) === 40
);

const receipt = executeAiProposal(
  { type: 'registrar_recebimento', fields: { clientName: 'Maria Silva', amount: 120, method: 'Pix' } },
  baseData(),
  { now, newId }
);
check(
  'recebimento abate FIFO (50 da antiga + 70 da nova)',
  receipt.ok &&
    receipt.result.data.sales.find((s) => s.id === 'v1')?.status === 'Paga' &&
    receipt.result.data.sales.find((s) => s.id === 'v2')?.balance === 30 &&
    receipt.result.data.receipts[0].allocations.length === 2
);

const overReceipt = executeAiProposal(
  { type: 'registrar_recebimento', fields: { clientName: 'Maria Silva', amount: 200 } },
  baseData(),
  { now, newId }
);
check(
  'recebimento acima da dívida vira crédito de 50',
  overReceipt.ok &&
    overReceipt.result.data.sales.every((s) => s.balance === 0) &&
    overReceipt.result.data.credits.reduce((s, c) => s + c.amount, 0) === 50
);

const creditFirstData = baseData();
creditFirstData.credits = [
  {
    id: 'cr1', clientId: 'c-maria', clientName: 'Maria Silva', amount: 50,
    originalAmount: 50, source: 'teste', createdAt: '2026-12-11T12:00:00.000Z',
  },
];
const creditFirst = executeAiProposal(
  { type: 'registrar_recebimento', fields: { clientName: 'Maria Silva', amount: 100 } },
  creditFirstData,
  { now, newId }
);
check(
  'crédito abate antes do dinheiro novo e gera recibo Crédito',
  creditFirst.ok &&
    creditFirst.result.data.sales.every((s) => s.balance === 0) &&
    creditFirst.result.data.receipts.some((r) => r.method === 'Crédito')
);

const routeCreated = executeAiProposal(
  {
    type: 'criar_rota',
    fields: { name: 'Sábado', date: '2026-12-19', clientNames: ['Maria Silva', 'João Pedro'] },
  },
  baseData(),
  { now, newId }
);
check(
  'cria rota com visitas pendentes',
  routeCreated.ok &&
    routeCreated.result.data.routes[0].visits.length === 2 &&
    routeCreated.result.data.routes[0].visits.every((v) => v.status === 'pendente')
);

const visitAdded = executeAiProposal(
  { type: 'adicionar_visita', fields: { routeName: 'Centro', clientName: 'João Pedro' } },
  baseData(),
  { now, newId }
);
check(
  'adiciona visita à rota existente',
  visitAdded.ok && visitAdded.result.data.routes[0].visits.length === 2
);
check(
  'visita duplicada é recusada',
  !executeAiProposal(
    { type: 'adicionar_visita', fields: { routeName: 'Centro', clientName: 'Maria Silva' } },
    baseData(),
    { now, newId }
  ).ok
);

console.log('8) Estrutura e segurança (estático)');
const logicApp = read('src/aiLogic.ts');
const logicServer = read('supabase/functions/_shared/aiLogic.ts');
check('aiLogic app e servidor idênticos', logicApp === logicServer);

const fn = read('supabase/functions/ai-assistant/index.ts');
check(
  'chaves só via secrets do servidor (Maritaca + Groq)',
  fn.includes("'AI_CHAT_API_KEY'") && fn.includes("'AI_TRANSCRIBE_API_KEY'")
);
check(
  'padrões Maritaca S5 e Groq Whisper',
  fn.includes('https://chat.maritaca.ai/api') &&
    fn.includes("'S5'") &&
    fn.includes('https://api.groq.com/openai/v1') &&
    fn.includes('whisper-large-v3-turbo')
);
check(
  'base/modelo trocáveis por secret',
  fn.includes("'AI_CHAT_BASE_URL'") &&
    fn.includes("'AI_CHAT_MODEL'") &&
    fn.includes("'AI_TRANSCRIBE_BASE_URL'") &&
    fn.includes("'AI_TRANSCRIBE_MODEL'")
);
check('S5 com esforço de raciocínio baixo', fn.includes("reasoning_effort: 'low'"));
check(
  'sem parallel_tool_calls (Maritaca não documenta; 502 da v8.11.1)',
  !fn.includes('parallel_tool_calls: false')
);
check(
  'erro do provedor volta com detalhe sem vazar a chave',
  fn.includes('providerErrorDetail') && fn.includes('[chave oculta]')
);
check('chave limpa de aspas/espaços de colagem', fn.includes('replace(/\\s+/g'));
const assistantClient = read('src/assistant.ts');
check(
  'app mostra o detalhe do servidor em falha do provedor',
  assistantClient.includes("code === 'ai-provider-unavailable'")
);
check(
  'áudio sem chave avisa sem consumir cota (antes da reserva)',
  fn.indexOf('ai-audio-not-configured') > -1 &&
    fn.indexOf('ai-audio-not-configured') < fn.indexOf('rpc/ai_reserve_command')
);
check(
  'status informa texto e áudio separados',
  fn.includes('audioConfigured: aiAudioConfigured()')
);
check('sem resíduo da OpenAI na função', !/OPENAI|api\.openai\.com/.test(fn));
check('interruptor geral existe', fn.includes('AI_ASSISTANT_ENABLED'));
check(
  'cota reservada antes de chamar o modelo',
  fn.indexOf('rpc/ai_reserve_command') > -1 &&
    fn.indexOf('rpc/ai_reserve_command') < fn.indexOf('await askModel')
);
check(
  'sem chave não consome cota (checa antes da reserva)',
  fn.indexOf('if (!aiConfigured())') < fn.indexOf('rpc/ai_reserve_command')
);
check('falha do fornecedor devolve a reserva', fn.includes('refundReservation'));
check(
  'ferramentas sem apagar/plano/whatsapp',
  !/name: '(apagar|excluir|mudar_plano|cancelar|enviar_whatsapp)/.test(fn)
);
check('usuário vem do JWT', fn.includes('getUserFromJwt(bearerToken(req))'));

const migration = read('docs/migracao-ia-v8-11.sql');
check('migração cria ai_usage_events', migration.includes('create table if not exists public.ai_usage_events'));
check('RLS ligado na cota', migration.includes('enable row level security'));
check(
  'usuário não escreve na própria cota',
  migration.includes('revoke all on public.ai_usage_events from public, anon, authenticated') &&
    migration.includes('grant select on public.ai_usage_events to authenticated')
);
check(
  'reserva só service_role',
  migration.includes('grant execute on function public.ai_reserve_command') &&
    migration.includes('to service_role')
);
check(
  'migração não guarda conteúdo do comando',
  !/command_text|audio_base64|transcript|reply/i.test(migration)
);

const screen = read('src/Assistant.tsx');
check('cartão de confirmação antes de executar', screen.includes('Confirmar') && screen.includes('executeAiProposal'));
check('áudio gravado no aparelho', screen.includes('MediaRecorder') && screen.includes('getUserMedia'));
check('teto de gravação aplicado', screen.includes('AI_MAX_AUDIO_SECONDS'));
check('toque duplo não relança (ids executados)', screen.includes('nexora-ai-executed'));

const clientLayer = read('src/assistant.ts');
check(
  'contexto sem telefone/documento/endereço',
  !/phone|document|address/.test(
    clientLayer.slice(clientLayer.indexOf('buildAssistantContext'))
  )
);
check('app chama só a Edge Function', clientLayer.includes("functions.invoke('ai-assistant'"));

const legal = read('src/legal.tsx');
check(
  'privacidade cita Maritaca e Groq, sem OpenAI',
  legal.includes('Maritaca AI') && legal.includes('Groq') && !legal.includes('OpenAI')
);
check('privacidade: áudio não fica guardado', legal.includes('não fica guardado'));

const config = read('supabase/config.toml');
check(
  'ai-assistant exige JWT',
  config.includes('[functions.ai-assistant]') &&
    config.slice(config.indexOf('[functions.ai-assistant]')).includes('verify_jwt = true')
);
check('rota #/assistente', hashForPage('Assistente IA') === '#/assistente' && pageFromHash('#/assistente') === 'Assistente IA');

console.log('Voz do aparelho e botão flutuante (v8.11.3)');
const deviceVoices: VoiceLike[] = [
  { name: 'Microsoft Maria Desktop', lang: 'pt-BR', voiceURI: 'maria-desktop', localService: true },
  { name: 'Google português do Brasil', lang: 'pt-BR', voiceURI: 'google-ptbr' },
  {
    name: 'Microsoft Francisca Online (Natural) - Portuguese (Brazil)',
    lang: 'pt-BR',
    voiceURI: 'francisca-natural',
  },
  { name: 'eSpeak Portuguese', lang: 'pt', voiceURI: 'espeak-pt', localService: true },
  { name: 'Samantha', lang: 'en-US', voiceURI: 'samantha', default: true },
  { name: 'Luciana', lang: 'pt-BR', voiceURI: 'luciana', localService: true },
];
check(
  'voz natural pt-BR vence a robótica e a padrão em inglês',
  pickVoice(deviceVoices, AI_VOICE_AUTO)?.voiceURI === 'francisca-natural'
);
check(
  'Google pt-BR vence Microsoft Desktop antiga',
  scoreVoice(deviceVoices[1]) > scoreVoice(deviceVoices[0])
);
check(
  'eSpeak fica por último entre as portuguesas',
  portugueseVoices(deviceVoices).at(-1)?.voiceURI === 'espeak-pt'
);
check(
  'lista de escolha só tem vozes em português',
  portugueseVoices(deviceVoices).every((v) => v.lang.toLowerCase().startsWith('pt'))
);
check(
  'escolha manual do usuário é respeitada',
  pickVoice(deviceVoices, 'luciana')?.voiceURI === 'luciana'
);
check(
  'escolha que sumiu do aparelho volta para a melhor',
  pickVoice(deviceVoices, 'voz-que-nao-existe')?.voiceURI === 'francisca-natural'
);
check('sem vozes, nenhuma é inventada', pickVoice([], AI_VOICE_AUTO) === null);
check(
  'vozes duplicadas não repetem na lista',
  rankVoices([...deviceVoices, deviceVoices[1]]).length === deviceVoices.length
);
check(
  'rótulo da voz natural é legível',
  voiceLabel(deviceVoices[2]) === 'Francisca (natural)'
);
check(
  'velocidade e tom calibrados sem distorcer',
  AI_SPEECH_RATE > 0.9 && AI_SPEECH_RATE < 1 && AI_SPEECH_PITCH === 1
);
check(
  'texto falado sem emoji nem símbolo lido como palavra',
  speechText('🎙️ Pronto! **Venda** lançada.') === 'Pronto! Venda lançada.'
);
const longReply = Array.from({ length: 12 }, (_, i) => `Frase número ${i + 1} da resposta.`).join(' ');
check(
  'resposta longa é falada em frases curtas (não corta no meio)',
  speechChunks(longReply).length > 1 &&
    speechChunks(longReply).every((chunk) => chunk.length <= 180)
);
const fakeStore = new Map<string, string>();
const fakeStorage = {
  getItem: (key: string) => fakeStore.get(key) ?? null,
  setItem: (key: string, value: string) => void fakeStore.set(key, value),
};
saveVoiceURI('luciana', fakeStorage);
check('escolha de voz guardada no aparelho', loadSavedVoiceURI(fakeStorage) === 'luciana');
saveSpeakReplies(true, fakeStorage);
check('ouvir respostas guardado no aparelho', loadSpeakReplies(fakeStorage) === true);
check(
  'sem escolha guardada, voz é automática',
  loadSavedVoiceURI({ getItem: () => null, setItem: () => {} }) === AI_VOICE_AUTO
);

const app = read('src/App.tsx');
check(
  'botão flutuante da IA com símbolo NEXORA abre o assistente',
  app.includes('nx-ai-fab') &&
    app.includes('/nexora-simbolo.svg') &&
    app.includes("goTo('Assistente IA')")
);
check(
  'flutuante só para logado e fora da tela do assistente/legais',
  app.includes('props.user !== null') &&
    app.includes("page !== 'Assistente IA'") &&
    app.includes("page !== 'Termos de Uso'")
);
check(
  'sem flutuante do WhatsApp (v8.12.2): só o da IA flutua; suporte por e-mail fica no menu',
  !app.includes('nx-whatsapp-float') && app.includes('nx-support-nav') && app.includes('nx-more-support')
);
const styles = read('src/styles.css');
check(
  'flutuante com azul profundo/elétrico da marca',
  styles.includes('.nx-ai-fab') &&
    styles.includes('var(--nexora-900)') &&
    styles.includes('var(--nexora-600)')
);
check(
  'no celular o flutuante fica acima do menu inferior',
  styles.includes('bottom: calc(70px + env(safe-area-inset-bottom))')
);
check(
  'tela do assistente oferece escolher e ouvir a voz',
  screen.includes('Escolher a voz do assistente') &&
    screen.includes('Ouvir exemplo') &&
    screen.includes('voiceschanged') &&
    screen.includes('speakReply')
);

console.log(`\nAssistente IA: ${passed} passaram, ${failed} falharam.`);
if (failed > 0) process.exit(1);
