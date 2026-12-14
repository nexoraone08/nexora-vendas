-- ============================================================================
-- NEXORA VENDAS — Esquema do banco na nuvem (Supabase / Postgres)
-- Versão v5a — preparação comercial. Arquivo só de estrutura: NÃO contém
-- chaves, senhas ou segredos. Para usar: crie o projeto no Supabase, abra
-- o SQL Editor e rode este arquivo. Depois configure as chaves do projeto
-- (URL e chave anônima) nas variáveis de ambiente do app — nunca no código.
--
-- Ideias centrais:
--  * Cada registro tem `owner_id` = id do vendedor logado (auth.users).
--    As políticas RLS garantem: cada vendedor só vê e só muda os SEUS dados.
--  * O `id` de cada registro é o mesmo UUID gerado no celular (crypto.randomUUID).
--    Na sincronização, o app envia com upsert por (owner_id, id): enviar a
--    mesma operação duas vezes não duplica nada (idempotência).
--  * Dinheiro é guardado em CENTAVOS inteiros (amount_cents): R$ 10,33 = 1033.
--    O app hoje guarda reais com vírgula; na migração, multiplique por 100.
--  * `updated_at` decide conflitos: na sincronização, a versão mais recente
--    vence (última escrita vence) e a versão antiga fica registrada no
--    histórico de correções, quando houver.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Perfil do vendedor (1 linha por usuário logado)
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  name text,
  plan text not null default 'gratuito'
    check (plan in ('gratuito', 'profissional', 'premium')),
  trial_ends_at timestamptz,
  -- Configuração de suporte via WhatsApp do vendedor (v6: antes só existia
  -- no LocalStorage, sem tabela). Opcional; vazio = padrão do app.
  support_phone text default '',
  support_message text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Clientes
