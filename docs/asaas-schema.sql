-- ============================================================================
-- NEXORA VENDAS — Migração de cobrança com Asaas (v7.1 + v8.7)
-- ----------------------------------------------------------------------------
-- Arquivo SÓ de estrutura: NÃO contém chaves, senhas ou segredos.
-- Para usar: crie o projeto no Supabase de DESENVOLVIMENTO, abra o SQL
-- Editor e rode este arquivo DEPOIS de docs/supabase-schema.sql (v6.1).
-- É uma MIGRAÇÃO: só ADICIONA colunas/tabelas (alter table / create table
-- if not exists). Nada é recriado, nada é apagado, nenhum dado é perdido.
--
-- O que este arquivo cria:
--  * Colunas novas em profiles (cobrança Asaas) — ver §2.2 do plano v7.1.
--  * Tabela subscriptions (uma linha por assinatura Asaas + fila de
--    DELETE garantido cancel_delete_*, v8.7).
--  * Tabela billing_events (idempotência + auditoria + FILA PERSISTENTE
--    do webhook, correção C1; claim/lease/morto na v8.7).
--  * Tabela checkout_sessions (trava anti-dupla-assinatura, v8.7).
--  * Tabela billing_alerts (alertas operacionais, v8.7).
-- Banco já existente: rodar docs/migracao-cobranca-v8-7.sql (aditiva).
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
  add column if not exists last_transition_at timestamptz,
  -- v8.7: maior event_date já aplicado (guarda fora-de-ordem viva;
  -- o scheduler não toca este campo).
  add column if not exists last_event_at timestamptz;
-- trial_ends_at JÁ EXISTE na v6.1 e passa a ser preenchido no trial.
-- plan (gratuito/profissional/premium) JÁ EXISTE e continua sendo o plano
-- efetivo. NÃO há coluna de CPF/CNPJ (correção C3).

-- v8.7: um customer e uma assinatura vinculados a no máximo uma conta.
create unique index if not exists profiles_asaas_customer_unique
  on public.profiles (asaas_customer_id)
  where asaas_customer_id is not null;
create unique index if not exists profiles_asaas_subscription_unique
  on public.profiles (asaas_subscription_id)
  where asaas_subscription_id is not null;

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
  -- v8.7: fila persistente de DELETE na Asaas (cancelamento garantido;
  -- só limpa com exclusão/inativa/404 confirmados).
  cancel_delete_attempts integer not null default 0,
  cancel_delete_next_retry_at timestamptz,
  cancel_delete_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists subscriptions_owner_idx on public.subscriptions (owner_id);
create index if not exists subscriptions_cancel_queue_idx
  on public.subscriptions (cancel_delete_next_retry_at)
  where cancel_delete_next_retry_at is not null;

-- Trigger updated_at (mesmo padrão da v6.1).
drop trigger if exists subscriptions_set_updated_at on public.subscriptions;
create trigger subscriptions_set_updated_at
  before update on public.subscriptions
  for each row execute function public.set_updated_at();

alter table public.subscriptions enable row level security;
-- SEGURANÇA (v8.6, auditoria C2): usuário comum só LÊ as próprias
-- assinaturas. Criar/alterar/apagar assinatura é só do backend
-- (service_role); antes, policy for all + CRUD permitiam assinatura falsa.
drop policy if exists "subscriptions: só as minhas" on public.subscriptions;
drop policy if exists "subscriptions: ler as minhas" on public.subscriptions;
create policy "subscriptions: ler as minhas" on public.subscriptions
  for select using (owner_id = auth.uid());

revoke all on public.subscriptions from public, anon, authenticated;
grant select on public.subscriptions to authenticated;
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
    check (status in ('recebido', 'processando', 'processado', 'falhou', 'morto')),
  attempts integer not null default 0,
  next_retry_at timestamptz,
  processed_at timestamptz,
  processing_error text,
  event_date timestamptz,
  -- v8.7: claim atômico do worker (lease de 10min) + dead-letter.
  claimed_at timestamptz,
  claim_token uuid,
  dead_letter_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists billing_events_owner_idx on public.billing_events (owner_id);
