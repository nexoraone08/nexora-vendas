-- ============================================================================
-- NEXORA VENDAS — Migração de produto v8.8 (Etapa 6: sync entre aparelhos,
-- exclusões que propagam, FK composta anti-referência cruzada, checks)
-- ----------------------------------------------------------------------------
-- ADITIVA e IDEMPOTENTE: adiciona coluna, tabela de tombstones, índices
-- únicos, FKs compostas, checks de valores e triggers de "última edição
-- vence". Nada é apagado, nenhum dado é perdido, nenhuma RPC é criada.
-- Segurança v8.6/v8.7 intacta: plano/cobrança continuam só do backend;
-- sync_tombstones é do próprio dono (RLS owner_id = auth.uid()).
--
-- ORDEM RECOMENDADA: rodar esta migração no Supabase de
-- DESENVOLVIMENTO/sandbox ANTES de atualizar o app para a v8.8.
-- (O app tolera a tabela/coluna ausentes sem travar a fila, mas as
-- exclusões só propagam entre aparelhos depois desta migração.)
--
-- O QUE MUDA, EM PORTUGUÊS CLARO:
-- 1) orders.sale_id: venda gerada pela encomenda (impede duplicar).
-- 2) sync_tombstones: registro de exclusões, para apagar no outro
--    aparelho também. Edição mais nova que a exclusão vence.
-- 3) FK composta (client_id, owner_id) etc.: venda/recebimento/crédito/
--    encomenda só podem apontar para cliente/produto/venda DO MESMO
--    dono (auditoria A12). Produto/venda vinculados passam a bloquear
--    a exclusão (restrict) em vez de anular a referência.
-- 4) Checks: dinheiro/quantidade negativos são recusados pelo banco.
--    Se já houver linha violando, o check entra como NOT VALID (vale
--    para gravações novas) e a verificação no fim lista o problema.
-- 5) updated_at do aparelho é respeitado (última edição vence): envio
--    antigo não sobrescreve edição mais nova já na nuvem, e exclusão
--    antiga não apaga edição mais nova.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0) Conferências prévias (olhar o resultado; o esperado é NENHUMA linha)
--    Referência cruzada entre contas e valores negativos já existentes.
-- ----------------------------------------------------------------------------
select 'sales.client_id de outro dono' as problema, count(*) as linhas
  from public.sales s join public.clients c on c.id = s.client_id
 where c.owner_id <> s.owner_id
union all
select 'receipts.client_id de outro dono', count(*)
  from public.receipts r join public.clients c on c.id = r.client_id
 where c.owner_id <> r.owner_id
union all
select 'credits.client_id de outro dono', count(*)
  from public.credits cr join public.clients c on c.id = cr.client_id
 where c.owner_id <> cr.owner_id
union all
select 'orders.client_id de outro dono', count(*)
  from public.orders o join public.clients c on c.id = o.client_id
 where c.owner_id <> o.owner_id
union all
select 'sales.product_id de outro dono', count(*)
  from public.sales s join public.products p on p.id = s.product_id
 where p.owner_id <> s.owner_id
union all
select 'orders.product_id de outro dono', count(*)
  from public.orders o join public.products p on p.id = o.product_id
 where p.owner_id <> o.owner_id;

select 'valores negativos' as problema,
       (select count(*) from public.products where price_cents < 0)
     + (select count(*) from public.sales
         where quantity <= 0 or unit_price_cents < 0 or total_cents < 0
            or received_cents < 0 or balance_cents < 0
            or received_cents > total_cents or balance_cents > total_cents)
     + (select count(*) from public.receipts
         where amount_cents < 0
            or coalesce(original_amount_cents, 0) < 0
            or coalesce(credit_generated_cents, 0) < 0)
     + (select count(*) from public.credits
         where amount_cents < 0 or original_amount_cents < 0
            or amount_cents > original_amount_cents)
     + (select count(*) from public.orders
         where quantity <= 0 or unit_price_cents < 0 or total_cents < 0)
       as linhas;

-- ----------------------------------------------------------------------------
-- 1) Encomenda vinculada à venda gerada (anti-duplicação)
-- ----------------------------------------------------------------------------
alter table public.orders
  add column if not exists sale_id uuid;

comment on column public.orders.sale_id is
  'Venda gerada por esta encomenda (v8.8). Preenchido = não gerar outra venda.';

-- ----------------------------------------------------------------------------
-- 2) Tombstones de exclusão (sync entre aparelhos)
-- ----------------------------------------------------------------------------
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

alter table public.sync_tombstones enable row level security;

