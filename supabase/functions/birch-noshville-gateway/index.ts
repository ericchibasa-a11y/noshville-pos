import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const F_URL = "https://sflyjcgbxbcwspfuzone.supabase.co";
const F_KEY = "sb_publishable_iASq-tni6KYrFK0R2S35zA_mpwt4MqM";
const N_URL = "https://gknaqtvkqjwqwkovmajg.supabase.co";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const cents = (n: unknown) => { const v = Math.round(Number(n) * 100); if (!Number.isSafeInteger(v) || v < 0) throw new Error("Invalid amount"); return v; };
const money = (c: number) => c / 100;
function prepaidFeeCents(face: number) {
  if (face >= 5000 && face < 10000) return 500;
  if (face >= 10000 && face < 20000) return 1000;
  return Math.round(face / 10);
}
const sharedVoucherSkus = ["IK-ELECTRICITY", "IK-BET-VOUCHER", "IK-OTHER-VOUCHER"];
const voucherSkus = [...sharedVoucherSkus, "NS050", "NS051"];
const fixedPrepaidSku = /^(VOD-AIR|VOD-DAT|MTN-DAT)-[0-9]+[A-Z]*$/;

async function birchUser(req: Request) {
  const token = req.headers.get("authorization") || "";
  if (!token.startsWith("Bearer ")) throw new Error("Feasterville sign-in is required");
  const h = { apikey: F_KEY, authorization: token };
  const userRes = await fetch(`${F_URL}/auth/v1/user`, { headers: h });
  if (!userRes.ok) throw new Error("Feasterville session is invalid");
  const user = await userRes.json();
  const pr = await fetch(`${F_URL}/rest/v1/pos_profiles?user_id=eq.${encodeURIComponent(user.id)}&select=user_id,display_name,role,store_code,active`, { headers: h });
  if (!pr.ok) throw new Error("Could not verify POS access");
  const profile = (await pr.json())[0];
  if (!profile?.active || (profile.role !== "manager" && profile.store_code !== "BIRCH_ACRES")) throw new Error("Birch Acres access is required");
  return { token, user, profile, headers: h };
}

function allocation(fSubtotal: number, nSubtotal: number, discount: number, cash: number, card: number, nDiscountable = nSubtotal) {
  const subtotal = fSubtotal + nSubtotal;
  if (!subtotal) throw new Error("Basket is empty");
  const discountable = fSubtotal + nDiscountable;
  if (discount > discountable || cash + card !== subtotal - discount) throw new Error("Discount or tender does not balance");
  const fDiscount = discountable ? Math.round(discount * fSubtotal / discountable) : 0;
  const nDiscount = discount - fDiscount;
  const fTotal = fSubtotal - fDiscount, nTotal = nSubtotal - nDiscount;
  const fCash = cash ? Math.round(cash * fTotal / (fTotal + nTotal)) : 0;
  return { feasterville: { subtotal: fSubtotal, discount: fDiscount, total: fTotal, cash: fCash, card: fTotal - fCash }, noshville: { subtotal: nSubtotal, discount: nDiscount, total: nTotal, cash: cash - fCash, card: nTotal - (cash - fCash) } };
}

async function noshvilleTender(db: ReturnType<typeof createClient>, from: string, to: string) {
  const nextDay = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10);
  const dateFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg", year: "numeric", month: "2-digit", day: "2-digit" });
  const pageSize = 500;
  const days: Record<string, Record<string, { cash: number; card: number; other: number }>> = {};
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await db.from("sales")
      .select("sale_date,payment_method,total_amount,shared:birch_noshville_external_sales(cash_amount,card_amount)")
      .eq("status", "completed")
      .gte("sale_date", from + "T00:00:00+02:00")
      .lt("sale_date", nextDay + "T00:00:00+02:00")
      .order("sale_date").order("id").range(offset, offset + pageSize - 1);
    if (error) throw new Error("Could not load Noshville sales");
    for (const sale of data) {
      const day = days[dateFormat.format(new Date(sale.sale_date))] ??= {};
      const shared = Array.isArray(sale.shared) ? sale.shared[0] : sale.shared;
      const tender = day[shared ? "shared" : "standalone"] ??= { cash: 0, card: 0, other: 0 };
      if (shared) {
        tender.cash += cents(shared.cash_amount);
        tender.card += cents(shared.card_amount);
      } else {
        const method = sale.payment_method === "cash" || sale.payment_method === "card" ? sale.payment_method : "other";
        tender[method] += cents(sale.total_amount);
      }
    }
    if (data.length < pageSize) break;
  }
  return days;
}

