// Camada do assistente de IA no app (v8.11.0).
// ---------------------------------------------------------------------------
// O app NUNCA fala com o fornecedor de IA e NUNCA vê a chave: ele chama
// a Edge Function ai-assistant com o JWT do usuário logado. A função
// conta a cota do plano, transcreve o áudio e devolve uma PROPOSTA
// estruturada; quem executa é o app (aiActions.ts), depois da
// confirmação do usuário. Contexto mínimo: nomes/cidades de clientes,
// nomes de rotas e produtos — sem telefone, endereço, documento ou saldo.
// Sem nuvem/login/internet, devolve mensagem honesta em pt-BR e o resto
// do aplicativo funciona normalmente (offline continua mandando).

import { getSupabase, isSupabaseConfigured } from './supabase';
import { getCurrentUser } from './auth';
import { loadProducts, loadRoutes, readStorage } from './nexoraData';
import {
  AI_MAX_CONTEXT_CLIENTS,
  AI_MAX_CONTEXT_PRODUCTS,
  AI_MAX_CONTEXT_ROUTES,
  AI_MAX_HISTORY,
  type AiProposal,
  type AiQuotaState,
} from './aiLogic';

export type AssistantStatus = {
  configured: boolean;
  disabled: boolean;
  quota: AiQuotaState | null;
};

export type AssistantReply = {
  reply: string;
  proposal: AiProposal | null;
  transcript?: string;
  quota: AiQuotaState | null;
};

export type AssistantResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; code?: string; quota?: AiQuotaState | null };

const CODE_MESSAGES: Record<string, string> = {
  'not-configured':
    'A nuvem ainda não está configurada neste aparelho. O assistente precisa da conta na nuvem.',
  'not-logged-in': 'Faça login na sua conta para usar o assistente.',
  'ai-not-configured':
    'O assistente de IA ainda não foi ativado. O resto do aplicativo funciona normalmente.',
  'ai-disabled':
    'O assistente de IA está desligado no momento. O resto do aplicativo funciona normalmente.',
  'ai-backend-unavailable':
    'Assistente indisponível no momento. Tente de novo em alguns minutos.',
  'ai-provider-unavailable':
    'Não consegui falar com o assistente agora. Tente de novo em alguns minutos.',
  'ai-transcription-failed':
    'Não consegui entender o áudio. Fale mais perto do celular e tente de novo.',
  'ai-duplicate-request': 'Este comando já foi enviado. Se não apareceu resposta, envie de novo.',
  'ai-rate-limited': 'Muitos comandos em pouco tempo. Aguarde um pouco e tente de novo.',
  'ai-empty-command': 'Escreva ou grave um comando primeiro.',
  'ai-text-too-long': 'Comando muito longo. Resuma em uma frase e tente de novo.',
  'ai-audio-too-long': 'Áudio muito longo. Grave no máximo 60 segundos.',
};

function friendlyError(message: string, code?: string): string {
  // Cota esgotada: a mensagem do servidor já é a honesta (por plano).
  if (code === 'ai-quota-exceeded' && message) return message;
  // Falha do provedor/transcrição/backend: o servidor manda o detalhe
  // (HTTP + mensagem do provedor, sem chave) — mostrar, não esconder,
  // senão ninguém consegue diagnosticar (502 mudo da v8.11.1).
  if (
    message &&
    (code === 'ai-provider-unavailable' ||
      code === 'ai-transcription-failed' ||
      code === 'ai-backend-unavailable')
  ) {
    return message;
  }
  if (code && CODE_MESSAGES[code]) return CODE_MESSAGES[code];
  const m = (message || '').toLowerCase();
  if (m.includes('network') || m.includes('failed to fetch') || m.includes('fetch failed')) {
    return 'Sem internet: o assistente precisa de conexão. Suas vendas e recebimentos continuam funcionando offline.';
  }
  if (m.includes('faça login')) return CODE_MESSAGES['not-logged-in'];
  return message || 'Não consegui completar. Tente de novo.';
}

