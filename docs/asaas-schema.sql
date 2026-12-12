-- ============================================================================
-- NEXORA VENDAS — Migração de cobrança com Asaas (v7.1)
-- ----------------------------------------------------------------------------
-- Arquivo SÓ de estrutura: NÃO contém chaves, senhas ou segredos.
-- Para usar: crie o projeto no Supabase de DESENVOLVIMENTO, abra o SQL
-- Editor e rode este arquivo DEPOIS de docs/supabase-schema.sql (v6.1).
-- É uma MIGRAÇÃO: só ADICIONA colunas/tabelas (alter table / create table
-- if not exists). Nada é recriado, nada é apagado, nenhum dado é perdido.
--
-- O que este arquivo cria:
--  * Colunas novas em profiles (cobrança Asaas) — ver §2.2 do plano v7.1.
--  * Tabela subscriptions (uma linha por assinatura Asaas).
--  * Tabela billing_events (idempotência + auditoria + FILA PERSISTENTE
--    do webhook, correção C1).
--
-- O que NÃO vai para o banco (decisão aprovada): número de cartão, CVV,
-- token de cartão e CPF/CNPJ. Esses dados ficam só na Asaas.
-- A chave da Asaas NÃO vai no banco nem no app: vai como SEGREDO do
-- Supabase (supabase secrets set ASAAS_API_KEY=...).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1) profiles: colunas novas de cobrança (v7.1)
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column if not exists asaas_customer_id text,
  add column if not exists asaas_subscription_id text,
  add column if not exists asaas_checkout_id text,
  add column if not exists plan_status text
    not null default 'gratuito'
    check (plan_status in (
      'gratuito',
      'trial',
      'ativo',
      'em_carencia',
      'inadimplente',
      'cancelado',
      'cancelado_programado'
    )),
  add column if not exists current_period_start timestamptz,
  add column if not exists current_period_end timestamptz,
  add column if not exists next_due_date date,
  add column if not exists cancel_at_period_end boolean not null default false,
  add column if not exists cancel_scheduled_at timestamptz,
  add column if not exists trial_started_at timestamptz,
  add column if not exists last_payment_at timestamptz,
  -- Extras da implementação v7 (documentados no changelog):
  --  * grace_ends_at: fim da carência de 7 dias (PAYMENT_OVERDUE + 7 dias).
  --  * pending_plan: downgrade agendado para o próximo ciclo.
  --  * last_transition_at: data da última transição de plano aplicada
  --    (ordenação de eventos fora de ordem, correção C7).
  add column if not exists grace_ends_at timestamptz,
  add column if not exists pending_plan text
    check (pending_plan is null or pending_plan in ('profissional', 'premium')),
  add column if not exists last_transition_at timestamptz;
-- trial_ends_at JÁ EXISTE na v6.1 e passa a ser preenchido no trial.
-- plan (gratuito/profissional/premium) JÁ EXISTE e continua sendo o plano
-- efetivo. NÃO há coluna de CPF/CNPJ (correção C3).

create index if not exists profiles_asaas_customer_idx
  on public.profiles (asaas_customer_id);
create index if not exists profiles_asaas_subscription_idx
  on public.profiles (asaas_subscription_id);

-- ---------------------------------------------------------------------------
-- 2) subscriptions: uma linha por assinatura Asaas (histórico)
-- ---------------------------------------------------------------------------
create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  asaas_customer_id text not null,
  asaas_subscription_id text not null unique,
  plan text not null check (plan in ('profissional', 'premium')),
  value_cents integer not null check (value_cents > 0),
  cycle text not null default 'MONTHLY',
  status text not null default 'ativa'
    check (status in ('ativa', 'em_carencia', 'inadimplente', 'cancelada', 'cancelada_programada', 'expirada')),
  current_period_start timestamptz,
  current_period_end timestamptz,
  next_due_date date,
  cancel_at_period_end boolean not null default false,
  cancel_scheduled_at timestamptz,
  canceled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists subscriptions_owner_idx on public.subscriptions (owner_id);

-- Trigger updated_at (mesmo padrão da v6.1).
drop trigger if exists subscriptions_set_updated_at on public.subscriptions;
create trigger subscriptions_set_updated_at
  before update on public.subscriptions
  for each row execute function public.set_updated_at();

alter table public.subscriptions enable row level security;
drop policy if exists "subscriptions: só as minhas" on public.subscriptions;
create policy "subscriptions: só as minhas" on public.subscriptions
  for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());

grant select, insert, update, delete on public.subscriptions to authenticated;
-- v7.6: as Edge Functions (webhook/worker/scheduler/billing) acessam com
-- service_role; sem GRANT para esse papel o Postgres responde
-- "permission denied for table ..." e o webhook retorna 500 (erro real
-- em sandbox, 2026-12-12). RLS continua ligado; service_role é só do
-- backend, nunca vai para o app.
grant select, insert, update, delete on public.subscriptions to service_role;

-- ---------------------------------------------------------------------------
-- 3) billing_events: idempotência + auditoria + fila persistente (C1)
-- ---------------------------------------------------------------------------
create table if not exists public.billing_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references auth.users (id) on delete cascade,
  asaas_event_id text not null unique,
  event text not null,
  resource_type text,
  resource_id text,
  asaas_customer_id text,
  asaas_subscription_id text,
  payload jsonb not null,
  status text not null default 'recebido'
    check (status in ('recebido', 'processando', 'processado', 'falhou')),
  attempts integer not null default 0,
  next_retry_at timestamptz,
  processed_at timestamptz,
  processing_error text,
  event_date timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists billing_events_owner_idx on public.billing_events (owner_id);
create index if not exists billing_events_event_idx on public.billing_events (event);
create index if not exists billing_events_pending_idx on public.billing_events (status, next_retry_at)
  where status in ('recebido', 'falhou');

alter table public.billing_events enable row level security;
drop policy if exists "billing_events: só os meus" on public.billing_events;
create policy "billing_events: só os meus" on public.billing_events
  for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());

grant select, insert, update, delete on public.billing_events to authenticated;
-- v7.6: idem subscriptions — sem este GRANT o asaas-webhook não grava o
-- evento e responde 500 "permission denied for table billing_events".
grant select, insert, update, delete on public.billing_events to service_role;
-- v7.6: profiles também é lido/escrito pelas Edge Functions via
-- service_role (plano, vínculos Asaas, trial, carência, cancelamento).
grant select, insert, update, delete on public.profiles to service_role;

-- ---------------------------------------------------------------------------
-- 4) Verificação rápida (rode depois de aplicar a migração)
-- ---------------------------------------------------------------------------
-- select column_name from information_schema.columns
--   where table_schema = 'public' and table_name = 'profiles'
--   and column_name like '%asaas%' or column_name like '%plan%'
--   or column_name in ('trial_started_at', 'last_payment_at', 'grace_ends_at',
--     'pending_plan', 'last_transition_at', 'current_period_end', 'next_due_date')
--   order by column_name;
--
-- select tablename, rowsecurity from pg_tables
--   where schemaname = 'public' and tablename in ('subscriptions', 'billing_events')
--   order by tablename;
-- Deve listar: subscriptions e billing_events, ambas com rowsecurity = true.
-- ============================================================================
-- FIM DA MIGRAÇÃO v7.1 — nada aqui apaga dados nem recria tabelas.
-- ============================================================================
