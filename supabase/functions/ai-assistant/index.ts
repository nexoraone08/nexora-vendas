// Edge Function: ai-assistant (v8.11.2) — assistente de IA autenticado.
// v8.11.2: corrige o 502 ao vivo — a Maritaca não documenta
// parallel_tool_calls no Chat Completions (parâmetro removido; só a
// primeira ferramenta é usada), a chave é limpa de aspas/espaços de
// colagem e o erro do provedor volta com status + detalhe (sem chave).
// ---------------------------------------------------------------------------
// Quem chama: o app (usuário logado, verify_jwt = true). O usuário vem
// do JWT validado; NUNCA aceita user_id do corpo.
// - Fornecedores separados, chaves só em secrets do Supabase:
//   texto = Maritaca AI (AI_CHAT_API_KEY; padrão chat.maritaca.ai, S5),
//   áudio = Groq Whisper (AI_TRANSCRIBE_API_KEY; padrão api.groq.com,
//   whisper-large-v3-turbo). Ambos em formato compatível com OpenAI.
//   Sem a chave de texto (ou AI_ASSISTANT_ENABLED=false), responde
//   "não configurado" sem consumir cota. Sem a chave de áudio, o texto
//   funciona e só o áudio avisa que não está ativado, também sem cota.
// - Cota por plano contada no servidor ANTES de chamar o fornecedor
//   (ai_reserve_command, migração docs/migracao-ia-v8-11.sql):
//   Gratuito 15 uma vez, Profissional 100/mês, Premium 300/mês,
//   + tetos anti-abuso por dia/minuto. Falha do fornecedor devolve a
//   reserva (usuário não paga pela nossa falha).
// - A IA só PROPÕE uma ação da lista fechada (aiLogic.ts); quem executa
//   é o app, depois da confirmação do usuário. Sem apagar registro,
//   sem plano/cobrança, sem enviar WhatsApp.
// - Contexto mínimo: nomes/cidades de clientes, nomes de rotas e
//   produtos. Telefone, endereço, documento/CPF e saldos NUNCA são
//   enviados ao modelo (saldos são calculados no app, dos dados reais).
// - Áudio: transcrito e descartado. Nada de texto/áudio/resposta é
//   gravado no banco — ai_usage_events só conta o comando.

import {
  bearerToken,
  env,
  errorResponse,
  getUserFromJwt,
  handleCorsPreflight,
  jsonResponse,
  supabaseRest,
} from '../_shared/asaas.ts';
import { loadProfile } from '../_shared/profileState.ts';
import {
  AI_MAX_AUDIO_BASE64_CHARS,
  AI_MAX_CONTEXT_CLIENTS,
  AI_MAX_CONTEXT_PRODUCTS,
  AI_MAX_CONTEXT_ROUTES,
  AI_MAX_HISTORY,
  AI_MAX_PER_DAY,
  AI_MAX_PER_MINUTE,
  AI_MAX_TEXT_CHARS,
  AI_QUOTAS,
  aiPeriodKey,
  aiQuotaState,
  effectiveAiPlan,
  validateAiProposal,
  type AiPlanId,
} from '../_shared/aiLogic.ts';

declare const Deno: { serve(handler: (req: Request) => Promise<Response>): void };

type ProviderConfig = { apiKey: string; baseUrl: string; model: string };

