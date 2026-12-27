
const SUPABASE_URL = "https://gknaqtvkqjwqwkovmajg.supabase.co";
const SUPABASE_KEY = "sb_publishable_P9Tl9D6E9pEZKZVqDWoKFw_NS1C0qR1";
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

let session = null, profile = null, products = [], categories = [], suppliers = [], productBarcodes = [], cart = [];

const $ = id => document.getElementById(id);
const money = n => 'R' + Number(n||0).toFixed(2);
const today = () => new Date().toISOString().slice(0,10);
function escapeHtml(value) { return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
let latestPricingRecommendation = null;
const pricingMarginStorageKey = 'noshville-pricing-target-margin-v1';
function toast(msg, error=false) {
  const el=document.createElement('div'); el.className='toast'+(error?' error':''); el.textContent=msg; $('toast').appendChild(el);
  setTimeout(()=>el.remove(),4000);
}
function table(headers, rows) {
  return `<table><thead><tr>${headers.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(c=>`<td>${c??''}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
// Only managers can switch until Birch Acres staff identity is verified and allowlisted.
const birchAcresStaffIds = new Set(['5ec533c4-abac-446f-acb1-9d821e414336']);
function updateCrossPosSwitch(){
 const link=$('noshvilleSwitchToFeasterville'); if(!link)return;
 const permitted=!!profile?.is_active&&(profile.role==='manager'||(profile.role==='salesperson'&&birchAcresStaffIds.has(session?.user?.id)));
 link.classList.toggle('hidden',!permitted);
 link.onclick = function(event){
   if(!permitted || cart.length){event.preventDefault(); if(cart.length) toast('Complete or clear the current sale before switching POS.',true); return false;}
   return true;
 };
}
async function loadProfile() {
  const {data,error}=await sb.from('profiles').select('*').eq('id',session.user.id).single();
  if(error) throw error; profile=data;
  if(!profile.is_active){
    await sb.auth.signOut();
    $('appView').classList.add('hidden'); $('authView').classList.remove('hidden');
    throw new Error('This staff account is inactive. Please contact the manager.');
  }
  $('userInfo').textContent=`${profile.full_name||session.user.email} • ${profile.role}`;
  updateCrossPosSwitch();
  document.querySelectorAll('[data-manager]').forEach(el=>el.classList.toggle('hidden',profile.role!=='manager'));
}
function canViewStock() { return profile?.is_active===true && profile.role==='manager'; }
async function refreshBase() {
  const [c,p,s,b] = await Promise.all([
    sb.from('categories').select('*').eq('is_active',true).order('sort_order'),
    sb.from('products').select(canViewStock()?'*':'id,sku,barcode,name,brand,pack_size,category_id,cost_price,selling_price,is_active,sellable_active,input_active,stock_parent_product_id,stock_multiplier,sale_unit,track_stock').eq('is_active',true).order('name'),
    sb.from('suppliers').select('*').eq('is_active',true).order('name'),
    sb.from('product_barcodes').select('*').order('created_at')
  ]);
  categories=c.data||[]; products=p.data||[]; suppliers=s.data||[]; productBarcodes=b.data||[];
  renderProductGrid(); fillSelects(); renderProductsTable(); renderSuppliersTable(); renderBarcodeTable(); renderPricingProductOptions();
}
function fillSelects() {
  $('categoryFilter').innerHTML='<option value="">All categories</option>'+categories.map(x=>`<option value="${x.id}">${x.name}</option>`).join('');
  renderCategoryButtons();
  $('pCategory').innerHTML='<option value="">Select category</option>'+categories.map(x=>`<option value="${x.id}">${x.name}</option>`).join('');
  $('purchaseSupplier').innerHTML='<option value="">Select supplier</option>'+suppliers.map(x=>`<option value="${x.id}">${x.name}</option>`).join('');
  $('purchaseProduct').innerHTML='<option value="">Select product</option>'+products.map(x=>`<option value="${x.id}">${x.name}</option>`).join('');
  $('countProduct').innerHTML='<option value="">Select product</option>'+products.map(x=>`<option value="${x.id}">${x.name}</option>`).join('');
  if($('barcodeProduct')) $('barcodeProduct').innerHTML='<option value="">Select product</option>'+products.map(x=>`<option value="${x.id}">${x.name}</option>`).join('');
}
function renderCategoryButtons() {
  const wrap=$('categoryButtons'); if(!wrap) return;
  const active=$('categoryFilter').value;
  wrap.innerHTML=[{id:'',name:'ALL ITEMS'},...categories].map(c=>
    `<button type="button" class="category-btn ${active===c.id?'active':''}" data-category="${c.id}">${c.name}</button>`
  ).join('');
  wrap.querySelectorAll('[data-category]').forEach(btn=>btn.onclick=()=>{
    $('categoryFilter').value=btn.dataset.category;
    renderCategoryButtons();
    renderProductGrid();
  });
}
function renderProductGrid() {
  const q=$('saleSearch').value.toLowerCase(), cat=$('categoryFilter').value;
  const list=products.filter(p=>{
    const aliases=productBarcodes.filter(b=>b.product_id===p.id).map(b=>b.barcode).join(' ');
    return (!q || `${p.name} ${p.brand||''} ${p.sku||''} ${p.barcode||''} ${aliases}`.toLowerCase().includes(q)) && (!cat || p.category_id===cat);
  });
  const catName=cat ? (categories.find(c=>c.id===cat)?.name||'ITEMS') : 'ALL ITEMS';
  if($('activeCategoryTitle')) $('activeCategoryTitle').textContent=catName.toUpperCase();
  if($('visibleProductCount')) $('visibleProductCount').textContent=`${list.length} item${list.length===1?'':'s'}`;
  if($('categoryButtons')) renderCategoryButtons();
  $('productGrid').innerHTML=list.map(p=>{
    const showStock=canViewStock();
    const stock=showStock?availableStock(p):null;
    const reorder=showStock?Number(p.reorder_level||0):null;
    const badge = !showStock?'':stock<=0
      ? '<div class="stock-badge out">OUT OF STOCK</div>'
      : (p.track_stock && stock<=reorder ? '<div class="stock-badge low">LOW STOCK</div>' : '');
    const code=p.sku?`<div class="product-code">${p.sku}</div>`:'';
    const detail=[p.brand||'',p.pack_size||''].filter(Boolean).join(' ');
    return `<div class="product-card" data-id="${p.id}">
      <div class="product-card-top">${code}${badge}</div>
      <strong class="product-name">${p.name}</strong>
      <div class="product-detail">${detail||'&nbsp;'}</div>
      <div class="price">${isManualProduce(p)?'Enter price':money(p.selling_price)}</div>
      ${showStock?`<div class="stock">Stock: ${stock.toFixed(3)}</div>`:''}
    </div>`;
  }).join('') || '<div class="empty-products">No products found in this category.</div>';
  document.querySelectorAll('.product-card').forEach(el=>el.onclick=()=>addToCart(el.dataset.id));
}

function updateTenderChange() {
  const payment=$('paymentMethod').value;
  const totalText=$('total').textContent.replace('R','').replace(/,/g,'');
  const total=Number(totalText||0);
  const tender=Number($('amountTendered').value||0);
  const change = payment==='cash' ? Math.max(0,tender-total) : 0;
  $('changeDue').textContent=money(change);
  $('changeRow').classList.toggle('hidden',payment!=='cash');
}

function availableStock(p) { const parent=p.stock_parent_product_id ? products.find(x=>x.id===p.stock_parent_product_id) : p; return Number(parent?.stock_qty||0); }
function sharedCartQty(p,excludeId=null) { const root=p.stock_parent_product_id||p.id; return cart.filter(x=>x.id!==excludeId&&(x.stock_parent_product_id||x.id)===root).reduce((n,x)=>n+Number(x.qty),0); }
const manualProduceSkus = new Set(['FRU002L','FRU002P','FRU004L','FRU004P','FRU001L','FRU001P','VEG004P','VEG004L','VEG005L','VEG005P','FRU003L','FRU003P','VEG006P','VEG006L']);
function isManualProduce(p) { return manualProduceSkus.has(p.sku); }
function addToCart(id) {
  const p=products.find(x=>x.id===id); if(!p) return false;
  let price=Number(p.selling_price);
  if(isManualProduce(p)){
    const entered=window.prompt(p.name+' — enter selling price per selected unit/pack (R):','');
    if(entered===null)return false;
    const value=entered.trim().replace(',','.');
    if(!/^\d+(?:\.\d{1,2})?$/.test(value)||!Number.isFinite(Number(value))||Number(value)<=0){toast('Enter a valid price greater than zero.',true);return false;}
    price=Number(value);
  }
  const existing=cart.find(x=>x.id===id&&(!isManualProduce(p)||Number(x.selling_price)===price));
  if(existing) existing.qty+=1; else cart.push({...p,selling_price:price,qty:1});
  renderCart();
  return true;
}

function cleanBarcode(value){ return String(value||'').trim(); }
function productForBarcode(code){
  code=cleanBarcode(code);
  if(!code) return null;
  const alias=productBarcodes.find(b=>b.barcode===code);
  if(alias) return products.find(p=>p.id===alias.product_id)||null;
  return products.find(p=>cleanBarcode(p.barcode)===code)||null;
}
function scanSaleBarcode(){
  const input=$('saleBarcode');
  const code=cleanBarcode(input.value);
  if(!code) return;
  const p=productForBarcode(code);
  if(!p){ toast(`Barcode not found: ${code}`,true); input.select(); return; }
  if(!addToCart(p.id))return;
  input.value='';
  input.focus();
  toast(`${p.name} added`);
}
function internalBarcodeForProduct(p){
  const seed=(p.sku||p.id.slice(0,12)).replace(/[^A-Za-z0-9]/g,'').toUpperCase();
  return `NSH-${seed}`;
}
async function linkBarcode(){
  if(profile?.role!=='manager') return toast('Manager access required',true);
  const product_id=$('barcodeProduct').value;
  const barcode=cleanBarcode($('barcodeValue').value);
  const barcode_type=$('barcodeType').value;
  if(!product_id) return toast('Select a product',true);
  if(!barcode) return toast('Scan or enter a barcode',true);
  const {error}=await sb.from('product_barcodes').insert({product_id,barcode,barcode_type,is_internal:barcode_type==='CODE128',created_by:session.user.id});
  if(error) return toast(error.message,true);
  $('barcodeValue').value='';
  toast('Barcode linked');
  await refreshBase();
}
async function generateBarcode(){
  if(profile?.role!=='manager') return toast('Manager access required',true);
  const product_id=$('barcodeProduct').value;
  const p=products.find(x=>x.id===product_id);
  if(!p) return toast('Select a product',true);
  const barcode=internalBarcodeForProduct(p);
  const existing=productBarcodes.find(b=>b.barcode===barcode);
  if(existing){ $('barcodeValue').value=barcode; return toast('Noshville barcode already exists for this product'); }
  const {error}=await sb.from('product_barcodes').insert({product_id,barcode,barcode_type:'CODE128',is_internal:true,created_by:session.user.id});
  if(error) return toast(error.message,true);
  $('barcodeValue').value=barcode;
  toast('Noshville barcode generated');
  await refreshBase();
}
function renderBarcodeTable(){
  const el=$('barcodeTable'); if(!el || profile?.role!=='manager') return;
  const rows=[];
  products.forEach(p=>{
    const bars=productBarcodes.filter(b=>b.product_id===p.id);
    bars.forEach(b=>rows.push([p.name,`<span class="barcode-code">${b.barcode}</span>`,`<span class="barcode-pill">${b.is_internal?'Noshville':'Manufacturer'}</span>`,`<button data-print-barcode="${b.id}">Print Label</button>`]));
  });
  el.innerHTML=table(['Product','Barcode','Type','Label'],rows);
  el.querySelectorAll('[data-print-barcode]').forEach(btn=>btn.onclick=()=>printBarcodeLabel(btn.dataset.printBarcode));
}
function printBarcodeLabel(barcodeId){
  const b=productBarcodes.find(x=>x.id===barcodeId); if(!b) return;
  const p=products.find(x=>x.id===b.product_id); if(!p) return;
  const w=window.open('','_blank','width=520,height=420');
  if(!w) return toast('Please allow pop-ups to print barcode labels',true);
  const title=(p.name||'Noshville Product').replace(/[&<>"]/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[m]));
  const code=b.barcode.replace(/[&<>"]/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[m]));
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Barcode Label</title><script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js"><\/script><style>@page{size:60mm 35mm;margin:3mm}body{font-family:Arial;text-align:center;margin:0;padding:6px}.name{font-weight:700;font-size:12px;margin-bottom:2px}.price{font-size:13px;margin-top:2px}svg{max-width:100%;height:auto}</style></head><body><div class="name">${title}</div><svg id="bc"></svg><div class="price">${money(p.selling_price)}</div><script>JsBarcode('#bc',${code},{format:'CODE128',displayValue:true,fontSize:13,height:48,margin:2});setTimeout(()=>window.print(),350);<\/script></body></html>`);
  w.document.close();
}
function renderCart() {
  $('cart').innerHTML=cart.map((x,i)=>`<div class="cart-row"><div>${x.name}</div><input type="number" min="0.001" step="0.001" value="${x.qty}" data-q="${i}"><div>${money(x.qty*x.selling_price)}</div><button data-r="${i}">×</button></div>`).join('') || '<p class="muted">No items yet</p>';
  document.querySelectorAll('[data-q]').forEach(el=>el.onchange=()=>{const i=+el.dataset.q; const q=+el.value; if(q<=0)cart.splice(i,1); else if(Number.isFinite(q)) cart[i].qty=q; renderCart();});
  document.querySelectorAll('[data-r]').forEach(el=>el.onclick=()=>{cart.splice(+el.dataset.r,1);renderCart();});
  const sub=cart.reduce((a,x)=>a+x.qty*Number(x.selling_price),0), disc=Number($('discount').value||0), total=Math.max(0,sub-disc);
  $('subtotal').textContent=money(sub); $('total').textContent=money(total); updateTenderChange();
}
async function completeSale() {
  if(!cart.length) return toast('Add items first',true);
  if(cart.some(x=>isManualProduce(x)&&(!Number.isFinite(Number(x.selling_price))||Number(x.selling_price)<=0)))return toast('Enter a positive selling price for every manual-price product.',true);
  // Mandatory returnable bottle check for 1.25L and 300ml soft drinks.
  const returnable = cart.filter(x => /1[.,]25\\s*l|1250\\s*ml|300\\s*ml/i.test(String(x.name||'')) && /glass|bottle|coca-cola|sprite|fanta|stoney|sparletta/i.test(String(x.name||'')));
  if(returnable.length) {
    const answer = window.prompt('Does the customer have an empty returnable bottle to exchange (1.25L / 300ml)? Type YES or NO. Cancel stops the sale.');
    if(answer === null || !/^(yes|no)$/i.test(String(answer).trim())) {
      return toast('Sale blocked: confirm YES or NO for the empty bottle.',true);
    }
    const withEmpty = /^yes$/i.test(String(answer).trim());
    const requiredPrice = withEmpty ? 15 : 20;
    if(returnable.some(x => /1[.,]25\\s*l|1250\\s*ml/i.test(String(x.name||'')) && Math.abs(Number(x.selling_price)-requiredPrice)>0.001)) {
      return toast('Sale blocked: choose the R'+requiredPrice+' 1.25L option for this customer.',true);
    }
  }
  const payment=$('paymentMethod').value, disc=Number($('discount').value||0);
  const sub=cart.reduce((a,x)=>a+x.qty*Number(x.selling_price),0), total=Math.max(0,sub-disc), tender=Number($('amountTendered').value||0);
  if(payment==='cash' && tender<total) return toast('Cash tendered is less than total',true);
  const {data:sale,error:saleErr}=await sb.from('sales').insert({
    cashier_id:session.user.id,payment_method:payment,subtotal:sub,discount:disc,total_amount:total,
    amount_tendered:payment==='cash'?tender:null,change_due:payment==='cash'?tender-total:0,status:'completed'
  }).select('id,order_no').single();
  if(saleErr) return toast(saleErr.message,true);
  const items=cart.map(x=>({sale_id:sale.id,product_id:x.id,description:x.name,quantity:x.qty,unit_cost:x.cost_price,unit_price:x.selling_price}));
  const {error:itemErr}=await sb.from('sale_items').insert(items);
  if(itemErr) {
    toast('Sale header saved but item save failed: '+itemErr.message,true); return;
  }
  toast(`Sale #${sale.order_no} completed • ${money(total)}`);
  cart=[];$('discount').value=0;$('amountTendered').value='';renderCart();await refreshBase();
}
function renderProductsTable() {
  if(profile?.role!=='manager') return;
  $('productsTable').innerHTML=table(['Product','Brand','Cost','Sell','Stock','Reorder'],products.map(p=>[p.name,p.brand||'',money(p.cost_price),money(p.selling_price),Number(p.stock_qty).toFixed(3),Number(p.reorder_level).toFixed(3)]));
}
function renderPricingProductOptions(preferredId) {
  const select=$('pricingProduct'); if(!select) return;
  const selectedId=preferredId||select.value;
  const query=($('pricingSearch')?.value||'').trim().toLowerCase();
  const matches=products.filter(p=>!query||`${p.name} ${p.brand||''} ${p.sku||''} ${p.pack_size||''}`.toLowerCase().includes(query));
  select.innerHTML='<option value="">Choose a product</option>'+matches.map(p=>{
    const details=[p.brand,p.pack_size,p.sku].filter(Boolean).join(' • ');
    const label=details?`${p.name} — ${details}`:p.name;
    return `<option value="${escapeHtml(p.id)}">${escapeHtml(label)}</option>`;
  }).join('');
  if(matches.some(p=>p.id===selectedId)) select.value=selectedId;
  else select.value='';
  if(selectedId&&select.value!==selectedId) resetPricingCalculator('Search and select a product to calculate a price.');
}
function resetPricingCalculator(message='Select a product and calculate a price.') {
  latestPricingRecommendation=null;
  $('applyPriceBtn').disabled=true;
  $('pricingResult').textContent=message;
}
function loadPricingProduct() {
  const p=products.find(x=>x.id===$('pricingProduct').value);
  latestPricingRecommendation=null;
  $('applyPriceBtn').disabled=true;
  if(!p){
    $('pricingCost').value='';
    $('pricingSuggested').value='';
    $('pricingCostNote').textContent='Selecting a product fills cost from its current POS average.';
    $('pricingResult').textContent='Select a product and calculate a price.';
    return;
  }
  $('pricingCost').value=Number(p.cost_price||0).toFixed(2);
  $('pricingSuggested').value=Number(p.selling_price||0).toFixed(2);
  $('pricingCostNote').textContent=`POS average cost: ${money(p.cost_price)}. You can enter a supplier quote for this calculation.`;
  $('pricingResult').textContent='Review the buying cost, suggested price and target margin, then calculate.';
}
function calculateRecommendedPrice() {
  const id=$('pricingProduct').value;
  const p=products.find(x=>x.id===id);
  const cost=Number($('pricingCost').value);
  const suggested=Number($('pricingSuggested').value);
  const marginPercent=Number($('pricingTargetMargin').value);
  if(!p) return toast('Select a product first',true);
  if(!Number.isFinite(cost)||cost<=0) return toast('Enter a buying cost greater than zero',true);
  if(!Number.isFinite(suggested)||suggested<0) return toast('Enter a suggested selling price of zero or more',true);
  if(!Number.isFinite(marginPercent)||marginPercent<=0||marginPercent>=90) return toast('Target gross margin must be between 1% and 89%',true);
  const marginPrice=Math.ceil((cost/(1-marginPercent/100))-1e-9);
  const finalPrice=Math.max(suggested,marginPrice);
  const grossProfit=finalPrice-cost;
  const finalMargin=finalPrice>0?grossProfit/finalPrice:0;
  const change=finalPrice-suggested;
  latestPricingRecommendation={productId:id,productName:p.name,finalPrice,cost,suggested,marginPercent,change,grossProfit,finalMargin};
  $('applyPriceBtn').disabled=false;
  const note=change>0
    ? `Recommended price is ${money(change)} above the comparison price to meet the target margin.`
    : 'The comparison price already meets or exceeds the target margin.';
  $('pricingResult').innerHTML=`<div class="pricing-result-grid">
    <div class="pricing-result-cell"><span>Price at target margin</span><strong>${money(marginPrice)}</strong></div>
    <div class="pricing-result-cell"><span>Final selling price</span><strong>${money(finalPrice)}</strong></div>
    <div class="pricing-result-cell"><span>Gross profit per pack</span><strong>${money(grossProfit)}</strong></div>
    <div class="pricing-result-cell"><span>Final gross margin</span><strong>${(finalMargin*100).toFixed(1)}%</strong></div>
  </div><p class="pricing-result-note">${note} Saving updates only this product's selling price.</p>`;
}
async function applyPricingRecommendation() {
  const recommendation=latestPricingRecommendation;
  if(profile?.role!=='manager') return toast('Manager access is required to change prices',true);
  if(!recommendation) return toast('Calculate a price first',true);
  $('applyPriceBtn').disabled=true;
  const {data,error}=await sb.from('products')
    .update({selling_price:recommendation.finalPrice})
    .eq('id',recommendation.productId)
    .select('id,selling_price')
    .single();
  if(error){$('applyPriceBtn').disabled=false;return toast(error.message,true);}
  if(!data){$('applyPriceBtn').disabled=false;return toast('Price was not saved. Refresh the product list and try again.',true);}
  const savedId=recommendation.productId;
  await refreshBase();
  $('pricingProduct').value=savedId;
  loadPricingProduct();
  toast(`Saved ${recommendation.productName} at ${money(data.selling_price)}`);
}
async function saveProduct() {
  const payload={
    name:$('pName').value.trim(),brand:$('pBrand').value.trim()||null,pack_size:$('pPack').value.trim()||null,
    sku:$('pSku').value.trim()||null,barcode:$('pBarcode').value.trim()||null,category_id:$('pCategory').value||null,
    cost_price:+$('pCost').value||0,selling_price:+$('pSell').value||0,stock_qty:+$('pStock').value||0,
    reorder_level:+$('pReorderLevel').value||0,reorder_qty:+$('pReorderQty').value||0
  };
  if(!payload.name) return toast('Product name required',true);
  const {error}=await sb.from('products').insert(payload); if(error)return toast(error.message,true);
  toast('Product added'); ['pName','pBrand','pPack','pSku','pBarcode','pCost','pSell','pStock','pReorderLevel','pReorderQty'].forEach(id=>$(id).value=''); await refreshBase();
}

function updateCountPreview() {
  const id=$('countProduct').value;
  const p=products.find(x=>x.id===id);
  const system=p?Number(p.stock_qty):0;
  $('systemQty').value=p?system.toFixed(3):'';
  const raw=$('countedQty').value;
  if(raw===''){ $('countDifference').value=''; return; }
  const counted=Number(raw||0);
  $('countDifference').value=(counted-system).toFixed(3);
}

async function saveStockAdjustment() {
  const product_id=$('countProduct').value;
  const p=products.find(x=>x.id===product_id);
  if(!p) return toast('Select a product',true);
  if($('countedQty').value==='') return toast('Enter physical counted quantity',true);

  const systemQty=Number(p.stock_qty||0);
  const countedQty=Number($('countedQty').value||0);
  if(countedQty < 0) return toast('Counted quantity cannot be negative',true);

  const diff=Number((countedQty-systemQty).toFixed(3));
  if(diff===0) return toast('No stock difference to record');

  const movement_type = diff>0 ? 'adjustment_in' : 'adjustment_out';

  const {error:me}=await sb.from('stock_movements').insert({
    product_id,
    movement_type,
    quantity:diff,
    unit_cost:p.cost_price,
    reference_type:'stock_count',
    note:`${$('countReason').value}${$('countNote').value ? ' - '+$('countNote').value : ''}`,
    created_by:session.user.id
  });
  if(me) return toast(me.message,true);

  const {error:pe}=await sb.from('products')
    .update({stock_qty:countedQty})
    .eq('id',product_id);
  if(pe) return toast(pe.message,true);

  toast(`Stock adjusted by ${diff>0?'+':''}${diff.toFixed(3)}`);
  $('countedQty').value='';
  $('countDifference').value='';
  $('countNote').value='';
  await refreshBase();
  await loadStockAdjustments();
}

async function loadStockAdjustments() {
  const {data,error}=await sb.from('stock_movements')
    .select('created_at,movement_type,quantity,note,products(name)')
    .in('movement_type',['adjustment_in','adjustment_out'])
    .order('created_at',{ascending:false})
    .limit(50);
  if(error) return toast(error.message,true);

  $('stockAdjustmentsTable').innerHTML=table(
    ['Date/Time','Product','Type','Qty','Note'],
    (data||[]).map(x=>[
      new Date(x.created_at).toLocaleString(),
      x.products?.name||'',
      x.movement_type==='adjustment_in'?'Adjustment In':'Adjustment Out',
      Number(x.quantity).toFixed(3),
      x.note||''
    ])
  );
}

async function saveSupplier() {
  const payload={name:$('sName').value.trim(),contact_name:$('sContact').value.trim()||null,phone:$('sPhone').value.trim()||null,email:$('sEmail').value.trim()||null};
  if(!payload.name)return toast('Supplier name required',true);
  const {error}=await sb.from('suppliers').insert(payload);if(error)return toast(error.message,true);
  toast('Supplier added'); ['sName','sContact','sPhone','sEmail'].forEach(id=>$(id).value=''); await refreshBase();
}
function renderSuppliersTable() {
  if(profile?.role!=='manager') return;
  $('suppliersTable').innerHTML=table(['Supplier','Contact','Phone','Email'],suppliers.map(s=>[s.name,s.contact_name||'',s.phone||'',s.email||'']));
}
async function recordPurchase() {
  const supplier_id=$('purchaseSupplier').value||null, product_id=$('purchaseProduct').value, qty=+$('purchaseQty').value, unit=+$('purchaseUnitCost').value;
  if(!product_id||qty<=0||unit<0)return toast('Complete product, quantity and unit cost',true);
  const {data:p,error:pe}=await sb.from('purchases').insert({supplier_id,invoice_number:$('invoiceNo').value||null,purchase_date:$('purchaseDate').value||today(),total_amount:qty*unit,created_by:session.user.id}).select('id').single();
  if(pe)return toast(pe.message,true);
  const {error:ie}=await sb.from('purchase_items').insert({purchase_id:p.id,product_id,quantity:qty,unit_cost:unit});
  if(ie)return toast(ie.message,true);
  toast('Purchase recorded and stock updated'); $('purchaseQty').value='';$('purchaseUnitCost').value=''; await refreshBase(); await loadReorder();
}
async function loadReorder() {
  const {data,error}=await sb.from('product_reorder_view').select('*').order('needs_reorder',{ascending:false}).order('name');
  if(error)return;
  $('reorderTable').innerHTML=table(
    ['Product','Stock','Reorder Level','Need Reorder','Suggested Qty','Est Cost'],
    (data||[]).map(x=>[
      x.name,
      Number(x.stock_qty).toFixed(3),
      Number(x.reorder_level).toFixed(3),
      x.needs_reorder?'<span class="reorder-yes">YES</span>':'<span class="reorder-no">No</span>',
      Number(x.suggested_reorder_qty).toFixed(3),
      money(x.estimated_reorder_cost)
    ])
  );
}
async function saveExpense() {
  const amount=+$('eAmount').value;if(!Number.isFinite(amount)||amount<=0)return toast('Enter expense amount',true);
  const payload={expense_date:$('eDate').value||today(),category:$('eCategory').value.trim(),description:$('eDescription').value.trim()||null,amount,payment_method:$('ePayment').value,created_by:session.user.id};
  if(!payload.category)return toast('Expense category required',true);
  const {error}=await sb.from('expenses').insert(payload);if(error)return toast(error.message,true);
  toast('Expense recorded'); $('eAmount').value='';$('eDescription').value=''; await loadExpenses();
}
async function loadExpenses() {
  if(profile?.role!=='manager') { $('expensesTable').innerHTML='<p class="muted">Expenses can be captured here. Detailed expense history is manager-only.</p>'; return; }
  const {data}=await sb.from('expenses').select('*').order('expense_date',{ascending:false}).limit(100);
  $('expensesTable').innerHTML=table(['Date','Category','Description','Amount','Payment'],(data||[]).map(x=>[x.expense_date,x.category,x.description||'',money(x.amount),x.payment_method]));
}
const cashupLocalDate=()=>{const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Johannesburg',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return p.year+'-'+p.month+'-'+p.day;};
async function cashupPreview() {
  const d=$('cDate').value||cashupLocalDate();
  const out=$('cashupPreview');
  out.textContent='Checking combined cash-up status…';
  const {data,error}=await sb.from('birch_noshville_cashups').select('cashup_date,closed_at').eq('cashup_date',d).maybeSingle();
  if(($('cDate').value||cashupLocalDate())!==d)return;
  if(error){out.textContent='Unable to verify combined cash-up status. Check Feasterville POS; standalone cash-up is disabled.';throw error;}
  if(data?.closed_at){
    const at=new Date(data.closed_at).toLocaleString('en-ZA',{timeZone:'Africa/Johannesburg',hour12:false});
    out.innerHTML='<div class="summary-card"><span>Combined Birch Acres cash-up</span><strong style="color:#166534">LAST CASH-UP SAVED</strong><p>Saved '+escapeHtml(at)+' (SAST). New sales require an additional shared cash-up in Feasterville POS. Do not close separately here.</p></div>';
  }else{
    out.innerHTML='<div class="summary-card"><span>Combined Birch Acres cash-up</span><strong style="color:#92400e">NOT CLOSED</strong><p>Complete the shared till cash-up in Feasterville POS. For older dates, see the legacy history below.</p></div>';
  }
}
async function loadCashups() {
  const {data}=await sb.from('cashups').select('*').order('cashup_date',{ascending:false}).limit(50);
  $('cashupsTable').innerHTML=table(['Date','Cash Sales','Funds In','Funds Out','Expected','Actual','Variance'],(data||[]).map(x=>[x.cashup_date,money(x.cash_sales),money(x.fund_cash_in),money(x.fund_cash_out),money(x.expected_cash),money(x.actual_cash),money(x.variance)]));
}
async function loadReports() {
  if(profile?.role!=='manager') return;
  const from=$('reportFrom').value||today(), to=$('reportTo').value||today();
  const [s,p,e]=await Promise.all([
    sb.from('daily_sales_summary').select('*').gte('sale_day',from).lte('sale_day',to).order('sale_day'),
    sb.from('daily_profit_summary').select('*').gte('sale_day',from).lte('sale_day',to).order('sale_day'),
    sb.from('expenses').select('amount').gte('expense_date',from).lte('expense_date',to)
  ]);
  const sales=s.data||[], profit=p.data||[], expenses=(e.data||[]).reduce((a,x)=>a+Number(x.amount),0);
  const revenue=sales.reduce((a,x)=>a+Number(x.total_sales),0), gp=profit.reduce((a,x)=>a+Number(x.gross_profit),0), net=gp-expenses;
  $('reportCards').innerHTML=[['Sales',money(revenue)],['Gross Profit',money(gp)],['Expenses',money(expenses)],['Operating Profit',money(net)]].map(x=>`<div class="summary-card"><span>${x[0]}</span><strong>${x[1]}</strong></div>`).join('');
  $('salesReport').innerHTML=table(['Date','Transactions','Sales','Cash','Card','EFT'],sales.map(x=>[x.sale_day,x.transactions,money(x.total_sales),money(x.cash_sales),money(x.card_sales),money(x.eft_sales)]));
  $('profitReport').innerHTML=table(['Date','Revenue','COGS','Gross Profit'],profit.map(x=>[x.sale_day,money(x.revenue),money(x.cost_of_goods),money(x.gross_profit)]));
  await loadFinanceReport(from,to);
}

async function loadStaff() {
  if(profile?.role!=='manager') return;
  const {data,error}=await sb.from('profiles').select('id,full_name,role,is_active,created_at').order('full_name');
  if(error) return toast(error.message,true);
  const ids=(data||[]).map(x=>x.id);
  // Emails are fetched securely from the manager Edge Function because auth.users is not exposed to browser clients.
  const {data:fn,error:fe}=await sb.functions.invoke('manage-staff',{body:{action:'list'}});
  if(fe) return toast('Staff service: '+fe.message,true);
  const emailById=Object.fromEntries((fn?.users||[]).map(x=>[x.id,x.email]));
  $('staffTable').innerHTML=table(['Name','Email','Role','Status','Actions'],(data||[]).map(u=>[
    u.full_name||'', emailById[u.id]||'', u.role,
    u.is_active?'<span class="staff-active">ACTIVE</span>':'<span class="staff-inactive">INACTIVE</span>',
    `<div class="staff-actions">
      <button data-staff-role="${u.id}" data-next-role="${u.role==='manager'?'salesperson':'manager'}">Make ${u.role==='manager'?'Salesperson':'Manager'}</button>
      <button data-staff-active="${u.id}" data-next-active="${u.is_active?'false':'true'}">${u.is_active?'Deactivate':'Activate'}</button>
    </div>`
  ]));
  document.querySelectorAll('[data-staff-role]').forEach(b=>b.onclick=()=>updateStaff(b.dataset.staffRole,{role:b.dataset.nextRole}));
  document.querySelectorAll('[data-staff-active]').forEach(b=>b.onclick=()=>updateStaff(b.dataset.staffActive,{is_active:b.dataset.nextActive==='true'}));
}

async function createStaff() {
  if(profile?.role!=='manager') return toast('Manager access required',true);
  const full_name=$('staffName').value.trim(), email=$('staffEmail').value.trim().toLowerCase(), password=$('staffPassword').value, role=$('staffRole').value;
  if(!full_name||!email) return toast('Enter employee name and email',true);
  if(password.length<8) return toast('Temporary password must be at least 8 characters',true);
  $('createStaffBtn').disabled=true;
  const {data,error}=await sb.functions.invoke('manage-staff',{body:{action:'create',full_name,email,password,role}});
  $('createStaffBtn').disabled=false;
  if(error) return toast(error.message,true);
  if(data?.error) return toast(data.error,true);
  toast('Staff account created');
  $('staffName').value=''; $('staffEmail').value=''; $('staffPassword').value=''; $('staffRole').value='salesperson';
  await loadStaff();
}

async function updateStaff(user_id,changes) {
  if(user_id===session.user.id && changes.is_active===false) return toast('You cannot deactivate your own account',true);
  const {data,error}=await sb.functions.invoke('manage-staff',{body:{action:'update',user_id,...changes}});
  if(error) return toast(error.message,true);
  if(data?.error) return toast(data.error,true);
  toast('Staff account updated'); await loadStaff();
}

async function bootstrapManager() {
  const {data,error}=await sb.rpc('bootstrap_first_manager'); if(error)return toast(error.message,true);
  toast('First manager activated'); await loadProfile(); await refreshBase();
}
async function loadWholesale() {
  if(profile?.role!=='manager'||!profile?.is_active) return;
  const status=$('wholesaleStatus'); status.textContent='Loading wholesale data...';
  const [locations,orders,catalogue,prices,mappings]=await Promise.all([
    sb.from('b2b_customer_locations').select('store_code,store_name,active').order('store_name'),
    sb.from('b2b_wholesale_orders').select('id,store_code,status,created_at').order('created_at',{ascending:false}).limit(50),
    sb.from('b2b_feasterville_catalogue').select('input_code,input_name,source_units,markup_percent,manager_notes,review_priority').eq('wholesale_enabled',true).order('input_name'),
    sb.from('b2b_wholesale_safe_prices').select('input_code,input_name,proposed_unit_price,feasterville_reference_cost,candidate_feasterville_price,approval_status').order('input_name'),
    sb.from('b2b_product_mapping').select('feasterville_input_code,supplier_units,feasterville_units,feasterville_unit,verified').eq('verified',true).limit(100)
  ]);
  const error=locations.error||orders.error||catalogue.error||prices.error||mappings.error;
  if(error){status.textContent='Unable to load wholesale records: '+error.message;return;}
  $('wholesaleLocations').innerHTML=table(['Store','Code','Status'],(locations.data||[]).map(x=>[escapeHtml(x.store_name),escapeHtml(x.store_code),x.active?'Active':'Inactive']));
  $('wholesaleOrders').innerHTML=(orders.data||[]).length
    ?table(['Order ID','Store','Status','Created'],orders.data.map(x=>[escapeHtml(x.id),escapeHtml(x.store_code),escapeHtml(x.status),escapeHtml(x.created_at)]))
    :'<p class="muted">No wholesale orders recorded.</p>';
  $('wholesaleCatalogue').innerHTML=table(['Code','Input','Unit(s)','Markup','Review note','Priority'] ,(catalogue.data||[]).map(x=>[escapeHtml(x.input_code),escapeHtml(x.input_name),escapeHtml(x.source_units),x.markup_percent==null?'Pending cost review':Number(x.markup_percent).toFixed(1)+'%',`<input class="wholesale-note" data-code="${escapeHtml(x.input_code)}" value="${escapeHtml(x.manager_notes)}" placeholder="Correction / supplier / pack size" style="min-width:160px" />`, `<select class="wholesale-priority" data-code="${escapeHtml(x.input_code)}"><option value="normal" ${x.review_priority==='normal'?'selected':''}>Normal</option><option value="high" ${x.review_priority==='high'?'selected':''}>High</option></select>`]));
  $('wholesalePriceReview').innerHTML=table(['Input','Proposed price','Feasterville baseline','Capped candidate','Approval'] ,(prices.data||[]).map(x=>[escapeHtml(x.input_name),x.proposed_unit_price==null?'Pending':money(x.proposed_unit_price),x.feasterville_reference_cost==null?'Not verified':money(x.feasterville_reference_cost),x.candidate_feasterville_price==null?'Blocked':money(x.candidate_feasterville_price),escapeHtml(x.approval_status)]));
  $('wholesaleCatalogue').querySelectorAll('.wholesale-note,.wholesale-priority').forEach(el=>el.addEventListener('change',async()=>{if(profile?.role!=='manager'||!profile?.is_active)return;const code=el.dataset.code;const row=el.closest('tr');const note=row.querySelector('.wholesale-note').value;const priority=row.querySelector('.wholesale-priority').value;const {error}=await sb.from('b2b_feasterville_catalogue').update({manager_notes:note,review_priority:priority,review_updated_at:new Date().toISOString()}).eq('input_code',code);toast(error?'Could not save review: '+error.message:'Review note saved',!!error);}));
  $('wholesaleMappings').innerHTML=(mappings.data||[]).length
    ?table(['Feasterville input','Supplier units','Store units','Unit'],mappings.data.map(x=>[escapeHtml(x.feasterville_input_code),Number(x.supplier_units),Number(x.feasterville_units),escapeHtml(x.feasterville_unit)]))
    :'<p class="muted">No product conversions verified yet.</p>';
  status.textContent='Wholesale records loaded (read-only).';
}
function showTab(name) {
  if(document.querySelector(`[data-tab="${name}"][data-manager]`) && !canViewStock()) { toast('Manager access required',true); return; }
  if(!$('tab-'+name)) return;
  document.querySelectorAll('.tab').forEach(x=>x.classList.remove('active')); document.querySelectorAll('.tabs button').forEach(x=>x.classList.remove('active'));
  $('tab-'+name).classList.add('active'); document.querySelector(`[data-tab="${name}"]`)?.classList.add('active');
  if(name==='wholesale')loadWholesale(); if(name==='sale')setTimeout(()=>$('saleBarcode')?.focus(),80); if(name==='stock')loadReorder(); if(name==='stockcount'){updateCountPreview();loadStockAdjustments();} if(name==='expenses')loadExpenses(); if(name==='assets')loadAssets(); if(name==='funds')loadFunds(); if(name==='banking')loadBanking(); if(name==='accounting')loadAccounting(); if(name==='cashup'){cashupPreview().catch(e=>toast(e.message,true));loadCashups();} if(name==='reports')loadReports(); if(name==='staff')loadStaff();
}
async function enterApp() {
  $('authView').classList.add('hidden');$('appView').classList.remove('hidden');
  try{await loadProfile();await refreshBase();const financeTab=location.hash?.slice(1);if(profile.role==='manager'&&['accounting','banking','assets','funds'].includes(financeTab))showTab(financeTab);else setTimeout(()=>$('saleBarcode')?.focus(),100);}catch(e){toast(e.message,true)}
}
async function init() {
  ['purchaseDate','eDate','reportFrom','reportTo'].forEach(id=>$(id).value=today());$('cDate').value=cashupLocalDate();
  const {data:{session:s}}=await sb.auth.getSession(); session=s;
  if(session) await enterApp();
}
$('loginBtn').onclick=async()=>{const {data,error}=await sb.auth.signInWithPassword({email:$('email').value,password:$('password').value});if(error)return toast(error.message,true);session=data.session;await enterApp();};
$('bootstrapBtn').onclick=bootstrapManager;
$('logoutBtn').onclick=async()=>{await sb.auth.signOut();location.reload();};
document.querySelectorAll('.tabs button').forEach(b=>b.onclick=()=>showTab(b.dataset.tab));
$('wholesaleQuickBtn').onclick=()=>showTab('wholesale');
$('wholesaleRefreshBtn').onclick=loadWholesale;
$('saleSearch').oninput=renderProductGrid;$('categoryFilter').onchange=()=>{renderCategoryButtons();renderProductGrid();};$('clearSaleSearchBtn').onclick=()=>{$('saleSearch').value='';renderProductGrid();$('saleSearch').focus();};$('discount').oninput=renderCart;
$('saleBarcode').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();scanSaleBarcode();}});$('scanBarcodeBtn').onclick=scanSaleBarcode;
$('amountTendered').oninput=updateTenderChange;$('paymentMethod').onchange=()=>{updateTenderChange();};
$('completeSaleBtn').onclick=completeSale;$('clearCartBtn').onclick=()=>{cart=[];renderCart();};
$('saveProductBtn').onclick=saveProduct;$('saveSupplierBtn').onclick=saveSupplier;$('recordPurchaseBtn').onclick=recordPurchase;$('saveExpenseBtn').onclick=saveExpense;
$('pricingSearch').oninput=()=>{const oldId=$('pricingProduct').value;renderPricingProductOptions();if(oldId&&!$('pricingProduct').value)loadPricingProduct();};
$('pricingProduct').onchange=loadPricingProduct;
$('pricingCost').oninput=()=>resetPricingCalculator('Buying cost changed. Calculate again to refresh the recommendation.');
$('pricingSuggested').oninput=()=>resetPricingCalculator('Comparison price changed. Calculate again to refresh the recommendation.');
$('pricingTargetMargin').oninput=()=>{localStorage.setItem(pricingMarginStorageKey,$('pricingTargetMargin').value);resetPricingCalculator('Target margin changed. Calculate again to refresh the recommendation.');};
$('calculatePriceBtn').onclick=calculateRecommendedPrice;$('applyPriceBtn').onclick=applyPricingRecommendation;
const savedPricingMargin=Number(localStorage.getItem(pricingMarginStorageKey));
if(savedPricingMargin>0&&savedPricingMargin<90)$('pricingTargetMargin').value=savedPricingMargin;
$('barcodeValue').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();linkBarcode();}});$('linkBarcodeBtn').onclick=linkBarcode;$('generateBarcodeBtn').onclick=generateBarcode;
$('countProduct').onchange=updateCountPreview;$('countedQty').oninput=updateCountPreview;$('saveStockAdjustmentBtn').onclick=saveStockAdjustment;
$('createStaffBtn').onclick=createStaff;
const refreshCashup=()=>cashupPreview().catch(e=>toast(e.message,true));$('cDate').onchange=refreshCashup;$('refreshCashupStatus').onclick=refreshCashup;$('refreshReportsBtn').onclick=loadReports;
init();
