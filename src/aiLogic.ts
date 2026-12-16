// Assistente de IA — lógica pura compartilhada (v8.11.0).
// ---------------------------------------------------------------------------
// Este arquivo existe em DUAS cópias idênticas:
//   src/aiLogic.ts                          (app + testes)
//   supabase/functions/_shared/aiLogic.ts   (Edge Function ai-assistant)
// Sem imports e sem acesso a rede/banco: só regras. Se mudar uma cópia,
// mude a outra — scripts/ai-assistant.test.ts confere que são iguais.
//
// Regras centrais (plano NEXORA_IA_Plano_Custos.md, aprovado):
// - A IA só PROPÕE uma ação de uma lista fechada; quem executa é o app,
//   depois da confirmação do usuário. Consulta de leitura responde direto
//   com número vindo dos dados reais, nunca inventado pelo modelo.
// - Nunca apagar registro, nunca mexer em plano/cobrança, nunca enviar
//   WhatsApp sozinha: essas ações simplesmente não existem na lista.
// - Cota por plano contada no servidor: Gratuito 15 comandos uma vez,
//   Profissional 100/mês, Premium 300/mês. Trial vale como Profissional
//   enquanto estiver vigente (mesma regra do plano efetivo do app).

export type AiPlanId = 'gratuito' | 'profissional' | 'premium';

export const AI_QUOTAS: Record<AiPlanId, number> = {
  gratuito: 15,
  profissional: 100,
  premium: 300,
};

/** Teto de caracteres de um comando digitado. */
export const AI_MAX_TEXT_CHARS = 1000;
/** Teto de mensagens do histórico enviadas como contexto. */
export const AI_MAX_HISTORY = 6;
/** Áudio: no máximo 60 segundos (gravado no aparelho). */
export const AI_MAX_AUDIO_SECONDS = 60;
/** Áudio em base64: teto generoso para 60s, barra abuso/arquivo gigante. */
export const AI_MAX_AUDIO_BASE64_CHARS = 4_000_000;
/** Anti-abuso além da cota do plano. */
export const AI_MAX_PER_MINUTE = 10;
export const AI_MAX_PER_DAY = 60;
/** Contexto mínimo: tetos das listas enviadas ao modelo. */
export const AI_MAX_CONTEXT_CLIENTS = 120;
export const AI_MAX_CONTEXT_ROUTES = 30;
export const AI_MAX_CONTEXT_PRODUCTS = 50;

/** Chave do período da cota: mês em Brasília, ou 'total' no Gratuito. */
export function aiPeriodKey(plan: AiPlanId, now: Date): string {
  if (plan === 'gratuito') return 'total';
  // America/Sao_Paulo é UTC-3 o ano todo (sem horário de verão desde 2019).
  const brt = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  const month = String(brt.getUTCMonth() + 1).padStart(2, '0');
  return `${brt.getUTCFullYear()}-${month}`;
}

export type AiProfileLike = {
  plan?: string | null;
  plan_status?: string | null;
  trial_ends_at?: string | null;
  current_period_end?: string | null;
  grace_ends_at?: string | null;
};

/**
 * Plano efetivo para a cota, a partir da linha de profiles (servidor).
 * Mesma regra de effectivePlanIdFromCache (nexoraData): período/trial/
 * carência vencidos valem como Gratuito até reconfirmar no servidor.
 */