drop policy if exists "sync_tombstones: só os meus" on public.sync_tombstones;
create policy "sync_tombstones: só os meus" on public.sync_tombstones
  for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

revoke all on public.sync_tombstones from public, anon;
grant select, insert, update, delete on public.sync_tombstones to authenticated;
grant select, insert, update, delete on public.sync_tombstones to service_role;

-- Tombstone nunca volta no tempo: exclusão repetida fora de ordem
-- mantém a data de exclusão mais recente.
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

-- ----------------------------------------------------------------------------
-- 4) Checks de valores não-negativos (auditoria, seção 5 item 4)
--    Linha antiga violando não trava a migração: o check entra NOT
--    VALID (recusa gravação nova errada) e a verificação final mostra.
-- ----------------------------------------------------------------------------
do $$
declare
  item record;
  violations bigint;
begin
  for item in
    select * from (values
      ('products', 'products_price_nonnegative',
       'price_cents >= 0',
       'select count(*) from public.products where price_cents < 0'),
      ('sales', 'sales_values_nonnegative',
       'quantity > 0 and unit_price_cents >= 0 and total_cents >= 0 '
       'and received_cents >= 0 and balance_cents >= 0 '
       'and received_cents <= total_cents and balance_cents <= total_cents',
       'select count(*) from public.sales where quantity <= 0 '
       'or unit_price_cents < 0 or total_cents < 0 or received_cents < 0 '
       'or balance_cents < 0 or received_cents > total_cents '
       'or balance_cents > total_cents'),
      ('receipts', 'receipts_values_nonnegative',
       'amount_cents >= 0 and coalesce(original_amount_cents, 0) >= 0 '
       'and coalesce(credit_generated_cents, 0) >= 0',
       'select count(*) from public.receipts where amount_cents < 0 '
       'or coalesce(original_amount_cents, 0) < 0 '
       'or coalesce(credit_generated_cents, 0) < 0'),
      ('credits', 'credits_values_nonnegative',
       'amount_cents >= 0 and original_amount_cents >= 0 '
       'and amount_cents <= original_amount_cents',
       'select count(*) from public.credits where amount_cents < 0 '
       'or original_amount_cents < 0 '
       'or amount_cents > original_amount_cents'),
      ('orders', 'orders_values_nonnegative',
       'quantity > 0 and unit_price_cents >= 0 and total_cents >= 0',
       'select count(*) from public.orders where quantity <= 0 '
       'or unit_price_cents < 0 or total_cents < 0')
    ) as checks(table_name, constraint_name, expression, violation_query)
  loop
    if exists (
      select 1 from pg_constraint
       where conname = item.constraint_name
         and conrelid = ('public.' || item.table_name)::regclass
    ) then
      continue;
    end if;
    execute item.violation_query into violations;
    if violations > 0 then
      execute format(
        'alter table public.%I add constraint %I check (%s) not valid',
        item.table_name, item.constraint_name, item.expression);
      raise notice 'Check % entrou NOT VALID: % linha(s) antiga(s) violando. Corrija e rode: alter table public.% validate constraint %;',
        item.constraint_name, violations, item.table_name, item.constraint_name;
    else
      execute format(
        'alter table public.%I add constraint %I check (%s)',
        item.table_name, item.constraint_name, item.expression);
    end if;
  end loop;
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) FK composta anti-referência cruzada (auditoria A12)
--    Primeiro confere: se houver referência para registro de outro
--    dono, PARA com erro claro e não mexe em nenhuma FK. Corrija os
--    vínculos (ou apague os registros errados) e rode de novo — a
--    migração é idempotente e as seções anteriores já terão entrado.
-- ----------------------------------------------------------------------------
create unique index if not exists clients_id_owner_unique
  on public.clients (id, owner_id);
create unique index if not exists products_id_owner_unique
  on public.products (id, owner_id);
create unique index if not exists sales_id_owner_unique
  on public.sales (id, owner_id);
create unique index if not exists orders_id_owner_unique
  on public.orders (id, owner_id);

do $$
declare
  cross_rows bigint;