create index if not exists billing_events_event_idx on public.billing_events (event);
create index if not exists billing_events_pending_idx on public.billing_events (status, next_retry_at)
  where status in ('recebido', 'falhou');
create index if not exists billing_events_lease_idx
  on public.billing_events (claimed_at)
  where status = 'processando';
create index if not exists billing_events_dead_idx
  on public.billing_events (dead_letter_at)
  where status = 'morto';

alter table public.billing_events enable row level security;
-- SEGURANÇA (v8.6, auditoria C2): usuário comum só LÊ os próprios eventos.
-- Inserir PAYMENT_CONFIRMED falso, alterar ou apagar a auditoria/fila é
-- só do backend (service_role: webhook/worker).
drop policy if exists "billing_events: só os meus" on public.billing_events;
drop policy if exists "billing_events: ler os meus" on public.billing_events;
create policy "billing_events: ler os meus" on public.billing_events
  for select using (owner_id = auth.uid());

revoke all on public.billing_events from public, anon, authenticated;
grant select on public.billing_events to authenticated;
-- v7.6: idem subscriptions — sem este GRANT o asaas-webhook não grava o
-- evento e responde 500 "permission denied for table billing_events".
grant select, insert, update, delete on public.billing_events to service_role;
-- v7.6: profiles também é lido/escrito pelas Edge Functions via
-- service_role (plano, vínculos Asaas, trial, carência, cancelamento).
grant select, insert, update, delete on public.profiles to service_role;


-- ---------------------------------------------------------------------------
-- 3b) checkout_sessions + billing_alerts (v8.7) — SÓ service_role.
-- checkout_sessions: trava de um Checkout aberto por dono (índice único
-- parcial) + intenção registrada (purpose new/upgrade,
-- replaces_subscription_id). billing_alerts: alertas operacionais.
-- RLS ligado e NENHUMA policy para authenticated de propósito.
-- ---------------------------------------------------------------------------
create table if not exists public.checkout_sessions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  plan text not null check (plan in ('profissional', 'premium')),
  purpose text not null default 'new' check (purpose in ('new', 'upgrade')),
  replaces_subscription_id text,
  asaas_checkout_id text unique,
  asaas_customer_id text,
  checkout_url text,
  status text not null default 'aberto'
    check (status in ('aberto', 'pago', 'cancelado', 'expirado', 'substituido', 'falhou')),
  expires_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists checkout_sessions_one_open_per_owner
  on public.checkout_sessions (owner_id)
  where status = 'aberto';
create index if not exists checkout_sessions_owner_idx
  on public.checkout_sessions (owner_id, created_at desc);
create index if not exists checkout_sessions_open_expiry_idx
  on public.checkout_sessions (expires_at)
  where status = 'aberto';
drop trigger if exists checkout_sessions_set_updated_at on public.checkout_sessions;
create trigger checkout_sessions_set_updated_at
  before update on public.checkout_sessions
  for each row execute function public.set_updated_at();
alter table public.checkout_sessions enable row level security;
revoke all on public.checkout_sessions from public, anon, authenticated;
grant select, insert, update, delete on public.checkout_sessions to service_role;

create table if not exists public.billing_alerts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references auth.users (id) on delete cascade,
  kind text not null,
  message text not null,
  payload jsonb not null default '{}'::jsonb,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists billing_alerts_open_idx
  on public.billing_alerts (created_at desc)
  where resolved_at is null;
create index if not exists billing_alerts_owner_idx
  on public.billing_alerts (owner_id, created_at desc);
create index if not exists billing_alerts_kind_idx
  on public.billing_alerts (kind, created_at desc);
