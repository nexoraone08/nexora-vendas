-- ============================================================================
-- NEXORA VENDAS — Migração assistente de IA v8.11.0 (aditiva, idempotente)
-- ----------------------------------------------------------------------------
-- Rodar PRIMEIRO no Supabase de DESENVOLVIMENTO, testar com a chave de IA
-- de teste, e só depois em PRODUÇÃO, com aprovação.
--
-- Cria a contagem de cota do assistente no servidor:
-- - ai_usage_events: UMA linha por comando aceito (texto ou áudio).
--   NÃO guarda o texto do comando, NÃO guarda o áudio, NÃO guarda a
--   resposta — só dono, período da cota, tipo e a ação proposta.
-- - ai_reserve_command(...): reserva 1 comando de forma atômica
--   (trava por conta): confere duplicidade (idempotência), cota do
--   plano, teto por dia e por minuto ANTES de a Edge Function chamar
--   o fornecedor de IA. Só service_role pode executar.
-- - ai_usage_count(...): quantos comandos a conta já usou no período.
-- Cotas (aiLogic.ts): Gratuito 15 uma vez (period_key = 'total'),
-- Profissional 100/mês, Premium 300/mês (period_key = 'AAAA-MM').
-- ============================================================================

begin;

create table if not exists public.ai_usage_events (
  id text primary key,
  owner_id uuid not null,
  period_key text not null,
  kind text not null check (kind in ('texto', 'audio')),
  action text,
  created_at timestamptz not null default now()
);

create index if not exists ai_usage_events_owner_period_idx
  on public.ai_usage_events (owner_id, period_key);

create index if not exists ai_usage_events_owner_created_idx
  on public.ai_usage_events (owner_id, created_at desc);

alter table public.ai_usage_events enable row level security;

-- O usuário logado só LÊ o próprio uso (transparência); quem grava é
-- a Edge Function via service_role. Sem policy de escrita para ele:
-- ninguém zera a própria cota pelo app.
drop policy if exists "ai_usage_events: ler os meus" on public.ai_usage_events;
create policy "ai_usage_events: ler os meus" on public.ai_usage_events
  for select
  using (owner_id = auth.uid());

revoke all on public.ai_usage_events from public, anon, authenticated;
grant select on public.ai_usage_events to authenticated;
grant select, insert, update, delete on public.ai_usage_events to service_role;

-- Reserva atômica de 1 comando. Devolve status + uso do período:
--   ok           -> reservado, pode chamar o fornecedor
--   duplicate    -> mesmo id já reservado (toque/retry repetido)
--   quota        -> cota do plano esgotada no período
--   rate_day     -> teto anti-abuso do dia
--   rate_minute  -> teto anti-abuso do minuto
create or replace function public.ai_reserve_command(
  p_id text,
  p_owner_id uuid,
  p_period_key text,
  p_kind text,
  p_limit integer,
  p_max_per_day integer,
  p_max_per_minute integer
)
returns table (status text, used integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_used integer;
  v_today integer;
  v_minute integer;
  v_day_start timestamptz;
begin
  -- Uma reserva por vez por conta: duas abas não furam a cota juntas.
  perform pg_advisory_xact_lock(hashtext('ai:' || p_owner_id::text));

  select count(*) into v_used
  from public.ai_usage_events
  where owner_id = p_owner_id and period_key = p_period_key;

  if exists (
    select 1 from public.ai_usage_events
    where id = p_id and owner_id = p_owner_id
  ) then
    return query select 'duplicate'::text, v_used;
    return;
  end if;

  if v_used >= p_limit then
    return query select 'quota'::text, v_used;
    return;
  end if;

  v_day_start := ((now() at time zone 'America/Sao_Paulo')::date)::timestamp
    at time zone 'America/Sao_Paulo';
  select count(*) into v_today
  from public.ai_usage_events
  where owner_id = p_owner_id and created_at >= v_day_start;
  if v_today >= p_max_per_day then
    return query select 'rate_day'::text, v_used;
    return;
  end if;

  select count(*) into v_minute
  from public.ai_usage_events
  where owner_id = p_owner_id and created_at >= now() - interval '1 minute';
  if v_minute >= p_max_per_minute then
    return query select 'rate_minute'::text, v_used;
    return;
  end if;

  insert into public.ai_usage_events (id, owner_id, period_key, kind)
  values (p_id, p_owner_id, p_period_key, p_kind);

  return query select 'ok'::text, v_used + 1;
end;
$$;

create or replace function public.ai_usage_count(
  p_owner_id uuid,
  p_period_key text
)
returns integer
language sql
security definer
set search_path = public
as $$
  select count(*)::integer
  from public.ai_usage_events
  where owner_id = p_owner_id and period_key = p_period_key;
$$;

revoke all on function public.ai_reserve_command(text, uuid, text, text, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.ai_reserve_command(text, uuid, text, text, integer, integer, integer)
  to service_role;

revoke all on function public.ai_usage_count(uuid, text)
  from public, anon, authenticated;
grant execute on function public.ai_usage_count(uuid, text)
  to service_role;

commit;

-- Conferência (deve listar a tabela e as duas funções):
select table_name
from information_schema.tables
where table_schema = 'public' and table_name = 'ai_usage_events';

select routine_name
from information_schema.routines
where routine_schema = 'public'
  and routine_name in ('ai_reserve_command', 'ai_usage_count')
order by routine_name;
