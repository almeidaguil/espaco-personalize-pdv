begin;

create extension if not exists pgtap with schema extensions;

select extensions.plan(19);

select extensions.has_view(
  'public',
  'stock_balances',
  'stock balances are exposed as a view'
);
select extensions.has_column(
  'public',
  'stock_balances',
  'product_id',
  'stock balances identify the product'
);
select extensions.has_column(
  'public',
  'stock_balances',
  'quantity_on_hand',
  'stock balances expose quantity on hand'
);
select extensions.col_type_is(
  'public',
  'stock_balances',
  'quantity_on_hand',
  'bigint',
  'stock balance aggregation preserves bigint precision'
);
select extensions.ok(
  coalesce(
    (
      select classes.reloptions @> array['security_invoker=true']
      from pg_catalog.pg_class as classes
      where classes.oid = to_regclass('public.stock_balances')
    ),
    false
  ),
  'stock balances execute with invoker privileges'
);
select extensions.ok(
  has_table_privilege('authenticated', 'public.stock_balances', 'SELECT'),
  'authenticated users can read stock balances'
);
select extensions.ok(
  not has_table_privilege('anon', 'public.stock_balances', 'SELECT'),
  'anonymous users cannot read stock balances'
);
select extensions.ok(
  not has_table_privilege('public', 'public.stock_balances', 'SELECT'),
  'PUBLIC cannot read stock balances'
);

select extensions.ok(
  to_regprocedure(
    'public.record_stock_adjustment_v1(uuid,uuid,public.stock_movement_type,integer)'
  ) is not null,
  'the atomic stock adjustment RPC exists'
);
select extensions.is(
  pg_get_function_result(
    'public.record_stock_adjustment_v1(uuid,uuid,public.stock_movement_type,integer)'::regprocedure
  ),
  'uuid',
  'the adjustment RPC returns the movement identifier'
);
select extensions.is(
  (
    select procedures.prosecdef
    from pg_catalog.pg_proc as procedures
    where procedures.oid =
      'public.record_stock_adjustment_v1(uuid,uuid,public.stock_movement_type,integer)'::regprocedure
  ),
  false,
  'the adjustment RPC is security invoker'
);
select extensions.ok(
  has_function_privilege(
    'authenticated',
    'public.record_stock_adjustment_v1(uuid,uuid,public.stock_movement_type,integer)',
    'EXECUTE'
  ),
  'authenticated users can request stock adjustments'
);
select extensions.ok(
  not has_function_privilege(
    'anon',
    'public.record_stock_adjustment_v1(uuid,uuid,public.stock_movement_type,integer)',
    'EXECUTE'
  ),
  'anonymous users cannot adjust stock'
);
select extensions.ok(
  not has_function_privilege(
    'public',
    'public.record_stock_adjustment_v1(uuid,uuid,public.stock_movement_type,integer)',
    'EXECUTE'
  ),
  'PUBLIC cannot adjust stock'
);

insert into public.products (id, name, price_in_cents)
values
  ('81200000-0000-4000-8000-000000000001', 'Scale balance product', 1000),
  ('81200000-0000-4000-8000-000000000002', 'Zero balance product', 1000);

insert into public.stock_movements (
  id,
  product_id,
  type,
  quantity_change,
  created_at
)
values (
  '81200000-0000-4000-8000-000000000003',
  '81200000-0000-4000-8000-000000000001',
  'initial_adjustment',
  2000,
  '2026-01-01T00:00:00Z'
);

insert into public.stock_movements (
  id,
  product_id,
  type,
  quantity_change,
  created_at
)
select
  ('8120' || lpad(series::text, 4, '0') || '-0000-4000-8000-000000000004')::uuid,
  '81200000-0000-4000-8000-000000000001'::uuid,
  'manual_adjustment'::public.stock_movement_type,
  -1,
  '2026-01-02T00:00:00Z'::timestamptz + (series || ' seconds')::interval
from generate_series(1, 1000) as series;

select extensions.is(
  (
    select quantity_on_hand
    from public.stock_balances
    where product_id = '81200000-0000-4000-8000-000000000001'
  ),
  1000::bigint,
  'the balance includes all movements beyond the REST row limit'
);
select extensions.is(
  (
    select count(*)
    from public.stock_balances
    where product_id = '81200000-0000-4000-8000-000000000002'
  ),
  0::bigint,
  'a product without movements has no projection row'
);

insert into auth.users (
  instance_id,
  id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  raw_app_meta_data,
  raw_user_meta_data,
  created_at,
  updated_at
)
values (
  '00000000-0000-0000-0000-000000000000',
  '81200000-0000-4000-8000-000000000010',
  'authenticated',
  'authenticated',
  'stock-balance-admin@local.invalid',
  '',
  now(),
  '{}',
  '{"full_name":"Stock balance admin"}',
  now(),
  now()
);

update public.profiles
set role = 'admin'
where id = '81200000-0000-4000-8000-000000000010';

select set_config(
  'request.jwt.claim.sub',
  '81200000-0000-4000-8000-000000000010',
  true
);

select extensions.is(
  public.record_stock_adjustment_v1(
    '81200000-0000-4000-8000-000000000011',
    '81200000-0000-4000-8000-000000000001',
    'manual_adjustment',
    5
  ),
  '81200000-0000-4000-8000-000000000011'::uuid,
  'an administrator can record an adjustment'
);
select extensions.is(
  (
    select quantity_on_hand
    from public.stock_balances
    where product_id = '81200000-0000-4000-8000-000000000001'
  ),
  1005::bigint,
  'the projection includes the atomic adjustment'
);
select extensions.throws_ok(
  $$
    select public.record_stock_adjustment_v1(
      '81200000-0000-4000-8000-000000000012',
      '81200000-0000-4000-8000-000000000001',
      'manual_adjustment',
      -1006
    )
  $$,
  'P0001',
  'Stock cannot become negative.',
  'an adjustment cannot make stock negative'
);

select * from extensions.finish();
rollback;
