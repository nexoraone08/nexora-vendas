// Cliente Supabase do NEXORA VENDAS (v6).
// O cliente só é criado a partir das VARIÁVEIS DE AMBIENTE:
//   VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY
// Nunca coloque chaves no código. Nunca use a chave service_role no app:
// ela passa por cima da segurança (RLS) e só pertence a um servidor.
// Sem URL/chave configuradas, o cliente fica desativado e o app continua
// funcionando 100% offline/local — nada quebra.

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

function readEnv(name: string): string {
  try {
    const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    return (env?.[name] || '').trim();
  } catch {
    return '';
  }
}

/** Valor vazio ou placeholder óbvio não conta como configurado. */
function isRealValue(value: string): boolean {
  if (!value) return false;
  const lower = value.toLowerCase();
  return !lower.includes('sua-') && !lower.includes('seu-') && !lower.includes('xxxx');
}

export const SUPABASE_URL = readEnv('VITE_SUPABASE_URL');
export const SUPABASE_ANON_KEY = readEnv('VITE_SUPABASE_ANON_KEY');

/** true só quando URL e chave anônima válidas estão nas variáveis de ambiente. */
export function isSupabaseConfigured(): boolean {
  return isRealValue(SUPABASE_URL) && isRealValue(SUPABASE_ANON_KEY);
}

let client: SupabaseClient | null = null;

/** Retorna o cliente Supabase, ou null quando não configurado. */
export function getSupabase(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }
  return client;
}
