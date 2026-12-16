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
  updated_at timestamptz not null default now(),
  -- FK composta anti-referência cruzada (v8.8, auditoria A12).
  unique (id, owner_id)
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
  price_cents integer not null default 0
    constraint products_price_nonnegative check (price_cents >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id)
);
create index if not exists products_owner_id_idx on public.products (owner_id);

-- ---------------------------------------------------------------------------
-- Vendas
-- ---------------------------------------------------------------------------
create table if not exists public.sales (
  id uuid primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  client_id uuid not null,
  client_name text not null default '',
  product_id uuid,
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
  updated_at timestamptz not null default now(),
  unique (id, owner_id),
  constraint sales_values_nonnegative check (
    quantity > 0 and unit_price_cents >= 0 and total_cents >= 0
    and received_cents >= 0 and balance_cents >= 0
    and received_cents <= total_cents and balance_cents <= total_cents
  ),
  constraint sales_client_owner_fk
    foreign key (client_id, owner_id)
    references public.clients (id, owner_id) on delete restrict,
  constraint sales_product_owner_fk
    foreign key (product_id, owner_id)
    references public.products (id, owner_id) on delete restrict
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
  client_id uuid not null,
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
  updated_at timestamptz not null default now(),
  constraint receipts_values_nonnegative check (
    amount_cents >= 0 and coalesce(original_amount_cents, 0) >= 0
    and coalesce(credit_generated_cents, 0) >= 0
  ),
  constraint receipts_client_owner_fk
    foreign key (client_id, owner_id)
    references public.clients (id, owner_id) on delete restrict
);
create index if not exists receipts_owner_id_idx on public.receipts (owner_id);
create index if not exists receipts_owner_client_idx on public.receipts (owner_id, client_id);

-- ---------------------------------------------------------------------------
-- Créditos do cliente (pagamento excedente)
-- ---------------------------------------------------------------------------
create table if not exists public.credits (
  id uuid primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  client_id uuid not null,
  client_name text not null default '',
  amount_cents integer not null default 0,
  original_amount_cents integer not null default 0,
  source text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint credits_values_nonnegative check (
    amount_cents >= 0 and original_amount_cents >= 0
    and amount_cents <= original_amount_cents
  ),
  constraint credits_client_owner_fk
    foreign key (client_id, owner_id)
    references public.clients (id, owner_id) on delete restrict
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
  client_id uuid not null,
  client_name text not null default '',
  product_id uuid,
  description text not null default '',
  quantity numeric not null default 1,
  unit_price_cents integer not null default 0,
  total_cents integer not null default 0,
  order_date date,
  delivery_date date,
  status text not null default 'Pendente'
    check (status in ('Pendente', 'Em preparo', 'Pronto para entrega', 'Entregue', 'Cancelado')),
  notes text default '',
  -- Venda gerada pela encomenda (v8.8): impede venda duplicada.
  sale_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id),
  constraint orders_values_nonnegative check (
    quantity > 0 and unit_price_cents >= 0 and total_cents >= 0
  ),
  constraint orders_client_owner_fk
    foreign key (client_id, owner_id)
    references public.clients (id, owner_id) on delete restrict,
  constraint orders_product_owner_fk
    foreign key (product_id, owner_id)
    references public.products (id, owner_id) on delete restrict,
  constraint orders_sale_owner_fk
    foreign key (sale_id, owner_id)
    references public.sales (id, owner_id) on delete restrict
);
create index if not exists orders_owner_id_idx on public.orders (owner_id);
create index if not exists orders_owner_client_idx on public.orders (owner_id, client_id);

-- ---------------------------------------------------------------------------
-- Tombstones de exclusão (v8.8): exclusão num aparelho apaga no outro.
-- Edição mais nova que a exclusão vence (triggers abaixo).
-- ---------------------------------------------------------------------------
create table if not exists public.sync_tombstones (
  owner_id uuid not null references auth.users (id) on delete cascade,
  entity text not null
    check (entity in ('cliente', 'venda', 'recebimento', 'credito',
                      'produto', 'rota', 'encomenda')),
  entity_id uuid not null,
  deleted_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (owner_id, entity, entity_id)
);
create index if not exists sync_tombstones_owner_deleted_idx
  on public.sync_tombstones (owner_id, deleted_at);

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

