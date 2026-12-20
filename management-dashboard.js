const SUPABASE_URL = "https://gknaqtvkqjwqwkovmajg.supabase.co";
const SUPABASE_KEY = "sb_publishable_P9Tl9D6E9pEZKZVqDWoKFw_NS1C0qR1";
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = id => document.getElementById(id);
const money = n => 'R' + Number(n || 0).toLocaleString('en-ZA',{minimumFractionDigits:2,maximumFractionDigits:2});
const num = n => Number(n || 0);
const esc = v => String(v ?? '').replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#039;"}[m]));
const dateFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Johannesburg',year:'numeric',month:'2-digit',day:'2-digit'});
const timeFormatter=new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Johannesburg',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const localDate=d=>{const p=Object.fromEntries(dateFormatter.formatToParts(new Date(d)).map(x=>[x.type,x.value]));return p.year+'-'+p.month+'-'+p.day;};
const shiftDate=(date,days)=>{const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);};
const today = () => localDate(new Date());
let currentItemRows=[],currentTransactionRows=[],activeView='overview',transactionRange=null;

function toast(msg,error=false){const el=document.createElement('div');el.className='toast'+(error?' error':'');el.textContent=msg;$('toast').appendChild(el);setTimeout(()=>el.remove(),4500)}
function table(headers,rows){if(!rows.length)return '<div class="dash-empty">No data for this period.</div>';return `<table><thead><tr>${headers.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(c=>`<td>${c??''}</td>`).join('')}</tr>`).join('')}</tbody></table>`}
function metric(label,value,cls=''){return `<div class="metric ${cls}"><span>${label}</span><strong>${value}</strong></div>`}
function setLoading(on){$('dashboard')?.classList.toggle('loading',on);$('refreshBtn').disabled=on}
function startIso(d){return `${d}T00:00:00+02:00`}
function endIso(d){return `${shiftDate(d,1)}T00:00:00+02:00`}
function pct(a,b){return b?`${((a/b)*100).toFixed(1)}%`:'0.0%'}

async function verifyAccess(){
  const {data:{session}}=await sb.auth.getSession();
  if(!session){location.href='index.html';return null}
  const {data:profile,error}=await sb.from('profiles').select('full_name,role,is_active').eq('id',session.user.id).single();
  if(error||!profile?.is_active||profile.role!=='manager'){
    $('authGate').innerHTML='<div class="auth-card"><h2>Manager access required</h2><p class="muted">This dashboard is available to Noshville managers only.</p><a href="index.html">Return to POS</a></div>';return null
  }
  $('authGate').classList.add('hidden');$('dashboard').classList.remove('hidden');$('dashUser').textContent=`${profile.full_name||session.user.email} • Manager reporting`;return profile
}

function applyRange(kind){
  let from=today(),to=from;
  if(kind==='yesterday')from=to=shiftDate(to,-1);
  if(kind==='week')from=shiftDate(to,-((new Date(to+'T12:00:00Z').getUTCDay()+6)%7));
  if(kind==='month')from=to.slice(0,7)+'-01';
  if(kind==='all')from='2000-01-01';
  $('fromDate').value=from;$('toDate').value=to;refreshActive();
}

async function allFinanceRows(name,from,to){
 let out=[];for(let offset=0;;offset+=1000){let q=sb.from(name).select('*').order('id').range(offset,offset+999);if(from)q=q.gte('movement_date',from).lte('movement_date',to);const {data,error}=await q;if(error)throw error;out.push(...data);if(data.length<1000)return out;}
}
async function loadDashboard(){
  const from=$('fromDate').value||today(),to=$('toDate').value||today();
  if(from>to)return toast('From date cannot be after To date',true);
  setLoading(true);
  try{
    const [salesQ,expensesQ,productsQ,cashupsQ,purchasesQ,movesQ] = await Promise.all([
      sb.from('sales').select('id,order_no,sale_date,payment_method,total_amount,status').gte('sale_date',startIso(from)).lt('sale_date',endIso(to)).eq('status','completed').order('sale_date'),
      sb.from('expenses').select('*').gte('expense_date',from).lte('expense_date',to).order('expense_date',{ascending:false}),
      sb.from('products').select('id,sku,name,brand,pack_size,cost_price,selling_price,stock_qty,reorder_level,reorder_qty,track_stock,is_active').eq('is_active',true).order('name'),
      sb.from('cashups').select('*').gte('cashup_date',from).lte('cashup_date',to).order('cashup_date',{ascending:false}),
      sb.from('purchases').select('id,purchase_date,invoice_number,total_amount,transport_cost,suppliers(name)').gte('purchase_date',from).lte('purchase_date',to).order('purchase_date',{ascending:false}),
      sb.from('stock_movements').select('created_at,movement_type,quantity,unit_cost,note,products(name)').gte('created_at',startIso(from)).lt('created_at',endIso(to)).order('created_at',{ascending:false}).limit(1000)
    ]);
    [salesQ,expensesQ,productsQ,cashupsQ,purchasesQ,movesQ].forEach(q=>{if(q.error)throw q.error});
    const sales=salesQ.data||[],expenses=expensesQ.data||[],products=productsQ.data||[],cashups=cashupsQ.data||[],purchases=purchasesQ.data||[],moves=movesQ.data||[];
    const saleIds=sales.map(x=>x.id),purchaseIds=purchases.map(x=>x.id);
    const saleItemsQ=saleIds.length?await sb.from('sale_items').select('sale_id,product_id,description,quantity,unit_cost,unit_price,line_total,line_cost').in('sale_id',saleIds):{data:[]};
    const purchaseItemsQ=purchaseIds.length?await sb.from('purchase_items').select('purchase_id,product_id,quantity,unit_cost,line_total,products(name)').in('purchase_id',purchaseIds):{data:[]};
    if(saleItemsQ.error)throw saleItemsQ.error;if(purchaseItemsQ.error)throw purchaseItemsQ.error;
    const [funds,assets,allFunds,sharedClosures]=await Promise.all([allFinanceRows('fund_movements',from,to),allFinanceRows('business_assets'),allFinanceRows('fund_movements'),pageRows(()=>sb.from('birch_noshville_cashups').select('cashup_date,closed_at').gte('cashup_date',from).lte('cashup_date',to).order('cashup_date'))]);
    // Resolve reversals using the full movement history, including originals outside the selected period.
    const originals=new Map(allFunds.map(row=>[row.id,row]));
    for(const row of funds)if(row.reversal_of)row.original=originals.get(row.reversal_of)||null;
    renderAll({from,to,funds,assets,allFunds,sharedClosures,sales,items:saleItemsQ.data||[],expenses,products,cashups,purchases,purchaseItems:purchaseItemsQ.data||[],moves});
  }catch(e){console.error(e);toast('Dashboard could not load: '+e.message,true)}finally{setLoading(false)}
}

function renderAll(d){
  const {sales,items,expenses,products,cashups,purchases,purchaseItems,moves}=d;
  const revenue=sales.reduce((a,x)=>a+num(x.total_amount),0);
  const cogs=items.reduce((a,x)=>a+num(x.line_cost||num(x.quantity)*num(x.unit_cost)),0);
  const gp=revenue-cogs,expenseTotal=expenses.reduce((a,x)=>a+num(x.amount),0),net=gp-expenseTotal,units=items.reduce((a,x)=>a+num(x.quantity),0);
  $('overviewMetrics').innerHTML=[metric('Sales',money(revenue)),metric('Transactions',sales.length),metric('Units Sold',units.toFixed(0)),metric('COGS',money(cogs)),metric('Gross Profit',money(gp),gp>=0?'good':'bad'),metric('Gross Margin',pct(gp,revenue)),metric('Expenses',money(expenseTotal)),metric('Operating Profit',money(net),net>=0?'good':'bad')].join('');
  $('profitMetrics').innerHTML=[metric('Revenue',money(revenue)),metric('COGS',money(cogs)),metric('Gross Profit',money(gp),gp>=0?'good':'bad'),metric('Expenses',money(expenseTotal)),metric('Operating Profit',money(net),net>=0?'good':'bad'),metric('Operating Margin',pct(net,revenue))].join('');

  const payments={cash:0,card:0,eft:0,other:0};sales.forEach(x=>payments[x.payment_method]=(payments[x.payment_method]||0)+num(x.total_amount));
  $('paymentTable').innerHTML=table(['Payment','Sales','% of Sales'],Object.entries(payments).map(([k,v])=>[esc(k.toUpperCase()),money(v),pct(v,revenue)]));

  const stockCost=products.reduce((a,p)=>a+num(p.stock_qty)*num(p.cost_price),0),stockRetail=products.reduce((a,p)=>a+num(p.stock_qty)*num(p.selling_price),0);
  const low=products.filter(p=>p.track_stock&&num(p.stock_qty)>0&&num(p.stock_qty)<=num(p.reorder_level));const out=products.filter(p=>p.track_stock&&num(p.stock_qty)<=0);
  const stockMetrics=[metric('Active Products',products.length),metric('Stock Cost Value',money(stockCost)),metric('Stock Retail Value',money(stockRetail)),metric('Potential Margin',money(stockRetail-stockCost)),metric('Low Stock',low.length,low.length?'bad':''),metric('Out of Stock',out.length,out.length?'bad':'')].join('');
  $('inventoryMetrics').innerHTML=stockMetrics;$('stockMetrics').innerHTML=stockMetrics;

  const byDay={};sales.forEach(s=>{const day=localDate(s.sale_date);byDay[day]??={sales:0,tx:0,cogs:0};byDay[day].sales+=num(s.total_amount);byDay[day].tx++});
  const saleById=Object.fromEntries(sales.map(s=>[s.id,localDate(s.sale_date)]));items.forEach(i=>{const day=saleById[i.sale_id];if(day&&byDay[day])byDay[day].cogs+=num(i.line_cost||num(i.quantity)*num(i.unit_cost))});
  $('dailyTable').innerHTML=table(['Date','Transactions','Sales','COGS','Gross Profit'],Object.keys(byDay).sort().reverse().map(day=>[day,byDay[day].tx,money(byDay[day].sales),money(byDay[day].cogs),money(byDay[day].sales-byDay[day].cogs)]));

  const perf={};products.forEach(p=>perf[p.id]={id:p.id,sku:p.sku||'',name:p.name,qty:0,revenue:0,cost:0,gp:0,stock:num(p.stock_qty)});
  items.forEach(i=>{const k=i.product_id||`text:${i.description}`;perf[k]??={id:k,sku:'',name:i.description||'Unknown',qty:0,revenue:0,cost:0,gp:0,stock:0};const r=perf[k];const rv=num(i.line_total||num(i.quantity)*num(i.unit_price)),co=num(i.line_cost||num(i.quantity)*num(i.unit_cost));r.qty+=num(i.quantity);r.revenue+=rv;r.cost+=co;r.gp+=rv-co});
  currentItemRows=Object.values(perf);
  const sold=currentItemRows.filter(x=>x.qty>0);const top=[...sold].sort((a,b)=>b.qty-a.qty).slice(0,20),least=[...sold].sort((a,b)=>a.qty-b.qty).slice(0,20),zero=currentItemRows.filter(x=>x.qty===0).sort((a,b)=>a.name.localeCompare(b.name));
  const perfRows=r=>[esc(r.sku),esc(r.name),r.qty.toFixed(3),money(r.revenue),money(r.cost),money(r.gp),pct(r.gp,r.revenue),r.stock.toFixed(3)];
  $('topItemsTable').innerHTML=table(['SKU','Product','Qty Sold','Sales','COGS','GP','Margin','Stock'],top.map(perfRows));
  $('leastItemsTable').innerHTML=table(['SKU','Product','Qty Sold','Sales','COGS','GP','Margin','Stock'],least.map(perfRows));
  $('zeroItemsTable').innerHTML=table(['SKU','Product','Current Stock','Selling Price'],zero.map(r=>{const p=products.find(x=>x.id===r.id);return[esc(r.sku),esc(r.name),r.stock.toFixed(3),money(p?.selling_price)]}));
  $('itemPerformanceTable').innerHTML=table(['SKU','Product','Qty Sold','Sales','COGS','GP','Margin','Stock'],[...currentItemRows].sort((a,b)=>b.revenue-a.revenue).map(perfRows));

  const lowCombined=[...out.map(p=>({...p,status:'OUT'})),...low.map(p=>({...p,status:'LOW'}))];
  $('lowStockTable').innerHTML=table(['Product','Stock','Reorder Level','Status'],lowCombined.map(p=>[esc(p.name),num(p.stock_qty).toFixed(3),num(p.reorder_level).toFixed(3),`<span class="pill ${p.status==='OUT'?'danger':'warn'}">${p.status}</span>`]));
  $('stockValueTable').innerHTML=table(['Product','Qty','Cost Value','Retail Value'],[...products].sort((a,b)=>num(b.stock_qty)*num(b.cost_price)-num(a.stock_qty)*num(a.cost_price)).slice(0,30).map(p=>[esc(p.name),num(p.stock_qty).toFixed(3),money(num(p.stock_qty)*num(p.cost_price)),money(num(p.stock_qty)*num(p.selling_price))]));
  $('stockMovementTable').innerHTML=table(['Date/Time','Product','Type','Qty','Unit Cost','Note'],moves.map(m=>[new Date(m.created_at).toLocaleString(),esc(m.products?.name||''),esc(m.movement_type),num(m.quantity).toFixed(3),money(m.unit_cost),esc(m.note||'')]));

  const exBy={};expenses.forEach(x=>exBy[x.category]=(exBy[x.category]||0)+num(x.amount));
  $('expenseCategoryTable').innerHTML=table(['Category','Amount','% of Expenses'],Object.entries(exBy).sort((a,b)=>b[1]-a[1]).map(([k,v])=>[esc(k),money(v),pct(v,expenseTotal)]));
  $('expenseTable').innerHTML=table(['Date','Category','Description','Amount','Payment'],expenses.map(x=>[x.expense_date,esc(x.category),esc(x.description||''),money(x.amount),esc(x.payment_method)]));

  const ft=NoshvilleFinance.totals(d.funds),cancelled=new Set(d.allFunds.filter(x=>x.movement_type==='reversal'&&x.asset_id).map(x=>x.asset_id));
  const activeAssets=d.assets.filter(a=>!cancelled.has(a.id));
  $('fundMetrics').innerHTML=[metric('Registered Assets',activeAssets.length),metric('Asset Purchase Cost',money(activeAssets.reduce((s,a)=>s+num(a.purchase_cost),0))),metric('Asset Payments',money(ft.assetPayments)),metric('Owner Contributions',money(ft.ownerContributions)),metric('Owner Drawings',money(ft.ownerDrawings)),metric('Stock Payments',money(ft.stockPayments)),metric('Till Funds In',money(ft.tillIn)),metric('Till Funds Out',money(ft.tillOut)),metric('Bank Movements In',money(ft.bankIn)),metric('Bank Movements Out',money(ft.bankOut))].join('');
  $('dashAssets').innerHTML=table(['Purchased','Asset','Serial','Cost','Funding','Invoice','Location','Condition','Status'],d.assets.map(a=>[a.purchase_date,esc(a.asset_name),esc(a.serial_number||''),money(a.purchase_cost),esc(NoshvilleFinance.accounts[a.payment_source]),esc(a.invoice_reference||''),esc(a.location||''),esc(a.condition),cancelled.has(a.id)?'Payment reversed':'Registered']));
  $('dashFunds').innerHTML=table(['Date','Type','From','To','Amount','Description','Reference'],d.funds.map(r=>[r.movement_date,esc(NoshvilleFinance.labels[r.movement_type]),esc(NoshvilleFinance.accounts[r.from_account]),esc(NoshvilleFinance.accounts[r.to_account]),money(r.amount),esc(r.description),esc(r.reference||'')]));
  const sharedClosures=d.sharedClosures.filter(c=>c.closed_at);
  const sharedDates=new Set(sharedClosures.map(c=>c.cashup_date));
  const legacyOnly=cashups.filter(c=>!sharedDates.has(c.cashup_date));
  $('sharedCashupTable').innerHTML=table(['Date','Closed at (SAST)','Status'],sharedClosures.map(c=>[esc(c.cashup_date),esc(localDate(c.closed_at)+' '+timeFormatter.format(new Date(c.closed_at))),'<span class="pill ok">CLOSED VIA FEASTERVILLE</span>']));
  const totalVariance=legacyOnly.reduce((a,x)=>a+num(x.variance),0);$('cashupMetrics').innerHTML=[metric('Closed Dates',new Set([...cashups.map(c=>c.cashup_date),...sharedDates]).size),metric('Shared Till Closures',sharedClosures.length),metric('Legacy Variance',money(totalVariance),Math.abs(totalVariance)>0.01?'bad':'good')].join('');
  $('cashupTable').innerHTML=table(['Date','Cash Sales','Card','EFT','Funds In','Funds Out','Expected','Actual','Variance'],cashups.map(x=>[x.cashup_date,money(x.cash_sales),money(x.card_sales),money(x.eft_sales),money(x.fund_cash_in),money(x.fund_cash_out),money(x.expected_cash),money(x.actual_cash),money(x.variance)]));
  const closedDates=new Set([...cashups.map(x=>x.cashup_date),...sharedDates]),salesByDate={};sales.forEach(s=>{const day=localDate(s.sale_date);salesByDate[day]=(salesByDate[day]||0)+num(s.total_amount)});
  const unclosed=Object.entries(salesByDate).filter(([day])=>!closedDates.has(day));$('unclosedTable').innerHTML=table(['Date','Sales','Status'],unclosed.map(([day,v])=>[day,money(v),'<span class="pill danger">UNCLOSED</span>']));

  const purchaseTotal=purchases.reduce((a,x)=>a+num(x.total_amount)+num(x.transport_cost),0);const receivedUnits=purchaseItems.reduce((a,x)=>a+num(x.quantity),0);
  $('purchaseMetrics').innerHTML=[metric('Purchases',purchases.length),metric('Purchase Value',money(purchaseTotal)),metric('Units Received',receivedUnits.toFixed(3))].join('');
  $('purchaseTable').innerHTML=table(['Date','Invoice','Supplier','Goods','Transport','Total'],purchases.map(p=>[p.purchase_date,esc(p.invoice_number||''),esc(p.suppliers?.name||''),money(p.total_amount),money(p.transport_cost),money(num(p.total_amount)+num(p.transport_cost))]));
  const purchaseMap=Object.fromEntries(purchases.map(p=>[p.id,p]));$('purchaseItemTable').innerHTML=table(['Date','Invoice','Product','Qty','Unit Cost','Line Total'],purchaseItems.map(i=>{const p=purchaseMap[i.purchase_id]||{};return[p.purchase_date||'',esc(p.invoice_number||''),esc(i.products?.name||''),num(i.quantity).toFixed(3),money(i.unit_cost),money(i.line_total||num(i.quantity)*num(i.unit_cost))]}));
}

function exportCsv(){
  const rows=[['SKU','Product','Qty Sold','Sales','COGS','Gross Profit','Current Stock'],...currentItemRows.map(r=>[r.sku,r.name,r.qty,r.revenue,r.cost,r.gp,r.stock])];
  const csv=rows.map(r=>r.map(v=>`"${String(v??'').replace(/"/g,'""')}"`).join(',')).join('\n');const blob=new Blob([csv],{type:'text/csv;charset=utf-8'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=`noshville-item-performance-${$('fromDate').value}-to-${$('toDate').value}.csv`;a.click();URL.revokeObjectURL(a.href)
}