export function effectiveAiPlan(profile: AiProfileLike, now: Date): AiPlanId {
  const plan: AiPlanId =
    profile.plan === 'profissional' || profile.plan === 'premium'
      ? profile.plan
      : 'gratuito';
  if (plan === 'gratuito') return 'gratuito';
  const status = profile.plan_status || 'gratuito';
  const nowMs = now.getTime();
  const endsMs = (value: string | null | undefined): number | null => {
    if (!value) return null;
    const ms = new Date(value).getTime();
    return Number.isNaN(ms) ? null : ms;
  };
  if (status === 'trial') {
    const ends = endsMs(profile.trial_ends_at);
    return ends !== null && nowMs >= ends ? 'gratuito' : plan;
  }
  if (status === 'em_carencia') {
    const grace = endsMs(profile.grace_ends_at);
    return grace !== null && nowMs >= grace ? 'gratuito' : plan;
  }
  if (status === 'ativo' || status === 'cancelado_programado') {
    const ends = endsMs(profile.current_period_end);
    return ends !== null && nowMs >= ends ? 'gratuito' : plan;
  }
  // inadimplente/cancelado/gratuito: sem acesso pago.
  return 'gratuito';
}

export type AiQuotaState = {
  plan: AiPlanId;
  limit: number;
  used: number;
  remaining: number;
  periodKey: string;
  /** true quando a cota é mensal (planos pagos). */
  monthly: boolean;
};

export function aiQuotaState(plan: AiPlanId, used: number, now: Date): AiQuotaState {
  const limit = AI_QUOTAS[plan];
  const safeUsed = Math.max(0, Math.floor(Number(used) || 0));
  return {
    plan,
    limit,
    used: safeUsed,
    remaining: Math.max(0, limit - safeUsed),
    periodKey: aiPeriodKey(plan, now),
    monthly: plan !== 'gratuito',
  };
}

/** Texto honesto da cota para a tela (sem prometer o que não há). */
export function aiQuotaLabel(state: AiQuotaState): string {
  if (state.monthly) {
    return `${state.remaining} de ${state.limit} comandos de IA restantes neste mês`;
  }
  return state.remaining > 0
    ? `${state.remaining} de ${state.limit} comandos de IA de teste restantes`
    : 'Comandos de IA de teste encerrados';
}

// ---------------------------------------------------------------------------
// Lista fechada de ações que a IA pode propor
// ---------------------------------------------------------------------------

export const AI_ACTION_TYPES = [
  'cadastrar_cliente',
  'editar_cliente',
  'lancar_venda',
  'registrar_recebimento',
  'consultar_saldo',
  'consultar_relatorio',
  'criar_rota',
  'adicionar_visita',
] as const;

export type AiActionType = (typeof AI_ACTION_TYPES)[number];

/** Ações só de leitura: respondem direto, sem cartão de confirmação. */
export const AI_READ_ONLY_ACTIONS: AiActionType[] = [
  'consultar_saldo',
  'consultar_relatorio',
];

export function isAiReadOnly(type: string): boolean {
  return (AI_READ_ONLY_ACTIONS as string[]).includes(type);
}

/** Métodos de pagamento aceitos (os mesmos das telas de venda/financeiro). */
export const AI_PAYMENT_METHODS = ['Pix', 'Dinheiro', 'Cartão', 'Transferência', 'Outro'];

export type AiProposal = {
  type: AiActionType;
  /** Campos já validados/normalizados (só os permitidos para o tipo). */
  fields: Record<string, unknown>;
};

const MAX_MONEY = 1_000_000;
const MAX_QUANTITY = 10_000;

function cleanText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxChars);
}

function cleanMoney(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_MONEY) return null;
  return Math.round(n * 100) / 100;
}

function cleanMoneyAllowZero(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0 || n > MAX_MONEY) return null;
  return Math.round(n * 100) / 100;
}

function cleanMethod(value: unknown): string {
  const text = cleanText(value, 30);
  const found = AI_PAYMENT_METHODS.find(
    (m) => m.toLowerCase() === text.toLowerCase()
  );
  return found || 'Pix';
}