async function invokeAssistant<T>(body: Record<string, unknown>): Promise<AssistantResult<T>> {
  if (!isSupabaseConfigured()) {
    return { ok: false, error: CODE_MESSAGES['not-configured'], code: 'not-configured' };
  }
  const supabase = getSupabase();
  if (!supabase) {
    return { ok: false, error: CODE_MESSAGES['not-configured'], code: 'not-configured' };
  }
  const user = await getCurrentUser();
  if (!user) {
    return { ok: false, error: CODE_MESSAGES['not-logged-in'], code: 'not-logged-in' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      error:
        'Sem internet: o assistente precisa de conexão. Suas vendas e recebimentos continuam funcionando offline.',
      code: 'offline',
    };
  }
  try {
    const { data, error } = await supabase.functions.invoke('ai-assistant', { body });
    if (error) {
      let serverError = '';
      let serverCode: string | undefined;
      let quota: AiQuotaState | null | undefined;
      const context = (error as { context?: Response }).context;
      if (context && typeof context.json === 'function') {
        try {
          const payload = (await context.clone().json()) as {
            error?: string;
            code?: string;
            quota?: AiQuotaState | null;
          };
          serverError = payload.error || '';
          serverCode = payload.code;
          quota = payload.quota;
        } catch {
          // corpo não-JSON: usa a mensagem do cliente
        }
      }
      return {
        ok: false,
        error: friendlyError(serverError || error.message, serverCode),
        code: serverCode,
        quota,
      };
    }
    const payload = data as { ok?: boolean; error?: string; code?: string } | null;
    if (payload && payload.ok === false) {
      return {
        ok: false,
        error: friendlyError(payload.error || 'Erro no assistente.', payload.code),
        code: payload.code,
      };
    }
    return { ok: true, data: (data as T) ?? ({} as T) };
  } catch (err) {
    return {
      ok: false,
      error: friendlyError(err instanceof Error ? err.message : 'Erro de rede.'),
    };
  }
}

/** Status do assistente (ativado? cota?) sem consumir comando. */
export async function getAssistantStatus(): Promise<AssistantResult<AssistantStatus>> {
  return invokeAssistant<AssistantStatus>({ action: 'status' });
}

/**
 * Contexto mínimo enviado ao modelo: só o necessário para identificar
 * cliente/rota/produto pelo nome. Sem telefone, endereço, documento,
 * saldo ou qualquer dado de pagamento.
 */
export function buildAssistantContext() {
  const clients = readStorage<
    { id: string; name: string; city?: string; locality?: string; neighborhood?: string }[]
  >('nexora-clients', []);
  return {
    clients: clients.slice(0, AI_MAX_CONTEXT_CLIENTS).map((c) => ({
      id: c.id,
      name: c.name,
      city: c.city || '',
      locality: c.locality || c.neighborhood || '',
    })),
    routes: loadRoutes()
      .slice(0, AI_MAX_CONTEXT_ROUTES)
      .map((r) => ({ id: r.id, name: r.name, date: r.date })),
    products: loadProducts()
      .slice(0, AI_MAX_CONTEXT_PRODUCTS)
      .map((p) => ({ id: p.id, name: p.name, price: p.price })),
  };
}

export type AssistantHistoryItem = { role: 'user' | 'assistant'; text: string };

export async function sendAssistantCommand(input: {
  text?: string;
  audioBase64?: string;
  audioMime?: string;
  history: AssistantHistoryItem[];
}): Promise<AssistantResult<AssistantReply>> {
  return invokeAssistant<AssistantReply>({
    action: 'command',
    requestId: crypto.randomUUID(),
    text: input.text || '',
    audioBase64: input.audioBase64 || '',
    audioMime: input.audioMime || '',
    history: input.history.slice(-AI_MAX_HISTORY),
    context: buildAssistantContext(),
  });
}

/** Blob gravado -> base64 (sem o prefixo data:), para enviar à função. */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      resolve(result.includes(',') ? result.slice(result.indexOf(',') + 1) : result);
    };
    reader.onerror = () => reject(new Error('Não consegui ler o áudio gravado.'));
    reader.readAsDataURL(blob);
  });
}
