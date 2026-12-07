-- Noshville side of the Birch Acres one-till integration.  The gateway Edge
-- Function is the only caller: browser users retain a single Feasterville login.

create table if not exists public.birch_noshville_external_sales (
  checkout_id uuid primary key,
  sale_id uuid not null unique references public.sales(id) on delete restrict,
  sale_date date not null,
  feasterville_user_id uuid not null,
  cashier_name text not null,
  subtotal numeric(12,2) not null check (subtotal >= 0),
  discount numeric(12,2) not null check (discount >= 0),
  cash_amount numeric(12,2) not null check (cash_amount >= 0),
  card_amount numeric(12,2) not null check (card_amount >= 0),
  total numeric(12,2) not null check (total >= 0),
  created_at timestamptz not null default now(),
  check (round(subtotal - discount,2) = round(total,2)),
  check (round(cash_amount + card_amount,2) = round(total,2))
);

create table if not exists public.birch_noshville_cashups (
  cashup_date date primary key,
  cashier_name text not null,
  opening_float numeric(12,2) not null default 0 check (opening_float >= 0),
  feasterville_cash numeric(12,2) not null default 0,
  feasterville_card numeric(12,2) not null default 0,
  noshville_cash numeric(12,2) not null default 0,
  noshville_card numeric(12,2) not null default 0,
  expected_cash numeric(12,2) not null default 0,
  actual_cash numeric(12,2) not null,
  variance numeric(12,2) not null,
  notes text,
  closed_by_feasterville_user_id uuid not null,
  closed_at timestamptz not null default now()
);

create table if not exists public.birch_noshville_shared_expenses (
  id uuid primary key default gen_random_uuid(),
  expense_date date not null,
  category text not null check (category in ('RENT','SALARIES','UTILITIES','OTHER')),
  description text not null,
  amount numeric(12,2) not null check (amount > 0),
  allocation_method text not null default 'SALES_RATIO' check (allocation_method in ('SALES_RATIO','EQUAL')),
  created_by_feasterville_user_id uuid not null,
  created_at timestamptz not null default now()
);

create index if not exists birch_noshville_external_sales_date_idx on public.birch_noshville_external_sales(sale_date);
create index if not exists birch_noshville_shared_expenses_date_idx on public.birch_noshville_shared_expenses(expense_date);

alter table public.birch_noshville_external_sales enable row level security;
alter table public.birch_noshville_cashups enable row level security;
alter table public.birch_noshville_shared_expenses enable row level security;

-- No browser role gets direct table access. The Edge Function uses service_role
-- after validating the Feasterville JWT and Birch Acres profile.

create or replace function public.birch_noshville_post_external_sale(
  p_checkout_id uuid,
  p_feasterville_user_id uuid,
  p_cashier_name text,
  p_discount numeric,
  p_cash_amount numeric,
  p_card_amount numeric,
  p_items jsonb
)
returns table (checkout_id uuid, sale_id uuid, order_no bigint, sale_date date, total numeric)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sale_id uuid;
  v_order_no bigint;
  v_now timestamptz := now();
  v_subtotal numeric(12,2) := 0;
  v_total numeric(12,2);
  v_item jsonb;
  v_product public.products%rowtype;
  v_qty numeric(12,3);
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise exception 'Integration service only'; end if;
  if p_checkout_id is null or p_feasterville_user_id is null then raise exception 'Checkout and user are required'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items)=0 then raise exception 'Noshville items are required'; end if;
  if p_discount is null or p_discount < 0 or p_cash_amount is null or p_cash_amount < 0 or p_card_amount is null or p_card_amount < 0 then
    raise exception 'Invalid allocation';
  end if;

  select e.sale_id,s.order_no,e.sale_date,e.total into v_sale_id,v_order_no,sale_date,total
  from public.birch_noshville_external_sales e join public.sales s on s.id=e.sale_id
  where e.checkout_id=p_checkout_id;
  if found then checkout_id:=p_checkout_id;sale_id:=v_sale_id;order_no:=v_order_no;return next;return; end if;

  perform pg_advisory_xact_lock(hashtextextended('birch-noshville:'||p_checkout_id::text,0));
  select e.sale_id,s.order_no,e.sale_date,e.total into v_sale_id,v_order_no,sale_date,total
  from public.birch_noshville_external_sales e join public.sales s on s.id=e.sale_id
  where e.checkout_id=p_checkout_id;
  if found then checkout_id:=p_checkout_id;sale_id:=v_sale_id;order_no:=v_order_no;return next;return; end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_qty := nullif(v_item->>'qty','')::numeric;
    if v_qty is null or v_qty <= 0 or v_qty > 100000 or v_qty <> round(v_qty,3) then raise exception 'Invalid quantity'; end if;
    select * into strict v_product from public.products
      where id=(v_item->>'product_id')::uuid and is_active and sellable_active for update;
    if v_product.selling_price < 0 or v_product.cost_price < 0 then raise exception 'Invalid product pricing'; end if;
    v_subtotal := v_subtotal + round(v_qty*v_product.selling_price,2);
  end loop;
  if p_discount > v_subtotal then raise exception 'Discount exceeds subtotal'; end if;
  v_total:=round(v_subtotal-p_discount,2);
  if round(p_cash_amount+p_card_amount,2) <> v_total then raise exception 'Tender does not equal allocated total'; end if;

  insert into public.sales(order_no,cashier_id,payment_method,subtotal,discount,total_amount,amount_tendered,change_due,status)
  values(nextval('public.sales_order_no_seq'::regclass),null,
    case when p_cash_amount>0 and p_card_amount>0 then 'cash'::public.payment_method when p_card_amount>0 then 'card'::public.payment_method else 'cash'::public.payment_method end,
    v_subtotal,p_discount,v_total,case when p_cash_amount>0 then p_cash_amount else null end,0,'completed')
  returning id,order_no into v_sale_id,v_order_no;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_qty := (v_item->>'qty')::numeric;
    select * into strict v_product from public.products where id=(v_item->>'product_id')::uuid;
    insert into public.sale_items(sale_id,product_id,description,quantity,unit_cost,unit_price,line_total,line_cost)
    values(v_sale_id,v_product.id,v_product.name,v_qty,v_product.cost_price,v_product.selling_price,
      round(v_qty*v_product.selling_price,2),round(v_qty*v_product.cost_price,2));
  end loop;

  insert into public.birch_noshville_external_sales(checkout_id,sale_id,sale_date,feasterville_user_id,cashier_name,subtotal,discount,cash_amount,card_amount,total)
  values(p_checkout_id,v_sale_id,(v_now at time zone 'Africa/Johannesburg')::date,p_feasterville_user_id,coalesce(nullif(btrim(p_cashier_name),''),'Birch Acres POS'),v_subtotal,p_discount,p_cash_amount,p_card_amount,v_total);
  checkout_id:=p_checkout_id;sale_id:=v_sale_id;order_no:=v_order_no;sale_date:=(v_now at time zone 'Africa/Johannesburg')::date;total:=v_total;
  return next;
end;
$$;

revoke all on function public.birch_noshville_post_external_sale(uuid,uuid,text,numeric,numeric,numeric,jsonb) from public, anon, authenticated;
grant execute on function public.birch_noshville_post_external_sale(uuid,uuid,text,numeric,numeric,numeric,jsonb) to service_role;
