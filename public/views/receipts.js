/** 收款单：预收款 + 整笔到账归集 + 核销。 */
import { PAYMENT_METHODS, paymentStatus, customerBalance, customerBalances } from '../shared/domain.mjs';
import { store } from '../store.js';
import {
  appHooks, closeModal, confirmDialog, emptyState, esc, formValues, icon, money, openModal,
  registerActions, registerForms, setFormError, statusBadge, toast, today, dateTime,
} from '../ui.js';
import { filterBarHTML, getFilterState, renderChips } from '../filters.js';
import { downloadCSV, downloadFile } from '../csv.js';
import { openSavedViews } from '../saved-views.js';

function customers() {
  return store.state.customers.filter((c) => c.active).sort((a, b) => a.code.localeCompare(b.code, 'zh-CN'));
}

/* ============================================================
   v2.90（登录瘦身第 2 步）：收款 / 退款列表改调 /api/list
   —— 只取当页，筛选、合计、统计都在服务端；不再依赖整库 receipts。
   ============================================================ */
const RECEIPT_PAGE_SIZE = 50;
const REFUND_PAGE_SIZE = 200;
const receiptList = { page: 1, pages: 1, total: 0, stats: null, rows: new Map(), seq: 0 };
let receiptTab = 'receipts';
let receiptAnomalyCache = [];
const refundList = { page: 1, pages: 1, total: 0, stats: null, rows: new Map(), seq: 0 };
const allocationList = { page: 1, pages: 1, total: 0, amount: 0, seq: 0 };

function receiptStatSnapshot() {
  if (receiptList.stats) return receiptList.stats;
  // 还没拉到接口数据时先用内存兜底（slim 之后由接口覆盖）
  const active = (store.state.receipts || []).filter((r) => !r.cancelledAt);
  const balances = customerBalances(store.state);
  return {
    count: active.length,
    total: Math.round(active.reduce((sum, r) => sum + Number(r.amount || 0), 0) * 100) / 100,
    prepaid: Math.round(balances.reduce((sum, b) => sum + Math.max(0, b.balance), 0) * 100) / 100,
    owed: Math.round(balances.reduce((sum, b) => sum + Math.max(0, -b.balance), 0) * 100) / 100,
  };
}

function receiptHasFilter() {
  const s = getFilterState('receipt-table') || {};
  return Object.entries(s).some(([key, value]) => key !== 'keyword' && value !== undefined && value !== null && value !== '' && value !== 'all')
    || Boolean(String(s.keyword || '').trim());
}

function receiptQueryParams(page = 1) {
  const s = getFilterState('receipt-table') || {};
  const params = new URLSearchParams({ kind: 'receipts', page: String(page), size: String(RECEIPT_PAGE_SIZE) });
  const map = { keyword: 'q', dateFrom: 'from', dateTo: 'to', method: 'method', status: 'status', customer: 'customer', amountMin: 'min', amountMax: 'max' };
  for (const [key, target] of Object.entries(map)) {
    const value = s[key];
    if (value === undefined || value === null || value === '' || value === 'all') continue;
    params.set(target, String(value));
  }
  return params;
}

function refundQueryParams(page = 1) {
  const s = getFilterState('refund-table') || {};
  const params = new URLSearchParams({ kind: 'refunds', page: String(page), size: String(REFUND_PAGE_SIZE) });
  const map = { keyword: 'q', dateFrom: 'from', dateTo: 'to', method: 'method', source: 'source', amountMin: 'min', amountMax: 'max' };
  for (const [key, target] of Object.entries(map)) {
    const value = s[key];
    if (value === undefined || value === null || value === '' || value === 'all') continue;
    params.set(target, String(value));
  }
  return params;
}

export function receiptAllocated(r) {
  return Math.round((r.allocations || []).reduce((sum, a) => sum + Number(a.amount || 0), 0) * 100) / 100;
}

export function receiptRefunded(r) {
  return Math.round((r.refunds || []).reduce((sum, x) => sum + Number(x.amount || 0), 0) * 100) / 100;
}

export function receiptRemaining(r) {
  return Math.max(0, Math.round((r.amount - receiptAllocated(r) - receiptRefunded(r)) * 100) / 100);
}