begin
  select
      (select count(*) from public.sales s
         join public.clients c on c.id = s.client_id
        where c.owner_id <> s.owner_id)
    + (select count(*) from public.receipts r
         join public.clients c on c.id = r.client_id
        where c.owner_id <> r.owner_id)
    + (select count(*) from public.credits cr
         join public.clients c on c.id = cr.client_id
        where c.owner_id <> cr.owner_id)
    + (select count(*) from public.orders o
         join public.clients c on c.id = o.client_id
        where c.owner_id <> o.owner_id)
    + (select count(*) from public.sales s
         join public.products p on p.id = s.product_id
        where p.owner_id <> s.owner_id)
    + (select count(*) from public.orders o
         join public.products p on p.id = o.product_id
        where p.owner_id <> o.owner_id)
    + (select count(*) from public.orders o
         join public.sales s on s.id = o.sale_id
        where s.owner_id <> o.owner_id)
  into cross_rows;

  if cross_rows > 0 then
    raise exception
      'Migração v8.8 interrompida na FK composta: % referência(s) para registro de outro dono. Corrija os vínculos listados na conferência inicial e rode a migração de novo (nada foi apagado).',
      cross_rows;
  end if;

  -- Vendas -> cliente/produto do mesmo dono.
  alter table public.sales drop constraint if exists sales_client_id_fkey;
  if not exists (select 1 from pg_constraint where conname = 'sales_client_owner_fk') then
    alter table public.sales
      add constraint sales_client_owner_fk
      foreign key (client_id, owner_id)
      references public.clients (id, owner_id) on delete restrict;
  end if;
  alter table public.sales drop constraint if exists sales_product_id_fkey;
  if not exists (select 1 from pg_constraint where conname = 'sales_product_owner_fk') then
    alter table public.sales
      add constraint sales_product_owner_fk
      foreign key (product_id, owner_id)
      references public.products (id, owner_id) on delete restrict;
  end if;

  -- Recebimentos e créditos -> cliente do mesmo dono.
  alter table public.receipts drop constraint if exists receipts_client_id_fkey;
  if not exists (select 1 from pg_constraint where conname = 'receipts_client_owner_fk') then
    alter table public.receipts
      add constraint receipts_client_owner_fk
      foreign key (client_id, owner_id)
      references public.clients (id, owner_id) on delete restrict;
  end if;
  alter table public.credits drop constraint if exists credits_client_id_fkey;
  if not exists (select 1 from pg_constraint where conname = 'credits_client_owner_fk') then
    alter table public.credits
      add constraint credits_client_owner_fk
      foreign key (client_id, owner_id)
      references public.clients (id, owner_id) on delete restrict;
  end if;

  -- Encomendas -> cliente/produto/venda do mesmo dono.
  alter table public.orders drop constraint if exists orders_client_id_fkey;
  if not exists (select 1 from pg_constraint where conname = 'orders_client_owner_fk') then
    alter table public.orders
      add constraint orders_client_owner_fk
      foreign key (client_id, owner_id)
      references public.clients (id, owner_id) on delete restrict;
  end if;
  alter table public.orders drop constraint if exists orders_product_id_fkey;
  if not exists (select 1 from pg_constraint where conname = 'orders_product_owner_fk') then
    alter table public.orders
      add constraint orders_product_owner_fk
      foreign key (product_id, owner_id)
      references public.products (id, owner_id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'orders_sale_owner_fk') then
    alter table public.orders
      add constraint orders_sale_owner_fk
      foreign key (sale_id, owner_id)
      references public.sales (id, owner_id) on delete restrict;
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- 6) Verificações finais (olhar os resultados)
-- ----------------------------------------------------------------------------
-- Esperado: sync_tombstones com rowsecurity = true.
select tablename, rowsecurity
  from pg_tables
 where schemaname = 'public' and tablename = 'sync_tombstones';

-- Esperado: as 7 FKs compostas listadas.
select conname
  from pg_constraint
 where conname in (
   'sales_client_owner_fk', 'sales_product_owner_fk',
   'receipts_client_owner_fk', 'credits_client_owner_fk',
   'orders_client_owner_fk', 'orders_product_owner_fk',
   'orders_sale_owner_fk'
 )
 order by conname;

-- Esperado: os 5 checks; convalidated = false indica linha antiga
-- violando (corrigir e validar com o comando do aviso da seção 4).
select conname, convalidated
  from pg_constraint
 where conname in (
   'products_price_nonnegative', 'sales_values_nonnegative',
   'receipts_values_nonnegative', 'credits_values_nonnegative',
   'orders_values_nonnegative'
 )
 order by conname;

-- Esperado: orders.sale_id presente.
select table_name, column_name
  from information_schema.columns
 where table_schema = 'public'
   and table_name = 'orders' and column_name = 'sale_id';

-- ============================================================================
-- FIM DA MIGRAÇÃO v8.8 — nada aqui apaga dados nem recria tabelas.
-- Próximo passo: atualizar o app para a v8.8 e testar com dois
-- aparelhos/navegadores na mesma conta (editar, excluir, receber).
-- Nenhuma Edge Function muda nesta etapa: não precisa redeployar.
-- ============================================================================
