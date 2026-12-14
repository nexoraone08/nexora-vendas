-- ============================================================================
-- NEXORA VENDAS — Migração de cobrança v8.7 (Etapa 4: anti-dupla-assinatura,
-- cancelamento garantido, worker com claim/morto, reconciliação real)
-- ----------------------------------------------------------------------------
-- ADITIVA e IDEMPOTENTE: só adiciona colunas/tabelas/índices e troca a
-- lista de status permitidos de billing_events (acrescenta 'morto').
-- Nada é apagado, nenhum dado é perdido, nenhuma RPC é criada.
-- Segurança v8.6 intacta: authenticated NÃO grava plano/cobrança;
-- checkout_sessions e billing_alerts são SÓ do service_role.
--
-- ORDEM (runbook): 1) esta migração -> 2) redeploy worker+scheduler ->
-- 3) redeploy checkout+billing+webhook -> 4) app. Rodar no projeto de
-- DESENVOLVIMENTO/sandbox primeiro, no SQL Editor, como consulta nova.
--
-- AVISO SANDBOX: os índices únicos parciais em profiles (um customer e
-- uma assinatura por conta) FALHAM se houver duplicados — por exemplo,
-- a mesma assinatura vinculada a duas contas nos testes antigos. Rode
-- primeiro as duas consultas de duplicados logo abaixo; se voltarem
-- linhas, pare e resolva os vínculos antes de continuar (não apague
-- dados sem conferir qual conta é a dona de verdade).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0) Conferência de duplicados (rodar e olhar o resultado ANTES do resto;
--    o esperado é NENHUMA linha nas duas consultas)
-- ----------------------------------------------------------------------------
select asaas_subscription_id, count(*) as contas
  from public.profiles
 where asaas_subscription_id is not null
 group by asaas_subscription_id
having count(*) > 1;

select asaas_customer_id, count(*) as contas
  from public.profiles
 where asaas_customer_id is not null
 group by asaas_customer_id
having count(*) > 1;

-- ----------------------------------------------------------------------------
-- 1) profiles: last_event_at (guarda fora-de-ordem viva) + únicos parciais
-- ----------------------------------------------------------------------------
alter table public.profiles
  add column if not exists last_event_at timestamptz;

comment on column public.profiles.last_event_at is
  'Maior event_date de evento Asaas já aplicado pelo worker (v8.7). Evento anterior é ignorado. O scheduler não toca este campo.';

-- Um customer e uma assinatura vinculados a no máximo uma conta.
drop index if exists public.profiles_asaas_customer_idx;
drop index if exists public.profiles_asaas_subscription_idx;
create unique index if not exists profiles_asaas_customer_unique
  on public.profiles (asaas_customer_id)
  where asaas_customer_id is not null;
create unique index if not exists profiles_asaas_subscription_unique
  on public.profiles (asaas_subscription_id)
  where asaas_subscription_id is not null;

-- Perfil novo continua nascendo gratuito e sem nenhum campo de cobrança
-- (inclui last_event_at) — reafirma a segurança v8.6.
drop policy if exists "profiles: criar o próprio gratuito" on public.profiles;
create policy "profiles: criar o próprio gratuito" on public.profiles
  for insert
  with check (
    id = auth.uid()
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

-- ----------------------------------------------------------------------------
-- 2) billing_events: status 'morto', claim/lease e índices da fila
-- ----------------------------------------------------------------------------
alter table public.billing_events
  add column if not exists claimed_at timestamptz,
  add column if not exists claim_token uuid,
  add column if not exists dead_letter_at timestamptz;

comment on column public.billing_events.claimed_at is
  'Quando o worker reivindicou o evento (lease de 10min; vencido é resgatável).';
comment on column public.billing_events.claim_token is
  'Token do claim atual; a marcação final só vale com o mesmo token.';
comment on column public.billing_events.dead_letter_at is
  'Quando o evento virou morto (teto de tentativas). Reprocesso manual zera attempts.';

-- Troca a lista de status: acrescenta 'morto' sem perder os existentes.
alter table public.billing_events
  drop constraint if exists billing_events_status_check;
alter table public.billing_events
  add constraint billing_events_status_check
  check (status in ('recebido', 'processando', 'processado', 'falhou', 'morto'));

drop index if exists public.billing_events_pending_idx;
create index if not exists billing_events_pending_idx
  on public.billing_events (status, next_retry_at)
  where status in ('recebido', 'falhou');
create index if not exists billing_events_lease_idx
  on public.billing_events (claimed_at)
  where status = 'processando';
