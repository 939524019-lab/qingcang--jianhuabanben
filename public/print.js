import { paymentStatus, purchasePaymentStatus, SALE_STATUS, PURCHASE_STATUS } from '../shared/domain.mjs';
import { store } from './store.js';
import { esc, money, qty, dateTime, paymentBadge, toast } from './ui.js';

export function saleDocumentHTML(sale, settings, options = {}) {
  const pay = paymentStatus(sale.totalAmount, sale.received);
  const internal = Boolean(options.internal);
  const lineCount = sale.lines.length;
  return `<div class="document-preview${internal ? ' internal-doc' : ' customer-doc'}">
    <div class="doc-head">
      <div class="doc-company">
        <h3>${esc(settings.companyName)}</h3>
        <p>${settings.phone ? `电话：${esc(settings.phone)}` : ''}${settings.address ? `${settings.phone ? ' · ' : ''}地址：${esc(settings.address)}` : ''}</p>
        ${sale.status === 'cancelled' ? '<div class="doc-stamp">已取消</div>' : sale.status === 'returned' ? '<div class="doc-stamp">已退货</div>' : ''}
      </div>
      <div class="doc-title-wrap"><div class="doc-title">${sale.status === 'returned' ? '退 货 单' : '销 售 单'}</div><div class="doc-no">${esc(sale.no)}</div></div>
    </div>
    ${internal ? `<div class="doc-meta-line">
      <div>客户：<strong>${esc(sale.customerName)}</strong></div>
      <div>日期：<strong>${esc(sale.date)}</strong></div>
      <div>状态：<strong>${esc(SALE_STATUS[sale.status]?.label || sale.status)}</strong></div>
      <div>联系人：<strong>${esc(sale.contact || '—')}</strong></div>
      <div>电话：<strong>${esc(sale.phone || '—')}</strong></div>
      <div>收货地址：<strong>${esc(sale.address || '—')}</strong></div>
    </div>` : `<div class="doc-customer">
      <div class="doc-customer-name">客户：${esc(sale.customerName)}</div>
      <div class="doc-customer-meta">
        <span>单号 ${esc(sale.no)}</span>
        <span>日期 ${esc(sale.date)}</span>
        <span>联系人 ${esc(sale.contact || '—')}</span>
        <span>电话 ${esc(sale.phone || '—')}</span>
      </div>
      <div class="doc-customer-addr">收货地址：${esc(sale.address || '—')}</div>
    </div>`}
    <div class="doc-table-wrap"><table class="doc-table">
      <thead><tr><th style="width:34px">#</th>${internal ? '<th>商品编码</th>' : ''}<th>品名 / 规格</th><th>单位</th><th class="num">单价</th><th class="num">数量</th><th class="num">金额</th>${internal ? '<th class="num">成本</th>' : ''}</tr></thead>
      <tbody>${sale.lines.map((line, i) => `<tr>
        <td>${i + 1}</td>${internal ? `<td>${esc(line.code)}</td>` : ''}<td>${esc(line.name)}${line.spec ? ` <span style="color:#777">/ ${esc(line.spec)}</span>` : ''}</td><td>${esc(line.unit)}</td>
        <td class="num">${money(line.price, false)}</td><td class="num">${qty(line.qty)}</td><td class="num">${money(line.amount, false)}</td>
        ${internal ? `<td class="num">${money(line.cost, false)}</td>` : ''}
      </tr>`).join('')}</tbody>
    </table></div>
    <div class="doc-totals"><table>
      <tr><td>商品数量</td><td>${qty(sale.totalQty)} 件（${lineCount} 种）</td></tr>
      <tr><td>商品金额</td><td>${money(sale.goodsAmount)}</td></tr>
      <tr><td>客户运费</td><td>${money(sale.freight)}</td></tr>
      ${internal ? `<tr><td>实际成本</td><td>${money(sale.actualCost ?? sale.totalCost)}</td></tr><tr><td>毛利</td><td style="color:var(--brand)">${money(sale.profit)}</td></tr>` : ''}
      <tr><td>已收款</td><td>${money(sale.received)}</td></tr>
      <tr><td>待收款</td><td>${money(pay.unpaid)}</td></tr>
      <tr class="grand"><td>${internal ? '合计' : '应付合计'}</td><td>${money(sale.totalAmount)}</td></tr>
    </table></div>
    ${sale.shippingCompany || sale.trackingNo ? `<div class="doc-note">物流：${esc(sale.shippingCompany || '—')} ${esc(sale.trackingNo || '')}</div>` : ''}
    ${sale.note ? `<div class="doc-note">备注：${esc(sale.note)}</div>` : ''}
    <div class="doc-note">${esc(settings.printNote || '')}</div>
    <div class="doc-sign"><span>制单：${esc(sale.createdByName || '')}</span><span>客户签收：</span><span>日期：</span></div>
    ${sale.status === 'cancelled' ? `<div class="doc-note" style="color:var(--danger)">取消时间：${esc(dateTime(sale.cancelledAt))}${sale.cancelReason ? ` · 原因：${esc(sale.cancelReason)}` : ''}</div>` : ''}
  </div>`;
}

