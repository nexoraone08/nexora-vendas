-- ============================================================================
-- NEXORA VENDAS — Migração auditoria v8.10.1 (A1: e-mail do perfil)
-- ----------------------------------------------------------------------------
-- Rodar PRIMEIRO no Supabase de DESENVOLVIMENTO, testar, e só depois em
-- PRODUÇÃO, com aprovação. Idempotente: pode rodar de novo sem dano.
--
-- Problema (auditoria v8.10, A1): profiles.email podia ser qualquer
-- e-mail no INSERT (policy não amarrava ao JWT) e a reconciliação
-- adotava o customer da Asaas só por esse e-mail — e-mail forjado
-- podia adotar a assinatura de outro cliente.
--
-- Esta migração:
--  1. Corrige profiles.email divergente/nulo para o e-mail real de
--     auth.users (fonte da verdade). Não apaga nada, não mexe em plano.
--  2. Policy de INSERT passa a exigir email = e-mail do JWT.
--  3. Trigger de defesa em profundidade: INSERT ou UPDATE de email/id
--     com e-mail diferente do auth.users é recusado (vale também para
--     service_role; patch sem tocar em email não dispara).
--  4. Índice único parcial em lower(email): dois perfis não dividem o
--     mesmo e-mail.
-- A reconciliação também deixou de procurar customer por e-mail
-- (código v8.10.1, funções republicadas).
-- ============================================================================

begin;

-- 1) Corrige divergências existentes (inclui email nulo de contas antigas).
update public.profiles p
set email = u.email
from auth.users u
where u.id = p.id
  and u.email is not null
  and (p.email is null or lower(p.email) <> lower(u.email));

-- Se ainda houver e-mail duplicado entre perfis, para aqui e avisa:
-- resolver manualmente antes de criar o índice único (não apaga nada).
do $$
begin
  if exists (
    select 1
    from public.profiles
    where email is not null
    group by lower(email)
    having count(*) > 1
  ) then
    raise exception 'profiles com e-mail duplicado: conferir antes da migração v8.10.1';
  end if;
end $$;

-- 2) Policy de criação: nasce gratuito, sem vínculos e com o e-mail do JWT.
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

-- 3) Trigger: e-mail do perfil é sempre o e-mail autenticado.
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

-- 4) Um e-mail, um perfil.
create unique index if not exists profiles_email_unique
  on public.profiles (lower(email))
  where email is not null;

commit;

-- Conferência (deve listar 0 divergências e o índice criado):
select count(*) as perfis_com_email_divergente
from public.profiles p
join auth.users u on u.id = p.id
where p.email is null or lower(p.email) <> lower(u.email);

select indexname
from pg_indexes
where schemaname = 'public' and indexname = 'profiles_email_unique';