create index if not exists billing_events_dead_idx
  on public.billing_events (dead_letter_at)
  where status = 'morto';

-- ----------------------------------------------------------------------------
-- 3) subscriptions: fila persistente de cancelamento (DELETE garantido)
-- ----------------------------------------------------------------------------
alter table public.subscriptions
  add column if not exists cancel_delete_attempts integer not null default 0,
  add column if not exists cancel_delete_next_retry_at timestamptz,
  add column if not exists cancel_delete_error text;

comment on column public.subscriptions.cancel_delete_next_retry_at is
  'Fila de DELETE na Asaas: quando tentar de novo (null = nada pendente). Só limpa com exclusão/inativa/404 confirmados.';

create index if not exists subscriptions_cancel_queue_idx
  on public.subscriptions (cancel_delete_next_retry_at)
  where cancel_delete_next_retry_at is not null;

-- ----------------------------------------------------------------------------
-- 4) checkout_sessions: trava anti-dupla-assinatura + intenção registrada
--    Um Checkout aberto por dono (índice único parcial). purpose
--    new/upgrade; replaces_subscription_id = assinatura que o upgrade
--    substitui. Histórico serve à resolução de dono e à reconciliação.
--    RLS ligado, SEM policy para authenticated: só service_role.
-- ----------------------------------------------------------------------------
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

-- A trava: no máximo UM checkout aberto por dono.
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
-- Sem policy para public/anon/authenticated de propósito: intenção de
-- checkout é dado do backend. Só service_role acessa (bypassa RLS).
revoke all on public.checkout_sessions from public, anon, authenticated;
grant select, insert, update, delete on public.checkout_sessions to service_role;

-- ----------------------------------------------------------------------------
-- 5) billing_alerts: alertas operacionais (extra ACTIVE, morto, DELETE
--    falhando, renovação após cancelamento, valor desconhecido...).
--    RLS ligado, só service_role.
-- ----------------------------------------------------------------------------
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

-- Reafirma os GRANTs de service_role das tabelas existentes (v7.6).
grant select, insert, update, delete on public.profiles to service_role;
grant select, insert, update, delete on public.subscriptions to service_role;
grant select, insert, update, delete on public.billing_events to service_role;

-- ----------------------------------------------------------------------------
-- 6) Verificações finais (olhar os resultados)
-- ----------------------------------------------------------------------------
-- Esperado: checkout_sessions e billing_alerts com rowsecurity = true,
-- junto das tabelas já existentes.
select tablename, rowsecurity
  from pg_tables
 where schemaname = 'public'
   and tablename in ('profiles', 'subscriptions', 'billing_events',
                     'checkout_sessions', 'billing_alerts')
 order by tablename;

-- Esperado: as colunas novas listadas.
select table_name, column_name
  from information_schema.columns
 where table_schema = 'public'
   and (
     (table_name = 'profiles' and column_name = 'last_event_at') or
     (table_name = 'billing_events' and column_name in
       ('claimed_at', 'claim_token', 'dead_letter_at')) or
     (table_name = 'subscriptions' and column_name like 'cancel_delete%') or
     (table_name = 'checkout_sessions' and column_name in
       ('purpose', 'replaces_subscription_id', 'asaas_checkout_id', 'status')) or
     (table_name = 'billing_alerts' and column_name in ('kind', 'message', 'resolved_at'))
   )
 order by table_name, column_name;

-- Esperado: os índices novos, incluindo os únicos parciais.
select indexname
  from pg_indexes
 where schemaname = 'public'
   and indexname in (
     'profiles_asaas_customer_unique',
     'profiles_asaas_subscription_unique',
     'checkout_sessions_one_open_per_owner',
     'billing_events_pending_idx',
     'billing_events_lease_idx',
     'billing_events_dead_idx',
     'subscriptions_cancel_queue_idx',
     'billing_alerts_open_idx'
   )
 order by indexname;

-- Esperado: NENHUMA linha (authenticated não tem grant nas tabelas novas).
select table_name, grantee, privilege_type
  from information_schema.role_table_grants
 where table_schema = 'public'
   and table_name in ('checkout_sessions', 'billing_alerts')
   and grantee in ('anon', 'authenticated', 'PUBLIC')
 order by table_name, grantee;

-- ============================================================================
-- FIM DA MIGRAÇÃO v8.7 — nada aqui apaga dados nem recria tabelas.
-- Próximos passos: redeploy worker+scheduler, depois checkout+billing+
-- webhook, depois o app (ver docs/NEXORA_Asaas_Runbook.md).
-- ============================================================================