export function purchaseDocumentHTML(po, settings, options = {}) {
  const pay = purchasePaymentStatus(po.totalAmount, po.paid);
  const internal = Boolean(options.internal);
  return `<div class="document-preview">
    <div class="doc-head">
      <div class="doc-company">
        <h3>${esc(settings.companyName)}</h3>
        <p>${settings.phone ? `电话：${esc(settings.phone)}` : ''}${settings.address ? `${settings.phone ? ' · ' : ''}地址：${esc(settings.address)}` : ''}</p>
        ${po.status === 'cancelled' ? '<div class="doc-stamp">已取消</div>' : ''}
      </div>
      <div class="doc-title-wrap"><div class="doc-title">采 购 单</div><div class="doc-no">${esc(po.no)}</div></div>
    </div>
    <div class="doc-meta-line">
      <div>供应商：<strong>${esc(po.supplierName)}</strong></div>
      <div>日期：<strong>${esc(po.date)}</strong></div>
      <div>状态：<strong>${esc(PURCHASE_STATUS[po.status]?.label || po.status)}</strong></div>
      <div>关联销售单：<strong>${esc(po.salesNo || '—')}</strong></div>
      <div>预计到货：<strong>${esc(po.expectedDate || '—')}</strong></div>
      <div>物流：<strong>${esc(po.shippingCompany || '—')} ${esc(po.trackingNo || '')}</strong></div>
    </div>
    <div class="doc-table-wrap"><table class="doc-table">
      <thead><tr><th style="width:34px">#</th><th>商品编码</th><th>品名 / 规格</th><th>单位</th><th class="num">采购价</th><th class="num">数量</th><th class="num">金额</th>${internal ? '<th class="num">供应商</th>' : ''}</tr></thead>
      <tbody>${po.lines.map((line, i) => `<tr>
        <td>${i + 1}</td><td>${esc(line.code)}</td><td>${esc(line.name)}${line.spec ? ` <span style="color:#777">/ ${esc(line.spec)}</span>` : ''}</td><td>${esc(line.unit)}</td>
        <td class="num">${money(line.cost, false)}</td><td class="num">${qty(line.qty)}</td><td class="num">${money(line.amount, false)}</td>
        ${internal ? `<td>${esc(po.supplierName)}</td>` : ''}
      </tr>`).join('')}</tbody>
    </table></div>
    <div class="doc-totals"><table>
      <tr><td>数量合计</td><td>${qty(po.totalQty)}</td></tr>
      <tr><td>商品金额</td><td>${money(po.goodsAmount)}</td></tr>
      <tr><td>运费（我方承担）</td><td>${money(po.freight)}</td></tr>
      <tr><td>已付款</td><td>${money(po.paid)}</td></tr>
      <tr><td>待付款</td><td>${money(pay.unpaid)}</td></tr>
      <tr class="grand"><td>合计</td><td>${money(po.totalAmount)}</td></tr>
    </table></div>
    ${po.note ? `<div class="doc-note">备注：${esc(po.note)}</div>` : ''}
    <div class="doc-note">${esc(settings.printNote || '')}</div>
    <div class="doc-sign"><span>制单：${esc(po.createdByName || '')}</span><span>供应商确认：</span><span>日期：</span></div>
    ${po.status === 'cancelled' ? `<div class="doc-note" style="color:var(--danger)">取消时间：${esc(dateTime(po.cancelledAt))}${po.cancelReason ? ` · 原因：${esc(po.cancelReason)}` : ''}</div>` : ''}
  </div>`;
}

