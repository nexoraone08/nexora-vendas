-- ============================================================================
-- NEXORA VENDAS — Migração Pix v8.9.0 (aditiva, idempotente)
-- ----------------------------------------------------------------------------
-- Rodar no Supabase de DESENVOLVIMENTO (sandbox) antes de testar o Pix.
-- Só ADICIONA colunas billing_type. Nada é apagado, nenhum dado é perdido.
-- CPF/CNPJ do pagador NÃO é gravado em nenhuma tabela: vai só para a Asaas.
-- ============================================================================

alter table public.profiles
  add column if not exists billing_type text
    check (billing_type is null or billing_type in ('CREDIT_CARD', 'PIX', 'BOLETO', 'UNDEFINED'));

alter table public.subscriptions
  add column if not exists billing_type text
    check (billing_type is null or billing_type in ('CREDIT_CARD', 'PIX', 'BOLETO', 'UNDEFINED'));

alter table public.checkout_sessions
  add column if not exists billing_type text
    check (billing_type is null or billing_type in ('CREDIT_CARD', 'PIX')),
  add column if not exists asaas_subscription_id text;

create index if not exists checkout_sessions_asaas_subscription_idx
  on public.checkout_sessions (asaas_subscription_id)
  where asaas_subscription_id is not null;

-- Conferência (deve listar as 4 colunas):
select table_name, column_name
from information_schema.columns
where table_schema = 'public'
  and column_name in ('billing_type', 'asaas_subscription_id')
  and table_name in ('profiles', 'subscriptions', 'checkout_sessions')
order by table_name, column_name;