async function feastervilleTender(date: string, headers: HeadersInit) {
  const totals = { cash: 0, card: 0, mrd: 0, uber: 0, other: 0, total: 0, count: 0 };
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const response = await fetch(`${F_URL}/rest/v1/pos_sales?store_code=eq.BIRCH_ACRES&sale_date=eq.${date}&select=id,payment,total,cash_amount,card_amount&order=id&limit=${pageSize}&offset=${offset}`, { headers });
    if (!response.ok) throw new Error("Could not load Feasterville cash-up sales");
    const rows = await response.json();
    for (const row of rows) {
      const amount = cents(row.total), method = String(row.payment || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      if (method === "cashcard") {
        const cash = cents(row.cash_amount), card = cents(row.card_amount);
        if (cash + card !== amount) throw new Error("A Feasterville split payment does not balance");
        totals.cash += cash;
        totals.card += card;
      } else {
        const bucket = method === "cash" || method === "card" ? method : method === "mrd" || method === "mrdfood" ? "mrd" : method === "ubereats" ? "uber" : "other";
        totals[bucket] += amount;
      }
      totals.total += amount;
      totals.count++;
    }
    if (rows.length < pageSize) return totals;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST required" }, 405);
  try {
    const who = await birchUser(req);
    const body = await req.json();
    const db = createClient(N_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    if (body.action === "catalog") {
      const catalog = db.from("products").select("id,sku,name,brand,pack_size,category_id,selling_price,cost_price,stock_qty,track_stock,is_active,sellable_active");
      const { data, error } = await (body.manual_vouchers === true
        ? catalog.or("and(is_active.eq.true,sellable_active.eq.true),sku.in.(" + sharedVoucherSkus.join(",") + ")")
        : catalog.eq("is_active", true).eq("sellable_active", true)).order("name");
      if (error) throw error;
      return json({ products: (data || []).filter(p => body.manual_vouchers !== true || p.sku !== "NS051")
        .map(p => ({ ...p, manual_voucher: voucherSkus.includes(p.sku),
          data_bundle: /^(VOD|MTN)-DAT-/.test(String(p.sku)),
          prepaid_face_cents: fixedPrepaidSku.test(String(p.sku)) ? cents(p.selling_price) : null })) });
    }
    if (body.action === "checkout") {
      if (!/^[0-9a-f-]{36}$/i.test(String(body.checkout_id || ""))) throw new Error("Invalid checkout reference");
      const fItems = Array.isArray(body.feasterville_items) ? body.feasterville_items : [];
      const nItems = Array.isArray(body.noshville_items) ? body.noshville_items : [];
      if (!fItems.length && !nItems.length) throw new Error("Basket is empty");
      const fCodes = [...new Set(fItems.map((x: any) => String(x.code || "")))].filter(Boolean);
      const fProducts = fCodes.length ? await fetch(`${F_URL}/rest/v1/pos_store_products?store_code=eq.BIRCH_ACRES&active=eq.true&code=in.(${fCodes.map(encodeURIComponent).join(",")})&select=code,name,category,price`, { headers: who.headers }).then(async r => { if (!r.ok) throw new Error("Could not validate Feasterville basket"); return r.json(); }) : [];
      const fm = new Map(fProducts.map((p: any) => [p.code, p]));
      let fSubtotal = 0;
      for (const item of fItems) { const p = fm.get(String(item.code || "")); const q = Number(item.qty); if (!p || !Number.isFinite(q) || q <= 0 || Math.round(q * 1000) !== q * 1000) throw new Error("Invalid Feasterville item"); fSubtotal += cents(q * Number(p.price)); }
      const nIds = [...new Set(nItems.map((x: any) => String(x.product_id || "")))].filter(Boolean);
      const { data: nProducts, error: nError } = nIds.length ? await db.from("products").select("id,sku,name,selling_price,is_active,sellable_active,track_stock").in("id", nIds) : { data: [], error: null };
      if (nError) throw nError;
      const nm = new Map((nProducts || []).map((p: any) => [p.id, p]));
      let nSubtotal = 0, nDiscountable = 0;
      const nPostingItems = [];
      for (const item of nItems) {
        const productId = String(item.product_id || ""), p = nm.get(productId), qty = Number(item.qty);
        if (!p || !Number.isFinite(qty) || qty <= 0 || qty > 100000 || Math.round(qty * 1000) !== qty * 1000) throw new Error("Invalid Noshville item");
        const fixedPrepaid = fixedPrepaidSku.test(String(p.sku));
        if (voucherSkus.includes(String(p.sku)) || fixedPrepaid) {
          const face = item.voucher_cents, reference = String(item.machine_reference ?? "").trim();
          if ((fixedPrepaid || p.sku==="NS050" || p.sku==="NS051") && (!p.is_active || !p.sellable_active || p.track_stock)) throw new Error("This prepaid product is unavailable");
          if (fixedPrepaid && face !== cents(p.selling_price)) throw new Error("The prepaid amount has changed. Refresh the POS and select the voucher again.");
          if (qty !== 1 || !Number.isSafeInteger(face) || face < 1 || face > 99999999999) throw new Error("Enter a valid iKhokha voucher amount");
          if (!reference) throw new Error("Enter the iKhokha receipt number for each voucher");
          if (!/^[a-zA-Z0-9 _./:-]{1,64}$/.test(reference) || !/[a-zA-Z0-9]/.test(reference)) throw new Error("Invalid iKhokha receipt number");
          nSubtotal += face + prepaidFeeCents(face);
          nPostingItems.push({ product_id: productId, qty, voucher_cents: face, machine_reference: reference });
        } else {
          if (!p.is_active || !p.sellable_active || item.voucher_cents != null || item.machine_reference != null) throw new Error("Invalid Noshville item");
          const line = cents(qty * Number(p.selling_price));
          nSubtotal += line;
          nDiscountable += line;
          nPostingItems.push({ product_id: productId, qty });
        }
      }
      const a = allocation(fSubtotal, nSubtotal, cents(body.discount || 0), cents(body.cash || 0), cents(body.card || 0), nDiscountable);
      let fResult: unknown = null, nResult: unknown = null;
      const cashier = String(who.profile.display_name || who.user.email || "Birch Acres POS");
      if (fItems.length) {
        const fr = await fetch(`${F_URL}/rest/v1/rpc/birch_noshville_post_feasterville_sale`, { method: "POST", headers: { ...who.headers, "Content-Type": "application/json" }, body: JSON.stringify({ p_checkout_id: body.checkout_id, p_order_type: body.order_type || "Take Away", p_discount: money(a.feasterville.discount), p_cash_amount: money(a.feasterville.cash), p_card_amount: money(a.feasterville.card), p_cashier: cashier, p_items: fItems.map((x: any) => ({ code: String(x.code), qty: Number(x.qty) })) }) });
        if (!fr.ok) throw new Error((await fr.json()).message || "Feasterville sale could not be posted");
        fResult = await fr.json();
      }
      if (nItems.length) {
        const { data, error } = await db.rpc("birch_noshville_post_external_sale", { p_checkout_id: body.checkout_id, p_feasterville_user_id: who.user.id, p_cashier_name: cashier, p_discount: money(a.noshville.discount), p_cash_amount: money(a.noshville.cash), p_card_amount: money(a.noshville.card), p_items: nPostingItems });
        if (error) throw error;
        nResult = data;
      }
      return json({ checkout_id: body.checkout_id, allocation: { feasterville: Object.fromEntries(Object.entries(a.feasterville).map(([k,v]) => [k,money(v)])), noshville: Object.fromEntries(Object.entries(a.noshville).map(([k,v]) => [k,money(v)])) }, feasterville_sale: fResult, noshville_sale: nResult });
    }
    if (body.action === "profitability") {
      const from=String(body.from||""),to=String(body.to||""); if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from>to)throw new Error("Valid report dates are required");
      const fPosts=await fetch(`${F_URL}/rest/v1/birch_noshville_feasterville_posts?sale_date=gte.${from}&sale_date=lte.${to}&select=checkout_id,total`,{headers:who.headers}).then(async r=>{if(!r.ok)throw new Error("Could not load Feasterville profitability");return r.json();});
      const fIds=fPosts.map((x:any)=>x.checkout_id),fLines=fIds.length?await fetch(`${F_URL}/rest/v1/birch_noshville_checkout_lines?checkout_id=in.(${fIds.join(",")})&select=quantity,unit_cost,cost_status`,{headers:who.headers}).then(async r=>{if(!r.ok)throw new Error("Could not load Feasterville costs");return r.json();}):[];
      const {data:nPosts,error:nPostError}=await db.from("birch_noshville_external_sales").select("sale_id,total").gte("sale_date",from).lte("sale_date",to);if(nPostError)throw nPostError;
      const nIds=(nPosts||[]).map((x:any)=>x.sale_id),{data:nLines,error:nLineError}=nIds.length?await db.from("sale_items").select("line_cost").in("sale_id",nIds):{data:[],error:null};if(nLineError)throw nLineError;
      const {data:shared,error:sharedError}=await db.from("birch_noshville_shared_expenses").select("amount").gte("expense_date",from).lte("expense_date",to);if(sharedError)throw sharedError;
      const sum=(rows:any[],key:string)=>rows.reduce((s,r)=>s+Number(r[key]||0),0),fSales=sum(fPosts,"total"),nSales=sum(nPosts||[],"total"),fCogs=fLines.reduce((s:any,r:any)=>s+(r.unit_cost==null?0:Number(r.unit_cost)*Number(r.quantity||0)),0),nCogs=sum(nLines||[],"line_cost"),sharedTotal=sum(shared||[],"amount"),ratio=fSales+nSales?fSales/(fSales+nSales):.5,fShared=Math.round(sharedTotal*ratio*100)/100,nShared=sharedTotal-fShared;
      return json({feasterville:{sales:fSales,cogs:fCogs,shared_expenses:fShared,net_profit:fSales-fCogs-fShared,missing_cost_lines:fLines.filter((x:any)=>x.cost_status!=="ACTUAL").length},noshville:{sales:nSales,cogs:nCogs,shared_expenses:nShared,net_profit:nSales-nCogs-nShared},combined:{sales:fSales+nSales,cogs:fCogs+nCogs,shared_expenses:sharedTotal,net_profit:fSales+nSales-fCogs-nCogs-sharedTotal}});
    }
    if (body.action === "shared_expense") {
      if(who.profile.role!=="manager")throw new Error("Manager access is required");const amount=Number(body.amount);if(!Number.isFinite(amount)||amount<=0)throw new Error("A valid shared expense amount is required");
      const {data,error}=await db.from("birch_noshville_shared_expenses").insert({expense_date:body.expense_date,category:body.category,description:body.description,amount,allocation_method:body.allocation_method||"SALES_RATIO",created_by_feasterville_user_id:who.user.id}).select().single();if(error)throw error;return json({expense:data});
    }
    if (body.action === "cashup_report") {
      if (who.profile.role !== "manager") return json({ error: "Manager access is required" }, 403);
      const from = String(body.from || ""), to = String(body.to || "");
      const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value)
        && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
      if (!validDate(from) || !validDate(to) || from > to) return json({ error: "Invalid date range" }, 400);
      const days = await noshvilleTender(db, from, to), pageSize = 500;
      const cashups = [];
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await db.from("birch_noshville_cashups")
          .select("cashup_date,cashier_name,opening_float,feasterville_cash,feasterville_card,noshville_cash,noshville_card,expected_cash,actual_cash,variance,closed_at,notes,tender_breakdown")
          .gte("cashup_date", from).lte("cashup_date", to)
          .order("cashup_date").range(offset, offset + pageSize - 1);
        if (error) throw new Error("Could not load combined cash-ups");
        cashups.push(...data);
        if (data.length < pageSize) break;
      }
      return json({ days, cashups });
    }
    if (body.action === "cashup" || body.action === "cashup_preview") {
      if (body.action === "cashup_preview" && who.profile.role !== "manager") return json({ error: "Manager access is required" }, 403);
      if (who.profile.role !== "manager" && who.profile.role !== "salesperson") return json({ error: "Cash-up access is required" }, 403);
      const date = String(body.cashup_date || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw new Error("Cash-up date is required");
      const [feasterville, checked] = await Promise.all([feastervilleTender(date, who.headers), noshvilleTender(db, date, date)]);
      const noshville = checked[date] || {};
      const nCash = (noshville.shared?.cash || 0) + (noshville.standalone?.cash || 0);
      const nCard = (noshville.shared?.card || 0) + (noshville.standalone?.card || 0);
      const nOther = (noshville.shared?.other || 0) + (noshville.standalone?.other || 0);
      if (body.action === "cashup_preview") {
        return json({ totals: { ...Object.fromEntries(Object.entries(feasterville).map(([key,value]) => [key,key==="count"?value:money(value)])),
          noshville_cash:money(nCash),noshville_card:money(nCard),noshville_other:money(nOther) } });
      }
      if (body.actual_cash == null || body.actual_cash === "") throw new Error("Enter the actual cash counted");
      const opening = cents(body.opening_float || 0), actual = cents(body.actual_cash), expenses = cents(body.cash_expenses || 0);
      const expected = opening + feasterville.cash + nCash - expenses;
      const payload = { cashup_date:date,cashier_name:String(who.profile.display_name||who.user.email||"Birch Acres POS"),
        opening_float:money(opening),feasterville_cash:money(feasterville.cash),feasterville_card:money(feasterville.card),
        noshville_cash:money(nCash),noshville_card:money(nCard),expected_cash:money(expected),actual_cash:money(actual),
        variance:money(actual-expected),notes:body.notes||null,closed_by_feasterville_user_id:who.user.id,closed_at:new Date().toISOString(),
        tender_breakdown:{ feasterville,noshville,cash_expenses:money(expenses) } };
      if (who.profile.role !== "manager") {
        const { error: saveError } = await db.from("birch_noshville_cashups").insert(payload);
        if (saveError?.code === "23505") return json({ error: "This day is already closed. Ask a manager if a correction is needed." }, 409);
        if (saveError) throw new Error("Could not save the cash-up");
        return json({ submitted: true });
      }
      const { data, error: saveError } = await db.from("birch_noshville_cashups").upsert(payload,{onConflict:"cashup_date"}).select().single(); if(saveError)throw saveError;
      return json({ cashup:data });
    }
    throw new Error("Unsupported action");
  } catch (e) { return json({ error: e instanceof Error ? e.message : "Request failed" }, 400); }
});
