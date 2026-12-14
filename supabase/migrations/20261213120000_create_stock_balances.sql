create view public.stock_balances
with (security_invoker = true)
as
select
  stock_movements.product_id,
  sum(stock_movements.quantity_change)::bigint as quantity_on_hand
from public.stock_movements
group by stock_movements.product_id;

revoke all on public.stock_balances from public;
revoke all on public.stock_balances from anon;
revoke all on public.stock_balances from authenticated;
grant select on public.stock_balances to authenticated;

create or replace function public.record_stock_adjustment_v1(
  p_movement_id uuid,
  p_product_id uuid,
  p_type public.stock_movement_type,
  p_quantity_change integer
)
returns uuid
language plpgsql
security invoker
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_balance bigint;
begin
  if not public.current_user_is_active()
    or not public.current_user_is_admin()
  then
    raise exception 'Only active administrators can adjust stock.';
  end if;

  if p_movement_id is null then
    raise exception 'Stock movement identifier is required.';
  end if;

  if p_product_id is null then
    raise exception 'Product identifier is required.';
  end if;

  if p_type is null
    or p_type::text not in ('initial_adjustment', 'manual_adjustment')
  then
    raise exception 'Invalid stock adjustment type.';
  end if;

  if p_quantity_change is null or p_quantity_change = 0 then
    raise exception 'Stock adjustment quantity must not be zero.';
  end if;

  perform 1
  from public.products
  where products.id = p_product_id
    and products.is_active = true
  for update;

  if not found then
    raise exception 'Product is unavailable.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_product_id::text, 0));

  select coalesce(sum(stock_movements.quantity_change), 0)
  into v_balance
  from public.stock_movements
  where stock_movements.product_id = p_product_id;

  if v_balance + p_quantity_change < 0 then
    raise exception 'Stock cannot become negative.';
  end if;

  insert into public.stock_movements (
    id,
    product_id,
    type,
    quantity_change
  )
  values (
    p_movement_id,
    p_product_id,
    p_type,
    p_quantity_change
  );

  return p_movement_id;
end;
$$;

revoke all on function public.record_stock_adjustment_v1(
  uuid,
  uuid,
  public.stock_movement_type,
  integer
) from public;
revoke all on function public.record_stock_adjustment_v1(
  uuid,
  uuid,
  public.stock_movement_type,
  integer
) from anon;
revoke all on function public.record_stock_adjustment_v1(
  uuid,
  uuid,
  public.stock_movement_type,
  integer
) from authenticated;
grant execute on function public.record_stock_adjustment_v1(
  uuid,
  uuid,
  public.stock_movement_type,
  integer
) to authenticated;