async function pageRows(build){
  const rows=[];
  for(let offset=0;;offset+=1000){
    const {data,error}=await build().range(offset,offset+999);
    if(error)throw error;
    rows.push(...(data||[]));
    if(!data||data.length<1000)return rows;
  }
}
async function rowsForIds(tableName,fields,key,ids){
  const result=[];
  for(let i=0;i<ids.length;i+=100){
    result.push(...await pageRows(()=>sb.from(tableName).select(fields).in(key,ids.slice(i,i+100)).order('id')));
  }
  return result;
}
function buildTransactionRows(sales,items,products,profiles){
  const bySale=new Map(),byProduct=new Map(products.map(p=>[p.id,p])),byCashier=new Map(profiles.map(p=>[p.id,p.full_name]));
  for(const i of items){if(!bySale.has(i.sale_id))bySale.set(i.sale_id,[]);bySale.get(i.sale_id).push(i);}
  const lines=[];
  for(const sale of [...sales].sort((a,b)=>new Date(b.sale_date)-new Date(a.sale_date)||Number(b.order_no)-Number(a.order_no))){
    const base={order:sale.order_no,date:localDate(sale.sale_date),time:timeFormatter.format(new Date(sale.sale_date)),cashier:byCashier.get(sale.cashier_id)||'Unknown',payment:String(sale.payment_method||'Other').toUpperCase()};
    for(const i of bySale.get(sale.id)||[]){
      const p=byProduct.get(i.product_id);
      lines.push({...base,sku:p?.sku||'',name:i.description||p?.name||'Unknown item',qty:num(i.quantity),price:num(i.unit_price),total:num(i.line_total??num(i.quantity)*num(i.unit_price))});
    }
  }
  return lines;
}
const transactionHeaders=['Order No.','Date','Time (SAST)','Cashier','Payment','Item Code','Item Description','Qty','Unit Price','Line Total'];
function renderTransactions(sales,lines,from,to,missing){
  currentTransactionRows=lines;transactionRange={from,to};
  $('transactionPeriod').textContent=(from===to?from:from+' to '+to)+' • South African time';
  $('transactionMetrics').innerHTML=[metric('Completed Transactions',sales.length),metric('Item Lines',lines.length),metric('Units Sold',lines.reduce((a,r)=>a+r.qty,0)),metric('Item Sales',money(lines.reduce((a,r)=>a+r.total,0))),metric('Total Paid',money(sales.reduce((a,r)=>a+num(r.total_amount),0)))].join('');
  $('transactionWarning').textContent=missing?missing+' completed order(s) have no recorded item lines. Review their receipts.':'';
  $('transactionTable').innerHTML=table(transactionHeaders,lines.map(r=>[esc(r.order),esc(r.date),'<strong>'+esc(r.time)+'</strong>',esc(r.cashier),esc(r.payment),esc(r.sku||'—'),esc(r.name),r.qty,money(r.price),money(r.total)]));
  $('transactionCsv').disabled=!lines.length;$('transactionPrint').disabled=!lines.length;
}
async function loadTransactions(){
  const from=$('fromDate').value||today(),to=$('toDate').value||today();
  if(from>to)return toast('From date cannot be after To date',true);
  setLoading(true);
  $('transactionCsv').disabled=true;$('transactionPrint').disabled=true;
  try{
    const sales=await pageRows(()=>sb.from('sales').select('id,order_no,sale_date,cashier_id,payment_method,total_amount').gte('sale_date',startIso(from)).lt('sale_date',endIso(to)).eq('status','completed').order('id'));
    const items=await rowsForIds('sale_items','id,sale_id,product_id,description,quantity,unit_price,line_total','sale_id',sales.map(s=>s.id));
    const [products,profiles]=await Promise.all([
      rowsForIds('products','id,sku,name','id',[...new Set(items.map(i=>i.product_id).filter(Boolean))]),
      rowsForIds('profiles','id,full_name','id',[...new Set(sales.map(s=>s.cashier_id).filter(Boolean))])
    ]);
    const ids=new Set(items.map(i=>i.sale_id));
    renderTransactions(sales,buildTransactionRows(sales,items,products,profiles),from,to,sales.filter(s=>!ids.has(s.id)).length);
  }catch(e){currentTransactionRows=[];transactionRange=null;$('transactionMetrics').innerHTML='';$('transactionTable').innerHTML='';$('transactionPeriod').textContent='Unable to load selected period';$('transactionWarning').textContent=e.message;toast('Sales transactions could not load: '+e.message,true);}
  finally{setLoading(false)}
}
function exportTransactions(){
  if(!transactionRange||!currentTransactionRows.length)return;
  const safe=v=>{let s=String(v??'');if(typeof v==='string'&&/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
  const rows=[transactionHeaders,...currentTransactionRows.map(r=>[r.order,r.date,r.time,r.cashier,r.payment,r.sku,r.name,r.qty,r.price,r.total])];
  const blob=new Blob([rows.map(r=>r.map(safe).join(',')).join('\n')],{type:'text/csv;charset=utf-8'}),a=document.createElement('a');
  a.href=URL.createObjectURL(blob);a.download='noshville-sales-transactions-'+transactionRange.from+'-to-'+transactionRange.to+'.csv';a.click();URL.revokeObjectURL(a.href);
}
function refreshActive(){return activeView==='transactions'?loadTransactions():loadDashboard();}
function selectView(view){
  activeView=view;document.body.dataset.reportView=view;
  document.querySelectorAll('[data-view]').forEach(x=>x.classList.toggle('active',x.dataset.view===view));
  document.querySelectorAll('.dash-view').forEach(x=>x.classList.toggle('active',x.id==='view-'+view));
  return refreshActive();
}

async function init(){
  const ok=await verifyAccess();if(!ok)return;
  $('fromDate').value=today();$('toDate').value=today();
  $('refreshBtn').onclick=refreshActive;$('printBtn').onclick=()=>window.print();$('csvBtn').onclick=exportCsv;$('transactionCsv').onclick=exportTransactions;$('transactionPrint').onclick=()=>window.print();
  document.querySelectorAll('[data-range]').forEach(b=>b.onclick=()=>applyRange(b.dataset.range));
  document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>selectView(b.dataset.view));
  await selectView(location.hash==='#transactions'?'transactions':'overview');
}
init();