-- ---------------------------------------------------------------------------
create table if not exists public.clients (
  id uuid primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  document text default '',
  phone text default '',
  address text default '',
  city text default '',
  locality text default '',
  notes text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists clients_owner_id_idx on public.clients (owner_id);
create index if not exists clients_owner_name_idx on public.clients (owner_id, name);

-- ---------------------------------------------------------------------------
-- Produtos (sem estoque nesta versão)
-- ---------------------------------------------------------------------------
create table if not exists public.products (
  id uuid primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  description text default '',
  price_cents integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists products_owner_id_idx on public.products (owner_id);

-- ---------------------------------------------------------------------------
-- Vendas
-- ---------------------------------------------------------------------------
create table if not exists public.sales (
  id uuid primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  client_id uuid not null references public.clients (id) on delete restrict,
  client_name text not null default '',
  product_id uuid references public.products (id) on delete set null,
  description text not null default '',
  quantity numeric not null default 1,
  unit_price_cents integer not null default 0,
  total_cents integer not null default 0,
  received_cents integer not null default 0,
  balance_cents integer not null default 0,
  payment_method text default '',
  status text not null default 'Pendente'
    check (status in ('Paga', 'Parcial', 'Pendente', 'Cancelada')),
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sales_owner_id_idx on public.sales (owner_id);
create index if not exists sales_owner_client_idx on public.sales (owner_id, client_id);
create index if not exists sales_owner_created_idx on public.sales (owner_id, created_at);

-- ---------------------------------------------------------------------------
-- Recebimentos (com alocações e histórico de correções em JSONB)
-- ---------------------------------------------------------------------------
create table if not exists public.receipts (
  id uuid primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  client_id uuid not null references public.clients (id) on delete restrict,
  client_name text not null default '',
  amount_cents integer not null default 0,
  method text default '',
  mode text default '',
  allocations jsonb not null default '[]'::jsonb,
  original_amount_cents integer,
  original_allocations jsonb,
  credit_generated_cents integer,
  corrections jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists receipts_owner_id_idx on public.receipts (owner_id);
create index if not exists receipts_owner_client_idx on public.receipts (owner_id, client_id);

-- ---------------------------------------------------------------------------
-- Créditos do cliente (pagamento excedente)
-- ---------------------------------------------------------------------------
create table if not exists public.credits (
  id uuid primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  client_id uuid not null references public.clients (id) on delete restrict,
  client_name text not null default '',
  amount_cents integer not null default 0,
  original_amount_cents integer not null default 0,
  source text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists credits_owner_client_idx on public.credits (owner_id, client_id);

-- ---------------------------------------------------------------------------
-- Rotas (visitas em JSONB: [{ clientId, status, doneAt }])
-- ---------------------------------------------------------------------------
create table if not exists public.routes (
  id uuid primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  city text default '',
  locality text default '',
  route_date date,
  visits jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists routes_owner_id_idx on public.routes (owner_id);

-- ---------------------------------------------------------------------------
-- Encomendas
-- ---------------------------------------------------------------------------
create table if not exists public.orders (
  id uuid primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  client_id uuid not null references public.clients (id) on delete restrict,
  client_name text not null default '',
  product_id uuid references public.products (id) on delete set null,
  description text not null default '',
  quantity numeric not null default 1,
  unit_price_cents integer not null default 0,
  total_cents integer not null default 0,
  order_date date,
  delivery_date date,
  status text not null default 'Pendente'
    check (status in ('Pendente', 'Em preparo', 'Pronto para entrega', 'Entregue', 'Cancelado')),
  notes text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists orders_owner_id_idx on public.orders (owner_id);
create index if not exists orders_owner_client_idx on public.orders (owner_id, client_id);

-- ---------------------------------------------------------------------------
-- updated_at automático
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists clients_set_updated_at on public.clients;
create trigger clients_set_updated_at
  before update on public.clients
  for each row execute function public.set_updated_at();

drop trigger if exists products_set_updated_at on public.products;
create trigger products_set_updated_at
  before update on public.products
  for each row execute function public.set_updated_at();

drop trigger if exists sales_set_updated_at on public.sales;
create trigger sales_set_updated_at
  before update on public.sales
  for each row execute function public.set_updated_at();

drop trigger if exists receipts_set_updated_at on public.receipts;
create trigger receipts_set_updated_at
  before update on public.receipts
  for each row execute function public.set_updated_at();

drop trigger if exists credits_set_updated_at on public.credits;
create trigger credits_set_updated_at
  before update on public.credits
  for each row execute function public.set_updated_at();

drop trigger if exists routes_set_updated_at on public.routes;
create trigger routes_set_updated_at
  before update on public.routes
  for each row execute function public.set_updated_at();

drop trigger if exists orders_set_updated_at on public.orders;
create trigger orders_set_updated_at
  before update on public.orders
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Segurança: Row Level Security (RLS)
-- Regra para TODAS as tabelas de dados: o vendedor só acessa linhas em que
-- owner_id é o id dele (auth.uid()). Sem isso, um vendedor poderia ver os
-- dados de outro. Em profiles, a linha é a do próprio usuário (id = uid).
-- IMPORTANTE: ative o RLS antes de colocar o app no ar. Sem RLS, qualquer
-- pessoa com a chave anônima leria todas as tabelas.
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.clients enable row level security;
alter table public.products enable row level security;
alter table public.sales enable row level security;
alter table public.receipts enable row level security;
alter table public.credits enable row level security;
alter table public.routes enable row level security;
alter table public.orders enable row level security;

-- profiles: SEGURANÇA DO PLANO (v8.6, auditoria C1). Políticas separadas
-- por operação + GRANT por coluna (ver bloco de GRANTs abaixo): o usuário
-- logado LÊ a própria linha, CRIA a própria linha já nascendo gratuita e
-- ATUALIZA só nome/suporte. Plano, status, datas e ids de cobrança só o
-- backend (service_role, Edge Functions) grava. Policy sozinha não
-- restringe coluna no UPDATE; quem restringe é o GRANT por coluna.
drop policy if exists "profiles: próprio usuário" on public.profiles;
drop policy if exists "profiles: ler o próprio" on public.profiles;
create policy "profiles: ler o próprio" on public.profiles
  for select
  using (id = auth.uid());
drop policy if exists "profiles: criar o próprio gratuito" on public.profiles;
create policy "profiles: criar o próprio gratuito" on public.profiles
  for insert
  with check (
    id = auth.uid()
    and plan = 'gratuito'
    and trial_ends_at is null
  );
drop policy if exists "profiles: atualizar dados próprios" on public.profiles;
create policy "profiles: atualizar dados próprios" on public.profiles
  for update
  using (id = auth.uid())
  with check (id = auth.uid());
-- Sem policy de DELETE: usuário comum não apaga o próprio perfil.

-- Demais tabelas: só as linhas do próprio vendedor.
drop policy if exists "clients: só os meus" on public.clients;
create policy "clients: só os meus" on public.clients
  for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists "products: só os meus" on public.products;
create policy "products: só os meus" on public.products
  for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists "sales: só as minhas" on public.sales;
create policy "sales: só as minhas" on public.sales
  for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists "receipts: só os meus" on public.receipts;
create policy "receipts: só os meus" on public.receipts
  for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists "credits: só os meus" on public.credits;
create policy "credits: só os meus" on public.credits
  for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists "routes: só as minhas" on public.routes;
create policy "routes: só as minhas" on public.routes
  for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists "orders: só as minhas" on public.orders;
create policy "orders: só as minhas" on public.orders
  for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Permissões (GRANT) para o usuário autenticado — v6.1
-- Sem estes GRANTs, as políticas RLS acima existem, mas o PostgREST /
-- usuário autenticado não tem privilégio de acesso às tabelas e recebe
-- "permission denied for table clients" (erro real encontrado em
-- 2026-12-11, ao sincronizar o primeiro cliente de teste: a fila ficava
-- com status "erro" e nada subia para a nuvem). O RLS sozinho não basta:
-- é preciso conceder SELECT/INSERT/UPDATE/DELETE ao papel
-- "authenticated" para que as políticas "só os meus" possam ser avaliadas.
-- Quem já rodou estes GRANTs manualmente no projeto atual não precisa
-- rodar nada de novo; este bloco só garante que projetos novos, ou uma
-- reinstalação do schema, já venham com as permissões certas.
-- ---------------------------------------------------------------------------
-- profiles: NUNCA grant total a authenticated (era o buraco C1: PATCH
-- direto mudava plan para premium). Revoga tudo e concede só o mínimo:
-- ler a própria linha (RLS), criar com id/email/nome/suporte e atualizar
-- só nome/suporte. email não tem UPDATE: a resolução de dono do worker
-- usa profiles.email, então ele não pode ser trocado pelo app.
revoke all on public.profiles from public, anon, authenticated;
grant select on public.profiles to authenticated;
grant insert (id, email, name, support_phone, support_message)
  on public.profiles to authenticated;
grant update (name, support_phone, support_message)
  on public.profiles to authenticated;
-- Backend (Edge Functions) continua com acesso total via service_role.
grant select, insert, update, delete on public.profiles to service_role;
grant select, insert, update, delete on public.clients to authenticated;
grant select, insert, update, delete on public.products to authenticated;
grant select, insert, update, delete on public.sales to authenticated;
grant select, insert, update, delete on public.receipts to authenticated;
grant select, insert, update, delete on public.credits to authenticated;
grant select, insert, update, delete on public.routes to authenticated;
grant select, insert, update, delete on public.orders to authenticated;

-- ---------------------------------------------------------------------------
-- Verificação rápida (rode depois de aplicar o arquivo):
--   select tablename from pg_tables
--   where schemaname = 'public'
--   order by tablename;
-- Deve listar: clients, credits, orders, products, profiles, receipts,
-- routes, sales.
-- ---------------------------------------------------------------------------