-- Última edição vence + exclusões que propagam (v8.8): updated_at do
-- aparelho é respeitado; envio antigo não sobrescreve edição mais
-- nova; exclusão antiga não apaga edição mais nova; registro excluído
-- depois não ressuscita. profiles continua com set_updated_at acima.
create or replace function public.preserve_newer_tombstone()
returns trigger
language plpgsql
as $$
begin
  if new.deleted_at < old.deleted_at then
    new.deleted_at = old.deleted_at;
  end if;
  return new;
end;
$$;

drop trigger if exists sync_tombstones_preserve_newer on public.sync_tombstones;
create trigger sync_tombstones_preserve_newer
  before update on public.sync_tombstones
  for each row execute function public.preserve_newer_tombstone();

-- ----------------------------------------------------------------------------
-- 3) Última edição vence (updated_at do aparelho respeitado)
--    - UPDATE com updated_at mais antigo que o da nuvem: mantém a nuvem.
--    - INSERT de registro excluído depois (tombstone mais novo): não
--      ressuscita. Editar o registro (updated_at novo) ressuscita.
--    - DELETE com tombstone mais antigo que a última edição: não apaga.
--    profiles/cobrança NÃO usam estas funções (continuam como estavam).
-- ----------------------------------------------------------------------------
create or replace function public.business_entity_name(table_name text)
returns text
language sql
immutable
as $$
  select case table_name
    when 'clients' then 'cliente'
    when 'sales' then 'venda'
    when 'receipts' then 'recebimento'
    when 'credits' then 'credito'
    when 'products' then 'produto'
    when 'routes' then 'rota'
    when 'orders' then 'encomenda'
    else table_name
  end;
$$;

create or replace function public.preserve_newer_business_row()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    if exists (
      select 1 from public.sync_tombstones t
       where t.owner_id = new.owner_id
         and t.entity = public.business_entity_name(tg_table_name)
         and t.entity_id = new.id
         and t.deleted_at >= coalesce(new.updated_at, now())
    ) then
      return null; -- excluído depois desta versão: não ressuscita
    end if;
    if new.updated_at is null then
      new.updated_at = now();
    end if;
    return new;
  end if;
  -- UPDATE
  if new.updated_at is null then
    new.updated_at = now();
  elsif old.updated_at is not null and new.updated_at < old.updated_at then
    return old; -- envio antigo não sobrescreve edição mais nova
  end if;
  return new;
end;
$$;

create or replace function public.block_delete_if_newer_edit()
returns trigger
language plpgsql
as $$
begin
  if exists (
    select 1 from public.sync_tombstones t
     where t.owner_id = old.owner_id
       and t.entity = public.business_entity_name(tg_table_name)
       and t.entity_id = old.id
       and t.deleted_at < old.updated_at
  ) then
    return null; -- edição mais nova que a exclusão: mantém o registro
  end if;
  return old;
end;
$$;

-- Troca o trigger genérico de updated_at das tabelas de negócio pelo
-- de "última edição vence" e adiciona a guarda de exclusão.
do $$
declare
  t text;
begin
  foreach t in array array['clients','products','sales','receipts',
                           'credits','routes','orders']
  loop
    execute format('drop trigger if exists %I on public.%I',
                   t || '_set_updated_at', t);
    execute format('drop trigger if exists %I on public.%I',
                   t || '_preserve_newer', t);
    execute format(
      'create trigger %I before insert or update on public.%I '
      'for each row execute function public.preserve_newer_business_row()',
      t || '_preserve_newer', t);
    execute format('drop trigger if exists %I on public.%I',
                   t || '_block_stale_delete', t);
    execute format(
      'create trigger %I before delete on public.%I '
      'for each row execute function public.block_delete_if_newer_edit()',
      t || '_block_stale_delete', t);
  end loop;
end;
$$;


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
alter table public.sync_tombstones enable row level security;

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
    and email is not null
    and lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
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

drop policy if exists "sync_tombstones: só os meus" on public.sync_tombstones;
create policy "sync_tombstones: só os meus" on public.sync_tombstones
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
revoke all on public.sync_tombstones from public, anon;
grant select, insert, update, delete on public.sync_tombstones to authenticated;
grant select, insert, update, delete on public.sync_tombstones to service_role;

-- ---------------------------------------------------------------------------
-- Verificação rápida (rode depois de aplicar o arquivo):
--   select tablename from pg_tables
--   where schemaname = 'public'
--   order by tablename;
-- Deve listar: clients, credits, orders, products, profiles, receipts,
-- routes, sales, sync_tombstones.
-- ---------------------------------------------------------------------------
