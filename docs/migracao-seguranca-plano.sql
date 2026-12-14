-- ============================================================================
-- NEXORA VENDAS — Migração de segurança do plano (v8.6, auditoria C1/C2)
-- "Fechar o cofre": usuário logado NÃO grava plano nem cobrança.
-- ----------------------------------------------------------------------------
-- Para o projeto JÁ EXISTENTE (desenvolvimento hoje, produção depois).
-- Pré-requisito: docs/supabase-schema.sql e docs/asaas-schema.sql já
-- aplicados (tabelas profiles/subscriptions/billing_events existem).
-- Como rodar: Supabase -> Editor SQL -> Nova consulta -> colar este arquivo
-- inteiro -> Executar. Pode rodar mais de uma vez (idempotente).
-- NÃO apaga dados, NÃO recria tabelas, NÃO muda plano de ninguém: só troca
-- políticas RLS e permissões (GRANTs). Quem já é Premium continua Premium.
-- Sem chaves/segredos neste arquivo.
--
-- O buraco que isto fecha:
--  * C1: policy for all + GRANT total em profiles permitia ao usuário
--    logado mudar o próprio plan para 'premium' com um PATCH direto.
--  * C2: idem em billing_events/subscriptions permitia inserir um
--    PAYMENT_CONFIRMED falso, assinatura falsa e apagar a auditoria.
--
-- Como fecha (mecanismo do Postgres/Supabase):
--  * RLS continua ligado e isolando contas (cada um só a própria linha).
--  * Policy de UPDATE não compara valor antigo x novo, então quem impede
--    mudar coluna sensível é o GRANT POR COLUNA: authenticated só tem
--    UPDATE de name/support_phone/support_message em profiles.
--  * INSERT em profiles só nas colunas seguras e a policy exige nascer
--    gratuito, sem datas e sem ids Asaas.
--  * billing_events/subscriptions: authenticated só SELECT das próprias
--    linhas; escrever é só service_role (Edge Functions).
--  * service_role (backend) mantém CRUD nas três tabelas: trial,
--    checkout, webhook, worker, billing e scheduler seguem funcionando.
--    O fallback antigo das funções com JWT do usuário continua lendo o
--    perfil, mas a ESCRITA de cobrança com JWT passa a ser recusada de
--    propósito (fail-closed): sem service_role, a função erra em vez de
--    abrir o cofre.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1) profiles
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
    and asaas_customer_id is null
    and asaas_subscription_id is null
    and asaas_checkout_id is null
  );

drop policy if exists "profiles: atualizar dados próprios" on public.profiles;
create policy "profiles: atualizar dados próprios" on public.profiles
  for update using (id = auth.uid()) with check (id = auth.uid());
-- Sem policy de DELETE para usuário comum.

revoke all on public.profiles from public, anon, authenticated;
grant select on public.profiles to authenticated;
grant insert (id, email, name, support_phone, support_message)
  on public.profiles to authenticated;
-- email SEM update: o worker resolve dono por profiles.email; trocar o
-- e-mail pelo app poderia desviar a ativação de um pagamento.
grant update (name, support_phone, support_message)
  on public.profiles to authenticated;
grant select, insert, update, delete on public.profiles to service_role;

-- ---------------------------------------------------------------------------
-- 2) subscriptions — só leitura das próprias; escrita só do backend
-- ---------------------------------------------------------------------------
alter table public.subscriptions enable row level security;

drop policy if exists "subscriptions: só as minhas" on public.subscriptions;
drop policy if exists "subscriptions: ler as minhas" on public.subscriptions;
create policy "subscriptions: ler as minhas" on public.subscriptions
  for select using (owner_id = auth.uid());

revoke all on public.subscriptions from public, anon, authenticated;
grant select on public.subscriptions to authenticated;
grant select, insert, update, delete on public.subscriptions to service_role;

-- ---------------------------------------------------------------------------
-- 3) billing_events — só leitura dos próprios; escrita só do backend
-- ---------------------------------------------------------------------------
alter table public.billing_events enable row level security;

drop policy if exists "billing_events: só os meus" on public.billing_events;
drop policy if exists "billing_events: ler os meus" on public.billing_events;
create policy "billing_events: ler os meus" on public.billing_events
  for select using (owner_id = auth.uid());

revoke all on public.billing_events from public, anon, authenticated;
grant select on public.billing_events to authenticated;
grant select, insert, update, delete on public.billing_events to service_role;

commit;

-- ---------------------------------------------------------------------------
-- 4) Verificação (o resultado aparece ao rodar o arquivo inteiro)
-- ---------------------------------------------------------------------------
-- Políticas: profiles deve ter select/insert/update (sem delete, sem all);
-- subscriptions e billing_events só select.
select tablename, policyname, cmd
from pg_policies
where schemaname = 'public'
  and tablename in ('profiles', 'subscriptions', 'billing_events')
order by tablename, cmd, policyname;

-- Permissões por coluna: authenticated NÃO pode ter INSERT/UPDATE em
-- plan, plan_status, datas, pending_plan nem ids Asaas; em
-- subscriptions/billing_events, authenticated só pode ter SELECT.
select table_name, column_name, privilege_type, grantee
from information_schema.column_privileges
where table_schema = 'public'
  and table_name in ('profiles', 'subscriptions', 'billing_events')
  and grantee in ('authenticated', 'anon', 'public')
order by table_name, grantee, privilege_type, column_name;

-- RLS ligado nas três:
select tablename, rowsecurity
from pg_tables
where schemaname = 'public'
  and tablename in ('profiles', 'subscriptions', 'billing_events')
order by tablename;

-- ---------------------------------------------------------------------------
-- 5) Reversão (SÓ em emergência; reabre o buraco C1/C2 — não usar em
--    produção). Descomentar e rodar apenas se algo legítimo quebrar e
--    for preciso voltar atrás enquanto se investiga:
-- ---------------------------------------------------------------------------
-- drop policy if exists "profiles: ler o próprio" on public.profiles;
-- drop policy if exists "profiles: criar o próprio gratuito" on public.profiles;
-- drop policy if exists "profiles: atualizar dados próprios" on public.profiles;
-- create policy "profiles: próprio usuário" on public.profiles
--   for all using (id = auth.uid()) with check (id = auth.uid());
-- grant select, insert, update, delete on public.profiles to authenticated;
-- drop policy if exists "subscriptions: ler as minhas" on public.subscriptions;
-- create policy "subscriptions: só as minhas" on public.subscriptions
--   for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
-- grant select, insert, update, delete on public.subscriptions to authenticated;
-- drop policy if exists "billing_events: ler os meus" on public.billing_events;
-- create policy "billing_events: só os meus" on public.billing_events
--   for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
-- grant select, insert, update, delete on public.billing_events to authenticated;
-- ============================================================================
-- FIM — nenhum dado foi apagado ou alterado por esta migração.
-- ============================================================================