function providerConfig(
  keyName: string,
  baseName: string,
  modelName: string,
  defaultBase: string,
  defaultModel: string
): ProviderConfig {
  return {
    // Chave colada no painel pode vir com aspas ou espaços/quebra de
    // linha; chave de API não tem nenhum dos dois — limpar é seguro.
    apiKey: env(keyName).replace(/^["']+|["']+$/g, '').replace(/\s+/g, ''),
    baseUrl: (env(baseName) || defaultBase).replace(/\/+$/, ''),
    model: env(modelName) || defaultModel,
  };
}

/** Texto/comandos: Maritaca AI (aceita Pix; modelo S5 em português). */
function chatConfig(): ProviderConfig {
  return providerConfig(
    'AI_CHAT_API_KEY',
    'AI_CHAT_BASE_URL',
    'AI_CHAT_MODEL',
    'https://chat.maritaca.ai/api',
    'S5'
  );
}

/** Transcrição de áudio: Groq Whisper (plano grátis sem cartão). */
function transcribeConfig(): ProviderConfig {
  return providerConfig(
    'AI_TRANSCRIBE_API_KEY',
    'AI_TRANSCRIBE_BASE_URL',
    'AI_TRANSCRIBE_MODEL',
    'https://api.groq.com/openai/v1',
    'whisper-large-v3-turbo'
  );
}

function aiChatConfigured(): boolean {
  return chatConfig().apiKey.length > 0 && env('AI_ASSISTANT_ENABLED').toLowerCase() !== 'false';
}

function aiAudioConfigured(): boolean {
  return transcribeConfig().apiKey.length > 0 && env('AI_ASSISTANT_ENABLED').toLowerCase() !== 'false';
}

/** "Configurado" = texto ativo. Áudio é opcional e tem aviso próprio. */
function aiConfigured(): boolean {
  return aiChatConfigured();
}

function aiDisabledBySwitch(): boolean {
  return env('AI_ASSISTANT_ENABLED').toLowerCase() === 'false';
}

function todayBrt(): string {
  return new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

type AiContext = {
  clients: { id: string; name: string; city: string; locality: string }[];
  routes: { id: string; name: string; date: string }[];
  products: { id: string; name: string; price: number }[];
  clientsTruncated: boolean;
};

function cleanStr(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

/** Contexto mínimo e saneado no servidor, mesmo se o app mandar a mais. */
function sanitizeContext(raw: unknown): AiContext {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawClients = Array.isArray(input.clients) ? input.clients : [];
  const clients = rawClients
    .slice(0, AI_MAX_CONTEXT_CLIENTS)
    .map((c) => {
      const item = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
      return {
        id: cleanStr(item.id, 80),
        name: cleanStr(item.name, 120),
        city: cleanStr(item.city, 80),
        locality: cleanStr(item.locality, 80),
      };
    })
    .filter((c) => c.id && c.name);
  const routes = (Array.isArray(input.routes) ? input.routes : [])
    .slice(0, AI_MAX_CONTEXT_ROUTES)
    .map((r) => {
      const item = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
      return {
        id: cleanStr(item.id, 80),
        name: cleanStr(item.name, 120),
        date: cleanStr(item.date, 10),
      };
    })
    .filter((r) => r.id && r.name);
  const products = (Array.isArray(input.products) ? input.products : [])
    .slice(0, AI_MAX_CONTEXT_PRODUCTS)
    .map((p) => {
      const item = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
      const price = Number(item.price);
      return {
        id: cleanStr(item.id, 80),
        name: cleanStr(item.name, 120),
        price: Number.isFinite(price) && price > 0 ? Math.round(price * 100) / 100 : 0,
      };
    })
    .filter((p) => p.id && p.name);
  return { clients, routes, products, clientsTruncated: rawClients.length > clients.length };
}

function sanitizeHistory(raw: unknown): { role: 'user' | 'assistant'; content: string }[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(-AI_MAX_HISTORY)
    .map((m) => {
      const item = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>;
      return {
        role: item.role === 'assistant' ? ('assistant' as const) : ('user' as const),
        content: cleanStr(item.text ?? item.content, 500),
      };
    })
    .filter((m) => m.content);
}

// Ferramentas = lista fechada de ações (aiLogic.ts). Uma ferramenta por
// ação; o modelo escolhe no máximo uma por comando.
const CLIENT_REF = {
  clientId: {
    type: 'string',
    description: 'Id do cliente, copiado exatamente da lista de clientes do contexto. Vazio se não estiver na lista.',
  },
  clientName: {
    type: 'string',
    description: 'Nome do cliente como o usuário falou.',
  },
};

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'cadastrar_cliente',
      description: 'Cadastrar um cliente novo.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          phone: { type: 'string' },
          city: { type: 'string' },
          locality: { type: 'string', description: 'Bairro/localidade.' },
          address: { type: 'string' },
          notes: { type: 'string' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'editar_cliente',
      description: 'Alterar dados de um cliente existente (só os campos que mudam).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...CLIENT_REF,
          name: { type: 'string' },
          phone: { type: 'string' },
          city: { type: 'string' },
          locality: { type: 'string' },
          address: { type: 'string' },
          notes: { type: 'string' },
        },
        required: ['clientName'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lancar_venda',
      description: 'Lançar uma venda (a prazo/fiável ou paga na hora).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...CLIENT_REF,
          description: { type: 'string', description: 'Produto ou serviço vendido.' },
          quantity: { type: 'number' },
          unitPrice: { type: 'number', description: 'Preço de cada unidade, em reais.' },
          received: {
            type: 'number',
            description: 'Valor recebido na hora, em reais. 0 se foi fiado.',
          },
          paymentMethod: {
            type: 'string',
            enum: ['Pix', 'Dinheiro', 'Cartão', 'Transferência', 'Outro'],
          },
        },
        required: ['clientName', 'description', 'unitPrice'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'registrar_recebimento',
      description: 'Registrar dinheiro recebido de um cliente (abate as dívidas mais antigas).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...CLIENT_REF,
          amount: { type: 'number', description: 'Valor recebido, em reais.' },
          method: {
            type: 'string',
            enum: ['Pix', 'Dinheiro', 'Cartão', 'Transferência', 'Outro'],
          },
        },
        required: ['clientName', 'amount'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'consultar_saldo',
      description: 'Consultar quanto um cliente deve. O valor real é calculado pelo app.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { ...CLIENT_REF },
        required: ['clientName'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'consultar_relatorio',
      description: 'Resumo de vendas/recebimentos de um período. Os valores reais são calculados pelo app.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          period: { type: 'string', enum: ['hoje', 'semana', 'mes', 'total'] },
        },
        required: ['period'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'criar_rota',
      description: 'Criar uma rota de visitas com clientes.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          date: { type: 'string', description: 'Data AAAA-MM-DD, se o usuário disser.' },
          city: { type: 'string' },
          locality: { type: 'string' },
          clientIds: { type: 'array', items: { type: 'string' } },
          clientNames: { type: 'array', items: { type: 'string' } },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'adicionar_visita',
      description: 'Adicionar um cliente a uma rota existente.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          routeId: { type: 'string', description: 'Id da rota, copiado da lista do contexto.' },
          routeName: { type: 'string' },
          ...CLIENT_REF,
        },
        required: ['routeName', 'clientName'],
      },
    },
  },
];

function systemPrompt(context: AiContext): string {
  return [
    'Você é o assistente do NEXORA VENDAS, um app de caderneta digital para vendedores ambulantes e pequenos comerciantes no Brasil.',
    'O usuário fala em português brasileiro, muitas vezes por áudio transcrito (pode ter erros de transcrição). Interprete com bom senso.',
    `Hoje é ${todayBrt()} (data de Brasília).`,
    'Sua única função é transformar o pedido em UMA chamada de ferramenta da lista, ou responder em texto curto quando for dúvida, saudação ou pedido fora da lista.',
    'Regras que você NUNCA quebra:',
    '- Nunca apague nada, nunca mude plano/assinatura/preço, nunca envie WhatsApp ou mensagem. Se pedirem isso, explique em texto que você não faz isso e que é manual nas telas do app.',
    '- Nunca invente cliente, valor, saldo ou data. Saldo e relatório são calculados pelo app: use consultar_saldo/consultar_relatorio, sem chutar números.',
    '- Cliente/rota: copie o id exatamente das listas do contexto quando o nome bater. Se não estiver na lista, deixe o id vazio e informe só o nome falado — nunca invente um id.',
    '- Se houver dois clientes com nome parecido e não der para saber qual é, pergunte em texto qual deles é, sem chamar ferramenta.',
    '- Valor falado: "cinquenta reais" = 50; "cinquenta e cinco e noventa" pode ser 55.90 conforme o contexto. Quantidade padrão 1. Recebido na hora padrão 0 (fiado), salvo se o usuário disser que pagou/recebeu.',
    '- Produto da lista com preço: se o usuário não disser o preço, use o preço cadastrado do produto.',
    '- Não peça CPF, documento, senha ou dados de pagamento. Nunca.',
    '- Respostas em texto: curtas, claras, em português simples.',
    '',
    'Contexto (dados reais do usuário, só nomes para identificar):',
    JSON.stringify({
      clientes: context.clients,
      rotas: context.routes,
      produtos: context.products,
      ...(context.clientsTruncated
        ? { aviso: 'A lista de clientes foi cortada; se o nome não estiver nela, informe só o nome falado.' }
        : {}),
    }),
  ].join('\n');
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Detalhe do erro do provedor para diagnóstico (status + mensagem),
 * sem vazar a chave: se o provedor ecoar a chave, ela é removida.
 */
async function providerErrorDetail(res: Response, apiKey: string): Promise<string> {
  let detail = '';
  try {
    const raw = (await res.text()).slice(0, 2000);
    try {
      const parsed = JSON.parse(raw) as {
        error?: { message?: string; code?: string } | string;
        detail?: string;
        message?: string;
      };
      detail =
        (typeof parsed.error === 'object' ? parsed.error?.message : parsed.error) ||
        parsed.detail ||
        parsed.message ||
        '';
    } catch {
      detail = raw;
    }
  } catch {
    detail = '';
  }
  detail = cleanStr(detail, 300);
  if (apiKey && detail.includes(apiKey)) detail = detail.split(apiKey).join('[chave oculta]');
  return detail ? ` (HTTP ${res.status}: ${detail})` : ` (HTTP ${res.status})`;
}

const AUDIO_EXTENSIONS: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'mp4',
  'audio/x-m4a': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
};

async function transcribeAudio(
  audioBase64: string,
  audioMime: string
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const mime = audioMime.split(';')[0].trim().toLowerCase();
  const extension = AUDIO_EXTENSIONS[mime];
  if (!extension) return { ok: false, error: 'Formato de áudio não suportado neste aparelho.' };
  let bytes: Uint8Array;
  try {
    const binary = atob(audioBase64);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  } catch {
    return { ok: false, error: 'Não consegui ler o áudio gravado. Tente de novo.' };
  }
  if (bytes.length === 0) return { ok: false, error: 'O áudio ficou vazio. Tente gravar de novo.' };

  const form = new FormData();
  form.append('file', new Blob([bytes.buffer as ArrayBuffer], { type: mime }), `comando.${extension}`);
  const provider = transcribeConfig();
  form.append('model', provider.model);
  form.append('language', 'pt');

  let res: Response;
  try {
    res = await fetchWithTimeout(
      `${provider.baseUrl}/audio/transcriptions`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + provider.apiKey },
        body: form,
      },
      45000
    );
  } catch {
    return { ok: false, error: 'Não consegui transcrever o áudio agora (sem resposta do serviço). Tente de novo.' };
  }
  if (!res.ok) {
    const detail = await providerErrorDetail(res, provider.apiKey);
    console.error('ai-assistant transcrição falhou' + detail);
    return { ok: false, error: 'O serviço de transcrição recusou o áudio' + detail + '. Tente de novo.' };
  }
  const data = (await res.json().catch(() => null)) as { text?: string } | null;
  const text = cleanStr(data?.text, AI_MAX_TEXT_CHARS);
  if (!text) return { ok: false, error: 'Não entendi o áudio. Fale mais perto do celular e tente de novo.' };
  return { ok: true, text };
}