function cleanDateOnly(value: unknown): string {
  const text = cleanText(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return '';
  const parsed = new Date(text + 'T12:00:00');
  return Number.isNaN(parsed.getTime()) ? '' : text;
}

export type AiProposalValidation =
  | { ok: true; proposal: AiProposal }
  | { ok: false; error: string };

/**
 * Valida a proposta crua do modelo: tipo na lista fechada, só campos
 * permitidos, tipos e faixas conferidos. Campo fora da lista (ex.:
 * "apagar", "plano", "documento/CPF") é descartado em silêncio — nunca
 * chega ao app. NÃO confere existência de cliente/rota: isso é do app,
 * contra os dados reais, antes de mostrar a confirmação.
 */
export function validateAiProposal(raw: unknown): AiProposalValidation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Proposta inválida.' };
  }
  const input = raw as Record<string, unknown>;
  const type = typeof input.type === 'string' ? input.type : '';
  if (!(AI_ACTION_TYPES as readonly string[]).includes(type)) {
    return { ok: false, error: 'Ação não permitida para o assistente.' };
  }
  const f = (input.fields && typeof input.fields === 'object' && !Array.isArray(input.fields)
    ? input.fields
    : {}) as Record<string, unknown>;

  switch (type as AiActionType) {
    case 'cadastrar_cliente': {
      const name = cleanText(f.name, 120);
      if (!name) return { ok: false, error: 'Faltou o nome do cliente.' };
      return {
        ok: true,
        proposal: {
          type: 'cadastrar_cliente',
          fields: {
            name,
            phone: cleanText(f.phone, 30),
            city: cleanText(f.city, 80),
            locality: cleanText(f.locality, 80),
            address: cleanText(f.address, 200),
            notes: cleanText(f.notes, 300),
          },
        },
      };
    }
    case 'editar_cliente': {
      const clientId = cleanText(f.clientId, 80);
      const clientName = cleanText(f.clientName, 120);
      if (!clientId && !clientName) {
        return { ok: false, error: 'Não identifiquei qual cliente editar.' };
      }
      const fields: Record<string, unknown> = { clientId, clientName };
      let changes = 0;
      for (const key of ['name', 'phone', 'city', 'locality', 'address', 'notes'] as const) {
        if (typeof f[key] === 'string' && f[key].trim()) {
          fields[key] = cleanText(f[key], key === 'notes' ? 300 : key === 'address' ? 200 : 120);
          changes += 1;
        }
      }
      if (changes === 0) return { ok: false, error: 'Não entendi o que mudar no cliente.' };
      return { ok: true, proposal: { type: 'editar_cliente', fields } };
    }
    case 'lancar_venda': {
      const clientId = cleanText(f.clientId, 80);
      const clientName = cleanText(f.clientName, 120);
      if (!clientId && !clientName) {
        return { ok: false, error: 'Não identifiquei o cliente da venda.' };
      }
      const description = cleanText(f.description, 160);
      if (!description) return { ok: false, error: 'Faltou o produto ou serviço da venda.' };
      const quantityRaw = typeof f.quantity === 'number' ? f.quantity : Number(f.quantity);
      const quantity =
        Number.isFinite(quantityRaw) && quantityRaw > 0 && quantityRaw <= MAX_QUANTITY
          ? Math.round(quantityRaw * 1000) / 1000
          : 1;
      const unitPrice = cleanMoney(f.unitPrice);
      if (unitPrice === null) return { ok: false, error: 'Faltou um preço válido para a venda.' };
      const received = f.received === undefined ? 0 : cleanMoneyAllowZero(f.received);
      if (received === null) return { ok: false, error: 'Valor recebido inválido.' };
      return {
        ok: true,
        proposal: {
          type: 'lancar_venda',
          fields: {
            clientId,
            clientName,
            description,
            quantity,
            unitPrice,
            received,
            paymentMethod: cleanMethod(f.paymentMethod),
          },
        },
      };
    }
    case 'registrar_recebimento': {
      const clientId = cleanText(f.clientId, 80);
      const clientName = cleanText(f.clientName, 120);
      if (!clientId && !clientName) {
        return { ok: false, error: 'Não identifiquei o cliente do recebimento.' };
      }
      const amount = cleanMoney(f.amount);
      if (amount === null) return { ok: false, error: 'Faltou um valor válido para o recebimento.' };
      return {
        ok: true,
        proposal: {
          type: 'registrar_recebimento',
          fields: { clientId, clientName, amount, method: cleanMethod(f.method) },
        },
      };
    }
    case 'consultar_saldo': {
      const clientId = cleanText(f.clientId, 80);
      const clientName = cleanText(f.clientName, 120);
      if (!clientId && !clientName) {
        return { ok: false, error: 'Não identifiquei de qual cliente é o saldo.' };
      }
      return {
        ok: true,
        proposal: { type: 'consultar_saldo', fields: { clientId, clientName } },
      };
    }
    case 'consultar_relatorio': {
      const period = cleanText(f.period, 20).toLowerCase();
      const allowed = ['hoje', 'semana', 'mes', 'total'];
      return {
        ok: true,
        proposal: {
          type: 'consultar_relatorio',
          fields: { period: allowed.includes(period) ? period : 'mes' },
        },
      };
    }
    case 'criar_rota': {
      const name = cleanText(f.name, 120);
      if (!name) return { ok: false, error: 'Faltou o nome da rota.' };
      const clientIds = Array.isArray(f.clientIds)
        ? [...new Set(f.clientIds.map((v) => cleanText(v, 80)).filter(Boolean))].slice(0, 100)
        : [];
      const clientNames = Array.isArray(f.clientNames)
        ? f.clientNames.map((v) => cleanText(v, 120)).filter(Boolean).slice(0, 100)
        : [];
      if (clientIds.length === 0 && clientNames.length === 0) {
        return { ok: false, error: 'A rota precisa de pelo menos um cliente.' };
      }
      return {
        ok: true,
        proposal: {
          type: 'criar_rota',
          fields: {
            name,
            date: cleanDateOnly(f.date),
            city: cleanText(f.city, 80),
            locality: cleanText(f.locality, 80),
            clientIds,
            clientNames,
          },
        },
      };
    }
    case 'adicionar_visita': {
      const routeId = cleanText(f.routeId, 80);
      const routeName = cleanText(f.routeName, 120);
      const clientId = cleanText(f.clientId, 80);
      const clientName = cleanText(f.clientName, 120);
      if ((!routeId && !routeName) || (!clientId && !clientName)) {
        return { ok: false, error: 'Não identifiquei a rota ou o cliente da visita.' };
      }
      return {
        ok: true,
        proposal: {
          type: 'adicionar_visita',
          fields: { routeId, routeName, clientId, clientName },
        },
      };
    }
  }
}