alter table public.billing_alerts enable row level security;
revoke all on public.billing_alerts from public, anon, authenticated;
grant select, insert, update, delete on public.billing_alerts to service_role;

-- ---------------------------------------------------------------------------
-- 4) SEGURANÇA DO PLANO em profiles (v8.6, auditoria C1)
-- Reafirma o fechamento com as colunas de cobrança já criadas, mesmo que
-- o supabase-schema.sql aplicado antes seja uma versão antiga com grant
-- total. Usuário logado: lê a própria linha, cria nascendo gratuito e
-- atualiza só nome/suporte. Plano/status/datas/ids Asaas: só service_role
-- (trial, checkout, webhook, worker, billing e scheduler).
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
drop policy if exists "profiles: próprio usuário" on public.profiles;
drop policy if exists "profiles: ler o próprio" on public.profiles;
create policy "profiles: ler o próprio" on public.profiles
  for select using (id = auth.uid());
drop policy if exists "profiles: criar o próprio gratuito" on public.profiles;
create policy "profiles: criar o próprio gratuito" on public.profiles
  for insert
  with check (
    id = auth.uid()
    and email is not null
    and lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    and plan = 'gratuito'
    and plan_status = 'gratuito'
    and trial_started_at is null
    and trial_ends_at is null
    and current_period_start is null
    and current_period_end is null
    and next_due_date is null
    and cancel_at_period_end = false
    and cancel_scheduled_at is null
    and grace_ends_at is null
    and pending_plan is null
    and last_payment_at is null
    and last_transition_at is null
    and last_event_at is null
    and asaas_customer_id is null
    and asaas_subscription_id is null
    and asaas_checkout_id is null
  );
drop policy if exists "profiles: atualizar dados próprios" on public.profiles;
create policy "profiles: atualizar dados próprios" on public.profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

revoke all on public.profiles from public, anon, authenticated;
grant select on public.profiles to authenticated;
grant insert (id, email, name, support_phone, support_message)
  on public.profiles to authenticated;
grant update (name, support_phone, support_message)
  on public.profiles to authenticated;
grant select, insert, update, delete on public.profiles to service_role;

-- E-mail do perfil = e-mail autenticado (v8.10.1, auditoria A1):
-- trigger de defesa em profundidade + um e-mail por perfil.
create or replace function public.enforce_profile_email_matches_auth()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  auth_email text;
begin
  select u.email into auth_email from auth.users u where u.id = new.id;
  if auth_email is not null
     and (new.email is null or lower(new.email) <> lower(auth_email)) then
    raise exception 'profiles.email deve ser o e-mail da conta autenticada';
  end if;
  return new;
end;
$$;
drop trigger if exists profiles_email_matches_auth on public.profiles;
create trigger profiles_email_matches_auth
  before insert or update of id, email on public.profiles
  for each row execute function public.enforce_profile_email_matches_auth();
create unique index if not exists profiles_email_unique
  on public.profiles (lower(email))
  where email is not null;

-- ---------------------------------------------------------------------------
-- 5) Verificação rápida (rode depois de aplicar a migração)
-- ---------------------------------------------------------------------------
-- select column_name from information_schema.columns
--   where table_schema = 'public' and table_name = 'profiles'
--   and column_name like '%asaas%' or column_name like '%plan%'
--   or column_name in ('trial_started_at', 'last_payment_at', 'grace_ends_at',
--     'pending_plan', 'last_transition_at', 'current_period_end', 'next_due_date')
--   order by column_name;
--
-- select tablename, rowsecurity from pg_tables
--   where schemaname = 'public' and tablename in ('subscriptions', 'billing_events',
--     'checkout_sessions', 'billing_alerts')
--   order by tablename;
-- Deve listar as quatro tabelas, todas com rowsecurity = true.
-- ============================================================================
-- FIM DA MIGRAÇÃO v7.1+v8.7 — nada aqui apaga dados nem recria tabelas.
-- ============================================================================