type ModelResult =
  | { ok: true; reply: string; proposal: { type: string; fields: Record<string, unknown> } | null }
  | { ok: false; error: string };

async function askModel(
  context: AiContext,
  history: { role: 'user' | 'assistant'; content: string }[],
  commandText: string
): Promise<ModelResult> {
  const provider = chatConfig();
  let res: Response;
  try {
    res = await fetchWithTimeout(
      `${provider.baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + provider.apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: provider.model,
          temperature: 0.1,
          // Folga para o raciocínio baixo + a chamada de ferramenta
          // não truncar no meio do JSON dos argumentos.
          max_tokens: 1200,
          // Sem parallel_tool_calls: a Maritaca não documenta esse
          // parâmetro no Chat Completions e pode recusar o pedido
          // inteiro (502 ao vivo na v8.11.1). Só a primeira
          // ferramenta é usada, então ele não faz falta.
          // S5 (Maritaca) pensa antes de responder e o padrão é o nível
          // máximo: esforço baixo basta para extrair o comando, custa
          // menos e responde mais rápido. Outros modelos não recebem.
          ...(/^s5/i.test(provider.model) ? { reasoning_effort: 'low' } : {}),
          tools: TOOLS,
          tool_choice: 'auto',
          messages: [
            { role: 'system', content: systemPrompt(context) },
            ...history,
            { role: 'user', content: commandText },
          ],
        }),
      },
      45000
    );
  } catch {
    return { ok: false, error: 'Não consegui falar com o assistente agora (sem resposta do serviço). Tente de novo.' };
  }
  if (!res.ok) {
    const detail = await providerErrorDetail(res, provider.apiKey);
    console.error('ai-assistant modelo falhou' + detail);
    return {
      ok: false,
      error: 'O assistente está indisponível no momento' + detail + '. Tente de novo em alguns minutos.',
    };
  }
  const data = (await res.json().catch(() => null)) as {
    choices?: {
      message?: {
        content?: string | null;
        tool_calls?: { function?: { name?: string; arguments?: string | Record<string, unknown> } }[];
      };
    }[];
  } | null;
  const message = data?.choices?.[0]?.message;
  if (!message) return { ok: false, error: 'O assistente não respondeu. Tente de novo.' };

  const reply = cleanStr(message.content, 1000);
  const toolCall = message.tool_calls?.[0]?.function;
  if (!toolCall?.name) {
    return {
      ok: true,
      reply: reply || 'Não entendi. Pode falar de outro jeito? Por exemplo: "lança uma venda de 50 reais pra Maria, fiado".',
      proposal: null,
    };
  }
  let fields: Record<string, unknown> = {};
  try {
    // Formato OpenAI: arguments é JSON em texto. Alguns fornecedores
    // compatíveis devolvem o objeto direto — aceitar os dois.
    const parsed = (
      typeof toolCall.arguments === 'string'
        ? JSON.parse(toolCall.arguments || '{}')
        : toolCall.arguments ?? {}
    ) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      fields = parsed as Record<string, unknown>;
    }
  } catch {
    return {
      ok: true,
      reply: 'Não entendi os detalhes do pedido. Pode repetir com o nome do cliente e o valor?',
      proposal: null,
    };
  }
  const validated = validateAiProposal({ type: toolCall.name, fields });
  if (!validated.ok) {
    return {
      ok: true,
      reply: validated.error + ' Pode repetir o pedido com mais detalhes?',
      proposal: null,
    };
  }
  return {
    ok: true,
    reply: reply || 'Confira os dados e confirme:',
    proposal: validated.proposal,
  };
}

async function usageCount(ownerId: string, periodKey: string): Promise<number | null> {
  const res = await supabaseRest<number>('rpc/ai_usage_count', {
    service: true,
    method: 'POST',
    body: { p_owner_id: ownerId, p_period_key: periodKey },
  });
  if (!res.ok || typeof res.data !== 'number') return null;
  return res.data;
}

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return errorResponse('Método não permitido.', 405);

  const user = await getUserFromJwt(bearerToken(req));
  if (!user) {
    return errorResponse('Faça login na sua conta para usar o assistente.', 401, 'not-logged-in');
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return errorResponse('Corpo da requisição inválido.', 400);
  }
  const action = typeof body.action === 'string' ? body.action : 'command';
  const now = new Date();

  const loaded = await loadProfile(user.id);
  if (!loaded.backendOk) {
    return errorResponse(
      'Assistente indisponível no momento (falha ao ler sua conta). Tente de novo em alguns minutos.',
      500,
      'ai-backend-unavailable'
    );
  }
  if (!loaded.profile) {
    return errorResponse('Perfil não encontrado. Crie a conta na nuvem primeiro.', 404);
  }
  const plan: AiPlanId = effectiveAiPlan(loaded.profile, now);
  const periodKey = aiPeriodKey(plan, now);

  // --- status: não consome cota -------------------------------------------
  if (action === 'status') {
    const used = await usageCount(user.id, periodKey);
    return jsonResponse({
      ok: true,
      configured: aiConfigured(),
      audioConfigured: aiAudioConfigured(),
      disabled: aiDisabledBySwitch(),
      quota: used === null ? null : aiQuotaState(plan, used, now),
    });
  }

  if (action !== 'command') return errorResponse('Ação desconhecida.', 400);

  // Sem chave ou desligado: aviso honesto, sem consumir cota.
  if (!aiConfigured()) {
    return errorResponse(
      aiDisabledBySwitch()
        ? 'O assistente de IA está desligado no momento. O resto do aplicativo funciona normalmente.'
        : 'O assistente de IA ainda não foi ativado. O resto do aplicativo funciona normalmente.',
      503,
      aiDisabledBySwitch() ? 'ai-disabled' : 'ai-not-configured'
    );
  }

  const requestId = cleanStr(body.requestId, 80);
  if (!requestId) return errorResponse('Pedido sem identificação. Tente de novo.', 400);

  const text = cleanStr(body.text, AI_MAX_TEXT_CHARS + 1);
  const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64 : '';
  const audioMime = cleanStr(body.audioMime, 60);
  const kind: 'texto' | 'audio' = audioBase64 ? 'audio' : 'texto';
  if (kind === 'texto' && !text) {
    return errorResponse('Escreva ou grave um comando primeiro.', 400, 'ai-empty-command');
  }
  if (text.length > AI_MAX_TEXT_CHARS) {
    return errorResponse('Comando muito longo. Resuma em uma frase e tente de novo.', 400, 'ai-text-too-long');
  }
  if (audioBase64.length > AI_MAX_AUDIO_BASE64_CHARS) {
    return errorResponse('Áudio muito longo. Grave no máximo 60 segundos.', 400, 'ai-audio-too-long');
  }
  // Texto ativo sem chave de áudio: avisa sem consumir cota.
  if (kind === 'audio' && !aiAudioConfigured()) {
    return errorResponse(
      'O comando por áudio ainda não foi ativado. Você pode escrever o comando em texto.',
      503,
      'ai-audio-not-configured'
    );
  }

  // --- cota: reserva atômica ANTES de chamar o fornecedor -----------------
  const reserve = await supabaseRest<{ status: string; used: number }[]>(
    'rpc/ai_reserve_command',
    {
      service: true,
      method: 'POST',
      body: {
        p_id: requestId,
        p_owner_id: user.id,
        p_period_key: periodKey,
        p_kind: kind,
        p_limit: AI_QUOTAS[plan],
        p_max_per_day: AI_MAX_PER_DAY,
        p_max_per_minute: AI_MAX_PER_MINUTE,
      },
    }
  );
  if (!reserve.ok || !reserve.data?.[0]) {
    return errorResponse(
      'Assistente indisponível no momento (a contagem de comandos não respondeu). Tente de novo em alguns minutos.',
      500,
      'ai-backend-unavailable'
    );
  }
  const reservation = reserve.data[0];
  const quotaAfter = aiQuotaState(plan, reservation.used, now);
  if (reservation.status === 'quota') {
    return jsonResponse(
      {
        ok: false,
        code: 'ai-quota-exceeded',
        error:
          plan === 'gratuito'
            ? 'Você usou os 15 comandos de teste do assistente. Assine um plano para continuar usando a IA — o resto do aplicativo segue normal.'
            : `Você usou os ${AI_QUOTAS[plan]} comandos de IA deste mês. A cota renova no mês que vem — o resto do aplicativo segue normal.`,
        quota: quotaAfter,
      },
      429
    );
  }
  if (reservation.status === 'duplicate') {
    return errorResponse(
      'Este comando já foi enviado. Se não apareceu resposta, envie de novo.',
      409,
      'ai-duplicate-request'
    );
  }
  if (reservation.status === 'rate_minute' || reservation.status === 'rate_day') {
    return errorResponse(
      reservation.status === 'rate_minute'
        ? 'Muitos comandos em pouco tempo. Aguarde um minuto e tente de novo.'
        : 'Você atingiu o limite de comandos de IA de hoje. Amanhã a cota diária volta.',
      429,
      'ai-rate-limited'
    );
  }

  // Falha nossa/do fornecedor depois da reserva: devolve o comando.
  const refundReservation = async () => {
    try {
      await supabaseRest('ai_usage_events', {
        service: true,
        method: 'DELETE',
        query: `id=eq.${encodeURIComponent(requestId)}&owner_id=eq.${encodeURIComponent(user.id)}`,
      });
    } catch {
      // Melhor esforço: se não devolver, o comando fica contado.
    }
  };

  let commandText = text;
  let transcript: string | undefined;
  if (kind === 'audio') {
    const transcribed = await transcribeAudio(audioBase64, audioMime);
    if (!transcribed.ok) {
      await refundReservation();
      return errorResponse(transcribed.error, 502, 'ai-transcription-failed');
    }
    transcript = transcribed.text;
    commandText = transcribed.text;
  }

  const context = sanitizeContext(body.context);
  const history = sanitizeHistory(body.history);
  const result = await askModel(context, history, commandText);
  if (!result.ok) {
    await refundReservation();
    return errorResponse(result.error, 502, 'ai-provider-unavailable');
  }

  // Registra só o tipo da ação proposta (auditoria sem conteúdo).
  if (result.proposal) {
    try {
      await supabaseRest('ai_usage_events', {
        service: true,
        method: 'PATCH',
        query: `id=eq.${encodeURIComponent(requestId)}&owner_id=eq.${encodeURIComponent(user.id)}`,
        body: { action: result.proposal.type },
      });
    } catch {
      // Auditoria é melhor esforço; não derruba a resposta.
    }
  }

  return jsonResponse({
    ok: true,
    reply: result.reply,
    proposal: result.proposal,
    ...(transcript ? { transcript } : {}),
    quota: quotaAfter,
  });
});