/** Normaliza nome para comparar (sem acento, minúsculo, espaços únicos). */
export function normalizeAiName(value: string): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export type AiNameResolution<T> =
  | { ok: true; item: T }
  | { ok: false; reason: 'not-found' | 'ambiguous'; candidates: T[] };

/**
 * Resolve um nome falado/digitado contra a lista real: igualdade exata
 * (sem acento) primeiro; depois "começa com"/"contém" só se for único.
 * Ambíguo NUNCA vira chute: devolve os candidatos para o usuário escolher.
 */
export function resolveByName<T extends { name: string }>(
  items: T[],
  spokenName: string
): AiNameResolution<T> {
  const target = normalizeAiName(spokenName);
  if (!target) return { ok: false, reason: 'not-found', candidates: [] };
  const exact = items.filter((item) => normalizeAiName(item.name) === target);
  if (exact.length === 1) return { ok: true, item: exact[0] };
  if (exact.length > 1) return { ok: false, reason: 'ambiguous', candidates: exact };
  const partial = items.filter((item) => {
    const name = normalizeAiName(item.name);
    return name.startsWith(target) || name.includes(' ' + target);
  });
  if (partial.length === 1) return { ok: true, item: partial[0] };
  if (partial.length > 1) return { ok: false, reason: 'ambiguous', candidates: partial };
  return { ok: false, reason: 'not-found', candidates: [] };
}
