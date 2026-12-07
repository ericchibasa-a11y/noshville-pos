CREATE OR REPLACE FUNCTION public.birch_noshville_post_external_sale(p_checkout_id uuid, p_feasterville_user_id uuid, p_cashier_name text, p_discount numeric, p_cash_amount numeric, p_card_amount numeric, p_items jsonb)
 RETURNS TABLE(checkout_id uuid, sale_id uuid, order_no bigint, sale_date date, total numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_sale_id uuid;v_order_no bigint;v_now timestamptz:=now();v_subtotal numeric(12,2):=0;v_total numeric(12,2);v_item jsonb;v_product public.products%rowtype;v_qty numeric(12,3);
 v_shared_voucher_skus constant text[] := array['IK-ELECTRICITY','IK-BET-VOUCHER','IK-OTHER-VOUCHER'];
 v_voucher_skus constant text[] := v_shared_voucher_skus||array['NS050','NS051'];
 v_fixed_prepaid_pattern constant text := '^(VOD-AIR|VOD-DAT|MTN-DAT)-[0-9]+[A-Z]*$';
 v_voucher_cents numeric;v_face numeric(12,2);v_reference text;v_fee_product_id uuid;v_discountable numeric(12,2):=0;
begin
 if coalesce(auth.role(),'')<>'service_role' then raise exception 'Integration service only';end if;
 if p_checkout_id is null or p_feasterville_user_id is null then raise exception 'Checkout and user are required';end if;
 if p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0 then raise exception 'Noshville items are required';end if;
 if p_discount is null or p_discount<0 or p_cash_amount is null or p_cash_amount<0 or p_card_amount is null or p_card_amount<0 then raise exception 'Invalid allocation';end if;
 select e.sale_id,s.order_no,e.sale_date,e.total into v_sale_id,v_order_no,sale_date,total from public.birch_noshville_external_sales e join public.sales s on s.id=e.sale_id where e.checkout_id=p_checkout_id;
 if found then checkout_id:=p_checkout_id;sale_id:=v_sale_id;order_no:=v_order_no;return next;return;end if;
 perform pg_advisory_xact_lock(hashtextextended('birch-noshville:'||p_checkout_id::text,0));
 select e.sale_id,s.order_no,e.sale_date,e.total into v_sale_id,v_order_no,sale_date,total from public.birch_noshville_external_sales e join public.sales s on s.id=e.sale_id where e.checkout_id=p_checkout_id;
 if found then checkout_id:=p_checkout_id;sale_id:=v_sale_id;order_no:=v_order_no;return next;return;end if;
 for v_item in select value from jsonb_array_elements(p_items) loop
  v_qty:=nullif(v_item->>'qty','')::numeric;if v_qty is null or v_qty<=0 or v_qty>100000 or v_qty<>round(v_qty,3) then raise exception 'Invalid quantity';end if;
  select * into strict v_product from public.products where id=(v_item->>'product_id')::uuid and ((is_active and sellable_active) or sku=any(v_shared_voucher_skus)) for update;
  if v_product.sku=any(v_voucher_skus) or v_product.sku ~ v_fixed_prepaid_pattern then
   v_voucher_cents:=nullif(v_item->>'voucher_cents','')::numeric;
   v_reference:=nullif(btrim(v_item->>'machine_reference'),'');
   if v_product.track_stock then raise exception 'This prepaid product is unavailable';end if;
   if v_product.sku ~ v_fixed_prepaid_pattern and v_voucher_cents is distinct from v_product.selling_price*100 then
    raise exception 'Select the preloaded prepaid amount again';
   end if;
   if v_qty<>1 or v_voucher_cents is null or v_voucher_cents<1 or v_voucher_cents>99999999999 or v_voucher_cents<>trunc(v_voucher_cents) then raise exception 'Enter a valid iKhokha voucher amount';end if;
   if v_reference is null then raise exception 'Enter the iKhokha receipt number for each voucher';end if;
   if v_reference !~ '^[a-zA-Z0-9 _./:-]{1,64}$' or v_reference !~ '[a-zA-Z0-9]' then raise exception 'Invalid iKhokha receipt number';end if;
   v_face:=v_voucher_cents/100;
   v_subtotal:=v_subtotal+v_face+(case when v_face>=50 and v_face<100 then 5 when v_face>=100 and v_face<200 then 10 else round(v_face*0.10,2) end);
  else
   if (v_item->>'voucher_cents') is not null or (v_item->>'machine_reference') is not null then raise exception 'Voucher amount is limited to iKhokha voucher products';end if;
   if v_product.selling_price<0 or v_product.cost_price<0 then raise exception 'Invalid product pricing';end if;
   v_discountable:=v_discountable+round(v_qty*v_product.selling_price,2);
   v_subtotal:=v_subtotal+round(v_qty*v_product.selling_price,2);
  end if;
 end loop;
 if p_discount>v_discountable then raise exception 'Discount exceeds the total of products eligible for discount';end if;v_total:=round(v_subtotal-p_discount,2);
 if round(p_cash_amount+p_card_amount,2)<>v_total then raise exception 'Tender does not equal allocated total';end if;
 insert into public.sales(order_no,cashier_id,payment_method,subtotal,discount,total_amount,amount_tendered,change_due,status)
 values(nextval('public.sales_order_no_seq'::regclass),null,case when p_cash_amount>0 and p_card_amount>0 then 'cash'::public.payment_method when p_card_amount>0 then 'card'::public.payment_method else 'cash'::public.payment_method end,v_subtotal,p_discount,v_total,case when p_cash_amount>0 then p_cash_amount else null end,0,'completed') returning id,order_no into v_sale_id,v_order_no;
 for v_item in select value from jsonb_array_elements(p_items) loop
  v_qty:=(v_item->>'qty')::numeric;select * into strict v_product from public.products where id=(v_item->>'product_id')::uuid;
  if v_product.sku=any(v_voucher_skus) or v_product.sku ~ v_fixed_prepaid_pattern then
   v_face:=(v_item->>'voucher_cents')::numeric/100;
   v_reference:=nullif(btrim(v_item->>'machine_reference'),'');
   select id into strict v_fee_product_id from public.products where sku='IK-VOUCHER-FEE';
   insert into public.sale_items(sale_id,product_id,description,quantity,unit_cost,unit_price)
   values
    (v_sale_id,v_product.id,v_product.name||case when v_product.sku ~ '^(VOD|MTN)-DAT-' and nullif(v_product.pack_size,'') is not null then ' ('||v_product.pack_size||')' else '' end||' — iKhokha receipt '||v_reference,1,v_face,v_face),
    (v_sale_id,v_fee_product_id,'iKhokha voucher service fee',1,0,(case when v_face>=50 and v_face<100 then 5 when v_face>=100 and v_face<200 then 10 else round(v_face*0.10,2) end));
  else
   insert into public.sale_items(sale_id,product_id,description,quantity,unit_cost,unit_price)
   values(v_sale_id,v_product.id,v_product.name,v_qty,v_product.cost_price,v_product.selling_price);
  end if;
 end loop;
 insert into public.birch_noshville_external_sales(checkout_id,sale_id,sale_date,feasterville_user_id,cashier_name,subtotal,discount,cash_amount,card_amount,total)
 values(p_checkout_id,v_sale_id,(v_now at time zone 'Africa/Johannesburg')::date,p_feasterville_user_id,coalesce(nullif(btrim(p_cashier_name),''),'Birch Acres POS'),v_subtotal,p_discount,p_cash_amount,p_card_amount,v_total);
 checkout_id:=p_checkout_id;sale_id:=v_sale_id;order_no:=v_order_no;sale_date:=(v_now at time zone 'Africa/Johannesburg')::date;total:=v_total;return next;
end;$function$;