/**
 * 按需取单张单据（v2.91 登录瘦身后 state 里不一定有单据）。
 * 写操作返回的增量会并进 store.state，可能比 store.doc 的缓存新，所以按 updatedAt 取较新的那份。
 */
async function loadDoc(kind, id) {
  if (!id) return null;
  const inState = (store.state?.[kind] || []).find((x) => x.id === id) || null;
  let doc = null;
  try {
    doc = await store.doc(kind, id);
  } catch (error) {
    console.error(error);
  }
  if (doc && inState && String(inState.updatedAt || '') > String(doc.updatedAt || '')) return inState;
  return doc || inState;
}

/** 打印销售单：登录瘦身后按需取单据（已缓存则同步命中），取不到就提示并返回 */
export async function printSale(saleId, options = {}) {
  const sale = await loadDoc('sales', saleId);
  if (!sale) { toast('销售单不存在或已被删除', 'warn'); return; }
  const printArea = document.querySelector('#print-area');
  printArea.innerHTML = `<div class="print-doc">${saleDocumentHTML(sale, store.state.settings, { internal: Boolean(options.internal) })}<div class="print-footer">${esc(store.state.settings.companyName)} · ${esc(sale.no)} · 打印时间 ${dateTime(new Date().toISOString())}</div></div>`;
  setTimeout(() => window.print(), 80);
}

/** 批量打印：多张销售单拼成一份打印文档，每单分页；mode = customer / internal / both */
export function printSalesBatch(saleIds, options = {}) {
  const sales = (saleIds || [])
    .map((id) => (store.state.sales || []).find((s) => s.id === id))
    .filter(Boolean);
  if (!sales.length) return 0;
  const mode = options.mode || 'internal';
  const docs = [];
  for (const sale of sales) {
    if (mode === 'customer' || mode === 'both') {
      docs.push(`<div class="print-doc">${saleDocumentHTML(sale, store.state.settings, { internal: false })}<div class="print-footer">${esc(store.state.settings.companyName)} · ${esc(sale.no)} 客户联 · 打印时间 ${dateTime(new Date().toISOString())}</div></div>`);
    }
    if (mode === 'internal' || mode === 'both') {
      docs.push(`<div class="print-doc">${saleDocumentHTML(sale, store.state.settings, { internal: true })}<div class="print-footer">${esc(store.state.settings.companyName)} · ${esc(sale.no)} 内部联 · 打印时间 ${dateTime(new Date().toISOString())}</div></div>`);
    }
  }
  const printArea = document.querySelector('#print-area');
  printArea.innerHTML = docs.join('');
  setTimeout(() => window.print(), 120);
  return docs.length;
}

/** 打印采购单：同样按需取单据 */
export async function printPurchase(purchaseId) {
  const po = await loadDoc('purchases', purchaseId);
  if (!po) { toast('采购单不存在或已被删除', 'warn'); return; }
  const printArea = document.querySelector('#print-area');
  printArea.innerHTML = `<div class="print-doc">${purchaseDocumentHTML(po, store.state.settings, { internal: false })}<div class="print-footer">${esc(store.state.settings.companyName)} · ${esc(po.no)} · 打印时间 ${dateTime(new Date().toISOString())}</div></div>`;
  setTimeout(() => window.print(), 80);
}