function receiptFilterFields() {
  return [
    { key: 'dateFrom', label: '开始日期', type: 'date' },
    { key: 'dateTo', label: '结束日期', type: 'date' },
    { key: 'customer', label: '客户', type: 'select', options: (store.state.customers || []).map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` })) },
    { key: 'method', label: '方式', type: 'select', options: PAYMENT_METHODS.map((m) => ({ value: m, label: m })) },
    { key: 'status', label: '状态', type: 'select', options: [{ value: 'remaining', label: '有预收余额' }, { value: 'allocated', label: '已核销' }, { value: 'refunded', label: '含退款' }, { value: 'cancelled', label: '已作废' }] },
    { key: 'amountMin', label: '金额≥', type: 'number', placeholder: '0' },
    { key: 'amountMax', label: '金额≤', type: 'number', placeholder: '不限' },
  ];
}
function refundFilterFields() {
  return [
    { key: 'dateFrom', label: '开始日期', type: 'date' },
    { key: 'dateTo', label: '结束日期', type: 'date' },
    { key: 'method', label: '方式', type: 'select', options: PAYMENT_METHODS.map((m) => ({ value: m, label: m })) },
    { key: 'source', label: '来源', type: 'select', options: [{ value: 'payout', label: '现金退款' }, { value: 'receipt', label: '收款单退款' }] },
    { key: 'amountMin', label: '金额≥', type: 'number', placeholder: '0' },
    { key: 'amountMax', label: '金额≤', type: 'number', placeholder: '不限' },
  ];
}

export function applyReceiptFilters(options = {}) {
  if (!document.querySelector('#receipt-body')) return;
  if (!options.keepPage) receiptList.page = 1;
  renderChips('receipt-table', receiptFilterFields());
  return loadReceiptPage(receiptList.page);
}

export function applyRefundFilters(options = {}) {
  if (!document.querySelector('#refund-body')) return;
  if (!options.keepPage) refundList.page = 1;
  renderChips('refund-table', refundFilterFields());
  return loadRefundPage(refundList.page);
}

function receiptRowHTML(row) {
  const status = row.cancelled ? (row.reversedAt ? '已冲正' : '已作废') : row.remaining > 0 ? '有预收余额' : '已核销';
  const tone = row.cancelled ? 'gray' : row.remaining > 0 ? 'amber' : 'green';
  const ops = [
    `<button class="sp-op" data-action="view-receipt" data-id="${esc(row.id)}" type="button" title="查看明细">${icon('file')}</button>`,
    !row.cancelled && row.remaining > 0 ? `<button class="sp-op" data-action="allocate-receipt" data-id="${esc(row.id)}" type="button" title="核销到销售单">${icon('check')}</button>` : '',
    !row.cancelled ? (store.user?.role === 'admin'
      ? (!row.refundCount ? `<button class="sp-op" data-action="receipt-reverse" data-id="${esc(row.id)}" type="button" title="冲正">${icon('rotate')}</button>` : '')
      : `<button class="sp-op" data-action="cancel-receipt" data-id="${esc(row.id)}" type="button" title="作废">${icon('trash')}</button>`) : '',
    (store.user?.role === 'admin' || row.createdBy === store.user?.id) && (row.cancelled || !row.refundCount) ? `<button class="sp-op" data-action="delete-receipt" data-id="${esc(row.id)}" type="button" title="删除收款单">${icon('trash')}</button>` : '',
  ].filter(Boolean).join('');
  return `<tr class="receipt-row" data-id="${esc(row.id)}" data-date="${esc(row.date)}" data-method="${esc(row.method)}" data-status="${esc(row.status)}" data-amount="${row.amount}" data-remaining="${row.remaining}" data-customer="${esc(row.customerId)}" data-search="${esc(`${row.no} ${row.customerName} ${row.note}`.toLowerCase())}">
    <td class="col-check sp-fix-1"><input type="checkbox" class="receipt-select" data-id="${esc(row.id)}" ${receiptSelected.has(row.id) ? 'checked' : ''} /></td>
    <td class="sp-fix-2">${row.cancelled ? `<span class="code-text">${esc(row.no)}</span>` : `<button class="link-btn code-text" data-action="view-receipt" data-id="${esc(row.id)}" type="button" title="查看明细">${esc(row.no)}</button>`}</td>
    <td class="sp-at mono">${esc(row.date)}</td>
    <td class="sp-cust">${esc(row.customerName)}</td>
    <td><span class="badge gray">${esc(row.method)}</span></td>
    <td class="num sp-amount">${money(row.amount)}</td>
    <td class="num sp-paid">${money(row.allocated)}</td>
    <td class="num ${row.remaining > 0 ? 'sp-unpaid-part' : 'sp-paid'}">${money(row.remaining)}</td>
    <td class="sp-status"><span class="badge ${tone} dot">${status}</span>${row.refundCount ? `<span class="badge red" title="本单含退款">含退款 ${row.refundCount}</span>` : ''}</td>
    <td class="col-ops sp-fix-end"><div class="sp-ops">${ops}</div></td>
  </tr>`;
}

function receiptPagerHTML(total, page, pages) {
  if (pages <= 1) return `<div class="pager"><span class="pager-info">共 ${total} 张 · 第 1/1 页</span></div>`;
  const btn = (p, label, disabled) => `<button class="btn sm" data-action="receipt-page" data-page="${p}" type="button" ${disabled ? 'disabled' : ''}>${label}</button>`;
  return `<div class="pager"><span class="pager-info">共 ${total} 张 · 第 ${page}/${pages} 页</span>
    ${btn(1, '首页', page <= 1)}${btn(page - 1, '上一页', page <= 1)}
    ${btn(page + 1, '下一页', page >= pages)}${btn(pages, '末页', page >= pages)}</div>`;
}

function updateReceiptCountAndStats() {
  const countEl = document.querySelector('#receipt-count');
  if (countEl) countEl.textContent = `共 ${receiptList.total} 张收款单`;
  const stats = receiptStatSnapshot();
  const setText = (selector, text) => { const el = document.querySelector(selector); if (el) el.textContent = text; };
  setText('#receipt-stat-total', money(stats.total));
  setText('#receipt-stat-total-foot', `${stats.count} 张有效收款单`);
  setText('#receipt-stat-prepaid', money(stats.prepaid));
  setText('#receipt-stat-owed', money(stats.owed));
  const countStat = document.querySelector('#receipt-stat-count');
  if (countStat) countStat.innerHTML = `${Number(stats.count) || 0} <em>张</em>`;
  setReceiptTabCount('receipts', receiptList.total);
}

function applyReceiptPage(data) {
  receiptList.page = Number(data.page) || 1;
  receiptList.pages = Number(data.pages) || 1;
  receiptList.total = Number(data.total) || 0;
  if (data.stats) receiptList.stats = data.stats;
  receiptList.rows = new Map((data.rows || []).map((row) => [row.id, row]));
  const host = document.querySelector('#receipt-body');
  if (!host) return;
  if (!receiptList.total && !receiptHasFilter()) {
    host.innerHTML = emptyState('wallet', '还没有收款单', '客户打款后在这里记一笔；可以先记预收，等开单后再核销。', `<button class="btn primary" data-action="new-receipt" type="button">${icon('plus')} 新增收款单</button>`);
  } else {
    const rows = data.rows || [];
    host.innerHTML = `<div class="table-wrap"><table class="data-table metric-table table-dense sp-table" id="receipt-table">
      <colgroup><col style="width:34px"><col style="width:132px"><col style="width:86px"><col><col style="width:86px"><col style="width:104px"><col style="width:104px"><col style="width:104px"><col style="width:128px"><col style="width:88px"></colgroup>
      <thead><tr><th class="col-check sp-fix-1"><input type="checkbox" id="receipt-select-all" /></th><th class="sp-fix-2">收款单号</th><th>日期</th><th>客户</th><th>方式</th><th class="num">金额</th><th class="num">已核销</th><th class="num">预收余额</th><th>状态</th><th class="col-ops sp-fix-end"></th></tr></thead>
      <tbody>${rows.map(receiptRowHTML).join('')}<tr id="receipt-empty" ${rows.length ? 'hidden' : ''}><td colspan="10" class="table-empty">没有符合筛选条件的收款单</td></tr></tbody></table></div>
      <div class="sp-foot"><div id="receipt-table-pager" class="sp-pager">${receiptPagerHTML(receiptList.total, receiptList.page, receiptList.pages)}</div></div>`;
  }
  updateReceiptCountAndStats();
  updateReceiptBar();
}

async function loadReceiptPage(page = 1) {
  const host = document.querySelector('#receipt-body');
  if (!host) return;
  receiptList.page = page;
  const seq = ++receiptList.seq;
  try {
    const response = await fetch(`/api/list?${receiptQueryParams(page).toString()}`, { credentials: 'same-origin' });
    if (response.status === 404 || response.status === 405) throw new Error('服务端版本过旧（缺少 /api/list），请重启服务或部署新版本');
    const data = await response.json();
    if (seq !== receiptList.seq) return;
    if (!data.ok) throw new Error(data.error || '收款单加载失败');
    applyReceiptPage(data);
  } catch (error) {
    if (seq !== receiptList.seq) return;
    const target = document.querySelector('#receipt-body');
    if (target) target.innerHTML = `<div class="table-empty">${esc(error.message || '收款单加载失败')}，<button class="link-btn" data-action="reload-receipt-page" type="button">重试</button></div>`;
    toast(error.message || '收款单加载失败', 'error');
  }
}

function refreshReceiptList() {
  return loadReceiptPage(receiptList.page);
}

let receiptSummaryCache = null;

async function loadReceiptSummary() {
  const host = document.querySelector('#receipt-customer-summary');
  if (!host) return;
  try {
    const res = await fetch('/api/receipts/summary', { credentials: 'same-origin' });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || '收款汇总加载失败');
    receiptSummaryCache = data.customers || [];
    const summaryHtml = `<div class="sp-card-top">
        <span class="sp-card-meta">客户收款核对</span>
        <span class="badge">${receiptSummaryCache.length} 个客户</span>
        <span class="sp-card-meta sp-dim">销售应收、实际收款、已核销、预收和未收，一屏核对</span>
      </div>
      <div class="table-wrap"><table class="data-table metric-table table-dense sp-table">
        <colgroup><col style="width:260px"><col style="width:120px"><col style="width:120px"><col style="width:120px"><col style="width:120px"><col style="width:120px"><col style="width:90px"><col style="width:100px"></colgroup>
        <thead><tr><th class="sp-fix-1">客户</th><th class="num">销售应收</th><th class="num">实际已收</th><th class="num">已核销</th><th class="num">预收余额</th><th class="num">待收</th><th class="num">收款笔数</th><th class="col-ops sp-fix-end"></th></tr></thead><tbody>
      ${receiptSummaryCache.length ? receiptSummaryCache.map((c) => `<tr><td class="sp-fix-1">${esc(c.customerName)}</td><td class="num sp-amount">${money(c.salesTotal || 0)}</td><td class="num sp-amount">${money(c.salesReceived || 0)}</td><td class="num sp-paid">${money(c.allocated)}</td><td class="num ${c.prepaid ? 'sp-unpaid-part' : 'sp-paid'}">${money(c.prepaid)}</td><td class="num ${c.salesUnpaid ? 'sp-unpaid-none' : 'sp-paid'}">${money(c.salesUnpaid || 0)}</td><td class="num">${c.count}</td><td class="col-ops sp-fix-end"><button class="btn sm" data-action="receipt-customer-detail" data-customer="${esc(c.customerId)}" type="button">核对明细</button></td></tr>`).join('') : '<tr><td colspan="8" class="table-empty">还没有有效收款单或销售单</td></tr>'}
      </tbody></table></div>`;
    host.innerHTML = summaryHtml;
    setReceiptTabCount('customers', receiptSummaryCache.length);
    const inline = document.querySelector('#receipt-customer-summary-inline');
    if (inline) inline.innerHTML = summaryHtml;
  } catch (error) {
    host.innerHTML = `<div class="card-body report-note">收款汇总加载失败：${esc(error.message)}</div>`;
  }
}

function openReceiptCustomerDetail(customerId) {
  const customer = (receiptSummaryCache || []).find((c) => c.customerId === customerId);
  if (!customer) { toast('客户收款汇总不存在，请刷新', 'warn'); return; }
  const orders = customer.orders || [];
  openModal({
    title: `核对明细 · ${customer.customerName}`,
    subtitle: `应收 ${money(customer.salesTotal || 0)} · 已收 ${money(customer.salesReceived || 0)} · 预收 ${money(customer.prepaid)} · 待收 ${money(customer.salesUnpaid || 0)}`,
    size: 'lg',
    body: `<div class="section-stack">
      <div class="kpi-strip">
        <div class="kpi-cell"><div class="kpi-label">销售应收</div><div class="kpi-value">${money(customer.salesTotal || 0)}</div></div>
        <div class="kpi-cell"><div class="kpi-label">实际已收</div><div class="kpi-value green">${money(customer.salesReceived || 0)}</div></div>
        <div class="kpi-cell"><div class="kpi-label">预收余额</div><div class="kpi-value ${customer.prepaid ? 'amber' : ''}">${money(customer.prepaid)}</div></div>
        <div class="kpi-cell"><div class="kpi-label">待收</div><div class="kpi-value ${customer.salesUnpaid ? 'red' : ''}">${money(customer.salesUnpaid || 0)}</div></div>
      </div>

      <div class="card">
        <div class="card-head"><div><h3 class="card-title">收款单</h3><p class="card-sub">每张收款单一行，核销去向在最后一列</p></div><span class="badge">${customer.receipts.length} 张</span></div>
        <div class="table-wrap" style="max-height:230px;overflow:auto"><table class="data-table"><thead><tr><th>收款单号</th><th>日期</th><th>方式</th><th class="num">收款金额</th><th class="num">已核销</th><th class="num">预收</th><th>核销去向</th></tr></thead><tbody>
          ${customer.receipts.length ? customer.receipts.map((r) => `<tr><td class="code-text">${esc(r.no)}</td><td class="muted">${esc(r.date)}</td><td>${esc(r.method)}</td><td class="num money">${money(r.amount)}</td><td class="num money">${money(r.allocated)}</td><td class="num money ${r.remaining ? 'delta-minus' : 'muted'}">${money(r.remaining)}</td><td>${(r.allocations || []).length ? r.allocations.map((a) => `<button class="link-btn code-text" data-action="view-sale" data-id="${esc(a.saleId)}" type="button">${esc(a.saleNo || '—')}</button> <span class="muted">${money(a.amount)}</span>`).join('<br>') : '<span class="muted">全部预收</span>'}</td></tr>`).join('') : '<tr><td colspan="7" class="table-empty">没有收款单</td></tr>'}
        </tbody></table></div>
      </div>

      <div class="card">
        <div class="card-head"><div><h3 class="card-title">销售订单</h3><p class="card-sub">应收、已收、待收用于核对</p></div><span class="badge">${orders.length} 张</span></div>
        <div class="table-wrap" style="max-height:230px;overflow:auto"><table class="data-table"><thead><tr><th>销售单号</th><th>日期</th><th class="num">应收</th><th class="num">已收</th><th class="num">待收</th><th>状态</th></tr></thead><tbody>
          ${orders.length ? orders.map((o) => `<tr><td><button class="link-btn code-text" data-action="view-sale" data-id="${esc(o.id)}" type="button">${esc(o.no)}</button></td><td class="muted">${esc(o.date)}</td><td class="num money">${money(o.total)}</td><td class="num money">${money(o.received)}</td><td class="num money ${o.unpaid ? 'delta-minus' : 'muted'}">${money(o.unpaid)}</td><td>${statusBadge('sale', o.status)}</td></tr>`).join('') : '<tr><td colspan="6" class="table-empty">没有销售订单</td></tr>'}
        </tbody></table></div>
      </div>
    </div>`,
    footer: '<button class="btn" data-action="close-modal" type="button">关闭</button>',
  });
}

async function loadReceiptAnomalies() {
  const host = document.querySelector('#receipt-anomaly-card');
  if (!host) return;
  try {
    const res = await fetch('/api/receipts/anomalies', { credentials: 'same-origin' });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || '异常核对失败');
    receiptAnomalyCache = data.rows || [];
    host.innerHTML = `<div class="sp-card-top">
        <span class="sp-card-meta">异常核对</span>
        <span class="badge ${data.total ? 'red' : 'green'}">${data.total ? data.total + ' 项异常' : '全部正常'}</span>
        <span class="sp-card-meta sp-dim">核销超收款、退款超收款、核销孤儿、重复单号</span>
      </div>` +
      (data.total ? `<div class="table-wrap"><table class="data-table metric-table table-dense sp-table">
        <colgroup><col style="width:160px"><col style="width:150px"><col style="width:150px"><col></colgroup>
        <thead><tr><th>类型</th><th>收款单</th><th>销售单</th><th>说明</th></tr></thead><tbody>${data.rows.map((r) => `<tr><td><span class="badge ${r.level === 'danger' ? 'red' : 'amber'}">${esc(r.type)}</span></td><td>${r.receiptId ? `<button class="link-btn code-text" data-action="view-receipt" data-id="${esc(r.receiptId)}" type="button">${esc(r.receiptNo || '—')}</button>` : esc(r.receiptNo || '—')}</td><td class="code-text">${esc(r.saleNo || '—')}</td><td class="muted">${esc(r.detail || '')}</td></tr>`).join('')}</tbody></table></div>` : '<div class="table-empty">当前没有发现收款异常。</div>');
    setReceiptTabCount('anomalies', data.total);
  } catch (error) {
    host.innerHTML = `<div class="card-body report-note">异常核对失败：${esc(error.message)}</div>`;
  }
}

async function loadReceiptAllocations(page = 1) {
  const host = document.querySelector('#receipt-allocation-body');
  if (!host) return;
  const seq = ++allocationList.seq;
  const q = String(document.querySelector('#allocation-q')?.value || '').trim();
  const customer = String(document.querySelector('#allocation-customer')?.value || 'all');
  const from = String(document.querySelector('#allocation-from')?.value || '');
  const to = String(document.querySelector('#allocation-to')?.value || '');
  const params = new URLSearchParams({ page: String(page), size: '50', q, customer, from, to });
  try {
    const res = await fetch(`/api/receipts/allocations?${params.toString()}`, { credentials: 'same-origin' });
    const data = await res.json();
    if (seq !== allocationList.seq) return;
    if (!res.ok || !data.ok) throw new Error(data.error || '核销记录加载失败');
    allocationList.page = data.page; allocationList.pages = data.pages; allocationList.total = data.total; allocationList.amount = data.amount;
    const badge = document.querySelector('#allocation-badge');
    if (badge) badge.textContent = `${data.total} 条 · ${money(data.amount)}`;
    host.innerHTML = data.rows.length ? `<div class="table-wrap"><table class="data-table metric-table table-dense sp-table">
      <colgroup><col style="width:96px"><col style="width:140px"><col><col style="width:140px"><col style="width:120px"><col style="width:90px"></colgroup>
      <thead><tr><th>日期</th><th>收款单号</th><th>客户</th><th>销售单号</th><th class="num">核销金额</th><th>操作人</th></tr></thead><tbody>
      ${data.rows.map((r) => `<tr><td class="sp-at mono">${esc(r.receiptDate)}</td><td><button class="link-btn code-text" data-action="view-receipt" data-id="${esc(r.receiptId)}" type="button">${esc(r.receiptNo)}</button></td><td>${esc(r.customerName)}</td><td><button class="link-btn code-text" data-action="view-sale" data-id="${esc(r.saleId)}" type="button">${esc(r.saleNo || '—')}</button></td><td class="num sp-amount">${money(r.amount)}</td><td class="sp-by">${esc(r.operator || '—')}</td></tr>`).join('')}
      </tbody></table></div><div class="sp-foot"><div class="pager"><span class="pager-info">共 ${data.total} 条 · 第 ${data.page}/${data.pages} 页</span><button class="btn sm" data-action="receipt-allocation-page" data-page="${data.page - 1}" ${data.page <= 1 ? 'disabled' : ''}>上一页</button><button class="btn sm" data-action="receipt-allocation-page" data-page="${data.page + 1}" ${data.page >= data.pages ? 'disabled' : ''}>下一页</button></div></div>` : '<div class="table-empty">没有核销记录</div>';
    setReceiptTabCount('allocations', data.total);
  } catch (error) { host.innerHTML = `<div class="table-empty">${esc(error.message)}</div>`; }
}

function receiptTabCounts() {
  return {
    receipts: receiptList.total,
    allocations: allocationList.total,
    customers: (receiptSummaryCache || []).length,
    refunds: (refundList.stats?.count ?? refundList.total) || 0,
    anomalies: (receiptAnomalyCache || []).length,
  };
}

function receiptTabsHTML() {
  const labels = [['receipts', '收款记录'], ['allocations', '核销记录'], ['customers', '客户核对'], ['refunds', '退款记录'], ['anomalies', '异常核对']];
  const counts = receiptTabCounts();
  return `<div class="sp-tabs" id="receipt-tabs">${labels.map(([key, label]) => `<button class="status-tab ${receiptTab === key ? 'active' : ''}" data-action="receipt-tab" data-tab="${key}" type="button">${label}<span id="receipt-tab-count-${key}">${counts[key] || 0}</span></button>`).join('')}</div>`;
}

function setReceiptTabCount(key, n) {
  const el = document.querySelector(`#receipt-tab-count-${key}`);
  if (el) el.textContent = String(Number(n) || 0);
}

export function renderReceipts() {
  const stats = receiptStatSnapshot();
  setTimeout(loadReceiptSummary, 0);
  setTimeout(loadReceiptAllocations, 0);
  setTimeout(loadReceiptAnomalies, 0);
  return `<div class="section-stack sp-page">
    <div class="sp-head">
      <div class="sp-head-text"><h2>收款</h2><p>客户余额、快速收款、退款</p></div>
      <div class="sp-head-actions">
        <button class="btn" data-action="refund-prepayment" type="button">${icon('rotate')} 现金退款</button>
        <button class="btn" data-action="new-receipt" type="button">${icon('plus')} 预收/手动核销</button>
        <button class="btn primary" data-action="quick-receipt" type="button">${icon('wallet')} 收款</button>
      </div>
    </div>

    <div class="sp-money">
      <div class="sp-money-cell"><span class="sp-money-k">收款合计</span><span class="sp-money-v" id="receipt-stat-total">${money(stats.total)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">客户预收</span><span class="sp-money-v ${stats.prepaid ? '' : 'is-zero'}" id="receipt-stat-prepaid">${money(stats.prepaid)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">客户待收</span><span class="sp-money-v ${stats.owed ? 'is-due' : 'is-zero'}" id="receipt-stat-owed">${money(stats.owed)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">收款单</span><span class="sp-money-v" id="receipt-stat-count">${stats.count} <em>张</em></span></div>
      <div class="sp-money-note" id="receipt-stat-total-foot">${stats.count} 张有效收款单</div>
    </div>

    <div class="sp-workbar">
      ${receiptTabsHTML()}
      <div class="sp-workbar-right">
        <button class="sp-tool" data-action="export-receipt-tab" type="button">${icon('download')} 导出当前</button>
      </div>
    </div>

    <div data-receipt-panel="receipts" ${receiptTab === 'receipts' ? '' : 'hidden'}>
      <div class="sp-filter">${filterBarHTML('receipt-table', receiptFilterFields(), { searchPlaceholder: '收款单号 / 客户 / 备注（可粘贴多个）' })}</div>
      <section class="sp-card">
        <div class="sp-card-top">
          <span class="sp-card-meta" id="receipt-count">共 ${receiptList.total} 张收款单</span>
          <span class="sp-card-meta sp-dim">勾选后可在底部批量删除</span>
        </div>
        <div id="receipt-body"><div class="table-empty">正在加载收款单…</div></div>
        <div class="batch-bar" id="receipt-batch-bar" hidden>
          <span class="batch-info" id="receipt-batch-info"></span>
          <button class="btn sm danger" data-action="receipt-batch-delete" type="button">批量删除</button>
          <button class="btn sm ghost" data-action="clear-receipt-selection" type="button">清空选择</button>
        </div>
      </section>
    </div>

    <div data-receipt-panel="customers" ${receiptTab === 'customers' ? '' : 'hidden'}>
      <section class="sp-card" id="receipt-customer-summary"><div class="sp-card-top"><span class="sp-card-meta">客户收款核对</span><span class="sp-card-meta sp-dim">正在加载…</span></div></section>
    </div>

    <div data-receipt-panel="anomalies" ${receiptTab === 'anomalies' ? '' : 'hidden'}>
      <section class="sp-card" id="receipt-anomaly-card"><div class="sp-card-top"><span class="sp-card-meta">异常核对</span><span class="sp-card-meta sp-dim">正在核对…</span></div></section>
    </div>

    <div data-receipt-panel="allocations" ${receiptTab === 'allocations' ? '' : 'hidden'}>
      <div class="sp-filter"><div class="filter-bar">
        <div class="search-box">${icon('search')}<input id="allocation-q" placeholder="收款单 / 销售单 / 客户" autocomplete="off" /></div>
        <div class="field"><label>客户</label><select id="allocation-customer"><option value="all">全部</option>${(store.state.customers || []).map((c) => `<option value="${esc(c.id)}">${esc(c.code)} · ${esc(c.name)}</option>`).join('')}</select></div>
        <div class="field"><label>开始</label><input id="allocation-from" type="date" /></div>
        <div class="field"><label>结束</label><input id="allocation-to" type="date" /></div>
        <button class="btn sm" data-action="receipt-allocation-search" type="button">查询</button>
      </div></div>
      <section class="sp-card">
        <div class="sp-card-top">
          <span class="sp-card-meta">核销记录</span>
          <span class="badge" id="allocation-badge">正在加载…</span>
          <span class="sp-card-meta sp-dim">一条核销记录对应一张收款单和一张销售单</span>
        </div>
        <div id="receipt-allocation-body"><div class="table-empty">正在加载核销记录…</div></div>
      </section>
    </div>

    <div data-receipt-panel="refunds" ${receiptTab === 'refunds' ? '' : 'hidden'}>${refundCardHTML()}</div>
  </div>`;
}

/* ---------------- 退款记录（同样走 /api/list?kind=refunds） ---------------- */
function refundCardHTML() {
  const stats = refundList.stats || { count: 0, total: 0 };
  return `<div class="sp-filter">${filterBarHTML('refund-table', refundFilterFields(), { searchPlaceholder: '退款单号 / 客户 / 收款单号' })}</div>
  <section class="sp-card">
    <div class="sp-card-top">
      <span class="badge ${stats.count ? 'amber' : ''}" id="refund-badge">${stats.count} 笔 · ${money(stats.total)}</span>
      <span class="sp-card-meta sp-dim">客户退货或需要退款时，点页头「现金退款」登记</span>
    </div>
    <div id="refund-body"><div class="table-empty">正在加载退款记录…</div></div>
  </section>`;
}

function refundRowHTML(x) {
  return `<tr class="refund-row" data-id="${esc(x.id)}" data-receipt-id="${esc(x.receiptId)}" data-date="${esc(x.date)}" data-method="${esc(x.method)}" data-source="${x.source}" data-amount="${x.amount}" data-customer="${esc(x.customerId)}" data-search="${esc(`${x.no} ${x.customerName} ${x.note} ${x.saleNo} ${x.receiptNo}`.toLowerCase())}">
    <td class="sp-fix-1 code-text">${esc(x.no || '—')}</td>
    <td class="sp-at mono">${esc(x.date)}</td>
    <td class="sp-cust">${esc(x.customerName)}</td>
    <td class="num sp-unpaid-none">-${money(x.amount)}</td>
    <td><span class="badge gray">${esc(x.method)}</span></td>
    <td>${x.receiptId ? `<button class="link-btn code-text" data-action="view-receipt" data-id="${esc(x.receiptId)}" type="button">${esc(x.receiptNo)}</button>` : `<span class="sp-dash">${esc(x.receiptNo || '现金退款')}</span>`}</td>
    <td class="sp-address" title="${esc(x.saleNo || '')}">${esc(x.saleNo || '—')}</td>
    <td class="muted" title="${esc(x.note || '')}">${esc(x.note || '—')}</td>
    <td class="sp-by">${esc(x.by || '—')}</td>
    <td class="col-ops sp-fix-end"><div class="sp-ops"><button class="sp-op" data-action="void-refund" data-id="${esc(x.receiptId)}" data-refund-id="${esc(x.id)}" data-no="${esc(x.no)}" data-amount="${esc(Number(x.amount).toFixed(2))}" type="button" title="撤销这笔退款">${icon('trash')}</button></div></td>
  </tr>`;
}

function refundPagerHTML(total, page, pages) {
  if (pages <= 1) return `<div class="pager"><span class="pager-info">共 ${total} 笔 · 第 1/1 页</span></div>`;
  const btn = (p, label, disabled) => `<button class="btn sm" data-action="refund-page" data-page="${p}" type="button" ${disabled ? 'disabled' : ''}>${label}</button>`;
  return `<div class="pager"><span class="pager-info">共 ${total} 笔 · 第 ${page}/${pages} 页</span>
    ${btn(1, '首页', page <= 1)}${btn(page - 1, '上一页', page <= 1)}
    ${btn(page + 1, '下一页', page >= pages)}${btn(pages, '末页', page >= pages)}</div>`;
}

function applyRefundPage(data) {
  refundList.page = Number(data.page) || 1;
  refundList.pages = Number(data.pages) || 1;
  refundList.total = Number(data.total) || 0;
  if (data.stats) refundList.stats = data.stats;
  refundList.rows = new Map((data.rows || []).map((row) => [row.id, row]));
  const badge = document.querySelector('#refund-badge');
  if (badge) {
    const stats = refundList.stats || { count: refundList.total, total: 0 };
    badge.textContent = `${stats.count} 笔 · ${money(stats.total)}`;
    badge.className = `badge ${stats.count ? 'amber' : ''}`;
  }
  const host = document.querySelector('#refund-body');
  if (!host) return;
  const rows = data.rows || [];
  setReceiptTabCount('refunds', (refundList.stats?.count ?? refundList.total) || 0);
  if (!refundList.total) {
    host.innerHTML = '<div class="table-empty">还没有退款记录。客户退货或需要退款时，点页头「现金退款」登记。</div>';
    return;
  }
  host.innerHTML = `<div class="table-wrap"><table class="data-table metric-table table-dense sp-table" id="refund-table">
      <colgroup><col style="width:132px"><col style="width:86px"><col><col style="width:104px"><col style="width:86px"><col style="width:132px"><col style="width:132px"><col style="width:150px"><col style="width:82px"><col style="width:64px"></colgroup>
      <thead><tr><th class="sp-fix-1">退款单号</th><th>日期</th><th>客户</th><th class="num">金额</th><th>方式</th><th>来源</th><th>关联销售单</th><th>备注</th><th>操作人</th><th class="col-ops sp-fix-end"></th></tr></thead>
      <tbody>${rows.map(refundRowHTML).join('')}<tr id="refund-empty" ${rows.length ? 'hidden' : ''}><td colspan="10" class="table-empty">没有符合筛选条件的退款</td></tr></tbody>
    </table></div><div class="sp-foot"><div id="refund-table-pager" class="sp-pager">${refundPagerHTML(refundList.total, refundList.page, refundList.pages)}</div></div>`;
}

async function loadRefundPage(page = 1) {
  const host = document.querySelector('#refund-body');
  if (!host) return;
  refundList.page = page;
  const seq = ++refundList.seq;
  try {
    const response = await fetch(`/api/list?${refundQueryParams(page).toString()}`, { credentials: 'same-origin' });
    const data = await response.json();
    if (seq !== refundList.seq) return;
    if (!data.ok) throw new Error(data.error || '退款记录加载失败');
    applyRefundPage(data);
  } catch (error) {
    if (seq !== refundList.seq) return;
    const target = document.querySelector('#refund-body');
    if (target) target.innerHTML = `<div class="table-empty">${esc(error.message || '退款记录加载失败')}，<button class="link-btn" data-action="reload-refund-page" type="button">重试</button></div>`;
    toast(error.message || '退款记录加载失败', 'error');
  }
}

function openNewReceipt() {
  const list = customers();
  if (!list.length) { toast('请先在客户里新增客户', 'warn'); return; }
  openModal({
    title: '新增收款单',
    subtitle: '可以先记预收，之后再核销到销售单',
    size: 'sm',
    body: `<form id="receipt-form" data-form="receipt">
      <div class="field"><label>客户 <span style="color:var(--danger)">*</span></label><select name="customerId">${list.map((c) => `<option value="${esc(c.id)}">${esc(c.code)} · ${esc(c.name)}</option>`).join('')}</select></div>
      <div class="form-grid cols-2">
        <div class="field"><label>收款金额</label><input name="amount" type="number" min="0.01" step="0.01" required /></div>
        <div class="field"><label>收款日期</label><input name="date" type="date" value="${today()}" /></div>
        <div class="field"><label>收款方式</label><select name="method">${PAYMENT_METHODS.map((m) => `<option value="${m}">${m}</option>`).join('')}</select></div>
        <div class="field"><label>备注</label><input name="note" placeholder="选填，例如预收定金" maxlength="200" /></div>
      </div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="receipt-form">保存</button>`,
  });
}

async function openAllocateReceipt(id) {
  const receipt = await store.doc('receipts', id);
  if (!receipt) { toast('收款单不存在或已被删除', 'warn'); return; }
  const remaining = receiptRemaining(receipt);
  if (remaining <= 0) { toast('这张收款单已经全部核销', 'warn'); return; }
  // v2.91（登录瘦身）：待收销售单改由服务端轻量接口返回，不再依赖整库 sales
  let data;
  try {
    const response = await fetch('/api/customer-open-sales?customerId=' + encodeURIComponent(receipt.customerId), { credentials: 'same-origin' });
    data = await response.json();
  } catch (error) {
    toast('待收销售单加载失败，请稍后重试', 'error', 5000);
    return;
  }
  if (!data?.ok) { toast(data?.error || '待收销售单加载失败', 'error', 5000); return; }
  const sales = data.rows || [];
  if (!sales.length) { toast('该客户没有待收的销售单', 'warn'); return; }
  const rows = sales.map((s) => {
    const unpaid = Math.max(0, Math.round(Number(s.unpaid || 0) * 100) / 100);
    return `<tr class="alloc-row" data-id="${esc(s.id)}" data-group="${esc(s.orderGroupNo || '')}" data-max="${unpaid}">
      <td class="code-text">${esc(s.no)}</td><td class="muted">${esc(s.date)}</td>
      <td class="code-text">${esc(s.orderGroupNo || '—')}</td>
      <td class="num money">${money(unpaid)}</td>
      <td class="num"><input class="alloc-amount" data-id="${esc(s.id)}" type="number" min="0" max="${unpaid}" step="0.01" value="0" style="width:120px;text-align:right" /></td>
    </tr>`;
  }).join('');
  openModal({
    title: '核销预收款',
    subtitle: `${receipt.no} · 可用余额 ${money(remaining)}`,
    size: 'lg',
    body: `<form id="receipt-allocate-form" data-form="receipt-allocate" data-id="${esc(id)}" data-remaining="${remaining}">
      <div class="banner info">${icon('help')}<div>可先按订单组筛选，再核销到一张或多张销售单；核销后销售单已收款增加。</div></div>
      <div class="field" style="max-width:240px"><label>订单组筛选</label><select id="alloc-group-filter">${groupOptions(sales)}</select></div>
      <div class="field" style="max-width:200px"><label>业务日期（记到哪个月）</label><input name="date" type="date" value="${today()}" /></div>
      <div class="btn-row" style="margin:8px 0"><button class="btn sm" type="button" data-action="alloc-auto">按余额自动分配</button></div>
      <div class="table-wrap" style="max-height:300px;overflow:auto"><table class="data-table batch-table">
        <thead><tr><th>单号</th><th>日期</th><th>订单组</th><th class="num">待收</th><th class="num">本次核销</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="receipt-allocate-form">确认核销</button>`,
  });
}

export function customerAdvance(customerId) {
  return Math.round(((store.state.receipts || [])
    .filter((r) => !r.cancelledAt && r.customerId === customerId)
    .reduce((sum, r) => sum + receiptRemaining(r), 0)) * 100) / 100;
}

function unpaidSalesOf(customerId) {
  return store.state.sales
    .filter((s) => s.customerId === customerId && s.status !== 'cancelled' && s.totalAmount - s.received > 0.005)
    .sort((a, b) => `${a.date}${a.no}`.localeCompare(`${b.date}${b.no}`));
}

function groupOptions(sales) {
  const groups = [...new Set(sales.map((s) => s.orderGroupNo).filter(Boolean))];
  return `<option value="">全部订单组</option>${groups.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('')}`;
}
function applyGroupFilter(selectId, rowSelector) {
  const value = document.querySelector(selectId)?.value || '';
  document.querySelectorAll(rowSelector).forEach((row) => {
    row.hidden = Boolean(value) && row.dataset.group !== value;
  });
}

function mergeRowsHTML(customerId) {
  const sales = unpaidSalesOf(customerId);
  if (!sales.length) return '<tr><td colspan="4" class="table-empty">该客户没有待收的销售单</td></tr>';
  return sales.map((s) => {
    const unpaid = Math.max(0, Math.round((s.totalAmount - s.received) * 100) / 100);
    return `<tr class="merge-row" data-id="${esc(s.id)}" data-group="${esc(s.orderGroupNo || '')}" data-max="${unpaid}">
      <td class="code-text">${esc(s.no)}</td><td class="muted">${esc(s.date)}</td>
      <td class="code-text">${esc(s.orderGroupNo || '—')}</td>
      <td class="num money">${money(unpaid)}</td>
      <td class="num"><input class="merge-amount" data-id="${esc(s.id)}" type="number" min="0" max="${unpaid}" step="0.01" value="0" style="width:120px;text-align:right" /></td>
    </tr>`;
  }).join('');
}

async function openMergeAllocate() {
  if (store.slim) {
    toast('正在加载收款与销售单…', 'info', 1200);
    await store.ensureFull();
  }
  const rows = customers()
    .map((c) => ({ c, balance: customerAdvance(c.id), sales: unpaidSalesOf(c.id) }))
    .filter((x) => x.balance > 0 && x.sales.length > 0);
  if (!rows.length) { toast('没有可核销的预收余额（或客户没有待收的销售单）', 'warn'); return; }
  openModal({
    title: '合并核销预收',
    subtitle: '把一个客户名下多张收款单的余额一次性核销',
    size: 'lg',
    body: `<form id="merge-allocate-form" data-form="merge-allocate">
      <div class="banner info">${icon('help')}<div>余额按收款单日期从早到晚依次扣减；核销后对应销售单的已收款增加。</div></div>
      <div class="field"><label>客户</label><select id="merge-customer" name="customerId">
        ${rows.map((x) => `<option value="${esc(x.c.id)}" data-balance="${x.balance}">${esc(x.c.code)} · ${esc(x.c.name)}（可用 ${money(x.balance)}）</option>`).join('')}
      </select></div>
      <div class="field"><label>订单组筛选</label><select id="merge-group-filter">${groupOptions(unpaidSalesOf(rows[0].c.id))}</select></div>
      <div class="field" style="max-width:200px"><label>业务日期（记到哪个月）</label><input name="date" type="date" value="${today()}" /></div>
      <div class="summary-row"><span>可用预收余额</span><strong id="merge-balance">${money(rows[0].balance)}</strong></div>
      <div class="btn-row" style="margin:8px 0"><button class="btn sm" type="button" data-action="merge-auto">按余额自动分配</button></div>
      <div class="table-wrap" style="max-height:300px;overflow:auto"><table class="data-table batch-table">
        <thead><tr><th>单号</th><th>日期</th><th>订单组</th><th class="num">待收</th><th class="num">本次核销</th></tr></thead>
        <tbody id="merge-rows">${mergeRowsHTML(rows[0].c.id)}</tbody>
      </table></div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="merge-allocate-form">确认核销</button>`,
  });
}

function saleOptionsFor(customerId) {
  const sales = (store.state.sales || [])
    .filter((s) => s.customerId === customerId && s.status !== 'cancelled')
    .sort((a, b) => `${b.date}${b.no}`.localeCompare(`${a.date}${a.no}`))
    .slice(0, 100);
  return `<option value="">不关联</option>${sales.map((s) => `<option value="${esc(s.id)}">${esc(s.no)} · ${esc(s.status === 'returned' ? '已退货' : (s.status === 'completed' ? '已完成' : s.status))} · ${money(s.totalAmount)}</option>`).join('')}`;
}

async function openRefundModal() {
  // v2.91（登录瘦身）：关联销售单下拉需要完整销售单；slim 下先拉整库（低频操作）
  if (store.slim) {
    toast('正在加载客户与销售单…', 'info', 1200);
    await store.ensureFull();
  }
  const rows = customers()
    .map((c) => ({ c, balance: store.balanceOf(c.id) ?? customerBalance(store.state, c.id) }))
    .filter((x) => x.balance > 0.005);
  if (!rows.length) { toast('没有可退的客户余额', 'warn'); return; }
  openModal({
    title: '现金退款给客户',
    subtitle: '从客户余额里扣减，单独记一笔现金退款支出',
    size: 'sm',
    body: `<form id="refund-form" data-form="refund">
      <div class="field"><label>客户</label><select id="refund-customer" name="customerId">
        ${rows.map((x) => `<option value="${esc(x.c.id)}" data-balance="${x.balance}">${esc(x.c.code)} · ${esc(x.c.name)}（可退 ${money(x.balance)}）</option>`).join('')}
      </select></div>
      <div class="summary-row"><span>可退余额</span><strong id="refund-balance">${money(rows[0].balance)}</strong></div>
      <div class="field"><label>关联销售单（选填，便于追溯退货退款）</label><select id="refund-sale" name="saleId">${saleOptionsFor(rows[0].c.id)}</select></div>
      <div class="form-grid cols-2">
        <div class="field"><label>退款金额</label><input name="amount" type="number" min="0.01" step="0.01" max="${rows[0].balance}" required /></div>
        <div class="field"><label>退款日期</label><input name="date" type="date" value="${today()}" /></div>
        <div class="field"><label>退款方式</label><select name="method">${PAYMENT_METHODS.map((m) => `<option value="${m}">${m}</option>`).join('')}</select></div>
        <div class="field"><label>备注</label><input name="note" placeholder="选填，例如退货退款" maxlength="200" /></div>
      </div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="refund-form">确认退款</button>`,
  });
}

async function openReceiptDetail(id) {
  const receipt = await store.doc('receipts', id);
  if (!receipt) { toast('收款单不存在或已被删除', 'warn'); return; }
  const allocated = receiptAllocated(receipt);
  const remaining = receiptRemaining(receipt);
  const rows = (receipt.allocations || []).map((a) => `<div class="payment-row">
    <span class="code-text">${esc(a.saleNo)}</span>
    <strong>${money(a.amount)}</strong>
    <span class="payment-note">${a.date ? `业务日期 ${esc(a.date)}` : `核销于 ${a.at ? esc(dateTime(a.at)) : '—'}`}${a.date && a.at ? ` · 录入 ${esc(dateTime(a.at))}` : ''}${a.by ? ` · ${esc(a.by)}` : ''}</span>
    ${receipt.cancelledAt ? '<span class="badge gray">已作废</span>' : `<button class="icon-btn sm danger" type="button" data-action="void-receipt-allocation" data-id="${esc(receipt.id)}" data-allocation-id="${esc(a.id)}" data-sale-no="${esc(a.saleNo)}" data-amount="${esc(a.amount.toFixed(2))}" title="撤销这笔核销">${icon('trash', 13)}</button>`}
  </div>`).join('');
  openModal({
    title: `收款单 ${receipt.no}`,
    subtitle: `${receipt.date} · ${receipt.customerName} · ${receipt.method}`,
    size: 'md',
    body: `<div class="detail-topline">
      <div class="detail-pill"><span>金额</span><strong>${money(receipt.amount)}</strong></div>
      <div class="detail-pill"><span>已核销</span><strong>${money(allocated)}</strong></div>
      <div class="detail-pill"><span>预收余额</span><strong class="${remaining > 0 ? 'delta-minus' : ''}">${money(remaining)}</strong></div>
      <div class="detail-pill"><span>状态</span>${receipt.cancelledAt ? `<span class="badge gray">${receipt.reversedAt ? '已冲正' : '已作废'}</span>` : '<span class="badge green">有效</span>'}</div>
    </div>
    <div class="report-note" style="margin:6px 0 10px">${esc(receipt.note || '无备注')}${receipt.createdByName ? ` · 操作人 ${esc(receipt.createdByName)}` : ''}</div>
    <div class="linked-box">
      <div class="linked-head"><strong>核销明细（${(receipt.allocations || []).length} 笔）</strong>${receipt.cancelledAt ? '' : (remaining > 0 ? `<button class="link-btn" data-action="allocate-receipt" data-id="${esc(receipt.id)}" type="button">+ 继续核销</button>` : '')}</div>
      ${rows || '<div class="report-note">还没有核销，金额全部是预收余额</div>'}
    </div>
    <div class="linked-box">
      <div class="linked-head"><strong>退款记录（${(receipt.refunds || []).length} 笔）</strong></div>
      ${(receipt.refunds || []).length ? (receipt.refunds || []).map((x) => `<div class="payment-row">
        <span class="code-text">${esc(x.no || '—')}</span>
        <span class="mono">${esc(x.date)}</span>
        <span class="badge amber">${esc(x.method)}</span>
        <strong>-${money(x.amount)}</strong>
        <span class="payment-note">${esc(x.note || '')}${x.by ? ` · ${esc(x.by)}` : ''}${x.at ? ` · ${esc(dateTime(x.at))}` : ''}</span>
      </div>`).join('') : '<div class="report-note">没有退款记录</div>'}
    </div>`,
    footer: `<button class="btn" data-action="close-modal" type="button">关闭</button>`,
  });
}

/* 批量选择与删除（勾选跨页保留，合计用接口返回金额） */
const receiptSelected = new Set();
const receiptSelectedAmount = new Map();
function selectReceiptRow(id, amount) {
  receiptSelected.add(id);
  receiptSelectedAmount.set(id, Number(amount) || 0);
}
function unselectReceiptRow(id) {
  receiptSelected.delete(id);
  receiptSelectedAmount.delete(id);
}
function updateReceiptBar() {
  const bar = document.querySelector('#receipt-batch-bar');
  const info = document.querySelector('#receipt-batch-info');
  if (!bar || !info) return;
  if (!receiptSelected.size) { bar.hidden = true; info.textContent = ''; return; }
  bar.hidden = false;
  const total = [...receiptSelectedAmount.values()].reduce((sum, amount) => sum + amount, 0);
  info.textContent = `已选 ${receiptSelected.size} 张收款单 · 合计 ${money(total)}`;
}
document.addEventListener('change', (event) => {
  const t = event.target;
  if (t.id === 'receipt-select-all') {
    document.querySelectorAll('#receipt-table .receipt-select').forEach((box) => {
      box.checked = t.checked;
      const row = receiptList.rows.get(box.dataset.id);
      if (t.checked) selectReceiptRow(box.dataset.id, row?.amount);
      else unselectReceiptRow(box.dataset.id);
    });
    updateReceiptBar();
    return;
  }
  if (t.classList.contains('receipt-select')) {
    const row = receiptList.rows.get(t.dataset.id);
    if (t.checked) selectReceiptRow(t.dataset.id, row?.amount);
    else unselectReceiptRow(t.dataset.id);
    updateReceiptBar();
  }
});
function openQuickReceipt() {
  const list = customers();
  if (!list.length) { toast('请先建客户', 'warn'); return; }
  openModal({
    title: '收款（自动抵扣）',
    subtitle: '输入金额，系统自动抵扣最早欠款的订单；多余自动记预收',
    size: 'sm',
    body: `<form id="quick-receipt-form" data-form="quick-receipt">
      <div class="field"><label>客户 <span style="color:var(--danger)">*</span></label>
        <select name="customerId" required><option value="">请选择客户</option>${list.map((c) => `<option value="${esc(c.id)}">${esc(c.code)} · ${esc(c.name)}</option>`).join('')}</select>
      </div>
      <div class="field"><label>收款金额 <span style="color:var(--danger)">*</span></label><input name="amount" type="number" min="0.01" step="0.01" required placeholder="客户这次打了多少钱" /></div>
      <div class="field"><label>收款日期</label><input name="date" type="date" value="${today()}" required /></div>
      <div class="field"><label>收款方式</label><select name="method">${PAYMENT_METHODS.map((m) => `<option>${esc(m)}</option>`).join('')}</select></div>
      <div class="field"><label>备注</label><input name="note" maxlength="200" placeholder="选填" /></div>
      <div class="banner info" style="margin-top:6px"><div>不会手工核销：系统按订单日期从早到晚自动抵扣，抵不完的留作客户预收。</div></div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="quick-receipt-form">确认收款</button>`,
  });
}

registerActions({
  'receipt-saved-views': () => openSavedViews({ tableId: 'receipt-table', title: '收款查询视图' }),
  'quick-receipt': () => openQuickReceipt(),
  'receipt-page': (el) => loadReceiptPage(Number(el.dataset.page) || 1),
  'refund-page': (el) => loadRefundPage(Number(el.dataset.page) || 1),
  'reload-receipt-page': () => loadReceiptPage(receiptList.page),
  'reload-refund-page': () => loadRefundPage(refundList.page),
  'clear-receipt-selection': () => {
    receiptSelected.clear();
    receiptSelectedAmount.clear();
    document.querySelectorAll('#receipt-table .receipt-select').forEach((box) => { box.checked = false; });
    updateReceiptBar();
  },
  'receipt-batch-delete': async () => {
    const ids = [...receiptSelected];
    if (!ids.length) { toast('请先勾选收款单', 'warn'); return; }
    // v2.91（登录瘦身）：批量删除前按 id 取回单据（slim 下不再有整库 receipts）
    let list;
    try { list = await store.docs('receipts', ids); } catch (error) { toast(error.message || '收款单加载失败', 'error', 5000); return; }
    if (list.length !== ids.length) { toast('部分收款单已不存在，请刷新后重试', 'warn', 5000); return; }
    const blocked = list.filter((r) => (r.refundCount ?? (r.refunds || []).length) > 0);
    if (blocked.length) {
      confirmDialog({ title: '部分收款单不能删除', message: `以下收款单已有退款，请先撤销退款：<br/><br/>${blocked.map((r) => esc(r.no)).join('<br/>')}`, confirmText: '知道了', onConfirm: () => {} });
      return;
    }
    const total = list.reduce((sum, r) => sum + Number(r.amount || 0), 0);
    confirmDialog({
      title: `批量删除 ${list.length} 张收款单`,
      message: `<div style="line-height:1.9;text-align:left">合计 <strong>${money(total)}</strong>，删除后相关销售单待收增加、客户预收余额同步减少；不可恢复，写入审计日志。</div>`,
      confirmText: '确认删除',
      danger: true,
      onConfirm: async () => {
        try {
          for (const id of ids) await store.action('receipt.delete', { id });
          receiptSelected.clear();
          receiptSelectedAmount.clear();
          toast(`已删除 ${ids.length} 张收款单`, 'success', 3000);
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  },
});

registerActions({
  'export-receipt-tab': async () => {
    const kind = receiptTab;
    if (kind === 'anomalies') {
      downloadCSV('收款异常.csv', ['类型', '收款单号', '销售单号', '说明'], receiptAnomalyCache.map((r) => [r.type, r.receiptNo || '', r.saleNo || '', r.detail || '']));
      return;
    }
    const map = { receipts: 'receipts', allocations: 'allocations', customers: 'summary', refunds: 'refunds' };
    const type = map[kind];
    if (!type) return;
    try {
      const res = await fetch(`/api/receipts/export?kind=${type}`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error('导出失败');
      const names = { receipts: '收款记录.csv', allocations: '核销记录.csv', summary: '客户收款汇总.csv', refunds: '退款记录.csv' };
      downloadFile(names[type], await res.blob());
    } catch (error) { toast(error.message, 'error'); }
  },
  'receipt-tab': (el) => { receiptTab = el.dataset.tab || 'receipts'; appHooks.refresh(); },
  'receipt-allocation-search': () => loadReceiptAllocations(1),
  'receipt-allocation-page': (el) => loadReceiptAllocations(Number(el.dataset.page) || 1),
  'receipt-customer-detail': (el) => openReceiptCustomerDetail(el.dataset.customer),
  'new-receipt': () => openNewReceipt(),
  'refund-prepayment': () => openRefundModal(),
  'void-refund': (el) => {
    const { id, refundId, no, amount } = el.dataset;
    const isPayout = !id; // 新现金退款（refundPayouts）没有来源收款单
    confirmDialog({
      title: '撤销退款',
      message: isPayout
        ? `确定撤销现金退款 <strong>${esc(no || '')}</strong>（${esc(amount)} 元）吗？<br/><br/>撤销后这笔钱回到该客户的<strong>客户余额</strong>。`
        : `确定撤销退款 <strong>${esc(no || '')}</strong>（${esc(amount)} 元）吗？<br/><br/>撤销后这笔钱回到该收款单的<strong>预收余额</strong>，可重新核销或再退。`,
      confirmText: '撤销',
      danger: true,
      onConfirm: async () => {
        try {
          if (isPayout) await store.action('customer.payout.void', { payoutId: refundId });
          else await store.action('receipt.refund.void', { id, refundId });
          toast('退款已撤销');
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  },
  'view-receipt': (el) => openReceiptDetail(el.dataset.id),
  'void-receipt-allocation': (el) => {
    const { id, allocationId, saleNo, amount } = el.dataset;
    confirmDialog({
      title: '撤销核销',
      message: `确定撤销对 <strong>${esc(saleNo)}</strong> 的 ${esc(amount)} 元核销吗？<br/><br/>撤销后这笔钱回到本收款单的<strong>预收余额</strong>，销售单待收会自动增加。`,
      confirmText: '撤销',
      danger: true,
      onConfirm: async () => {
        try {
          await store.action('receipt.allocation.void', { id, allocationId });
          toast('已撤销核销，金额回到预收');
          appHooks.refresh();
          setTimeout(() => openReceiptDetail(id), 120);
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  },
  'merge-allocate': () => openMergeAllocate(),
  'merge-auto': () => {
    const select = document.querySelector('#merge-customer');
    const balance = Number(select?.selectedOptions?.[0]?.dataset.balance || 0);
    let remaining = balance;
    document.querySelectorAll('#merge-rows .merge-row').forEach((row) => {
      if (row.hidden) return;
      const max = Number(row.dataset.max || 0);
      const take = Math.min(max, Math.max(0, remaining));
      row.querySelector('.merge-amount').value = take.toFixed(2);
      remaining = Math.round((remaining - take) * 100) / 100;
    });
  },
  'allocate-receipt': (el) => openAllocateReceipt(el.dataset.id),
  'alloc-auto': () => {
    const form = document.querySelector('#receipt-allocate-form');
    let remaining = Number(form?.dataset.remaining || 0);
    document.querySelectorAll('#receipt-allocate-form .alloc-row').forEach((row) => {
      if (row.hidden) return;
      const max = Number(row.dataset.max || 0);
      const take = Math.min(max, Math.max(0, remaining));
      row.querySelector('.alloc-amount').value = take.toFixed(2);
      remaining = Math.round((remaining - take) * 100) / 100;
    });
  },
  'receipt-reverse': async (el) => {
    const row = receiptList.rows.get(el.dataset.id);
    if (!row) { toast('收款单不存在，请刷新', 'warn'); return; }
    openModal({
      title: '冲正收款单',
      subtitle: `${row.no} · ${row.customerName} · ${money(row.amount)}`,
      size: 'sm',
      body: `<form id="receipt-reverse-form" data-form="receipt-reverse" data-id="${esc(row.id)}">
        <div class="banner warn">${icon('alert')}<div>冲正会保留原收款单并整体作废，撤销全部核销，销售单待收会恢复。有退款记录的收款单不能冲正。</div></div>
        <div class="field"><label>冲正原因 <span style="color:var(--danger)">*</span></label><textarea name="reason" rows="3" maxlength="200" placeholder="例如：重复收款、金额录错"></textarea></div>
        <div class="form-error" hidden></div>
      </form>`,
      footer: '<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn danger" type="submit" form="receipt-reverse-form">确认冲正</button>',
    });
  },
  'cancel-receipt': async (el) => {
    const receipt = await store.doc('receipts', el.dataset.id);
    if (!receipt) { toast('收款单不存在或已被删除', 'warn'); return; }
    confirmDialog({
      title: '作废收款单',
      message: `确定作废 <strong>${esc(receipt.no)}</strong>（${money(receipt.amount)} 元）吗？<br/><br/>作废后，已核销的销售单待收金额会自动恢复。`,
      confirmText: '作废',
      danger: true,
      onConfirm: async () => {
        try {
          await store.action('receipt.cancel', { id: receipt.id });
          toast('收款单已作废');
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  },
  'delete-receipt': async (el) => {
    const receipt = await store.doc('receipts', el.dataset.id);
    if (!receipt) { toast('收款单不存在或已被删除', 'warn'); return; }
    const allocated = (receipt.allocations || []).reduce((sum, a) => sum + Number(a.amount || 0), 0);
    const saleCount = new Set((receipt.allocations || []).map((a) => a.saleId)).size;
    const lines = [
      `金额：<strong>${money(receipt.amount)}</strong> · 客户：${esc(receipt.customerName)}`,
      receipt.cancelledAt ? '该收款单已作废，删除只清理记录，不影响账务' : `已核销到 <strong>${saleCount}</strong> 张销售单（${money(allocated)}）`,
      receipt.cancelledAt ? '' : `删除后：销售单待收增加 <strong>${money(allocated)}</strong>，客户预收余额减少 <strong>${money(Math.max(0, receipt.amount - allocated))}</strong>`,
      '删除后不可恢复，操作写入审计日志。',
    ].filter(Boolean).map((line) => `<div style="margin:4px 0">${line}</div>`).join('');
    confirmDialog({
      title: '删除收款单 · 影响预览',
      message: lines,
      confirmText: '确认删除',
      danger: true,
      onConfirm: async () => {
        try {
          await store.action('receipt.delete', { id: receipt.id });
          toast('收款单已删除');
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  },
});

document.addEventListener('change', (event) => {
  const refundSel = event.target.closest('#refund-customer');
  if (refundSel) {
    const balance = Number(refundSel.selectedOptions?.[0]?.dataset.balance || 0);
    const el = document.querySelector('#refund-balance');
    if (el) el.textContent = money(balance);
    const amount = document.querySelector('#refund-form [name="amount"]');
    if (amount) amount.max = String(balance);
    const saleSelect = document.querySelector('#refund-sale');
    if (saleSelect) saleSelect.innerHTML = saleOptionsFor(refundSel.value);
    return;
  }
  const sel = event.target.closest('#merge-customer');
  if (!sel) return;
  const balance = Number(sel.selectedOptions?.[0]?.dataset.balance || 0);
  const balanceEl = document.querySelector('#merge-balance');
  if (balanceEl) balanceEl.textContent = money(balance);
  const tbody = document.querySelector('#merge-rows');
  if (tbody) tbody.innerHTML = mergeRowsHTML(sel.value);
  const groupSel = document.querySelector('#merge-group-filter');
  if (groupSel) groupSel.innerHTML = groupOptions(unpaidSalesOf(sel.value));
});

document.addEventListener('change', (event) => {
  if (event.target.matches('#alloc-group-filter')) {
    applyGroupFilter('#alloc-group-filter', '#receipt-allocate-form .alloc-row');
  }
  if (event.target.matches('#merge-group-filter')) {
    applyGroupFilter('#merge-group-filter', '#merge-rows .merge-row');
  }
});

registerForms({
  'quick-receipt': async (form) => {
    const values = formValues(form);
    try {
      const data = await store.action('receipt.auto', {
        customerId: values.customerId,
        amount: Number(values.amount),
        date: values.date,
        method: values.method,
        note: values.note,
      });
      closeModal();
      const receipt = data?.delta?.kinds?.receipts?.upsert?.[0];
      const count = receipt?.allocations?.length || 0;
      toast(`收款已记录：自动抵扣 ${count} 张订单${receipt && receipt.amount > receipt.allocations.reduce((sum, a) => sum + Number(a.amount || 0), 0) ? '，多余记预收' : ''}`, 'success', 3500);
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'receipt-reverse': async (form) => {
    const values = formValues(form);
    if (!String(values.reason || '').trim()) { setFormError(form, '请填写冲正原因'); return; }
    try {
      await store.action('receipt.reverse', { id: form.dataset.id, reason: String(values.reason).trim() });
      closeModal();
      toast('收款单已冲正', 'success');
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); }
  },
  receipt: async (form) => {
    const values = formValues(form);
    try {
      await store.action('receipt.create', {
        customerId: values.customerId,
        amount: values.amount,
        date: values.date,
        method: values.method,
        note: values.note,
        allocations: [],
      });
      closeModal();
      toast('收款单已保存');
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'receipt-allocate': async (form) => {
    const items = [...form.querySelectorAll('.alloc-amount')]
      .map((input) => ({ saleId: input.dataset.id, amount: Number(input.value) || 0 }))
      .filter((item) => item.amount > 0);
    if (!items.length) { setFormError(form, '请至少填写一张销售单的核销金额'); return; }
    try {
      await store.action('receipt.allocate', { id: form.dataset.id, allocations: items, date: new FormData(form).get('date') || '' });
      closeModal();
      toast('核销成功');
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'merge-allocate': async (form) => {
    const items = [...form.querySelectorAll('.merge-amount')]
      .map((input) => ({ saleId: input.dataset.id, amount: Number(input.value) || 0 }))
      .filter((item) => item.amount > 0);
    if (!items.length) { setFormError(form, '请至少填写一张销售单的核销金额'); return; }
    try {
      await store.action('receipt.allocate.merge', {
        customerId: form.querySelector('#merge-customer').value,
        allocations: items,
        date: new FormData(form).get('date') || '',
      });
      closeModal();
      toast('合并核销成功');
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  refund: async (form) => {
    const values = formValues(form);
    try {
      await store.action('receipt.refund', {
        customerId: values.customerId,
        amount: values.amount,
        date: values.date,
        method: values.method,
        note: values.note,
        saleId: values.saleId,
      });
      closeModal();
      toast('退款已记录');
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
});

function openRefundDetail(id, receiptId) {
  if (receiptId) { openReceiptDetail(receiptId); return; }
  // v2.91（登录瘦身）：现金退款（refundPayouts）不在 slim state 里，直接用 /api/list?kind=refunds 的行数据渲染详情
  const p = refundList.rows.get(id) || (store.state.refundPayouts || []).find((x) => x.id === id);
  if (!p) { toast('退款记录不存在或已被删除', 'warn'); return; }
  openModal({
    title: `现金退款 · ${p.no || ''}`,
    subtitle: `${p.date} · ${p.customerName || ''} · ${money(p.amount)}`,
    size: 'sm',
    body: `<div class="detail-info-grid">
      <div class="info-row"><span>退款单号</span><strong class="mono">${esc(p.no || '—')}</strong></div>
      <div class="info-row"><span>客户</span><strong>${esc(p.customerName || '—')}</strong></div>
      <div class="info-row"><span>金额</span><strong class="delta-minus">-${money(p.amount)}</strong></div>
      <div class="info-row"><span>方式</span><strong>${esc(p.method || '—')}</strong></div>
      <div class="info-row"><span>关联销售单</span><strong>${esc(p.saleNo || '—')}</strong></div>
      <div class="info-row"><span>备注</span><strong>${esc(p.note || '—')}</strong></div>
      <div class="info-row"><span>操作人</span><strong>${esc(p.by || '—')}</strong></div>
    </div>`,
    footer: `<button class="btn" data-action="close-modal" type="button">关闭</button>`,
  });
}

document.addEventListener('dblclick', (event) => {
  if (event.target.closest('button, a, input, select')) return;
  const receiptRow = event.target.closest('#receipt-table tbody tr.receipt-row');
  if (receiptRow) { openReceiptDetail(receiptRow.dataset.id); return; }
  const refundRow = event.target.closest('#refund-table tbody tr.refund-row');
  if (refundRow) openRefundDetail(refundRow.dataset.id, refundRow.dataset.receiptId);
});

