import {
  SALE_STATUS, generateDocumentNo, paymentStatus, PAYMENT_METHODS, saleDeleteImpact, customerBalance, guessCourier, seasonOfDate,
} from '../shared/domain.mjs';
import { store } from '../store.js';
import { openCustomerForm } from './master.js';
import { docPageHTML, docStepperHTML, docKVHTML } from '../doc-page.js';
import { parseTrackingText, assignTrackingToPackages } from '../../shared/logistics-match.mjs';
import { diffPurchaseAgainstSale } from '../../shared/purchase-sync.mjs';
import { printSale, printSalesBatch, saleDocumentHTML } from '../print.js';
import {
  appHooks, closeModal, confirmDialog, emptyState, esc, formValues, icon, money, openModal,
  paymentBadge, qty, registerActions, registerForms, setFormError, showUndoBar, statusBadge, statusLabel, toast, dateTime, today,
} from '../ui.js';
import {
  applyFilters, bindFilterInputs, filterBarHTML, getFilterState, inDateRange, inRange, matchKeyword,
  renderChips, resetFilters, setFilter,
} from '../filters.js';

function customerDiscount() {
  const id = document.querySelector('#sale-customer')?.value;
  const customer = (store.state.customers || []).find((c) => c.id === id);
  return Math.min(100, Math.max(0, Number(customer?.discount || 0)));
}

function discountedSalePrice(product) {
  return Math.round(Number(product.salePrice || 0) * (1 - customerDiscount() / 100) * 100) / 100;
}

function customers() {
  return store.state.customers.filter((c) => c.active).sort((a, b) => a.code.localeCompare(b.code, 'zh-CN'));
}

function products() {
  return store.state.products.filter((p) => p.active).sort((a, b) => a.code.localeCompare(b.code, 'zh-CN'));
}

function findProductByCode(code) {
  const key = String(code || '').trim().toLowerCase();
  return products().find((p) => p.code.toLowerCase() === key) || null;
}
function findProductByName(name) {
  const key = String(name || '').trim().toLowerCase();
  return products().find((p) => p.name.toLowerCase() === key) || null;
}

/** 批量收款：跨页保留勾选，渲染列表时从会话缓存恢复 */
const selectedSaleIds = new Set();
const SELECTION_KEY = 'qc-sale-selection';
/** 当前页行缓存（id → 行数据，含 no/totalAmount/received），勾选合计用，不再依赖整库 sales */
const saleListRows = new Map();

function saveSelection() {
  try { sessionStorage.setItem(SELECTION_KEY, JSON.stringify([...selectedSaleIds])); } catch { /* 忽略 */ }
}

function restoreSelection() {
  try {
    const raw = sessionStorage.getItem(SELECTION_KEY);
    if (!raw) return;
    const ids = JSON.parse(raw);
    // 精简模式（登录瘦身）下 state.sales 只是按需取回的稀疏缓存，不能用来过滤勾选，否则全部被清掉
    const alive = store.slim ? null : new Set((store.state.sales || []).map((s) => s.id));
    for (const id of ids) if (!alive || alive.has(id)) selectedSaleIds.add(id);
  } catch { /* 忽略 */ }
}

/** 勾选的单据：优先用当前页行缓存（精简模式没有整库数据），整库模式下再退回 state.sales */
function selectedSales() {
  const out = [];
  for (const id of selectedSaleIds) {
    const row = saleListRows.get(id);
    if (row) { out.push(row); continue; }
    const doc = (store.state.sales || []).find((s) => s.id === id);
    if (doc) out.push(doc);
  }
  return out;
}

/** 勾选里可能残留已删除/换库的单据：校验一次，把不存在的清掉，避免批量操作整批被拦 */
let selectionPruned = false;
async function pruneSaleSelection() {
  if (selectionPruned || !selectedSaleIds.size) return;
  selectionPruned = true;
  try {
    const ids = [...selectedSaleIds];
    const data = await fetch(`/api/docs?kind=sales&ids=${encodeURIComponent(ids.join(','))}`, { credentials: 'same-origin' }).then((r) => r.json());
    const have = new Set((data.docs || []).map((d) => d.id));
    let changed = false;
    for (const id of ids) if (!have.has(id)) { selectedSaleIds.delete(id); changed = true; }
    if (changed) { saveSelection(); updateSaleSelectionBar(); }
  } catch { selectionPruned = false; }
}

function updateSaleSelectionBar() {
  const bar = document.querySelector('#sale-batch-bar');
  const info = document.querySelector('#sale-batch-info');
  if (!bar || !info) return;
  const ids = [...selectedSaleIds];
  const list = selectedSales();
  const unpaid = list.reduce((sum, s) => sum + Math.max(0, Number(s.totalAmount) - Number(s.received)), 0);
  if (!ids.length) {
    bar.hidden = true;
    info.textContent = '勾选订单后可批量操作';
    return;
  }
  bar.hidden = false;
  info.textContent = `已选 ${ids.length} 单 · 待收合计 ${money(Math.round(unpaid * 100) / 100)}`;
  const all = document.querySelector('#sale-check-all');
  const boxes = [...document.querySelectorAll('#sale-table tbody tr.sale-row:not([hidden]) .sale-select:not([disabled])')];
  const checked = boxes.filter((b) => b.checked).length;
  if (all) {
    all.checked = boxes.length > 0 && checked === boxes.length;
    all.indeterminate = checked > 0 && checked < boxes.length;
  }
}

/* ============================================================
   销售单列表
   ============================================================ */
const SALE_FILTER_FIELDS = [
  {
    key: 'status', label: '订单状态', type: 'select',
    options: Object.entries(SALE_STATUS).filter(([value]) => value !== 'partial').map(([value, meta]) => ({ value, label: meta.label })),
  },
  {
    key: 'payment', label: '收款状态', type: 'select',
    options: [
      { value: 'unpaid', label: '未收款' },
      { value: 'partial', label: '部分收款' },
      { value: 'paid', label: '已收清' },
    ],
  },
  { key: 'dateFrom', label: '开始日期', type: 'date' },
  { key: 'dateTo', label: '结束日期', type: 'date' },
  { key: 'amountMin', label: '金额≥', type: 'number', placeholder: '0' },
  { key: 'amountMax', label: '金额≤', type: 'number', placeholder: '不限' },
  { key: 'createdBy', label: '制单人', type: 'select', options: [] },
];

/** 大数据模式：列表改走服务端分页，只渲染当前页 */
// v2.76（T18）：服务端分页默认化——没手动选过时，单量超过 200 张自动开启；手动切换后记住选择
let serverMode = null;
try {
  const savedPaging = localStorage.getItem('qc-server-paging');
  if (savedPaging === '1') serverMode = true;
  else if (savedPaging === '0') serverMode = false;
} catch { /* 忽略 */ }
function serverPaging() {
  // v2.91：精简模式下 state.sales 只是按需取回的稀疏缓存，本地分页没有数据可用，必须走服务端分页
  if (store.slim) return true;
  if (serverMode !== null) return serverMode;
  return (store.state?.sales || []).length > 200;
}
let serverPage = 1;
let serverLoadTimer = null;
let serverRequestSeq = 0;
const SERVER_PAGE_SIZE = 50;
/** /api/sales/page 返回的全库统计（统计卡 + 制单人下拉），按需刷新 */
let saleStats = null;
let saleQueryMs = 0;
/** 最近退货单行（/api/list?kind=returnOrders）：服务端分页第一页合并显示，缓存供刷新 */
let saleReturnRows = [];

function lineSupplierName(line) {
  if (line.supplierName) return line.supplierName;
  const product = (store.state.products || []).find((p) => p.id === line.productId);
  const id = line.supplierId || product?.supplierId;
  return (store.state.suppliers || []).find((s) => s.id === id)?.name || '未指定供应商';
}
function supplierLabelOf(sale) {
  if (sale.supplierName) return sale.supplierName;
  const suppliers = store.state?.suppliers || [];
  const ids = [...new Set([sale.supplierId, ...(sale.lines || []).map((l) => l.supplierId)].filter(Boolean))];
  const names = [...new Set(ids.map((id) => suppliers.find((x) => x.id === id)?.name).filter(Boolean))];
  if (names.length > 2) return `${names.slice(0, 2).join('、')} 等${names.length}家`;
  return names.join('、');
}

/** 行尾操作：悬停才出现，不占常驻视觉重量 */
function saleRowOpsHTML(s) {
  const id = esc(s.id);
  const closed = ['cancelled', 'returned'].includes(s.status);
  return `<div class="sp-ops">
    <button class="sp-op" data-action="view-sale" data-id="${id}" type="button" title="查看详情">${icon('file')}</button>
    ${closed ? '' : `<button class="sp-op" data-action="sale-payment" data-id="${id}" type="button" title="登记收款">${icon('wallet')}</button>
    <button class="sp-op" data-action="ship-sale" data-id="${id}" type="button" title="填写发货">${icon('truck')}</button>`}
    <button class="sp-op" data-action="print-sale" data-id="${id}" type="button" title="打印">${icon('printer')}</button>
  </div>`;
}

function saleRowHTML(s) {
  const pay = { key: s.payKey, unpaid: s.unpaid };
  const supplierName = supplierLabelOf(s);
  const lines = s.lines || [];
  const rowQty = Number(s.totalQty) || lines.reduce((sum, l) => sum + Number(l.qty || 0), 0);
  const search = `${s.no} ${s.customerOrderNo || ''} ${s.customerName || ''} ${s.supplierName || ''} ${s.contact || ''} ${s.phone || ''} ${s.address || ''} ${s.shippingCompany || ''} ${s.trackingNo || ''} ${lines.map((l) => `${l.code || ''} ${l.name || ''}`).join(' ')}`.toLowerCase();
  const amount = Number(s.totalAmount) || 0;
  const unpaid = Number(pay.unpaid) || 0;
  const freight = Number(s.freight) || 0;
  const closed = ['cancelled', 'returned'].includes(s.status);
  const firstItem = lines[0]?.name || '—';
  const itemText = lines.length > 1 ? `${firstItem} 等 ${lines.length} 种` : firstItem;
  const remainQty = lines.reduce((sum, l) => sum + Number(l.remainingQty || 0), 0);
  const shippedQty = Math.max(0, rowQty - remainQty);
  const custTitle = supplierName ? `客户：${s.customerName}　供应商：${supplierName}` : `客户：${s.customerName}`;
  const tracking = String(s.trackingNo || '').trim();
  const courier = String(s.shippingCompany || '').trim();
  const createdAt = String(s.createdAt || '');
  const atFull = dateTime(createdAt) || String(s.date || '');
  const atShort = atFull ? atFull.slice(5) : '—';
  // 补单/倒填的业务日期与录入时间不在同一天时，悬停说明清楚，不藏信息
  const atTitle = (createdAt && s.date && atFull.slice(0, 10) !== s.date)
    ? `下单时间 ${atFull} · 业务日期 ${s.date}`
    : `下单时间 ${atFull}`;
  const courierCell = courier ? esc(courier) : '<span class="sp-dash">—</span>';
  const trackingCell = tracking
    ? `<button class="sp-track mono" data-action="copy-value" data-value="${esc(tracking)}" type="button" title="点击复制物流单号">${esc(tracking)}</button>`
    : `<span class="sp-dash">${closed ? '—' : '待填写'}</span>`;
  const phone = String(s.phone || '').trim();
  const address = String(s.address || '').trim();
  const phoneCell = phone
    ? `<button class="sp-phone mono" data-action="copy-value" data-value="${esc(phone)}" type="button" title="点击复制手机号">${esc(phone)}</button>`
    : '<span class="sp-dash">—</span>';
  const addressCell = address ? esc(address) : '<span class="sp-dash">—</span>';
  const unpaidCell = unpaid > 0 ? money(unpaid) : '<span class="sp-dash">—</span>';
  const payTone = unpaid > 0 ? (Number(s.received) > 0 ? 'sp-unpaid sp-unpaid-part' : 'sp-unpaid sp-unpaid-none') : 'sp-paid';
  return `<tr class="sale-row" data-id="${esc(s.id)}" data-no="${esc(s.no)}" data-customer="${esc(s.customerName)}" data-contact="${esc(s.contact || '')}" data-freight="${s.freight || 0}" data-qty="${rowQty}" data-price="${rowQty ? (amount / rowQty).toFixed(2) : 0}" data-status="${esc(s.status)}" data-pay="${esc(pay.key || '')}" data-date="${esc(s.date)}" data-amount="${esc(String(s.totalAmount))}" data-unpaid="${esc(String(pay.unpaid))}" data-by="${esc(s.createdByName || '')}" data-at="${esc(createdAt)}" data-search="${esc(search)}">
    <td class="col-check sp-fix-1"><input type="checkbox" class="sale-select" data-id="${esc(s.id)}" ${selectedSaleIds.has(s.id) ? 'checked' : ''}  /></td>
    <td class="sp-fix-2 sp-no-cell"><button class="sp-expand" data-action="toggle-sale-children" data-id="${esc(s.id)}" type="button" title="展开供应商子单">▸</button><button class="link-btn code-text sp-no" data-action="view-sale" data-id="${esc(s.id)}" type="button">${esc(s.no)}</button></td>
    <td class="sp-at mono" title="${esc(atTitle)}">${esc(atShort)}</td>
    <td class="sp-cust" title="${esc(custTitle)}">${esc(s.customerName || '—')}</td>
    <td class="sp-contact" title="${esc(s.contact || '')}">${esc(s.contact || '—')}</td>
    <td class="sp-phone-cell">${phoneCell}</td>
    <td class="sp-address" title="${esc(address)}">${addressCell}</td>
    <td class="sp-items" title="${esc(itemText)}">${esc(itemText)}</td>
    <td class="num sp-qty">${qty(rowQty)}</td>
    <td class="num sp-amount">${money(amount)}</td>
    <td class="num sp-freight">${freight > 0 ? money(freight) : '<span class="sp-dash">—</span>'}</td>
    <td class="num ${payTone}">${unpaidCell}</td>
    <td class="sp-status">${statusBadge('sale', s.status)}${s.status === 'partial' ? `<span class="sp-sub">已发 ${qty(shippedQty)}/${qty(rowQty)}</span>` : ''}${s.auditStatus === 'pending' ? `<span class="sp-flag" title="${esc((s.auditReasons || []).join('；'))}">待审核</span>` : ''}</td>
    <td class="sp-courier">${courierCell}</td>
    <td class="sp-tracking">${trackingCell}</td>
    <td class="sp-by" title="${esc(s.createdByName || '')}">${esc(s.createdByName || '—')}</td>
    <td class="col-ops sp-fix-end">${saleRowOpsHTML(s)}</td>
  </tr>`;
}

function serverPagerHTML(total, page, pages) {
  if (pages <= 1) return `<div class="pager"><span class="pager-info">共 ${total} 张 · 第 1/1 页</span></div>`;
  const btn = (p, label, disabled) => `<button class="btn sm ${disabled ? '' : ''}" data-action="server-page" data-page="${p}" type="button" ${disabled ? 'disabled' : ''}>${label}</button>`;
  return `<div class="pager"><span class="pager-info">共 ${total} 张 · 第 ${page}/${pages} 页</span>
    ${btn(1, '首页', page <= 1)}${btn(page - 1, '上一页', page <= 1)}
    ${btn(page + 1, '下一页', page >= pages)}${btn(pages, '末页', page >= pages)}</div>`;
}

/** 列表表格骨架（列顺序/列设置仍由 applyColumnOrder 处理） */
function saleTableHTML(bodyHTML, emptyHidden = true) {
  return `<div class="table-wrap"><table class="data-table metric-table table-dense sp-table" id="sale-table">
    <colgroup>${SALE_COLUMNS.map((c) => `<col data-col="${c.key}" />`).join('')}</colgroup>
    <thead><tr><th class="col-check sp-fix-1"><input type="checkbox" id="sale-check-all" title="全选本页未收清的单" /></th><th class="sp-fix-2 sortable" data-sort="no">单号</th><th class="sortable" data-sort="at">下单时间</th><th class="sortable" data-sort="customer">客户</th><th class="sortable" data-sort="contact">联系人</th><th>手机号</th><th>收货信息</th><th>商品</th><th class="num sortable" data-sort="qty">数量</th><th class="num sortable" data-sort="amount">金额</th><th class="num sortable" data-sort="freight">运费</th><th class="num sortable" data-sort="unpaid">待收</th><th class="sortable" data-sort="status">状态</th><th>物流名称</th><th>物流单号</th><th class="sortable" data-sort="by">制单</th><th class="col-ops sp-fix-end"></th></tr></thead>
    <tbody>${bodyHTML}<tr id="sale-empty" ${emptyHidden ? 'hidden' : ''}><td colspan="17" class="table-empty">没有符合筛选条件的销售单</td></tr></tbody>
  </table></div>`;
}

function saleEmptyHTML() {
  return emptyState('sale', '还没有销售单', '客户确认礼盒需求后，创建第一张销售单，后续采购、发货、收款都围绕它记录。', `<button class="btn primary" data-nav="#/sales/new" type="button">${icon('plus')} 新建销售单</button>`);
}

/** 统计卡数据：优先用接口返回（slim 后依然准确）；整库模式下还没拉到接口数据时用内存兜底 */
function saleStatSnapshot() {
  if (saleStats) return saleStats;
  const rows = store.slim ? [] : (store.state.sales || []);
  const active = rows.filter((s) => s.status !== 'cancelled' && s.status !== 'returned');
  return {
    count: active.length,
    amount: Math.round(active.reduce((sum, s) => sum + (Number(s.totalAmount) || 0), 0) * 100) / 100,
    unpaid: Math.round(active.reduce((sum, s) => sum + Math.max(0, (Number(s.totalAmount) || 0) - (Number(s.received) || 0)), 0) * 100) / 100,
    pending: active.filter((s) => s.status === 'pending').length,
    processing: active.filter((s) => s.status === 'processing').length,
    auditPendingCount: rows.filter((s) => s.auditStatus === 'pending').length,
    statusCounts: rows.reduce((acc, s) => { acc[s.status] = (acc[s.status] || 0) + 1; return acc; }, {}),
    creators: [...new Set(rows.map((s) => s.createdByName).filter(Boolean))],
    returnCount: store.slim ? 0 : (store.state.returnOrders || []).length,
  };
}

function saleCreators() {
  if (saleStats?.creators?.length) return saleStats.creators;
  if (store.slim) return [];
  return [...new Set((store.state.sales || []).map((s) => s.createdByName).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

/** 用接口统计刷新金额条 + 状态页签 + 制单人下拉（保留当前筛选值） */
function updateSaleStats() {
  const stats = saleStatSnapshot();
  const setText = (selector, text) => { const el = document.querySelector(selector); if (el) el.textContent = text; };
  const setHTML = (selector, html) => { const el = document.querySelector(selector); if (el) el.innerHTML = html; };
  const amount = Number(stats.amount) || 0;
  const unpaid = Number(stats.unpaid) || 0;
  const received = Math.max(0, amount - unpaid);
  const returnCount = Number(stats.returnCount) || 0;
  setText('#sale-stat-amount', money(amount));
  setText('#sale-stat-amount-foot', `${Number(stats.count) || 0} 张有效销售单`);
  setText('#sale-stat-received', money(received));
  setText('#sale-stat-unpaid', money(unpaid));
  setHTML('#sale-stat-returns', `${returnCount} <em>张</em>`);
  const unpaidEl = document.querySelector('#sale-stat-unpaid');
  if (unpaidEl) {
    unpaidEl.classList.toggle('is-due', unpaid > 0);
    unpaidEl.classList.toggle('is-zero', unpaid <= 0);
  }
  const returnsEl = document.querySelector('#sale-stat-returns');
  if (returnsEl) {
    returnsEl.classList.toggle('is-due', returnCount > 0);
    returnsEl.classList.toggle('is-zero', returnCount <= 0);
  }
  const tabCounts = {
    all: Number(stats.count) || 0,
    audit: Number(stats.auditPendingCount) || 0,
    pending: Number(stats.pending) || 0,
    processing: Number(stats.processing) || 0,
    shipped: (Number(stats.statusCounts?.shipped) || 0) + (Number(stats.statusCounts?.partial) || 0),
    completed: Number(stats.statusCounts?.completed) || 0,
  };
  document.querySelectorAll('#sale-status-tabs .status-tab').forEach((tab) => {
    const span = tab.querySelector('span');
    if (span && tabCounts[tab.dataset.view] !== undefined) span.textContent = tabCounts[tab.dataset.view];
  });
  const select = document.querySelector('select[data-filter-table="sale-table"][data-filter-key="createdBy"]');
  if (!select) return;
  const names = saleCreators();
  const key = names.join('|');
  if (select.dataset.optionsKey === key) return;
  const current = select.value;
  select.innerHTML = `<option value="">全部</option>${names.map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join('')}`;
  select.dataset.optionsKey = key;
  select.value = current;
}

/** 列表是否有筛选条件（没有条件且 0 条时才显示「还没有销售单」空状态） */
function saleHasFilter() {
  const s = getFilterState('sale-table') || {};
  return Object.entries(s).some(([key, value]) => key !== 'keyword' && value !== undefined && value !== null && value !== '' && value !== 'all')
    || Boolean(String(s.keyword || '').trim());
}

/** 最近退货单行（服务端只返回最近 50 条）：拉不到时退回上一次缓存，不影响销售单列表 */
async function loadSaleReturnRows() {
  try {
    const response = await fetch('/api/list?kind=returnOrders&size=50', { credentials: 'same-origin' });
    const data = await response.json();
    if (!data.ok) throw new Error(data.error || '退货单加载失败');
    saleReturnRows = data.rows || [];
  } catch { /* 用缓存 */ }
  return saleReturnRows;
}

async function loadServerPage(page = 1) {
  serverPage = page;
  const host = document.querySelector('#sale-list-body');
  if (!host) return;
  const state = getFilterState('sale-table');
  const params = new URLSearchParams({ page: String(page), size: String(SERVER_PAGE_SIZE) });
  for (const key of ['keyword', 'status', 'payment', 'audit', 'dateFrom', 'dateTo', 'amountMin', 'amountMax', 'createdBy']) {
    if (state[key]) params.set({ keyword: 'q', payment: 'pay', dateFrom: 'from', dateTo: 'to', amountMin: 'min', amountMax: 'max', createdBy: 'by' }[key] || key, state[key]);
  }
  const seq = ++serverRequestSeq;
  document.querySelector('#sale-table')?.classList.add('is-loading');
  const started = performance.now();
  try {
    const response = await fetch(`/api/sales/page?${params.toString()}`, { credentials: 'same-origin' });
    const data = await response.json();
    if (seq !== serverRequestSeq) return;
    if (!data.ok) throw new Error(data.error || '加载失败');
    saleQueryMs = Math.round(performance.now() - started);
    const queryMetaEl = document.querySelector('#sale-query-meta');
    if (queryMetaEl) queryMetaEl.textContent = `查询耗时 ${saleQueryMs} ms`;
    if (data.stats) saleStats = data.stats;
    const stats = saleStatSnapshot();
    const returnCount = Number(stats.returnCount) || 0;
    const rows = data.rows || [];
    saleListRows.clear();
    for (const row of rows) saleListRows.set(row.id, row);
    // 第一页合并最近退货单（退货单不在销售列表接口里，单独取行数据）
    const returns = page === 1 ? await loadSaleReturnRows() : [];
    if (seq !== serverRequestSeq) return;
    const countEl = document.querySelector('#sale-count');
    if (!rows.length && !returns.length && !saleHasFilter()) {
      // 一张单都没有：保持原来的空状态，而不是只显示一行「没有符合筛选条件」
      host.innerHTML = saleEmptyHTML();
      if (countEl) countEl.textContent = '共 0 张单据';
      const sumEl = document.querySelector('#sale-sum');
      if (sumEl) sumEl.textContent = '';
      const topPager = document.querySelector('#sale-table-pager-top');
      if (topPager) topPager.innerHTML = '';
      const bottomPager = document.querySelector('#sale-table-pager');
      if (bottomPager) bottomPager.innerHTML = '';
      updateSaleStats();
      updateSaleSelectionBar();
      return;
    }
    host.innerHTML = saleTableHTML(
      rows.map(saleRowHTML).join('') + returns.map(returnSaleRowHTML).join(''),
      Boolean(rows.length || returns.length),
    );
    clearCellRange();
    applyColumnOrder();
    ensureColumnResizers();
    applyTableMetrics();
    if (countEl) countEl.textContent = `共 ${(Number(data.total) || 0) + returnCount} 张单据${returnCount ? `（含退货 ${returnCount}）` : ''}`;
    const sumEl = document.querySelector('#sale-sum');
    if (sumEl) sumEl.textContent = `合计 ${money(data.sums.amount)} · 待收 ${money(data.sums.unpaid)}`;
    const pager = serverPagerHTML(data.total, data.page, data.pages);
    for (const id of ['#sale-table-pager-top', '#sale-table-pager']) {
      const el = document.querySelector(id);
      if (el) el.innerHTML = pager;
    }
    updateSaleStats();
    updateSaleSelectionBar();
    pruneSaleSelection();
  } catch (error) {
    toast(error.message || '服务端分页加载失败', 'error');
  } finally {
    if (seq === serverRequestSeq) document.querySelector('#sale-table')?.classList.remove('is-loading');
  }
}

function scheduleServerLoad() {
  clearTimeout(serverLoadTimer);
  serverLoadTimer = setTimeout(() => loadServerPage(1), 250);
}

/** 表头排序：点击列头切换升/降序 */
let saleSortKey = '';
let saleSortDir = 'desc';

function applySaleSort(key, dir) {
  const tbody = document.querySelector('#sale-table tbody');
  if (!tbody) return;
  const rows = [...tbody.querySelectorAll('tr.sale-row, tr.return-row')];
  const numeric = ['amount', 'freight', 'unpaid', 'qty', 'price'];
  const valueOf = (row) => {
    const raw = row.dataset[key] ?? '';
    return numeric.includes(key) ? Number(raw) || 0 : String(raw);
  };
  rows.sort((a, b) => {
    const av = valueOf(a);
    const bv = valueOf(b);
    if (typeof av === 'number') return dir === 'asc' ? av - bv : bv - av;
    return dir === 'asc' ? String(av).localeCompare(String(bv), 'zh-CN') : String(bv).localeCompare(String(av), 'zh-CN');
  });
  const anchor = tbody.querySelector('#sale-empty');
  for (const row of rows) tbody.insertBefore(row, anchor);
  document.querySelectorAll('#sale-table thead th[data-sort]').forEach((th) => {
    const active = th.dataset.sort === key;
    th.classList.toggle('sort-asc', active && dir === 'asc');
    th.classList.toggle('sort-desc', active && dir === 'desc');
  });
}

document.addEventListener('click', (event) => {
  const th = event.target.closest('#sale-table thead th[data-sort]');
  if (!th) return;
  const key = th.dataset.sort;
  saleSortDir = saleSortKey === key && saleSortDir === 'asc' ? 'desc' : 'asc';
  saleSortKey = key;
  applySaleSort(key, saleSortDir);
});

/** 列顺序：可在「列设置」里调整并保存，刷新后保留 */
const SALE_COLUMNS = [
  { key: 'check', label: '勾选' }, { key: 'no', label: '单号' }, { key: 'at', label: '下单时间' },
  { key: 'customer', label: '客户' }, { key: 'contact', label: '联系人' },
  { key: 'phone', label: '手机号' }, { key: 'address', label: '收货信息' },
  { key: 'items', label: '商品' },
  { key: 'qty', label: '数量' }, { key: 'amount', label: '金额' }, { key: 'freight', label: '运费' },
  { key: 'unpaid', label: '待收' }, { key: 'status', label: '状态' },
  { key: 'courier', label: '物流名称' }, { key: 'tracking', label: '物流单号' },
  { key: 'by', label: '制单' }, { key: 'ops', label: '操作' },
];
const SALE_COL_KEY = 'qc-sale-columns';
function loadColumnOrder() {
  try {
    const saved = JSON.parse(localStorage.getItem(SALE_COL_KEY) || '[]');
    const keys = SALE_COLUMNS.map((c) => c.key);
    // 老用户保存过的顺序要跟着列改版走：
    // 「日期」→「下单时间」、「物流」→「物流名称 + 物流单号」，就地替换、不丢位置
    let clean = saved.flatMap((k) => {
      if (k === 'date') return ['at'];
      if (k === 'logi') return ['courier', 'tracking'];
      return keys.includes(k) ? [k] : [];
    });
    clean = [...new Set(clean)];
    // 「手机号 / 收货信息」加在「联系人」后面，老用户的自定义顺序不用重排
    if (clean.includes('contact') && !clean.includes('phone')) {
      const at = clean.indexOf('contact');
      clean.splice(at + 1, 0, 'phone', 'address');
    }
    // 老用户保存过列顺序时，把新加的「联系人」插到「客户」后面
    if (clean.length && !clean.includes('contact')) {
      const idx = clean.indexOf('customer');
      if (idx >= 0) clean.splice(idx + 1, 0, 'contact');
    }
    return [...clean, ...keys.filter((k) => !clean.includes(k))];
  } catch { return SALE_COLUMNS.map((c) => c.key); }
}
let saleColumnOrder = loadColumnOrder();

function applyColumnOrder() {
  const table = document.querySelector('#sale-table');
  if (!table) return;
  const base = SALE_COLUMNS.map((c) => c.key);
  const order = saleColumnOrder;
  const indexOf = (key) => base.indexOf(key);
  const reorder = (cells) => {
    const map = new Map(cells.map((cell, i) => [base[i], cell]));
    for (const key of order) {
      const cell = map.get(key);
      if (cell) cells[0].parentNode.appendChild(cell);
    }
  };
  const headRow = table.querySelector('thead tr');
  if (headRow) reorder([...headRow.children]);
  const colgroup = table.querySelector('colgroup');
  if (colgroup) reorder([...colgroup.children]);
  for (const row of table.querySelectorAll('tbody tr.sale-row')) reorder([...row.children]);
  ensureColumnResizers();
  applyTableMetrics();
}

/** 列设置里的可排序列表（行尾操作列固定最后，不参与排序） */
function columnSettingsListHTML() {
  const keys = saleColumnOrder.filter((k) => k !== 'ops');
  return keys.map((key, i) => {
    const col = SALE_COLUMNS.find((c) => c.key === key);
    return `<div class="col-setting-row"><span>${esc(col?.label || key)}</span>
      <span class="btn-row">
        <button class="icon-btn sm" data-action="move-sale-column" data-key="${key}" data-dir="up" type="button" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="icon-btn sm" data-action="move-sale-column" data-key="${key}" data-dir="down" type="button" ${i === keys.length - 1 ? 'disabled' : ''}>↓</button>
      </span></div>`;
  }).join('');
}

function openColumnSettings() {
  openModal({
    title: '列设置',
    subtitle: '调整销售单列表的显示顺序，保存后生效（行尾操作列固定在最后）',
    size: 'sm',
    body: `<div id="col-setting-list">${columnSettingsListHTML()}</div>`,
    footer: `<button class="btn ghost" data-action="reset-sale-metrics" type="button">恢复默认宽高</button><button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" data-action="save-sale-columns" type="button">保存顺序</button>`,
  });
}

/* ============================================================
   表格框选：按住鼠标从一格拖到另一格，可以选中矩形区域，Ctrl+C 复制
   （制表符分隔，粘到 Excel / 飞书表格里还是一个方块）
   ============================================================ */
let cellDrag = null; // { r, c }
let cellRange = null; // { r1, c1, r2, c2 } 以 DOM 位置为准，跟随列顺序

function saleCellRows() {
  const tbody = document.querySelector('#sale-table tbody');
  if (!tbody) return [];
  return [...tbody.children].filter((tr) => !tr.hidden && (tr.classList.contains('sale-row') || tr.classList.contains('return-row')));
}

function saleCellAt(target) {
  const td = target?.closest?.('#sale-table tbody td');
  if (!td) return null;
  const tr = td.parentElement;
  if (!tr) return null;
  const rows = saleCellRows();
  const r = rows.indexOf(tr);
  const c = [...tr.children].indexOf(td);
  if (r < 0 || c < 0) return null;
  return { r, c };
}

function cellRangeBox() {
  if (!cellRange) return null;
  return {
    r1: Math.min(cellRange.r1, cellRange.r2),
    r2: Math.max(cellRange.r1, cellRange.r2),
    c1: Math.min(cellRange.c1, cellRange.c2),
    c2: Math.max(cellRange.c1, cellRange.c2),
  };
}

function clearCellRange() {
  cellDrag = null;
  cellRange = null;
  document.body.classList.remove('sp-cell-dragging');
  document.querySelectorAll('#sale-table tbody td.sp-cell-sel').forEach((td) => td.classList.remove('sp-cell-sel'));
  const hint = document.querySelector('#sale-cell-hint');
  if (hint) {
    hint.hidden = true;
    hint.textContent = '';
  }
}

function paintCellRange() {
  document.querySelectorAll('#sale-table tbody td.sp-cell-sel').forEach((td) => td.classList.remove('sp-cell-sel'));
  const hint = document.querySelector('#sale-cell-hint');
  const box = cellRangeBox();
  if (!box) {
    if (hint) { hint.hidden = true; hint.textContent = ''; }
    return;
  }
  const rows = saleCellRows();
  for (let r = box.r1; r <= box.r2; r += 1) {
    const tr = rows[r];
    if (!tr) continue;
    for (let c = box.c1; c <= box.c2; c += 1) tr.children[c]?.classList.add('sp-cell-sel');
  }
  if (hint) {
    const rowCount = box.r2 - box.r1 + 1;
    const colCount = box.c2 - box.c1 + 1;
    hint.hidden = false;
    hint.textContent = `已框选 ${rowCount} 行 × ${colCount} 列 · Ctrl+C 复制 · Esc 取消`;
  }
}

/** 单个单元格的纯文本：▸ 展开箭头、行尾图标按钮不是内容，复制时去掉 */
function saleCellText(td) {
  if (!td) return '';
  const clone = td.cloneNode(true);
  clone.querySelectorAll('.sp-expand, .sp-ops, .col-resizer').forEach((node) => node.remove());
  return String(clone.textContent || '').replace(/\s+/g, ' ').trim();
}

/** 选区转成制表符分隔的纯文本 */
function cellRangeText() {
  const box = cellRangeBox();
  if (!box) return '';
  const rows = saleCellRows();
  const lines = [];
  for (let r = box.r1; r <= box.r2; r += 1) {
    const tr = rows[r];
    if (!tr) continue;
    const cells = [];
    for (let c = box.c1; c <= box.c2; c += 1) cells.push(saleCellText(tr.children[c]));
    lines.push(cells.join('\t'));
  }
  return lines.join('\r\n');
}

document.addEventListener('mousedown', (event) => {
  if (event.button !== 0) return;
  const inTable = event.target.closest?.('#sale-table tbody');
  if (!inTable) {
    if (cellRange) clearCellRange();
    return;
  }
  // 单元格里的按钮 / 链接 / 勾选框照常点击，不当作框选起点
  if (event.target.closest('button, a, input, select, label')) {
    if (cellRange) clearCellRange();
    return;
  }
  const hit = saleCellAt(event.target);
  if (!hit) return;
  cellDrag = { r: hit.r, c: hit.c };
  cellRange = { r1: hit.r, c1: hit.c, r2: hit.r, c2: hit.c };
  event.preventDefault(); // 不要真的去选文字，避免蓝色文字高亮和框选打架
  document.querySelector('#sale-hover-card')?.remove();
  document.body.classList.add('sp-cell-dragging');
  paintCellRange();
});

document.addEventListener('mousemove', (event) => {
  if (!cellDrag) return;
  // 靠近表格上下边缘时自动滚动，方便选到屏幕外的行
  const wrap = document.querySelector('#sale-list-body .table-wrap');
  if (wrap) {
    const box = wrap.getBoundingClientRect();
    if (event.clientY > box.bottom - 32) wrap.scrollTop += 16;
    else if (event.clientY < box.top + 32) wrap.scrollTop -= 16;
  }
  const hit = saleCellAt(event.target);
  if (!hit) return;
  cellRange = { r1: cellDrag.r, c1: cellDrag.c, r2: hit.r, c2: hit.c };
  paintCellRange();
});

document.addEventListener('mouseup', () => {
  if (!cellDrag) return;
  cellDrag = null;
  document.body.classList.remove('sp-cell-dragging');
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && cellRange) { clearCellRange(); return; }
  if (!(event.ctrlKey || event.metaKey) || String(event.key).toLowerCase() !== 'c') return;
  if (!cellRange) return;
  // 输入框 / 弹窗里的复制要照常走浏览器默认行为
  const active = document.activeElement;
  if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return;
  if (document.querySelector('.modal-backdrop')) return;
  event.preventDefault();
  const box = cellRangeBox();
  const rowCount = box.r2 - box.r1 + 1;
  const colCount = box.c2 - box.c1 + 1;
  copyText(cellRangeText()).then((ok) => {
    toast(ok ? `已复制 ${rowCount} 行 × ${colCount} 列` : '复制失败，请手动选择', ok ? 'success' : 'warn');
  });
});

/** 鼠标悬停 2 秒显示销售单速览卡片 */
let hoverTimer = null;
let hideTimer = null;
let hoverRowId = '';

function closeHoverCard() {
  clearTimeout(hoverTimer);
  clearTimeout(hideTimer);
  hoverTimer = null;
  hideTimer = null;
  hoverRowId = '';
  document.querySelector('#sale-hover-card')?.remove();
}

async function showHoverCard(row) {
  // 登录瘦身后列表行只有轻量字段，速览卡片按需取回完整单据（已缓存则直接命中）
  const sale = await loadSaleDoc(row.dataset.id);
  if (!sale) return;
  document.querySelector('#sale-hover-card')?.remove();
  const card = document.createElement('div');
  card.id = 'sale-hover-card';
  card.className = 'sale-hover-card';
  const lines = (sale.lines || []).map((l) => `<tr><td>${esc(l.name)}</td><td class="num">${money(l.price)}</td><td class="num">${qty(l.qty)}</td><td class="num">${money(l.amount)}</td></tr>`).join('');
  card.innerHTML = `<div class="hcard-head"><strong>${esc(sale.no)}</strong><span class="badge ${SALE_STATUS[sale.status]?.tone || 'gray'}">${statusLabel('sale', sale.status)}</span></div>
    <div class="hcard-section">
      <div class="hcard-title">商品明细</div>
      <table class="hcard-table"><thead><tr><th>品名</th><th class="num">单价</th><th class="num">数量</th><th class="num">金额</th></tr></thead><tbody>${lines || '<tr><td colspan="4" class="muted">无商品</td></tr>'}</tbody></table>
      <div class="hcard-total"><span>商品金额 ${money(sale.goodsAmount)}</span><span>运费 ${money(sale.freight)}</span><span>合计 <strong>${money(sale.totalAmount)}</strong></span></div>
    </div>
    <div class="hcard-section">
      <div class="hcard-title">客户信息</div>
      <div class="hcard-line"><span>客户</span><strong>${esc(sale.customerName || '—')}</strong></div>
      <div class="hcard-line"><span>联系人</span><strong>${esc(sale.contact || '—')}</strong></div>
      <div class="hcard-line"><span>电话</span><strong>${esc(sale.phone || '—')}</strong>${sale.phone ? `<button class="link-btn" data-action="copy-value" data-value="${esc(sale.phone)}" type="button">复制</button>` : ''}</div>
      <div class="hcard-line"><span>地址</span><strong class="hcard-address">${esc(sale.address || '—')}</strong>${sale.address ? `<button class="link-btn" data-action="copy-value" data-value="${esc(sale.address)}" type="button">复制</button>` : ''}</div>
    </div>
    <div class="hcard-section">
      <div class="hcard-title">物流信息</div>
      <div class="hcard-line"><span>物流公司</span><strong>${esc(sale.shippingCompany || '—')}</strong></div>
      <div class="hcard-line"><span>物流单号</span><strong class="mono">${esc(sale.trackingNo || '—')}</strong>${sale.trackingNo ? `<button class="link-btn" data-action="copy-value" data-value="${esc(sale.trackingNo)}" type="button">复制</button>` : ''}</div>
    </div>
    <div class="hcard-foot"><span>已收 ${money(sale.received)}</span><span>待收 ${money(Math.max(0, sale.totalAmount - sale.received))}</span><span>下单 ${esc(sale.date)}</span></div>`;
  document.body.appendChild(card);
  // 鼠标移到卡片上时保持显示，方便选中文字或点复制
  card.addEventListener('mouseenter', () => {
    clearTimeout(hideTimer);
    hideTimer = null;
  });
  card.addEventListener('mouseleave', () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(closeHoverCard, 2400);
  });
  const rect = row.getBoundingClientRect();
  const width = card.offsetWidth;
  const height = card.offsetHeight;
  let left = rect.right + 12;
  if (left + width > window.innerWidth - 8) left = Math.max(8, rect.left - width - 12);
  let top = Math.min(rect.top, window.innerHeight - height - 12);
  top = Math.max(8, top);
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
}

document.addEventListener('mouseover', (event) => {
  const row = event.target.closest('#sale-table tbody tr.sale-row');
  if (!row) return;
  if (row.dataset.id === hoverRowId) {
    // 已在等待或已显示，取消可能的隐藏
    clearTimeout(hideTimer);
    hideTimer = null;
    return;
  }
  // 卡片已显示时，斜着经过别的行不要立刻关；给时间移到卡片上
  if (document.querySelector('#sale-hover-card')) {
    clearTimeout(hoverTimer);
    clearTimeout(hideTimer);
    hideTimer = setTimeout(closeHoverCard, 2400);
    return;
  }
  closeHoverCard();
  hoverRowId = row.dataset.id;
  const target = row;
  hoverTimer = setTimeout(() => showHoverCard(target), 2000);
});

document.addEventListener('mouseout', (event) => {
  const row = event.target.closest('#sale-table tbody tr.sale-row');
  if (!row) return;
  const next = event.relatedTarget?.closest?.('#sale-table tbody tr.sale-row');
  if (next === row) return;
  clearTimeout(hoverTimer);
  if (!document.querySelector('#sale-hover-card')) { hoverRowId = ''; return; }
  // 给鼠标留足时间跨过间隙移到卡片上
  clearTimeout(hideTimer);
  hideTimer = setTimeout(closeHoverCard, 2400);
});

document.addEventListener('scroll', closeHoverCard, true);
document.addEventListener('click', (event) => {
  if (!event.target.closest('#sale-hover-card')) closeHoverCard();
}, true);

/** 列宽 / 行高：鼠标拖动调整，记住在本机 */
const COL_WIDTH_KEY = 'qc-sale-col-widths-v2';
const ROW_HEIGHT_KEY = 'qc-sale-row-height';
const DEFAULT_COL_WIDTHS = {
  check: 34, no: 146, at: 104, customer: 138, contact: 56, phone: 104, address: 178, items: 112,
  qty: 44, amount: 82, freight: 52, unpaid: 64, status: 74, courier: 74, tracking: 104, by: 42, ops: 84,
};
let colWidths = (() => {
  try { return { ...DEFAULT_COL_WIDTHS, ...(JSON.parse(localStorage.getItem(COL_WIDTH_KEY) || '{}') || {}) }; }
  catch { return { ...DEFAULT_COL_WIDTHS }; }
})();
let saleRowHeight = (() => {
  const saved = Number(localStorage.getItem(ROW_HEIGHT_KEY));
  return saved >= 24 && saved <= 140 ? saved : 34;
})();
let saleFilterCollapsed = (() => {
  try { return localStorage.getItem('qc-sale-filter-collapsed') === '1'; } catch { return false; }
})();

function applyTableMetrics() {
  const table = document.querySelector('#sale-table');
  if (!table) return;
  table.classList.add('metric-table');
  table.style.tableLayout = 'fixed';
  table.style.setProperty('--sale-row-h', `${saleRowHeight}px`);
  let total = 0;
  let stickyLeft = 0;
  for (const col of table.querySelectorAll('colgroup col')) {
    const key = col.dataset.col;
    if (!key) continue;
    const width = Number(colWidths[key]) || DEFAULT_COL_WIDTHS[key] || 100;
    col.style.display = '';
    col.style.width = `${width}px`;
    const idx = [...table.querySelectorAll('colgroup col')].indexOf(col);
    if (idx < 3) table.style.setProperty(`--sale-sticky-${idx + 1}`, `${stickyLeft}px`);
    stickyLeft += width;
    total += width;
  }
  for (const th of table.querySelectorAll('thead th')) th.style.display = '';
  for (const row of table.querySelectorAll('tbody tr.sale-row')) {
    for (const cell of row.children) cell.style.display = '';
  }
  const wrap = table.closest('.table-wrap');
  const available = wrap?.clientWidth || 0;
  table.style.width = `${Math.max(total, available, 100)}px`;
}

function ensureColumnResizers() {
  const table = document.querySelector('#sale-table');
  if (!table) return;
  const ths = [...table.querySelectorAll('thead th')];
  ths.forEach((th, i) => {
    const key = saleColumnOrder[i];
    if (!key) return;
    th.dataset.colKey = key;
    let handle = th.querySelector('.col-resizer');
    if (!handle) {
      handle = document.createElement('span');
      handle.className = 'col-resizer';
      handle.title = '拖动调整列宽（双击恢复默认）';
      th.appendChild(handle);
    }
    handle.dataset.col = key;
  });
}

let colDrag = null;
document.addEventListener('mousedown', (event) => {
  const handle = event.target.closest('.col-resizer');
  if (!handle) return;
  event.preventDefault();
  event.stopPropagation();
  const key = handle.dataset.col;
  colDrag = { key, startX: event.clientX, startWidth: Number(colWidths[key]) || DEFAULT_COL_WIDTHS[key] || 100, moved: false };
  document.body.classList.add('col-resizing');
});
document.addEventListener('dblclick', (event) => {
  const rowHandle = event.target.closest('[data-row-height-handle]');
  if (rowHandle) {
    event.preventDefault();
    saleRowHeight = 32;
    try { localStorage.setItem(ROW_HEIGHT_KEY, '32'); } catch { /* 忽略 */ }
    const table = document.querySelector('#sale-table');
    if (table) table.style.setProperty('--sale-row-h', '32px');
    const label = document.querySelector('#row-height-label');
    if (label) label.textContent = '32px';
    return;
  }
  const handle = event.target.closest('.col-resizer');
  if (!handle) return;
  event.preventDefault();
  const key = handle.dataset.col;
  colWidths[key] = DEFAULT_COL_WIDTHS[key] || 100;
  try { localStorage.setItem(COL_WIDTH_KEY, JSON.stringify(colWidths)); } catch { /* 忽略 */ }
  applyTableMetrics();
});
document.addEventListener('dblclick', (event) => {
  if (event.target.closest('button, a, input, select, .col-resizer, [data-row-height-handle]')) return;
  const row = event.target.closest('#sale-table tbody tr.sale-row');
  if (row) openSaleDetail(row.dataset.id);
});
document.addEventListener('mousemove', (event) => {
  if (colDrag) {
    const width = Math.max(48, Math.round(colDrag.startWidth + (event.clientX - colDrag.startX)));
    colWidths[colDrag.key] = width;
    colDrag.moved = true;
    const col = document.querySelector(`#sale-table colgroup col[data-col="${colDrag.key}"]`);
    if (col) col.style.width = `${width}px`;
    const table = document.querySelector('#sale-table');
    if (table) {
      let total = 0;
      for (const c of table.querySelectorAll('colgroup col')) total += Number(c.style.width.replace('px', '')) || 0;
      table.style.width = `${Math.max(total, 100)}px`;
    }
    return;
  }
  if (rowDrag) {
    const height = Math.min(140, Math.max(28, Math.round(rowDrag.startHeight + (event.clientY - rowDrag.startY))));
    saleRowHeight = height;
    const table = document.querySelector('#sale-table');
    if (table) table.style.setProperty('--sale-row-h', `${height}px`);
    const label = document.querySelector('#row-height-label');
    if (label) label.textContent = `${height}px`;
  }
});
document.addEventListener('mouseup', () => {
  if (colDrag) {
    if (colDrag.moved) {
      try { localStorage.setItem(COL_WIDTH_KEY, JSON.stringify(colWidths)); } catch { /* 忽略 */ }
      toast('列宽已保存', 'success', 1200);
    }
    colDrag = null;
    document.body.classList.remove('col-resizing');
  }
  if (rowDrag) {
    try { localStorage.setItem(ROW_HEIGHT_KEY, String(saleRowHeight)); } catch { /* 忽略 */ }
    rowDrag = null;
    document.body.classList.remove('row-resizing');
  }
});

let rowDrag = null;
document.addEventListener('mousedown', (event) => {
  const handle = event.target.closest('[data-row-height-handle]');
  if (!handle) return;
  event.preventDefault();
  rowDrag = { startY: event.clientY, startHeight: saleRowHeight };
  document.body.classList.add('row-resizing');
});

/**
 * 退货行：只消费列表行字段（/api/list?kind=returnOrders 返回的 type/saleStatus/saleContact/items/freight...）。
 * 精简模式（登录瘦身）下不能再回 state.sales 里找原单。
 */
function returnSaleRowHTML(r) {
  const items = r.items || [];
  const qtySum = items.reduce((sum, i) => sum + Number(i.qty || 0), 0);
  const amount = Math.abs(Number(r.amount) || 0);
  const full = r.type ? r.type === 'full' : r.saleStatus === 'returned';
  const contact = r.saleContact || r.contact || '';
  const itemText = items.length ? items.map((i) => `${i.name}×${i.qty}`).join('、') : '仅退运费';
  const atRaw = String(r.at || r.createdAt || '');
  const atFull = dateTime(atRaw) || String(r.date || '');
  return `<tr class="return-row" data-return="1" data-return-id="${esc(r.id)}" data-no="${esc(r.no)}" data-customer="${esc(r.customerName || '')}" data-contact="${esc(contact)}" data-freight="${r.freight || 0}" data-qty="${qtySum}" data-price="0" data-status="returned" data-pay="returned" data-date="${esc(r.date)}" data-amount="${amount}" data-unpaid="0" data-by="${esc(r.by || '')}" data-at="${esc(atRaw)}" data-search="${esc(`${r.no} ${r.originalSaleNo || ''} ${r.customerName || ''} ${itemText}`.toLowerCase())}">
    <td class="col-check sp-fix-1"></td>
    <td class="sp-fix-2 sp-no-cell"><button class="link-btn code-text sp-no" data-action="view-return-detail" data-id="${esc(r.id)}" type="button">${esc(r.no)}</button></td>
    <td class="sp-at mono" title="${esc(atFull)}">${esc(atFull ? atFull.slice(5) : '—')}</td>
    <td class="sp-cust" title="${esc(r.customerName || '')}">${esc(r.customerName || '—')}</td>
    <td class="sp-contact">${esc(contact || '—')}</td>
    <td class="sp-phone-cell"><span class="sp-dash">—</span></td>
    <td class="sp-address"><span class="sp-dash">—</span></td>
    <td class="sp-items" title="${esc(itemText)}">${esc(itemText)}</td>
    <td class="num sp-qty">${qty(qtySum)}</td>
    <td class="num sp-amount sp-return-amount">-${money(amount)}</td>
    <td class="num sp-freight">${r.freight ? money(r.freight) : '<span class="sp-dash">—</span>'}</td>
    <td class="num sp-paid"><span class="sp-dash">—</span></td>
    <td class="sp-status"><span class="badge red">${full ? '整单退货' : '部分退货'}</span></td>
    <td class="sp-courier"><span class="sp-dash">—</span></td>
    <td class="sp-tracking"><span class="sp-dash">—</span></td>
    <td class="sp-by">${esc(r.by || '—')}</td>
    <td class="col-ops sp-fix-end"></td>
  </tr>`;
}

/** 整库（本地分页）模式下，把退货单转成和 /api/list 一致的行字段；精简模式直接用接口行 */
function returnOrderToRow(r) {
  const items = (r.items || []).map((i) => ({ name: i.name || '', qty: Number(i.qty) || 0 }));
  const onlyFreight = !items.length || items.every((i) => !i.qty);
  const sale = (store.state.sales || []).find((s) => s.id === r.originalSaleId);
  return {
    id: r.id, no: r.no, date: r.date, by: r.by || '',
    originalSaleId: r.originalSaleId || '', originalSaleNo: r.originalSaleNo || '',
    customerName: r.customerName || '', amount: Number(r.amount) || 0, freight: Number(r.freight) || 0,
    items,
    type: onlyFreight ? 'freight' : sale?.status === 'returned' ? 'full' : 'partial',
    saleStatus: sale?.status || '', saleContact: sale?.contact || '',
  };
}

export function renderSales() {
  clearCellRange();
  selectedSaleIds.clear();
  saleListRows.clear();
  restoreSelection();
  // v2.91（登录瘦身）：精简模式下 state.sales / state.returnOrders 只是按需取回的稀疏缓存，
  // 列表数据只来自 /api/sales/page，本地分页时才用整库数组。
  const sales = store.slim ? [] : [...(store.state.sales || [])].sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`));
  const returnOrders = store.slim ? [] : [...(store.state.returnOrders || [])].sort((a, b) => `${b.date}${b.at || ''}`.localeCompare(`${a.date}${b.at || ''}`));
  const returns = returnOrders.map(returnOrderToRow);
  for (const s of sales) saleListRows.set(s.id, s);
  const paging = serverPaging();
  if (!paging) saleStats = null; // 本地分页用整库现算，避免残留上一次的接口统计
  const stats = saleStatSnapshot();
  const returnCount = Number(stats.returnCount) || 0;
  const creators = saleCreators().map((name) => ({ value: name, label: name }));
  const fields = SALE_FILTER_FIELDS.map((f) => (f.key === 'createdBy' ? { ...f, options: creators } : f));
  // 列表数据由 app.js 的 afterTabRender → applySaleFilters → loadServerPage 拉取（serverPaging 时）
  setTimeout(() => { applyColumnOrder(); ensureColumnResizers(); applyTableMetrics(); if (!paging && returns.length) applySaleSort('date', 'desc'); }, 0);
  const countText = paging
    ? (saleStats ? `共 ${(Number(stats.count) || 0) + returnCount} 张单据${returnCount ? `（含退货 ${returnCount}）` : ''}` : '')
    : `共 ${sales.length + returns.length} 张单据${returns.length ? `（含退货 ${returns.length}）` : ''}`;
  const statusCounts = stats.statusCounts || {};
  const currentFilter = getFilterState('sale-table') || {};
  const activeView = currentFilter.audit === 'pending' ? 'audit' : (currentFilter.status || 'all');
  const statusTabs = [
    { view: 'all', label: '全部', count: Number(stats.count) || 0 },
    { view: 'audit', label: '待审核', count: Number(stats.auditPendingCount) || 0, tone: 'is-audit' },
    { view: 'pending', label: '待确认', count: Number(stats.pending) || 0 },
    { view: 'processing', label: '进行中', count: Number(stats.processing) || 0 },
    { view: 'shipped', label: '已发货', count: (Number(statusCounts.shipped) || 0) + (Number(statusCounts.partial) || 0) },
    { view: 'completed', label: '已完成', count: Number(statusCounts.completed) || 0 },
  ].map((tab) => `<button class="status-tab ${activeView === tab.view ? 'active' : ''} ${tab.tone || ''}" data-action="sale-status-tab" data-view="${tab.view}" type="button">${tab.label}<span>${tab.count}</span></button>`).join('');
  const amount = Number(stats.amount) || 0;
  const unpaid = Number(stats.unpaid) || 0;
  const received = Math.max(0, amount - unpaid);
  return `<div class="section-stack sp-page">
    <div class="sp-head">
      <div class="sp-head-text"><h2>订单</h2><p>客户订单 → 采购 → 发货 → 收款</p></div>
      <div class="sp-head-actions">
        <button class="btn" data-action="smart-order" type="button" title="粘贴客户发来的文字，自动识别成销售单">${icon('clipboard')} 智能识别</button>
        <button class="btn" data-action="import-sales" type="button">${icon('upload')} 导入</button>
        <button class="btn" data-action="export-sales" type="button">${icon('download')} 导出</button>
        <details class="sp-more">
          <summary class="btn ghost" title="更多操作">⋯ 更多</summary>
          <div class="sp-more-panel">
            <button class="sp-more-item" data-action="preset-sale-filter" data-preset="returned" type="button">只看退货单</button>
            <button class="sp-more-item" data-nav="#/returns" type="button">退货记录</button>
            <button class="sp-more-item" data-action="open-column-settings" type="button">列设置</button>
            <button class="sp-more-item" data-action="toggle-server-paging" type="button">${paging ? '关闭分页模式' : '开启分页模式'}</button>
          </div>
        </details>
      </div>
    </div>

    <div class="sp-money">
      <div class="sp-money-cell"><span class="sp-money-k">销售金额</span><span class="sp-money-v" id="sale-stat-amount">${money(amount)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">已收</span><span class="sp-money-v" id="sale-stat-received">${money(received)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">待收</span><span class="sp-money-v ${unpaid > 0 ? 'is-due' : 'is-zero'}" id="sale-stat-unpaid">${money(unpaid)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">退货</span><span class="sp-money-v ${returnCount > 0 ? 'is-due' : 'is-zero'}" id="sale-stat-returns">${returnCount} <em>张</em></span></div>
      <div class="sp-money-note" id="sale-stat-amount-foot">${Number(stats.count) || 0} 张有效销售单</div>
    </div>

    <div class="sp-workbar">
      <div class="sp-tabs" id="sale-status-tabs">${statusTabs}</div>
      <div class="sp-workbar-right">
        <button class="sp-tool" data-action="sale-saved-views" type="button" title="保存的筛选视图">${icon('file')} 视图</button>
        <button class="sp-tool" data-action="open-column-settings" type="button" title="调整列顺序 / 列宽">${icon('settings')} 列</button>
        <span class="row-height-handle" data-row-height-handle title="上下拖动调整行高（双击恢复默认）">↕ 行高 <em id="row-height-label">${saleRowHeight}px</em></span>
      </div>
    </div>

    <div class="sp-filter">${filterBarHTML('sale-table', fields)}</div>

    <div class="sp-card">
      <div class="sp-card-top">
        <span class="sp-card-meta" id="sale-count">${countText}</span>
        <span class="sp-card-meta sp-dim" id="sale-query-meta">查询耗时 —</span>
        <span class="sp-card-meta sp-sum" id="sale-sum"></span>
        <span class="sp-cell-hint" id="sale-cell-hint" hidden></span>
        <div class="sp-pager-top" id="sale-table-pager-top" hidden></div>
      </div>
      <div id="sale-list-body">${paging
        ? saleTableHTML('<tr id="sale-loading"><td colspan="17" class="table-empty">正在加载销售单…</td></tr>')
        : (sales.length || returns.length
          ? saleTableHTML(`${sales.map(saleRowHTML).join('')}${returns.map(returnSaleRowHTML).join('')}`)
          : saleEmptyHTML())}</div>
      <div class="batch-bar" id="sale-batch-bar" hidden>
        <span class="batch-info" id="sale-batch-info"></span>
        <button class="btn sm" data-action="sale-batch-audit" type="button">批量审核</button>
        <button class="btn sm" data-action="sale-batch-status" type="button">批量改状态</button>
        <button class="btn sm" data-action="sale-batch-payment" type="button">批量收款</button>
        <button class="btn sm" data-action="sale-batch-logistics" type="button">批量填物流</button>
        <button class="btn sm" data-action="sale-batch-price" type="button">批量改价</button>
        <button class="btn sm" data-action="sale-batch-print" type="button">${icon('printer')} 批量打印</button>
        <button class="btn sm" data-action="export-selected-sales" type="button">${icon('download')} 导出选中</button>
        <button class="btn sm" data-action="select-all-filtered" type="button">选中全部筛选结果</button>
        <button class="btn sm ghost" data-action="copy-selected-nos" type="button">复制单号</button>
        <button class="btn sm ghost" data-action="copy-selected-tracking" type="button">复制物流单号</button>
        <button class="btn sm ghost" data-action="clear-sale-selection" type="button">清空选择</button>
        ${store.user?.role === 'admin' ? `<button class="btn sm danger" data-action="sale-batch-delete" type="button">批量删除</button>` : ''}
      </div>
      <div class="sp-foot">
        <div id="sale-table-pager" class="sp-pager"></div>
      </div>
    </div>
  </div>`;
}

/* ============================================================
   销售单表单
   ============================================================ */
/** 客户搜索下拉：按名称/编码/联系人/电话匹配 */
function renderCustomerMatches(query) {
  const box = document.querySelector('#sale-customer-list');
  if (!box) return;
  const key = String(query || '').trim().toLowerCase();
  const list = customers()
    .filter((c) => c.active)
    .filter((c) => !key || [c.code, c.name, c.contact, c.phone].some((v) => String(v || '').toLowerCase().includes(key)))
    .slice(0, 15);
  if (!list.length) {
    box.innerHTML = '<div class="combo-empty">没有匹配的客户，可点右侧 + 新增</div>';
  } else {
    box.innerHTML = list.map((c) => `<button type="button" class="combo-item" data-action="pick-customer" data-id="${esc(c.id)}">
      <span class="combo-main">${esc(c.name)}</span>
      <span class="combo-sub">${esc(c.code)}${c.phone ? ` · ${esc(c.phone)}` : ''}</span>
    </button>`).join('');
  }
  box.hidden = false;
}

function pickCustomer(id) {
  const customer = customers().find((c) => c.id === id);
  if (!customer) return;
  const hidden = document.querySelector('#sale-customer');
  const search = document.querySelector('#sale-customer-search');
  if (hidden) hidden.value = customer.id;
  if (search) search.value = `${customer.code} · ${customer.name}`;
  const contact = document.querySelector('#sale-contact');
  const phone = document.querySelector('#sale-phone');
  const address = document.querySelector('#sale-address');
  if (contact && !contact.value) contact.value = customer.contact || '';
  if (phone && !phone.value) phone.value = customer.phone || '';
  if (address && !address.value) address.value = customer.address || '';
  const box = document.querySelector('#sale-customer-list');
  if (box) box.hidden = true;
  recalcSale();
}

/** 商品搜索下拉：按编码/名称/规格匹配，点选即加入明细（同商品自动合并） */
function renderProductMatches(query) {
  const box = document.querySelector('#sale-product-list');
  if (!box) return;
  const key = String(query || '').trim().toLowerCase();
  const list = products()
    .filter((p) => !key || [p.code, p.name, p.spec].some((v) => String(v || '').toLowerCase().includes(key)))
    .slice(0, 12);
  box.innerHTML = list.length
    ? list.map((p) => `<button type="button" class="combo-item" data-action="pick-sale-product" data-id="${esc(p.id)}">
        <span class="combo-main">${esc(p.name)}</span>
        <span class="combo-sub">${esc(p.code)}${p.spec ? ` · ${esc(p.spec)}` : ''} · ${money(p.salePrice)}</span>
      </button>`).join('')
    : '<div class="combo-empty">没有匹配的商品</div>';
  box.hidden = false;
}

function pickSaleProduct(id) {
  const product = products().find((p) => p.id === id);
  const form = saleForm();
  if (!product || !form) return;
  const body = form.querySelector('#sale-lines');
  const rows = [...body.querySelectorAll('tr')];
  const existing = rows.find((row) => row.dataset.productId === product.id);
  if (existing) {
    const qtyInput = existing.querySelector('.sale-line-qty');
    qtyInput.value = String(Number(qtyInput.value || 0) + 1);
    recalcSale();
    toast(`「${product.name}」已在明细里，数量 +1`, 'success', 1800);
  } else {
    const empty = rows.find((row) => !row.querySelector('.sale-line-code').value && !row.querySelector('.sale-line-name').value);
    const target = empty || null;
    if (target) {
      target.dataset.productId = product.id;
      target.querySelector('.sale-line-code').value = product.code;
      target.querySelector('.sale-line-name').value = product.name;
      target.querySelector('.sale-line-price').value = discountedSalePrice(product).toFixed(2);
      target.querySelector('.sale-line-qty').value = '1';
      recalcSale();
    } else {
      body.insertAdjacentHTML('beforeend', saleLineHTML({ productId: product.id, code: product.code, name: product.name, price: discountedSalePrice(product), qty: 1 }, rows.length + 1));
      renumberSale();
      recalcSale();
    }
  }
  const box = document.querySelector('#sale-product-list');
  if (box) box.hidden = true;
  const search = document.querySelector('#sale-product-search');
  if (search) search.value = '';
}

const SALE_DRAFT_KEY = 'qc-sale-draft';

function saleDraftSave() {
  const form = document.querySelector('#sale-form');
  if (!form || form.dataset.id) return;
  try {
    localStorage.setItem(SALE_DRAFT_KEY, JSON.stringify({ at: Date.now(), data: saleFormInput() }));
    const slot = document.querySelector('#sale-draft-slot');
    if (slot && !slot.dataset.restored) slot.innerHTML = '<div class="report-note">草稿已自动保存</div>';
  } catch { /* 忽略 */ }
}

function initSaleDraft() {
  const form = document.querySelector('#sale-form');
  if (!form || form.dataset.id) return;
  const slot = document.querySelector('#sale-draft-slot');
  let timer = null;
  form.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(saleDraftSave, 1000); });
  form.addEventListener('change', () => { clearTimeout(timer); timer = setTimeout(saleDraftSave, 1000); });
  let draft = null;
  try { draft = JSON.parse(localStorage.getItem(SALE_DRAFT_KEY) || 'null'); } catch { draft = null; }
  if (!draft || !draft.data || Date.now() - Number(draft.at || 0) > 86400000) return;
  if (slot) slot.innerHTML = `<div class="banner warn" style="margin-bottom:8px"><div>发现 ${new Date(draft.at).toLocaleString('zh-CN')} 的未提交草稿。</div><button class="btn sm" data-action="restore-sale-draft" type="button">恢复草稿</button><button class="btn sm ghost" data-action="discard-sale-draft" type="button">丢弃</button></div>`;
}

function applySaleDraft() {
  let draft = null;
  try { draft = JSON.parse(localStorage.getItem(SALE_DRAFT_KEY) || 'null'); } catch { draft = null; }
  const d = draft?.data;
  if (!d) return;
  const set = (id, value) => { const el = document.querySelector(id); if (el) el.value = value ?? ''; };
  set('#sale-customer', d.customerId || '');
  const customer = customers().find((c) => c.id === d.customerId);
  set('#sale-customer-search', customer ? `${customer.code} · ${customer.name}` : '');
  set('#sale-date', d.date || today());
  set('#sale-contact', d.contact || '');
  set('#sale-phone', d.phone || '');
  set('#sale-address', d.address || '');
  set('#sale-note', d.note || '');
  set('#sale-freight', d.freight || 0);
  set('#sale-freight-cost', d.freightCost || 0);
  set('#sale-received', d.received || 0);
  const body = document.querySelector('#sale-lines');
  if (body && Array.isArray(d.lines) && d.lines.length) {
    body.innerHTML = d.lines.map((line, i) => saleLineHTML(line, i + 1)).join('');
    recalcSale();
  }
  const slot = document.querySelector('#sale-draft-slot');
  if (slot) { slot.dataset.restored = '1'; slot.innerHTML = '<div class="banner info">已恢复草稿，保存后会自动清除。</div>'; }
  toast('草稿已恢复');
}

export function renderSaleForm(route) {
  // 编辑页由 app.js 的 slimRouteGuard 先用 store.doc 取回单据；这里只从 state 里取（取回后会并入 state.sales）
  const sale = route.id ? (store.state.sales || []).find((s) => s.id === route.id) : null;
  if (route.id && !sale) return `<div class="section-stack"><div class="card">${emptyState('alert', '销售单不存在', '它可能已被取消或删除。', '<button class="btn" data-nav="#/sales" type="button">返回列表</button>')}</div></div>`;
  if (sale && !['pending', 'processing'].includes(sale.status)) {
    return `<div class="section-stack"><div class="card">${emptyState('alert', '该销售单当前不能编辑', `状态为「${statusLabel('sale', sale.status) || sale.status}」，只有「待确认 / 处理中」可以编辑；运费可在详情里单独修改。`, '<button class="btn" data-nav="#/sales" type="button">返回列表</button>')}</div></div>`;
  }
  const isEdit = Boolean(sale);
  let reorderLines = null;
  let aiDraft = null;
  if (!sale) {
    try { reorderLines = JSON.parse(sessionStorage.getItem('qc-reorder-lines') || 'null'); } catch { reorderLines = null; }
    if (reorderLines) sessionStorage.removeItem('qc-reorder-lines');
    try { aiDraft = JSON.parse(sessionStorage.getItem('qc-ai-order') || 'null'); } catch { aiDraft = null; }
    if (aiDraft) sessionStorage.removeItem('qc-ai-order');
  }
  const customerList = customers().filter((c) => c.active || c.id === (sale?.customerId || aiDraft?.customerId));
  const selectedCustomerLabel = (() => {
    const id = sale?.customerId || aiDraft?.customerId;
    const c = customerList.find((x) => x.id === id);
    return c ? `${c.code} · ${c.name}` : (aiDraft?.customerName || '');
  })();
  const no = sale?.no || '保存后自动生成';
  const formDate = sale?.date || today();
  const formContact = sale?.contact || aiDraft?.contact || '';
  const formPhone = sale?.phone || aiDraft?.phone || '';
  const formAddress = sale?.address || aiDraft?.address || '';
  const formNote = sale?.note || (aiDraft ? '智能识别草稿，请核对' : '');
  const initialLines = aiDraft?.lines?.length ? aiDraft.lines : (reorderLines?.length ? reorderLines : (sale?.lines?.length ? sale.lines : [{}]));
  const initialGoods = sale?.goodsAmount ?? (initialLines.reduce((sum, l) => sum + (Number(l.amount) || 0), 0));
  const initialFreight = sale?.freight || 0;
  // 编辑时若销售单没填实际运费，用关联采购单的实际运费回显，避免表单预览毛利和保存后不一致
  const linkedFreight = sale
    ? (store.state.purchases || [])
      .filter((p) => p.salesId === sale.id && p.status !== 'cancelled')
      .reduce((sum, p) => sum + Number(p.freight || 0), 0)
    : 0;
  const initialFreightCost = (sale?.freightCost || 0) > 0 ? sale.freightCost : linkedFreight;
  const initialAmount = sale?.totalAmount || (initialGoods + initialFreight);
  const initialCost = sale?.totalCost || 0;
  const initialQty = sale?.totalQty || 0;
  const initialReceived = Math.min(initialAmount, sale?.received || 0);
  const initialKinds = sale?.lines?.length || 0;
  const currentCustomerBalance = store.balanceOf(sale?.customerId || '') ?? customerBalance(store.state, sale?.customerId || '');
  const balanceAfter = Math.round((currentCustomerBalance - initialAmount) * 100) / 100;
  setTimeout(initSaleDraft, 0);
  const formHTML = `<form id="sale-form" data-form="sale" data-id="${sale?.id || ''}" data-expected-at="${sale?.updatedAt || ''}" class="order-layout" autocomplete="off">
    <div id="sale-draft-slot" class="span-all"></div>
    ${sale && sale.createdBy && store.user?.id && sale.createdBy !== store.user.id ? `<div class="banner warn" style="margin-bottom:10px">${icon('help')}<div>该单由 <strong>${esc(sale.createdByName || '其他成员')}</strong> 创建，你正在修改他人单据，保存后会记录本次修改人。</div></div>` : ''}
    <div class="order-main">
      <section class="card">
        <div class="card-head"><div><h3 class="card-title">基本信息</h3><p class="card-sub">先记录客户需求，再去采购；系统不要求现货库存</p></div></div>
        <div class="card-body">
          <div class="doc-meta">
            <div class="field"><label>单据编号</label><input value="${esc(no)}" readonly /></div>
            <div class="field"><label>下单日期</label><input type="date" id="sale-date" value="${esc(formDate)}" /></div>
            <div class="field"><label>客户单号（选填）</label><input id="sale-customer-order-no" value="${esc(sale?.customerOrderNo || '')}" placeholder="客户自己的订单号" maxlength="60" /></div>
            <div class="field"><label>客户 <span style="color:var(--danger)">*</span></label><div class="combo-wrap" style="display:flex;gap:6px"><div class="combo" style="flex:1"><input id="sale-customer-search" autocomplete="off" placeholder="输入客户名称 / 编码 / 电话搜索" value="${esc(selectedCustomerLabel)}" /><input type="hidden" id="sale-customer" value="${esc(sale?.customerId || aiDraft?.customerId || '')}" /><div class="combo-list" id="sale-customer-list" hidden></div></div><button class="icon-btn" data-action="quick-add-customer" type="button" title="新增客户">${icon('plus', 15)}</button></div></div>
            <div class="field"><label>订单备注</label><input id="sale-note" value="${esc(formNote)}" placeholder="例如：企业logo、定制卡片" maxlength="500" /></div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-head"><div><h3 class="card-title">收货与客户信息</h3><p class="card-sub">可以先按客户默认信息带出，再按本次实际收货人修改</p></div></div>
        <div class="card-body">
          <div class="field" style="margin-bottom:10px">
            <label>智能识别（把微信里的一整段复制进来）</label>
            <div style="display:flex;gap:8px;align-items:flex-start">
              <textarea id="sale-parse-text" rows="2" style="flex:1" placeholder="例：浙江省杭州市西湖区文三路100号 张三 13800001111，顺序不限"></textarea>
              <button class="btn" type="button" data-action="parse-receiver">${icon('check')} 识别填入</button>
            </div>
            <span class="hint">自动识别姓名、手机号、地址，顺序不限；识别后可再手动改</span>
          </div>
          <div id="sale-parse-result" class="parse-result" hidden></div>
          <div class="form-grid cols-2">
            <div class="field"><label>收货人</label><input id="sale-contact" value="${esc(formContact)}" maxlength="60" placeholder="姓名" /></div>
            <div class="field"><label>联系电话</label><input id="sale-phone" value="${esc(formPhone)}" maxlength="40" placeholder="手机号" /></div>
            <div class="field span-all"><label>收货地址</label><input id="sale-address" value="${esc(formAddress)}" maxlength="200" placeholder="省市区、街道、门牌号" /></div>
          </div>
        </div>
      </section>

      <section class="card lines-card">
        <div class="card-head"><div><h3 class="card-title">商品明细</h3><p class="card-sub">输入编码或名称自动带出价格，也可以从商品库选择</p></div><div class="btn-row"><button class="btn sm" data-action="copy-last-sale" type="button">${icon('clipboard')} 复制上一张</button><button class="btn sm" data-action="open-sale-picker" type="button">${icon('search')} 选择商品</button><button class="btn sm" data-action="add-sale-line" type="button">${icon('plus')} 添加行</button></div></div>
        <div class="combo product-search-combo"><input id="sale-product-search" placeholder="搜索商品编码 / 名称 / 规格，点选加入明细" autocomplete="off" /><div class="combo-list" id="sale-product-list" hidden></div></div>
        <div class="table-wrap"><table class="line-table"><thead><tr><th class="col-idx">#</th><th class="col-code">商品编码</th><th class="col-name">品名 / 规格</th><th class="col-price">单价</th><th class="col-qty">数量</th><th class="col-amount">金额</th><th class="col-action"></th></tr></thead><tbody id="sale-lines">${initialLines.map((line, i) => saleLineHTML(line, i + 1)).join('')}</tbody></table></div>
        <div class="line-actions"><button class="btn sm ghost" data-action="add-sale-line" type="button">${icon('plus')} 添加一行</button><span style="margin-left:auto;color:var(--muted-2);font-size:11px">没有库存限制，按客户实际需求填写数量</span></div>
        <datalist id="sale-product-codes">${products().map((p) => `<option value="${esc(p.code)}">${esc(p.name)}</option>`).join('')}</datalist>
        <datalist id="sale-product-names">${products().map((p) => `<option value="${esc(p.name)}">${esc(p.code)}</option>`).join('')}</datalist>
      </section>
    </div>

    <aside class="order-summary">
      <section class="card summary-card">
        <div class="summary-head"><h3>本单汇总</h3><p>金额与预计毛利</p></div>
        <div class="summary-body">
          <div class="total-qty-line"><span>商品数量合计</span><strong id="sale-sum-qty">${qty(initialQty)}</strong></div>
          <div class="summary-row"><span>商品种类</span><strong id="sale-sum-kinds">${initialKinds} 种</strong></div>
          <div class="summary-row"><span>商品金额</span><strong id="sale-sum-goods">${money(initialGoods)}</strong></div>
          <div class="field" style="margin-top:6px"><label>客户运费（报价，计入收入）</label><input id="sale-freight" type="number" min="0" step="0.01" value="${Number(initialFreight).toFixed(2)}" /><span class="hint">计入订单金额；默认等于实际采购运费，加价/让利时改这里</span></div>
          <div class="field" style="margin-top:6px"><label>实际采购运费（选填，自动带入采购单）</label><input id="sale-freight-cost" type="number" min="0" step="0.01" value="${Number(initialFreightCost).toFixed(2)}" /><span class="hint">先知道的实际运费，作为采购成本；留空时按客户运费估算</span></div>
          <div id="sale-freight-warn" class="report-note" style="color:var(--warning,#b45309);font-size:11px" hidden>未填实际采购运费：保存后按客户运费估算采购成本，毛利可能不准。</div>
          <div class="summary-row"><span>运费差额（报价 − 实际）</span><strong id="sale-sum-freight-net">${money(initialFreight - initialFreightCost)}</strong></div>
          <div class="summary-row"><span>预计成本</span><strong id="sale-sum-cost">${money(initialCost)}</strong></div>
          <div class="summary-row"><span>预计毛利</span><strong id="sale-sum-profit" style="color:var(--brand)">${money(initialAmount - initialCost)}</strong></div>
          <div class="summary-row"><span>预计毛利率</span><strong id="sale-sum-margin">${initialAmount > 0 ? `${(((initialAmount - initialCost) / initialAmount) * 100).toFixed(1)}%` : '0.0%'}</strong></div>
          <div class="summary-total"><span>订单金额</span><strong id="sale-sum-amount">${money(initialAmount)}</strong></div>
          ${isEdit
    ? `<div class="summary-row"><span>已收款</span><strong>${money(sale.received)}</strong></div>
          <div class="summary-row"><span>待收款</span><strong id="sale-sum-unpaid">${money(initialAmount - initialReceived)}</strong></div>
          <div class="summary-note muted" style="font-size:11px">收款改为按流水记录，请在详情里「记收款」；编辑页不再直接改收款。</div>`
    : `<div class="summary-row"><span>本单后客户余额</span><strong id="sale-sum-balance-after" class="${balanceAfter > 0.005 ? 'delta-plus' : (balanceAfter < -0.005 ? 'delta-minus' : '')}">${money(balanceAfter)}</strong></div>
          <div class="summary-note muted" style="font-size:11px">余额 = 客户当前余额 − 本单金额；保存后自动更新。</div>`}
          <div class="summary-note">保存后自动进入「待确认」。可在详情里更新采购、发货和收款状态。</div>
        </div>
        <div class="summary-foot">
          <div class="summary-note" style="text-align:center">保存后自动进入「待确认」</div>
        </div>
      </section>
    </aside>
  </form>`;
  // 统一单据页模板：页头 + 正文 + 底部操作条（和销售单详情同一套骨架）
  return docPageHTML({
    title: isEdit ? `编辑 ${sale?.no || '销售单'}` : '新建销售单',
    badge: `<span class="badge ${sale ? SALE_STATUS[sale.status]?.tone : 'amber'}">${sale ? statusLabel('sale', sale.status) : '待确认'}</span>`,
    subtitle: `${esc(selectedCustomerLabel || '未选客户')} · ${esc(formDate)} · 制单 ${esc(store.user?.name || '—')}`,
    backHref: '#/sales',
    body: formHTML,
    footer: `<button class="btn ghost" data-nav="#/sales" type="button">取消</button>
      <span class="sp-doc-foot-spacer"></span>
      <button class="btn" data-action="save-sale" data-print="1" type="button">${icon('printer')} 保存并打印</button>
      <button class="btn primary" data-action="save-sale" data-print="0" type="button">${icon('check')} ${isEdit ? '保存修改' : '保存销售单'}</button>`,
    className: 'sp-doc-form',
    scrollBody: false,
  });
}

function saleLineHTML(line, index) {
  const p = line.productId ? store.state.products.find((x) => x.id === line.productId) : null;
  const price = line.price ?? p?.salePrice ?? '';
  return `<tr data-product-id="${p ? esc(p.id) : ''}">
    <td class="col-idx row-index">${index}</td>
    <td class="col-code"><input class="sale-line-code" list="sale-product-codes" value="${esc(line.code || p?.code || '')}" placeholder="输入编码" maxlength="60" /><div class="line-hint" hidden></div></td>
    <td class="col-name"><input class="sale-line-name" list="sale-product-names" value="${esc(line.name || p?.name || '')}" placeholder="品名" maxlength="120" /></td>
    <td class="col-price"><input class="sale-line-price input-money" type="number" min="0" step="0.01" value="${price === '' ? '' : Number(price).toFixed(2)}" placeholder="0.00" /></td>
    <td class="col-qty"><input class="sale-line-qty input-qty" type="number" min="0.001" step="0.001" value="${line.qty ?? 1}" /></td>
    <td class="col-amount sale-line-amount">${money(line.amount || 0)}</td>
    <td class="col-action"><button class="icon-btn sm danger" data-action="remove-sale-line" type="button" title="删除">${icon('trash', 14)}</button></td>
  </tr>`;
}

function saleForm() { return document.querySelector('#sale-form'); }
function saleRows() { return [...(saleForm()?.querySelectorAll('#sale-lines tr') || [])]; }

function applyProductToSaleRow(row, product, source = 'code') {
  const previous = row.dataset.productId;
  row.dataset.productId = product.id;
  const code = row.querySelector('.sale-line-code');
  const name = row.querySelector('.sale-line-name');
  const price = row.querySelector('.sale-line-price');
  if (source === 'code') code.value = product.code;
  if (source === 'name' || !name.value.trim()) name.value = product.name;
  if (previous !== product.id || !price.value) price.value = discountedSalePrice(product).toFixed(2);
  recalcSale();
}

function handleSaleCode(input) {
  const row = input.closest('tr');
  const code = input.value.trim();
  const product = findProductByCode(code);
  if (product) {
    applyProductToSaleRow(row, product, 'code');
    row.querySelector('.line-hint').hidden = true;
    return;
  }
  row.dataset.productId = '';
  const hint = row.querySelector('.line-hint');
  hint.textContent = code ? '未找到该编码' : '';
  hint.hidden = !code;
  recalcSale();
}

function handleSaleName(input) {
  const row = input.closest('tr');
  if (row.dataset.productId) return;
  const product = findProductByName(input.value);
  if (product) {
    applyProductToSaleRow(row, product, 'name');
    row.querySelector('.line-hint').hidden = true;
  }
}

function recalcSale() {
  const form = saleForm();
  if (!form) return;
  let qtySum = 0, amount = 0, cost = 0;
  const ids = new Set();
  for (const row of saleRows()) {
    const q = Number(row.querySelector('.sale-line-qty').value) || 0;
    const price = Number(row.querySelector('.sale-line-price').value) || 0;
    const p = store.state.products.find((x) => x.id === row.dataset.productId);
    qtySum += q;
    amount += Math.round(q * price * 100) / 100;
    if (p) {
      cost += Math.round(q * p.costPrice * 100) / 100;
      ids.add(p.id);
    }
    row.querySelector('.sale-line-amount').textContent = money(q * price);
  }
  const freight = Math.max(0, Number(form.querySelector('#sale-freight')?.value) || 0);
  const freightCost = Math.max(0, Number(form.querySelector('#sale-freight-cost')?.value) || 0);
  const total = amount + freight;
  const costTotal = cost + freightCost;
  const freightNet = Math.round((freight - freightCost) * 100) / 100;
  const netEl = document.querySelector('#sale-sum-freight-net');
  if (netEl) {
    netEl.textContent = money(freightNet);
    netEl.style.color = freightNet < -0.005 ? 'var(--danger)' : (freightNet > 0.005 ? 'var(--brand)' : '');
  }
  const warnEl = document.querySelector('#sale-freight-warn');
  if (warnEl) warnEl.hidden = !(freight > 0.005 && freightCost <= 0.005);
  const customerId = form.querySelector('#sale-customer')?.value || '';
  const currentBalance = store.balanceOf(customerId) ?? customerBalance(store.state, customerId);
  const balanceAfter = Math.round((currentBalance - total) * 100) / 100;
  document.querySelector('#sale-sum-qty').textContent = qty(qtySum);
  document.querySelector('#sale-sum-kinds').textContent = `${ids.size} 种`;
  document.querySelector('#sale-sum-goods').textContent = money(amount);
  document.querySelector('#sale-sum-cost').textContent = money(costTotal);
  document.querySelector('#sale-sum-profit').textContent = money(total - costTotal);
  document.querySelector('#sale-sum-margin').textContent = total > 0 ? `${(((total - costTotal) / total) * 100).toFixed(1)}%` : '0.0%';
  document.querySelector('#sale-sum-amount').textContent = money(total);
  const unpaidEl = form.querySelector('#sale-sum-unpaid');
  if (unpaidEl) {
    const editSale = form.dataset.id ? (store.state.sales || []).find((s) => s.id === form.dataset.id) : null;
    unpaidEl.textContent = money(Math.max(0, total - Math.min(total, editSale?.received || 0)));
  }
  const balanceEl = form.querySelector('#sale-sum-balance-after');
  if (balanceEl) {
    balanceEl.textContent = money(balanceAfter);
    balanceEl.className = balanceAfter > 0.005 ? 'delta-plus' : (balanceAfter < -0.005 ? 'delta-minus' : '');
  }
}

function addSaleLine(focus = true) {
  const form = saleForm();
  if (!form) return;
  const body = form.querySelector('#sale-lines');
  body.insertAdjacentHTML('beforeend', saleLineHTML({}, body.querySelectorAll('tr').length + 1));
  renumberSale();
  recalcSale();
  if (focus) body.lastElementChild.querySelector('.sale-line-code').focus();
}
function renumberSale() {
  saleRows().forEach((row, i) => { row.querySelector('.row-index').textContent = i + 1; });
}
function removeSaleLine(row) {
  const body = saleForm()?.querySelector('#sale-lines');
  if (!body) return;
  if (body.querySelectorAll('tr').length <= 1) {
    row.querySelector('.sale-line-code').value = '';
    row.querySelector('.sale-line-name').value = '';
    row.querySelector('.sale-line-price').value = '';
    row.querySelector('.sale-line-qty').value = '1';
    row.dataset.productId = '';
    row.querySelector('.sale-line-amount').textContent = money(0);
    recalcSale();
    return;
  }
  row.remove();
  renumberSale();
  recalcSale();
}

function collectSale() {
  const form = saleForm();
  if (!form) return null;
  const lines = [];
  for (const row of saleRows()) {
    const code = row.querySelector('.sale-line-code').value.trim();
    const name = row.querySelector('.sale-line-name').value.trim();
    let productId = row.dataset.productId;
    if (!productId && (code || name)) {
      const p = findProductByCode(code) || findProductByName(name);
      productId = p?.id || '';
    }
    const price = Number(row.querySelector('.sale-line-price').value) || 0;
    const qtyValue = Number(row.querySelector('.sale-line-qty').value) || 0;
    if (!productId && !code && !name) continue;
    lines.push({ productId, code, name, price, qty: qtyValue });
  }
  return {
    customerId: form.querySelector('#sale-customer').value,
    date: form.querySelector('#sale-date').value,
    customerOrderNo: form.querySelector('#sale-customer-order-no')?.value || '',
    contact: form.querySelector('#sale-contact').value,
    phone: form.querySelector('#sale-phone').value,
    address: form.querySelector('#sale-address').value,
    note: form.querySelector('#sale-note').value,
    freight: Number(form.querySelector('#sale-freight')?.value) || 0,
    freightCost: Number(form.querySelector('#sale-freight-cost')?.value) || 0,
    received: Number(form.querySelector('#sale-received')?.value) || 0,
    expectedUpdatedAt: form.dataset.expectedAt || '',
    lines,
  };
}

function validateSale(input) {
  if (!input.customerId) return '请选择客户';
  if (!input.lines.length) return '请至少添加一个商品';
  for (let i = 0; i < input.lines.length; i += 1) {
    const line = input.lines[i];
    if (!line.productId) return `第 ${i + 1} 行商品没有匹配，请输入正确编码或从商品库选择`;
    if (!(line.qty > 0)) return `第 ${i + 1} 行数量必须大于 0`;
    if (line.price < 0) return `第 ${i + 1} 行价格不能为负数`;
  }
  return '';
}

async function saveSale(print, override = {}) {
  const form = saleForm();
  if (!form) return;
  const input = { ...collectSale(), ...override };
  const error = validateSale(input);
  if (error) { toast(error, 'error', 4500); return; }
  const id = form.dataset.id;
  // 精简模式下 state.sales 只是按需取回的缓存；新建后 delta 会把新单并进来，这里只用它找新单 id
  const before = new Set((store.state.sales || []).map((s) => s.id));
  const buttons = [...document.querySelectorAll('[data-action="save-sale"]')];
  buttons.forEach((b) => { b.disabled = true; });
  try {
    await store.action(id ? 'sale.update' : 'sale.create', id ? { id, input } : { input });
    const saved = id
      ? (store.state.sales || []).find((s) => s.id === id)
      : [...(store.state.sales || [])].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).find((s) => !before.has(s.id));
    toast(id ? '销售单已更新' : '销售单已创建');
    try { localStorage.removeItem(SALE_DRAFT_KEY); } catch { /* 忽略 */ }
    appHooks.navigate('#/sales', true);
    // saved 为空（例如 delta 没带回新单）时跳过打印，不报错
    if (print && saved) setTimeout(() => printSale(saved.id), 350);
  } catch (err) {
    if (err.payload?.code === 'CREDIT_BLOCK' && store.user?.role === 'admin' && !override.creditOverride) {
      confirmDialog({
        title: '账期 / 垫资超限授权',
        message: `${esc(err.message)}<br/><br/>作为管理员，你可以授权继续创建这张销售单；授权会记录在变更事件和审计里。`,
        confirmText: '管理员授权并继续',
        danger: true,
        onConfirm: () => saveSale(print, { creditOverride: true, creditReason: '管理员授权超额继续' }),
      });
    } else {
      setFormError(form, err.message);
      toast(err.message, 'error', 5000);
    }
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
}

/* ============================================================
   商品选择器 / 客户快捷新增
   ============================================================ */
/** 复制上一张销售单的商品明细，用于周期性补货 */
async function copyLastSale() {
  const form = saleForm();
  if (!form) return;
  const currentId = form.dataset.id;
  let last = null;
  if (!store.slim) {
    last = [...(store.state.sales || [])]
      .filter((s) => s.id !== currentId && s.status !== 'cancelled')
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] || null;
  } else {
    // 精简模式：先用列表接口找到最近一张单的 id，再按需取回它的完整明细
    try {
      const response = await fetch('/api/sales/page?page=1&size=10', { credentials: 'same-origin' });
      const data = await response.json();
      const candidate = (data.rows || [])
        .filter((row) => row.id !== currentId && row.status !== 'cancelled')
        .sort((a, b) => `${b.date}${b.no}`.localeCompare(`${a.date}${a.no}`))[0];
      if (candidate) last = await loadSaleDoc(candidate.id);
    } catch { last = null; }
  }
  if (!last) { toast('还没有可复制的历史销售单', 'warn'); return; }
  let added = 0;
  for (const line of last.lines) {
    const product = store.state.products.find((p) => p.id === line.productId);
    if (!product) continue;
    let row = saleRows().find((r) => !r.dataset.productId && !r.querySelector('.sale-line-code').value.trim() && !r.querySelector('.sale-line-name').value.trim());
    if (!row) { addSaleLine(false); row = saleRows().at(-1); }
    applyProductToSaleRow(row, product, 'code');
    row.querySelector('.sale-line-qty').value = String(line.qty);
    row.querySelector('.sale-line-price').value = Number(line.price).toFixed(2);
    added += 1;
  }
  recalcSale();
  toast(added ? `已复制 ${last.no} 的 ${added} 个商品` : '上一张销售单没有可用商品', added ? 'success' : 'warn');
}

function openSaleProductPicker() {
  const list = products();
  if (!list.length) {
    toast('还没有商品，请先在商品库新增', 'warn');
    return;
  }
  openModal({
    title: '选择商品',
    subtitle: '勾选后加入销售单，可一次选择多个',
    size: 'lg',
    body: `<div class="picker-search">${icon('search')}<input id="sale-picker-search" placeholder="搜索编码或品名…" autocomplete="off" /></div>
      <div class="picker-list" id="sale-picker-list">${list.map((p) => `<button class="picker-item" data-sale-picker-id="${esc(p.id)}" data-picker-search="${esc(`${p.code} ${p.name} ${p.spec}`.toLowerCase())}" type="button">
        <span class="picker-check">${icon('check', 12)}</span><span class="picker-main"><span class="picker-name">${esc(p.name)}</span><span class="picker-meta">${esc(p.code)}${p.spec ? ` · ${esc(p.spec)}` : ''} · ${esc(p.category)}</span></span><span class="picker-nums"><strong>${money(p.salePrice)}</strong>售价</span>
      </button>`).join('')}</div>`,
    footer: `<span class="left card-sub" id="sale-picker-count">已选 0 个</span><button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" data-action="confirm-sale-picker" type="button" disabled id="sale-picker-confirm">加入单据</button>`,
  });
}

function toggleSalePicker(button) {
  button.classList.toggle('selected');
  const count = document.querySelectorAll('#sale-picker-list .picker-item.selected').length;
  const label = document.querySelector('#sale-picker-count');
  const confirm = document.querySelector('#sale-picker-confirm');
  if (label) label.textContent = `已选 ${count} 个`;
  if (confirm) confirm.disabled = count === 0;
}

function confirmSalePicker() {
  const selected = [...document.querySelectorAll('#sale-picker-list .picker-item.selected')].map((el) => el.dataset.salePickerId);
  const form = saleForm();
  if (!form) { closeModal(); return; }
  const existing = new Set(saleRows().map((r) => r.dataset.productId).filter(Boolean));
  let added = 0;
  for (const id of selected) {
    if (existing.has(id)) continue;
    const product = store.state.products.find((p) => p.id === id);
    if (!product) continue;
    let row = saleRows().find((r) => !r.dataset.productId && !r.querySelector('.sale-line-code').value.trim() && !r.querySelector('.sale-line-name').value.trim());
    if (!row) { addSaleLine(false); row = saleRows().at(-1); }
    applyProductToSaleRow(row, product, 'code');
    row.querySelector('.sale-line-qty').value = '1';
    added += 1;
  }
  closeModal();
  recalcSale();
  toast(added ? `已加入 ${added} 个商品` : '所选商品已在单据中', added ? 'success' : 'warn');
}

function quickAddCustomer() {
  openCustomerForm('', (customer) => {
    if (!customer) return;
    const select = document.querySelector('#sale-customer');
    if (!select) return;
    const option = document.createElement('option');
    option.value = customer.id;
    option.textContent = `${customer.code} · ${customer.name}`;
    select.appendChild(option);
    select.value = customer.id;
    document.querySelector('#sale-contact').value = customer.contact || '';
    document.querySelector('#sale-phone').value = customer.phone || '';
    document.querySelector('#sale-address').value = customer.address || '';
    toast('客户已新增并选中');
  });
}

/* ============================================================
   销售单详情
   ============================================================ */
/**
 * 取单张销售单（详情/操作弹窗入口统一用它）：
 * - 精简模式下 store.doc 按需取回单据，并把关联的采购/包裹/退货/锁价/退款一并并进 state；
 * - 操作返回的增量也会并进 store.state，可能比 store.doc 的缓存新（例如刚改完运费/收完款），
 *   所以按 updatedAt 取较新的那一份，避免弹窗显示旧数据。
 */
async function loadSaleDoc(id) {
  if (!id) return null;
  const inState = (store.state?.sales || []).find((s) => s.id === id) || null;
  let doc = null;
  try {
    doc = await store.doc('sales', id);
  } catch (error) {
    // 网络中断/服务端旧版本：有缓存先用缓存，实在没有交给调用方提示
    console.error(error);
  }
  if (doc && inState && String(inState.updatedAt || '') > String(doc.updatedAt || '')) return inState;
  return doc || inState;
}

/** 某张销售单关联的退款记录（旧收款单退款 + 新现金退款支出） */
function refundsOfSale(saleId) {
  const legacy = (store.state.receipts || []).flatMap((r) => (r.refunds || [])
    .filter((x) => x.saleId === saleId)
    .map((x) => ({ ...x, receiptNo: r.no })));
  const payouts = (store.state.refundPayouts || [])
    .filter((x) => x.saleId === saleId)
    .map((x) => ({ ...x, receiptNo: '现金退款' }));
  return [...legacy, ...payouts].sort((a, b) => `${b.date}${b.at}`.localeCompare(`${a.date}${a.at}`));
}

/** 右键订单弹出快捷菜单：查看、退货、取消、编辑、记收款 */
function closeSaleMenu() {
  document.querySelector('#sale-context-menu')?.remove();
}

async function openSaleBatchAudit() {
  const ids = [...selectedSaleIds];
  if (!ids.length) { toast('请先勾选订单', 'warn'); return; }
  const docs = (await store.docs('sales', ids)).filter(Boolean);
  const pending = docs.filter((s) => s.auditStatus === 'pending');
  if (!pending.length) { toast('选中的订单没有待审核的', 'warn'); return; }
  confirmDialog({
    title: `批量审核通过 ${pending.length} 张`,
    message: `将为 ${pending.map((s) => esc(s.no)).slice(0, 8).join('、')}${pending.length > 8 ? ' 等' : ''} 写审核通过记录。`,
    confirmText: '全部通过',
    onConfirm: async () => {
      try {
        for (const sale of pending) await store.action('sale.audit', { id: sale.id, note: '批量审核' });
        toast(`已审核通过 ${pending.length} 张`);
        appHooks.refresh();
      } catch (error) { toast(error.message, 'error', 5000); }
    },
  });
}

async function openSaleBatchPrice() {
  const ids = [...selectedSaleIds];
  if (!ids.length) { toast('请先勾选订单', 'warn'); return; }
  const docs = (await store.docs('sales', ids)).filter((s) => s && s.status !== 'cancelled');
  if (!docs.length) { toast('选中的订单都已取消', 'warn'); return; }
  const rows = docs.flatMap((sale) => (sale.lines || []).map((line) => `<tr class="batch-price-row" data-sale-id="${esc(sale.id)}" data-line-id="${esc(line.id)}" data-qty="${Number(line.qty) || 0}" data-old-price="${Number(line.price).toFixed(2)}">
    <td><div class="code-text">${esc(sale.no)}</div><div class="cell-sub">${esc(sale.customerName || '')}</div></td>
    <td>${esc(line.name)}<div class="cell-sub">${esc(line.code || '')}</div></td>
    <td class="num">${qty(line.qty)}</td>
    <td class="num">${money(line.price)}</td>
    <td><input class="batch-line-price" type="number" min="0" step="0.01" value="${Number(line.price).toFixed(2)}" style="width:100px" /></td>
    <td class="num" data-preview>${money(Number(line.price) * Number(line.qty))}</td>
  </tr>`)).join('');
  if (!rows) { toast('选中的订单没有商品行', 'warn'); return; }
  openModal({
    title: `批量更正价（${docs.length} 张 · ${docs.reduce((n, s) => n + (s.lines || []).length, 0)} 行）`,
    subtitle: '汇总所有已选单据，直接填新单价；不用进入每张订单的编辑页',
    size: 'xl',
    body: `<form id="sale-batch-price" data-form="sale-batch-price">
      <div class="form-grid cols-2">
        <div class="field"><label>统一单价（可选）</label><div style="display:flex;gap:8px"><input id="sale-batch-unified-price" type="number" min="0" step="0.01" placeholder="填一个单价，应用到下面所有行" /><button class="btn sm" type="button" id="sale-batch-apply-price">应用到全部行</button></div></div>
        <div class="field"><label>改价原因 <span style="color:var(--danger)">*</span></label><input name="reason" maxlength="300" placeholder="例如：客户统一谈价 / 原价填错" required /></div>
      </div>
      <div class="table-wrap" style="margin-top:10px"><table class="data-table"><thead><tr><th>订单</th><th>商品</th><th class="num">数量</th><th class="num">当前单价</th><th>新单价</th><th class="num">小计</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="sale-batch-price">确认批量改价</button>`,
    onOpen: () => {
      const recalc = () => {
        document.querySelectorAll('#sale-batch-price .batch-price-row').forEach((row) => {
          const price = Number(row.querySelector('.batch-line-price')?.value) || 0;
          const qtyValue = Number(row.dataset.qty) || 0;
          row.querySelector('[data-preview]').textContent = money(price * qtyValue);
        });
      };
      document.querySelectorAll('#sale-batch-price .batch-line-price').forEach((input) => input.addEventListener('input', recalc));
      document.querySelector('#sale-batch-apply-price')?.addEventListener('click', () => {
        const value = document.querySelector('#sale-batch-unified-price')?.value;
        if (value === '' || !Number.isFinite(Number(value)) || Number(value) < 0) { toast('请填写正确的统一单价', 'warn'); return; }
        document.querySelectorAll('#sale-batch-price .batch-line-price').forEach((input) => { input.value = Number(value).toFixed(2); });
        recalc();
      });
    },
  });
}

async function openSaleMenu(event, row) {
  closeSaleMenu();
  const checked = [...document.querySelectorAll('#sale-table .sale-select')].filter((box) => box.checked);
  if (checked.length > 1) {
    const menu = document.createElement('div');
    menu.id = 'sale-context-menu';
    menu.className = 'context-menu';
    menu.innerHTML = `
      <button type="button" data-action="sale-batch-audit">批量审核通过（${checked.length} 张）</button>
      <button type="button" data-action="sale-batch-price">批量更正价（${checked.length} 张）</button>
      <button type="button" data-action="sale-batch-status">批量改状态（${checked.length} 张）</button>
      <button type="button" data-action="sale-batch-payment">批量收款（${checked.length} 张）</button>
      <button type="button" data-action="sale-batch-logistics">批量填物流（${checked.length} 张）</button>
      <button type="button" data-action="sale-batch-print">批量打印</button>
      <button type="button" class="danger" data-action="sale-batch-delete">批量删除（${checked.length} 张）</button>
      <button type="button" data-action="export-selected-sales">导出选中</button>
      <button type="button" data-action="clear-sale-selection">清空选择</button>`;
    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(event.clientX, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(event.clientY, window.innerHeight - rect.height - 8))}px`;
    return;
  }
  // 按需取单据（登录瘦身后列表行只有轻量字段）
  const sale = await loadSaleDoc(row.dataset.id);
  if (!sale) { toast('销售单不存在或已被删除', 'warn'); return; }
  const salePackages = (store.state.packages || []).filter((p) => p.salesOrderId === sale.id && p.status !== 'void');
  const remainingQty = (sale.lines || []).reduce((sum, line) => sum + Number(line.remainingQty || 0), 0);
  const canOneClickShip = !['cancelled', 'returned', 'completed'].includes(sale.status)
    && (salePackages.some((p) => p.status === 'pending') || remainingQty > 0);
  const items = [{ action: 'view-sale', label: '查看详情' }];
  if (!['cancelled', 'returned'].includes(sale.status)) {
    items.push({ action: 'sale-status', status: 'returned', label: '整单退货', danger: true });
    items.push({ action: 'sale-partial-return', label: '部分退货（按件 / 运费）' });
  }
  if (sale.status === 'partial' || sale.status === 'shipped') {
    items.push({ action: 'sale-status', status: 'completed', label: '手动确认收货（完成）' });
  }
  if (canOneClickShip) {

  }
  if (sale.status === 'pending') {
    items.push({ action: 'sale-status', status: 'processing', label: '确认订单' });
  }
  if (sale.status === 'pending' || sale.status === 'processing') {
    items.push({ action: 'sale-status', status: 'cancelled', label: '取消订单', danger: true });
    items.push({ action: 'edit-sale', label: '编辑单据' });
  }
  const unpaid = Math.max(0, sale.totalAmount - sale.received);
  if (unpaid > 0.005 && sale.status !== 'cancelled' && sale.status !== 'returned') {
    items.push({ action: 'sale-payment', label: '记收款' });
  }
  items.push({ action: 'print-sale', label: '打印客户联' });
  items.push({ action: 'print-sale-internal', label: '打印内部联' });
  items.push({ action: 'copy-sale-no', no: sale.no, label: '复制单号' });
  if (sale.trackingNo) items.push({ action: 'copy-tracking', no: sale.trackingNo, label: '复制物流单号' });
  if (store.user?.role === 'admin' || sale.createdBy === store.user?.id) {
    items.push({ action: 'delete-sale', label: '删除销售单', danger: true });
  }
  const menu = document.createElement('div');
  menu.id = 'sale-context-menu';
  menu.className = 'context-menu';
  menu.innerHTML = items.map((item) => `<button type="button" class="${item.danger ? 'danger' : ''}" data-action="${item.action}" data-id="${esc(sale.id)}" ${item.status ? `data-status="${item.status}"` : ''} ${item.no ? `data-no="${esc(item.no)}"` : ''}>${esc(item.label)}</button>`).join('');
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  const x = Math.min(event.clientX, window.innerWidth - rect.width - 8);
  const y = Math.min(event.clientY, window.innerHeight - rect.height - 8);
  menu.style.left = `${Math.max(8, x)}px`;
  menu.style.top = `${Math.max(8, y)}px`;
}

/* v2.70（T03）：触屏平板/手机没有右键，长按 600ms 弹出同一个操作菜单 */
let saleLongPressTimer = null;
let saleLongPressStart = null;
document.addEventListener('touchstart', (event) => {
  const row = event.target.closest?.('#sale-table tbody tr.sale-row');
  if (!row || event.touches.length !== 1) return;
  const touch = event.touches[0];
  saleLongPressStart = { x: touch.clientX, y: touch.clientY, row };
  clearTimeout(saleLongPressTimer);
  saleLongPressTimer = setTimeout(() => {
    saleLongPressTimer = null;
    if (!saleLongPressStart) return;
    openSaleMenu({ clientX: saleLongPressStart.x, clientY: saleLongPressStart.y }, saleLongPressStart.row);
    if (navigator.vibrate) navigator.vibrate(15);
  }, 600);
}, { passive: true });
document.addEventListener('touchmove', (event) => {
  if (!saleLongPressStart) return;
  const touch = event.touches[0];
  if (Math.abs(touch.clientX - saleLongPressStart.x) > 10 || Math.abs(touch.clientY - saleLongPressStart.y) > 10) {
    clearTimeout(saleLongPressTimer);
    saleLongPressTimer = null;
    saleLongPressStart = null;
  }
}, { passive: true });
document.addEventListener('touchend', () => {
  clearTimeout(saleLongPressTimer);
  saleLongPressTimer = null;
  saleLongPressStart = null;
});

document.addEventListener('contextmenu', (event) => {
  const row = event.target.closest('#sale-table tbody tr.sale-row');
  if (!row) return;
  event.preventDefault();
  openSaleMenu(event, row);});

document.addEventListener('click', (event) => {
  if (!event.target.closest('#sale-context-menu')) closeSaleMenu();
}, true);
document.addEventListener('scroll', closeSaleMenu, true);
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeSaleMenu(); });

/** 部分退货：按商品件数 + 运费退 */
async function openPartialReturn(id) {
  const sale = await loadSaleDoc(id);
  if (!sale) { toast('销售单不存在或已被删除', 'warn'); return; }
  const rows = sale.lines.map((line) => {
    const remaining = Math.max(0, Number(line.qty) - Number(line.returnedQty || 0));
    return `<tr class="pr-row" data-line-id="${esc(line.id)}" data-price="${line.price}" data-max="${remaining}">
      <td>${esc(lineSupplierName(line))}</td>
      <td>${esc(line.name)}<div class="cell-sub">${esc(line.code)}</div></td>
      <td class="num">${money(line.price)}</td>
      <td class="num muted">${esc(String(line.returnedQty || 0))} / ${esc(String(line.qty))}</td>
      <td class="num">${remaining > 0 ? `<input class="pr-qty" type="number" min="0" max="${remaining}" step="1" value="0" style="width:88px;text-align:right" />` : '<span class="muted">已退完</span>'}</td>
      <td class="num pr-amount">¥0.00</td>
    </tr>`;
  }).join('');
  openModal({
    title: '部分退货',
    subtitle: `${sale.no} · ${sale.customerName}`,
    size: 'lg',
    body: `<form id="partial-return-form" data-form="sale-partial-return" data-id="${esc(sale.id)}">
      <div class="banner info">${icon('help')}<div>按实际退回的商品件数退，运费可以单独退。退货金额会计入客户余额，<strong>不自动发现金</strong>；如需退款，请到「客户余额」做现金退款。</div></div>
      <div class="table-wrap" style="max-height:320px;overflow:auto"><table class="data-table"><thead><tr><th>供应商</th><th>商品</th><th class="num">单价</th><th class="num">已退/总数</th><th class="num">本次退货</th><th class="num">小计</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="form-grid cols-2" style="margin-top:10px">
        <div class="field"><label>退运费</label><input name="freight" id="pr-freight" type="number" min="0" step="0.01" value="0" /><small class="muted">本单运费 ${money(sale.freight)}；可以多退（如退货运费由我们承担）</small></div>
        <div class="field"><label>退货日期</label><input name="date" type="date" value="${today()}" /></div>
        <div class="field span-all"><label>退货原因</label><input name="reason" placeholder="选填，例如只退一盒" maxlength="200" /></div>
      </div>
      <div class="summary-row"><span>本次退货入账</span><strong id="pr-total" style="font-size:16px">¥0.00</strong></div>
      <div class="report-note">退货后客户余额会增加；需要退款时到「客户余额」做现金退款。</div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="partial-return-form">确认退货</button>`,
  });
}

function recalcPartialReturn() {
  const form = document.querySelector('#partial-return-form');
  if (!form) return 0;
  let total = 0;
  form.querySelectorAll('.pr-row').forEach((row) => {
    const qty = Number(row.querySelector('.pr-qty')?.value) || 0;
    const price = Number(row.dataset.price) || 0;
    const max = Number(row.dataset.max) || 0;
    const valid = Math.min(Math.max(0, Math.floor(qty)), max);
    const amount = Math.round(valid * price * 100) / 100;
    total += amount;
    const cell = row.querySelector('.pr-amount');
    if (cell) cell.textContent = money(amount);
  });
  total += Number(form.querySelector('#pr-freight')?.value) || 0;
  total = Math.round(total * 100) / 100;
  const el = form.querySelector('#pr-total');
  if (el) el.textContent = money(total);
  return total;
}

async function loadSaleTimeline(root) {
  const box = root.querySelector('#sale-timeline');
  if (!box || box.dataset.loaded === '1') return;
  const id = root.querySelector('#sale-meta-form')?.dataset.id;
  if (!id) return;
  box.dataset.loaded = '1';
  try {
    const res = await fetch(`/api/audit?entityType=sale&entityId=${encodeURIComponent(id)}&limit=200`, { credentials: 'same-origin' });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '加载失败');
    const list = data.audit || [];
    box.innerHTML = `<div class="linked-head"><strong>订单时间线</strong><span class="badge gray">${list.length} 条</span></div>${
      list.length ? list.map((a) => `<div class="payment-row"><span class="mono">${esc(dateTime(a.at))}</span><span class="badge gray">${esc(a.userName || '')}</span><span class="payment-note">${esc(a.summary || a.action || '')}</span></div>`).join('')
        : '<div class="report-note">还没有操作记录</div>'}`;
  } catch (error) {
    box.innerHTML = `<div class="linked-head"><strong>订单时间线</strong></div><div class="report-note">加载失败：${esc(error.message)}</div>`;
  }
}

function bindSaleDetailTabs(root = null) {
  // 详情现在有两种形态：老的抽屉（.modal.drawer）和整页（.sp-detail-card）
  const scope = root || document.querySelector('.sp-doc') || document.querySelector('.modal.drawer') || document.querySelector('.sp-detail-card');
  if (!scope) return;
  const setGroup = (selector, group) => {
    const el = scope.querySelector(selector);
    if (el) el.dataset.detailGroup = group;
  };
  setGroup('#sale-detail-info', 'overview');
  setGroup('#sale-detail-purchases', 'purchase');
  setGroup('#sale-detail-packages', 'shipping');
  setGroup('#sale-detail-payments', 'payment');
  setGroup('#sale-detail-returns', 'return');
  setGroup('#sale-detail-edit', 'edit');
  setGroup('.document-preview', 'overview');
  setGroup('.audit-mini', 'log');
  const buttons = [...scope.querySelectorAll('[data-detail-tab]')];
  const show = (key) => {
    scope.querySelectorAll('[data-detail-group]').forEach((el) => { el.hidden = el.dataset.detailGroup !== key; });
    buttons.forEach((b) => b.classList.toggle('active', b.dataset.detailTab === key));
    (scope.querySelector('.modal-body') || scope.querySelector('.sp-detail-body'))?.scrollTo({ top: 0 });
    if (key === 'log') loadSaleTimeline(scope);
  };
  buttons.forEach((b) => b.addEventListener('click', () => show(b.dataset.detailTab)));
  show('overview');
}

/** 销售单详情的全部内容（同步构建）：抽屉和整页共用同一份 */
function saleDetailParts(sale) {
  const id = sale.id;
  const pay = paymentStatus(sale.totalAmount, sale.received, sale.returnedAmount, sale.status);
  const linkedPurchases = (store.state.purchases || []).filter((p) => p.salesId === id);
  const locks = (store.state.priceLocks || []).filter((l) => l.salesOrderId === id);
  const packages = (store.state.packages || []).filter((p) => p.salesOrderId === id && p.status !== 'void');
  const remainingQty = (sale.lines || []).reduce((sum, line) => sum + Number(line.remainingQty || 0), 0);
  const canOneClickShip = !['cancelled', 'returned', 'completed'].includes(sale.status)
    && (packages.some((p) => p.status === 'pending') || remainingQty > 0);
  // 实际采购运费：优先销售单填的实付运费，没填时显示关联采购单的实际运费（避免显示成 0）
  const linkedFreight = linkedPurchases
    .filter((p) => p.status !== 'cancelled')
    .reduce((sum, p) => sum + Number(p.freight || 0), 0);
  const actualFreight = Number(sale.freightCost) > 0 ? Number(sale.freightCost) : linkedFreight;
  const canComplete = !packages.length || packages.every((p) => p.status === 'signed');
  const nextButtons = (SALE_STATUS[sale.status]?.next || []).filter((status) => !['partial', 'shipped'].includes(status)).filter((status) => status !== 'completed' || canComplete).map((status) => {
    const label = status === 'processing' && sale.status === 'pending' ? '确认订单' : SALE_STATUS[status].label;
    if (status === 'cancelled') return `<button class="btn danger" data-action="sale-status" data-id="${esc(id)}" data-status="cancelled" type="button">${icon('rotate')} 取消订单</button>`;
    if (status === 'returned') return `<button class="btn danger" data-action="sale-status" data-id="${esc(id)}" data-status="returned" type="button">${icon('rotate')} 退货</button>`;
    if (status === 'shipped' && sale.status === 'returned') return `<button class="btn" data-action="sale-status" data-id="${esc(id)}" data-status="shipped" type="button">${icon('rotate')} 撤销退货</button>`;
    return `<button class="btn ${status === 'processing' ? 'primary' : ''}" data-action="sale-status" data-id="${esc(id)}" data-status="${status}" type="button">${icon('arrowRight')} ${status === 'processing' ? '确认订单' : `转为${label}`}</button>`;
  }).join('');
  return {
    title: '销售单详情',
    subtitle: `${sale.no} · ${sale.date}`,
    body: `<div class="detail-stepper">${docStepperHTML([
      { key: 'pending', label: '待确认' },
      { key: 'processing', label: '进行中' },
      { key: 'shipped', label: '已发货' },
      { key: 'completed', label: '已完成' },
    ], sale.status === 'partial' ? 'shipped' : sale.status)}</div>
    <div class="detail-tabs">
      <button data-detail-tab="overview" type="button">概览</button>
      <button data-detail-tab="purchase" type="button">子单 / 采购</button>
      <button data-detail-tab="shipping" type="button">发货</button>
      <button data-detail-tab="payment" type="button">收款</button>
      <button data-detail-tab="return" type="button">退货</button>
      <button data-detail-tab="log" type="button">日志</button>
    </div>
    <form id="sale-meta-form" data-form="sale-meta" data-id="${esc(id)}" class="doc-meta-form">
    <div class="doc-grid-title">单据信息</div>
    ${docKVHTML([
      { label: '单据编号', value: `<strong class="mono">${esc(sale.no)}</strong>` },
      { label: '下单时间', value: esc(dateTime(sale.createdAt) || sale.date) },
      { label: '下单日期', value: `<input name="date" type="date" value="${esc(sale.date)}" />` },
      { label: '客户单号', value: `<input name="customerOrderNo" value="${esc(sale.customerOrderNo || '')}" maxlength="60" placeholder="客户自己的单号" />` },
      { label: '供应商', value: esc(supplierLabelOf(sale) || '—') },
      { label: '制单人', value: esc(sale.createdByName || '—') },
      { label: '订单组', value: sale.orderGroupNo ? `<span class="mono">${esc(sale.orderGroupNo)}</span>` : '—' },
      { label: '锁价成本', value: locks.length ? money(sale.lockedCost) : '—' },
    ])}
    
    ${sale.auditStatus === 'pending' ? `<div class="banner danger"><div><strong>待审核：</strong>${esc((sale.auditReasons || []).join('；'))}<br/>异常单可以继续处理，但建议先确认价格/地址。</div>
      ${store.user?.role === 'admin' ? `<button class="btn sm" data-action="sale-audit" data-id="${esc(id)}" type="button">审核通过</button>` : ''}
    </div>` : ''}
    ${sale.auditStatus === 'approved' && (sale.auditReasons || []).length ? `<div class="report-note">异常已确认${sale.auditedByName ? ` · ${esc(sale.auditedByName)}` : ''}${sale.auditNote ? `：${esc(sale.auditNote)}` : ''}</div>` : ''}
    ${(() => {
      const d = diffPurchaseAgainstSale(store.state, id);
      if (!d.summary.changes) return '';
      return `<div class="banner warn" style="margin:8px 0">${icon('alert')}<div><strong>关联采购单有 ${d.summary.changes} 处不一致</strong>（涉及 ${d.summary.purchases} 张，金额 ${money(d.summary.amountDelta)}）—— 销售单改过之后采购单没跟上。<button class="link-btn" data-action="open-purchase-sync" data-id="${esc(id)}" type="button">查看差异并同步</button></div></div>`;
    })()}
    ${sale.creditWarning ? `<div class="banner error">${icon('help')}<div>${esc(sale.creditWarning)}；请管理员确认是否继续。</div></div>` : ''}
    ${sale.advanceWarning ? `<div class="banner error">${icon('help')}<div>${esc(sale.advanceWarning)}；请管理员确认垫资风险。</div></div>` : ''}
    <div class="doc-grid-title">客户与收货</div>
    ${docKVHTML([
      { label: '客户名称', value: esc(sale.customerName || '—'), span: 2 },
      { label: '联系人', value: `<input name="contact" value="${esc(sale.contact || '')}" maxlength="60" />` },
      { label: '手机', value: `<input name="phone" class="mono" value="${esc(sale.phone || '')}" maxlength="40" />` },
      { label: '收货地址', value: `<input name="address" value="${esc(sale.address || '')}" maxlength="200" />`, span: 3 },
      { label: '物流公司', value: `<input name="shippingCompany" value="${esc(sale.shippingCompany || '')}" maxlength="60" />` },
      { label: '物流单号', value: `<input name="trackingNo" class="mono" value="${esc(sale.trackingNo || '')}" maxlength="80" />`, span: 2 },
      { label: '直发物流', value: (sale.supplierShipments || []).length ? sale.supplierShipments.map((x) => `${esc(x.company || '')} ${esc(x.trackingNo || '')}`).join('；') : '—', span: 2 },
    ])}
    <div class="doc-grid-title">金额与收款</div>
    ${docKVHTML([
      { label: '货品金额', value: money(sale.goodsAmount) },
      { label: '客户运费', value: `<input name="freight" type="number" min="0" step="0.01" value="${Number(sale.freight || 0).toFixed(2)}" />` },
      { label: '实际运费', value: `<input name="freightCost" type="number" min="0" step="0.01" value="${Number(sale.freightCost || 0).toFixed(2)}" />` },
      { label: '订单金额', value: `<strong>${money(sale.totalAmount)}</strong>` },
      { label: '已收', value: money(sale.received) },
      { label: '待收', value: `<strong class="${pay.unpaid ? 'delta-minus' : ''}">${money(pay.unpaid)}</strong>` },
      { label: '退款', value: money(refundsOfSale(id).reduce((sum, x) => sum + Number(x.amount || 0), 0)) },
      { label: '毛利', value: `<strong>${money(sale.profit)}</strong>` },
      { label: '实际成本', value: money(sale.actualCost) },
      { label: '定金金额', value: `<input name="depositAmount" type="number" min="0" step="0.01" value="${Number(sale.depositAmount || 0).toFixed(2)}" />` },
      { label: '尾款到期', value: `<input name="balanceDueDate" type="date" value="${esc(sale.balanceDueDate || '')}" />` },
      { label: '备注', value: `<input name="note" value="${esc(sale.note || '')}" maxlength="500" placeholder="例如：企业logo、定制卡片" />` },
    ])}
    ${locks.length ? `<div class="linked-box"><div class="linked-head"><strong>锁价记录</strong><span class="badge green">${locks.length} 行已锁价</span></div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>商品</th><th class="num">锁价成本</th><th>锁价日期</th><th>依据</th><th>锁价人</th></tr></thead><tbody>
      ${locks.map((l) => { const line = sale.lines.find((x) => x.id === l.orderItemId); return `<tr><td>${esc(line?.name || '—')}</td><td class="num money">${money(l.lockCostPrice)}</td><td class="muted">${esc(l.lockTime)}</td><td class="muted">${esc(l.priceSource)}${l.attachment ? ` · ${esc(l.attachment)}` : ''}</td><td class="muted">${esc(l.lockedByName || '—')}</td></tr>`; }).join('')}
      </tbody></table></div></div>` : ''}
        <div class="doc-grid-title">商品单价</div>
<div class="linked-box" style="margin-top:10px"><div class="linked-head"><strong>商品单价（可直接改）</strong></div>
          <div class="table-wrap"><table class="data-table"><thead><tr><th>商品</th><th class="num">数量</th><th class="num">单价</th></tr></thead><tbody>
            ${(sale.lines || []).map((l) => `<tr><td>${esc(l.name)}<div class="cell-sub">${esc(l.code || '')}</div></td><td class="num">${qty(l.qty)}</td><td class="num"><input class="sale-meta-price" data-line-id="${esc(l.id)}" data-price="${Number(l.price).toFixed(2)}" type="number" min="0" step="0.01" value="${Number(l.price).toFixed(2)}" style="width:110px" /></td></tr>`).join('')}
          </tbody></table></div>
        </div>
    <div class="form-error" hidden></div>
    </form>
    <div class="linked-box" id="sale-detail-packages"><div class="linked-head"><strong>包裹与剩余</strong><span class="badge ${remainingQty ? 'amber' : 'green'}">剩余可拆 ${qty(remainingQty)} · 包裹 ${packages.length}</span></div>
      <div class="btn-row" style="padding:6px 0">
        ${store.user?.role === 'readonly' ? '' : `<button class="btn sm" data-action="open-address-import" data-sale-id="${esc(sale.id)}" type="button">${icon('upload', 14)} 导入地址</button>`}
        ${store.user?.role === 'admin' && remainingQty > 0 ? `<button class="btn sm danger" data-action="open-close-remaining" data-sale-id="${esc(sale.id)}" type="button">${icon('minus', 14)} 关闭剩余</button>` : ''}
        <button class="btn sm ghost" data-nav="#/packages" type="button">${icon('box', 14)} 查看包裹</button>
      </div>
    </div>
    ${(() => {
      const season = seasonOfDate(store.state, sale.date);
      if (!season || !season.closedAt) return '';
      return `<div class="banner warn">${icon('alert')}<div>这张单属于已封账季度「${esc(season.name)}」，改动仍然允许，但每次改动都会记入审计。</div></div>`;
    })()}
    ${saleDocumentHTML(sale, store.state.settings, { internal: false })}
    <div class="linked-box" id="sale-detail-returns">
      <div class="linked-head"><strong>退货信息</strong>${sale.status === 'returned' ? '<span class="badge gray">已退货</span>' : ''}</div>
      <div class="summary-row"><span>货品总额</span><strong>${money(sale.goodsAmount)}</strong></div>
      <div class="summary-row"><span>客户运费（报价）</span><strong>${money(sale.freight)}</strong></div>
      <div class="summary-row"><span>商品总价（货品 + 运费）</span><strong style="font-size:14px">${money(sale.goodsAmount + sale.freight)}</strong></div>
      <div class="summary-row"><span>已退款</span><strong class="${refundsOfSale(id).length ? 'delta-minus' : 'muted'}">${money(refundsOfSale(id).reduce((sum, x) => sum + Number(x.amount || 0), 0))}</strong></div>
      ${refundsOfSale(id).length ? refundsOfSale(id).map((x) => `<div class="payment-row">
        <span class="code-text">${esc(x.no || '—')}</span>
        <span class="mono">${esc(x.date)}</span>
        <span class="badge amber">${esc(x.method)}</span>
        <strong>-${money(x.amount)}</strong>
        <span class="payment-note">${esc(x.note || '')}${x.receiptNo ? ` · ${esc(x.receiptNo)}` : ''}</span>
      </div>`).join('') : `<div class="report-note">${sale.status === 'returned' ? '退货金额已计入客户余额；如需退款，到「客户余额」做现金退款（可关联本单）。' : '未退货，暂无退款。'}</div>`}
      ${(sale.returns || []).length ? `<div class="linked-head" style="margin-top:10px"><strong>部分退货记录（${sale.returns.length} 次）</strong><span class="badge amber">累计退 ${money(sale.returnedAmount)}</span></div>` + sale.returns.map((r) => `<div class="payment-row">
        <span class="mono">${esc(r.date)}</span>
        <span class="payment-note">${esc((r.items || []).map((i) => `${i.name}×${i.qty}`).join('、') || '仅退运费')}${r.freight > 0 ? ` · 退运费 ${money(r.freight)}` : ''}${r.refundNo ? ` · ${esc(r.refundNo)}` : ''}</span>
        <strong>-${money(r.amount)}</strong>
        <button class="icon-btn sm danger" type="button" data-action="void-partial-return" data-id="${esc(id)}" data-return-id="${esc(r.id)}" data-amount="${esc(Number(r.amount).toFixed(2))}" title="撤销这次退货">${icon('trash', 13)}</button>
      </div>`).join('') : ''}
      ${(() => {
        // /api/doc 的关联单据以 returns 键返回（store 会并进 state.returns）；整库模式下还有 state.returnOrders
        const byId = new Map();
        for (const r of [...(store.state.returnOrders || []), ...(Array.isArray(store.state.returns) ? store.state.returns : [])]) {
          if (r && r.id) byId.set(r.id, r);
        }
        const linked = [...byId.values()].filter((r) => r.originalSaleId === id);
        if (!linked.length) return '';
        return `<div class="linked-head" style="margin-top:10px"><strong>关联退货单（${linked.length} 张）</strong><span class="badge gray">负数销售单</span></div>`
          + linked.map((r) => `<div class="payment-row"><button class="link-btn code-text" data-action="open-return-order" data-id="${esc(r.id)}" type="button">${esc(r.no)}</button><span class="mono">${esc(r.date)}</span><strong class="delta-minus">${money(r.amount)}</strong><span class="payment-note">${esc((r.items || []).map((i) => `${i.name}×${i.qty}`).join('、') || '')}${r.refundNo ? ` · 退款 ${esc(r.refundNo)}` : ''}</span></div>`).join('');
      })()}
    </div>
    <div class="linked-box" id="sale-detail-payments">
      <div class="linked-head"><strong>收款记录（${(sale.payments || []).length} 笔）</strong>
        ${pay.unpaid > 0 ? `<button class="link-btn" data-action="sale-payment" data-id="${esc(id)}" type="button">+ 记一笔收款</button>` : '<span class="badge green">已收清</span>'}
      </div>
      ${(sale.payments || []).length ? [...sale.payments].sort((a, b) => String(b.date + b.at).localeCompare(String(a.date + a.at))).map((p) => `<div class="payment-row">
        <span class="mono">${esc(p.date)}</span>
        <span class="badge gray">${esc(p.method)}</span>
        <strong>${money(p.amount)}</strong>
        <span class="payment-note">${esc(p.note || '')}${p.by ? ` · ${esc(p.by)}` : ''}</span>
        ${p.receiptNo ? `<span class="cell-sub code-text">${esc(p.receiptNo)}</span>` : ''}
        <button class="icon-btn sm danger" type="button" data-action="remove-sale-payment" data-id="${esc(id)}" data-payment-id="${esc(p.id)}" data-amount="${esc(p.amount.toFixed(2))}" data-date="${esc(p.date)}" title="删除这笔">${icon('trash', 13)}</button>
      </div>`).join('') : '<div class="report-note">还没有收款记录。客户付款后在这里记一笔，累计金额会自动汇总。</div>'}
    </div>
    <div class="linked-box" id="sale-detail-purchases">
      <div class="linked-head"><strong>子单 / 采购</strong><button class="link-btn" data-action="create-purchase-from-sale" data-id="${esc(id)}" type="button">+ 为此单创建采购</button></div>
      ${(() => {
        const active = linkedPurchases.filter((p) => p.status !== 'cancelled');
        if (!active.length) return '<div class="report-note">还没有关联采购单。客户确认后，可以在这里直接创建采购。</div>';
        const groups = new Map();
        for (const p of active) {
          const key = p.supplierId || p.supplierName || 'unknown';
          if (!groups.has(key)) groups.set(key, { name: p.supplierName || '未指定供应商', purchases: [] });
          groups.get(key).purchases.push(p);
        }
        return [...groups.values()].map((group) => {
          const child = (sale.fulfillments || []).find((f) => f.supplierName === group.name || f.supplierId === group.purchases[0]?.supplierId);
          const freight = group.purchases.reduce((sum, p) => sum + Number(p.freight || 0), 0);
          const total = group.purchases.reduce((sum, p) => sum + Number(p.totalAmount || 0), 0);
          const lines = (sale.lines || []).filter((line) => lineSupplierName(line) === group.name);
          return `<div class="supplier-suborder">
            <div class="supplier-suborder-head"><strong>${esc(group.name)}</strong>${child?.no ? `<span class="mono muted">${esc(child.no)}</span>` : ''}<span class="badge gray">履约子单</span><span class="muted">实际运费 ${money(freight)}</span><span class="muted">采购金额 ${money(total)}</span></div>
            ${lines.length ? `<div class="cell-sub" style="margin:2px 0 4px">${lines.map((line) => `${esc(line.name)} × ${qty(line.qty)}（已退 ${qty(line.returnedQty || 0)}）`).join(' · ')}</div>` : ''}
            ${group.purchases.map((p) => `<div class="supplier-purchase-row"><button class="link-btn code-text" data-action="view-purchase" data-id="${esc(p.id)}" type="button">${esc(p.no)}</button>${statusBadge('purchase', p.status)}<strong>${money(p.totalAmount)}</strong><button class="link-btn" data-action="edit-purchase-freight" data-id="${esc(p.id)}" type="button">改实际运费</button></div>`).join('')}
          </div>`;
        }).join('');
      })()}
      ${(() => {
        const pos = linkedPurchases.filter((p) => p.status !== 'cancelled');
        if (!pos.length) return '';
        const saleQty = (sale.lines || []).reduce((sum, l) => sum + Number(l.qty || 0), 0);
        const poQty = pos.reduce((sum, p) => sum + (p.lines || []).reduce((s, l) => s + Number(l.qty || 0), 0), 0);
        if (saleQty === poQty) return '';
        return `<div class="banner warn" style="margin-top:8px">${icon('help')}<div>关联采购单合计数量（${poQty}）与销售数量（${saleQty}）不一致，请到采购单调整。</div></div>`;
      })()}
      ${sale.status === 'returned' && linkedPurchases.some((p) => p.status !== 'cancelled') ? `<div class="banner info" style="margin-top:8px">${icon('help')}<div>订单已退货，但关联采购单仍在进行。如果货物要退回供应商，请点开采购单取消；采购单取消后，它的运费和成本不会再计入报表。</div></div>` : ''}
    </div>
    
    <div id="sale-timeline" class="linked-box" data-detail-group="log"><div class="linked-head"><strong>订单时间线</strong></div><div class="report-note">正在加载…</div></div>
    <div class="audit-mini">最近更新：${esc(sale.updatedByName || sale.createdByName || '')} · ${esc(dateTime(sale.updatedAt))}</div>`,
    footer: `<button class="btn" data-action="close-modal" type="button">关闭</button>
      ${['shipped', 'completed'].includes(sale.status) ? `<button class="btn" data-action="sale-partial-return" data-id="${esc(id)}" type="button">部分退货</button><button class="btn danger" data-action="sale-status" data-id="${esc(id)}" data-status="returned" type="button">整单退货</button>` : ''}
      ${sale.status === 'returned' && store.user?.role === 'admin' ? `<button class="btn" data-action="sale-undo-return" data-id="${esc(id)}" type="button">${icon('rotate')} 撤销整单退货</button>` : ''}
      ${sale.auditStatus === 'pending' && store.user?.role === 'admin' ? `<button class="btn" data-action="sale-audit" data-id="${esc(id)}" type="button">审核通过</button>` : ''}
      ${store.user?.role !== 'readonly' && sale.status !== 'cancelled' ? `<button class="btn" data-action="sale-price" data-id="${esc(id)}" type="button">${icon('edit')} 更正价</button>` : ''}
      ${store.user?.role !== 'readonly' && sale.status !== 'cancelled' ? `<button class="btn" data-action="sale-share-link" data-id="${esc(id)}" type="button">${icon('clipboard')} 查单链接</button>` : ''}
      ${['pending', 'processing'].includes(sale.status) ? `<button class="btn" data-action="edit-sale" data-id="${esc(id)}" type="button">${icon('edit')} 编辑</button>` : ''}
      ${sale.status !== 'cancelled' ? `<button class="btn" data-action="sale-reorder" data-id="${esc(id)}" type="button">${icon('rotate')} 再来一单</button>` : ''}

      ${pay.unpaid > 0 ? `<button class="btn primary" data-action="sale-payment" data-id="${esc(id)}" type="button">${icon('wallet')} 记收款</button>` : ''}
      <button class="btn" data-action="print-sale" data-id="${esc(id)}" type="button">${icon('printer')} 打印客户联</button>
      <button class="btn ghost" data-action="print-sale-internal" data-id="${esc(id)}" type="button">${icon('printer')} 内部联</button>
      ${nextButtons}`,
  };
}

/** 打开销售单详情：走整页路由，不再从右侧滑出抽屉 */
export async function openSaleDetail(id) {
  const sale = await loadSaleDoc(id);
  if (!sale) { toast('销售单不存在或已被删除', 'warn'); return; }
  appHooks.navigate(`#/sales/view/${id}`, true);
}

/** 销售单详情整页（点单号 / 「查看」进来） */
export function renderSaleDetail(route) {
  const id = String(route.id || '');
  const sale = (store.state.sales || []).find((s) => s.id === id);
  if (!sale) {
    setTimeout(async () => {
      const doc = await loadSaleDoc(id);
      if (doc) appHooks.refresh();
      else toast('销售单不存在或已被删除', 'warn');
    }, 0);
    return `<div class="section-stack sp-page"><div class="card"><div class="card-body">正在加载销售单…</div></div></div>`;
  }
  const parts = saleDetailParts(sale);
  // 页脚：左边是「保存信息」（提交概览里那份可编辑表单），第一颗「关闭」换成「返回列表」
  const saveBtn = '<button class="btn primary" type="submit" form="sale-meta-form">保存信息</button>';
  const footer = saveBtn + ' ' + parts.footer.replace('<button class="btn" data-action="close-modal" type="button">关闭</button>', '<button class="btn ghost" data-nav="#/sales" type="button">返回列表</button>');
  setTimeout(() => bindSaleDetailTabs(), 0);
  // 统一单据页模板：页头 + 信息条 + 页签 + 正文 + 底部操作条
  return docPageHTML({
    title: esc(sale.no),
    badge: statusBadge('sale', sale.status),
    subtitle: `${esc(sale.customerName || '—')} · ${esc(sale.date)} · 制单 ${esc(sale.createdByName || '—')}`,
    backHref: '#/sales',
    body: parts.body,
    footer,
    className: 'sp-detail',
  });
}
/** 差异预览：列出 改数量 / 加行 / 删行，勾选后应用到采购单 */
function openPurchaseSync(saleId) {
  const d = diffPurchaseAgainstSale(store.state, saleId);
  if (!d.summary.changes) { toast('关联采购单和销售单已经一致', 'success'); return; }
  const idOf = (g, i) => `${g.purchaseId}:${i.type}:${i.key}`;
  const typeLabel = { qty: '改数量', add: '加一行', remove: '删一行' };
  const typeTone = { qty: 'blue', add: 'green', remove: 'red' };
  const groups = d.groups.filter((g) => g.items.length).map((g) => `
    <div class="linked-box" style="margin-bottom:8px">
      <div class="linked-head"><strong>${esc(g.supplierName || '—')}</strong><span class="mono muted">${esc(g.purchaseNo)}</span><span class="badge amber">${g.items.length} 处差异</span></div>
      ${g.items.map((i) => `<label class="check-inline" style="display:flex;gap:8px;align-items:flex-start;padding:4px 0">
        <input type="checkbox" class="purchase-sync-pick" value="${idOf(g, i)}" checked />
        <span><span class="badge ${typeTone[i.type]}">${typeLabel[i.type]}</span> <strong>${esc(i.name)}</strong>
        <span class="muted">${i.type === 'add' ? `新增 ${qty(i.to)}` : i.type === 'remove' ? `移除 ${qty(i.from)}` : `${qty(i.from)} → ${qty(i.to)}`}</span>
        <span class="${i.amountDelta >= 0 ? 'delta-minus' : 'delta-plus'}">${i.amountDelta >= 0 ? '+' : '−'}${money(Math.abs(i.amountDelta))}</span></span>
      </label>`).join('')}
    </div>`).join('');
  const manual = d.manual.length ? `<div class="banner warn">${icon('alert')}<div><strong>这些系统不会自动改：</strong><br/>
    ${d.manual.map((m) => `${esc(m.purchaseNo)}（${esc(m.supplierName || '—')}）${esc(m.reason)}，差额 ${money(m.amountDelta)}`).join('<br/>')}
    <br/>请手工处理（或走采购退货）。</div></div>` : '';
  openModal({
    title: '按销售单重算采购单',
    subtitle: `销售单 ${d.saleNo} · 共 ${d.summary.changes} 处差异 · 金额 ${money(d.summary.amountDelta)}`,
    size: 'lg',
    body: `<div class="banner info">${icon('help')}<div>只应用你勾选的差异；已经到货、已有付款的采购单不在列表里（下面单独列出）。</div></div>
      ${groups}${manual}`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button>
      <button class="btn primary" data-action="apply-purchase-sync" data-sale-id="${esc(saleId)}" type="button">应用选中的差异</button>`,
  });
}

async function openSaleStatus(id, status) {
  const sale = await loadSaleDoc(id);
  if (!sale) { toast('销售单不存在或已被删除', 'warn'); return; }
  const meta = SALE_STATUS[status];
  const needsShip = status === 'shipped';
  const needsCancel = status === 'cancelled';
  const needsReturn = status === 'returned';
  let returnValue = 0;
  let balanceBeforeReturn = 0;
  if (needsReturn) {
    const prevFreight = (sale.returns || []).reduce((sum, r) => sum + Number(r.freight || 0), 0);
    const remainingGoods = sale.lines.reduce((sum, l) => sum + Math.max(0, Number(l.qty) - Number(l.returnedQty || 0)) * Number(l.price || 0), 0);
    const remainingFreight = remainingGoods > 0 ? Math.max(0, Number(sale.freight || 0) - prevFreight) : 0;
    returnValue = Math.round((remainingGoods + remainingFreight) * 100) / 100;
    balanceBeforeReturn = store.balanceOf(sale.customerId) ?? customerBalance(store.state, sale.customerId);
  }
  openModal({
    title: `转为「${meta.label}」`,
    subtitle: `${sale.no} · ${sale.customerName}`,
    size: 'sm',
    body: `<form id="sale-status-form" data-form="sale-status" data-id="${esc(id)}" data-status="${esc(status)}">
      ${needsShip ? `<div class="form-grid cols-2"><div class="field"><label>物流公司</label><input name="shippingCompany" placeholder="顺丰 / 京东 / 德邦" maxlength="60" /></div><div class="field"><label>物流单号</label><input name="trackingNo" placeholder="选填" maxlength="80" /></div></div>` : ''}
      ${needsCancel ? `<div class="field"><label>取消原因</label><input name="reason" placeholder="选填，例如客户取消" maxlength="200" /></div>` : ''}
      ${needsReturn ? `<div class="field"><label>退货原因</label><input name="reason" placeholder="选填，例如客户拒收 / 质量问题" maxlength="200" /></div>` : ''}
      ${needsReturn ? `<div class="banner info">${icon('help')}<div>
        货品总额 <strong>${money(sale.goodsAmount)}</strong> + 运费 <strong>${money(sale.freight)}</strong> = <strong>商品总价 ${money(sale.goodsAmount + sale.freight)}</strong><br/>
        本次退货入账约 <strong>${money(returnValue)}</strong> 元，退货后客户余额约 <strong>${money(balanceBeforeReturn + returnValue)}</strong> 元。<br/>
        退货<strong>不自动退款</strong>；如需退款，请到「客户余额」做现金退款。
      </div></div>` : ''}
      ${needsCancel && sale.received > 0 ? `<div class="banner info">${icon('help')}<div>这张单已收 <strong>${money(sale.received)}</strong> 元。取消后不会悬空，会<strong>自动转为该客户的预收余额</strong>，之后可核销到其他订单。</div></div>` : ''}
      ${!needsShip && !needsCancel && !needsReturn ? `<div class="banner info">${icon('help')}<div>确认将订单从「${SALE_STATUS[sale.status]?.label}」更新为「${meta.label}」？操作会记入审计日志。</div></div>` : ''}
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn ${needsCancel ? 'danger' : 'primary'}" type="submit" form="sale-status-form">确认</button>`,
  });
}

/** 从单号前缀猜快递公司（规则在 shared/domain.mjs 的 guessCourier，和服务端一致） */
const detectCourier = guessCourier;

/** 批量填物流：粘贴一串单号，按单分发并自动置为已发货 */
async function openSaleBatchLogistics() {
  const ids = [...selectedSaleIds];
  if (!ids.length) { toast('请先勾选要填物流的销售单', 'warn'); return; }
  const docs = await store.docs('sales', ids);
  if (docs.length !== ids.length) { toast('部分单据已不存在，请刷新', 'warn'); return; }
  const list = [...docs].sort((a, b) => `${a.date}${a.no}`.localeCompare(`${b.date}${b.no}`));
  const rows = list.map((s) => `<tr class="logi-row" data-id="${esc(s.id)}" data-receiver="${esc(s.contact || '')}" data-phone="${esc(s.phone || '')}">
    <td class="code-text">${esc(s.no)}</td>
    <td>${esc(s.customerName)}</td>
    <td>${statusBadge('sale', s.status)}</td>
    <td><input class="logi-tracking" data-id="${esc(s.id)}" value="${esc(s.trackingNo || '')}" placeholder="物流单号" maxlength="80" style="width:170px" /></td>
    <td><input class="logi-company" data-id="${esc(s.id)}" value="${esc(s.shippingCompany || '')}" placeholder="快递公司" maxlength="60" style="width:110px" /></td>
  </tr>`).join('');
  openModal({
    title: '批量填物流',
    subtitle: `已选 ${list.length} 张单 · 填写后自动置为「已发货」`,
    size: 'lg',
    body: `<form id="sale-batch-logistics" data-form="sale-batch-logistics">
      <div class="banner info">${icon('help')}<div>把微信群里的单号按行粘贴到下面，点「按行填入」会从上到下依次分配到勾选的单；系统会根据单号前缀自动识别快递公司（SF 顺丰、JD 京东、DB 德邦、YT 圆通、ZTO 中通、YD 韵达、JT 极兔、STO 申通、EMS 邮政）。</div></div>
      <div class="field"><label>粘贴物流单号（一行一个）</label><textarea id="logi-paste" rows="3" style="width:100%" placeholder="SF1234567890&#10;JD0012345678"></textarea></div>
      <div class="btn-row" style="margin-bottom:8px"><button class="btn sm primary" type="button" data-action="smart-distribute-logistics">✨ 智能匹配</button><button class="btn sm" type="button" data-action="distribute-logistics">按行填入</button><button class="btn sm ghost" type="button" data-action="clear-logistics">清空</button>
        <label class="check-inline" style="margin-left:auto;font-size:12px;color:var(--ink-soft)"><input type="checkbox" id="logi-mark-shipped" checked /> 保存后同时置为「已发货」</label></div>
      <div id="logi-match-summary" class="banner info" style="margin-bottom:8px" hidden></div>
<div id="logi-map-summary" class="report-note" style="margin-bottom:6px"></div>
      <label class="check-inline" style="display:flex;gap:6px;align-items:center;font-size:12px;margin-bottom:8px;color:var(--ink-soft)"><input type="checkbox" id="logi-map-confirm" /> 我已核对：每个单号对应的销售单是正确的</label>
      <div class="table-wrap" style="max-height:300px;overflow:auto"><table class="data-table batch-table">
        <thead><tr><th>单号</th><th>客户</th><th>状态</th><th>物流单号</th><th>快递公司</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="sale-batch-logistics">${icon('check')} 保存并置为已发货</button>`,
  });
}

/** 复制到剪贴板：优先 Clipboard API，局域网 http 下回退到 execCommand */
async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* 继续尝试回退方案 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

/** 从一段微信文本里识别姓名、电话、地址，顺序不限 */
export function parseReceiver(text) {
  const raw = String(text || '').replace(/\r?\n/g, ' ').trim();
  if (!raw) return { contact: '', phone: '', address: '', errors: [], warnings: [] };
  const errors = [];
  const warnings = [];
  // 手机号：优先标准 11 位；前面/后面混了多余数字时尝试提取，并提示已纠正
  let phone = '';
  const mobile = raw.match(/(?<!\d)1[3-9]\d{9}(?!\d)/);
  if (mobile) {
    phone = mobile[0];
  } else {
    const loose = raw.match(/1[3-9]\d{8,12}/);
    if (loose) {
      const digits = loose[0].replace(/\D/g, '');
      const cand = digits.match(/1[3-9]\d{9}/);
      if (cand) {
        phone = cand[0];
        warnings.push(`电话里混了多余数字，已提取为 ${phone}`);
      }
    }
  }
  if (!phone) {
    const landline = raw.match(/0\d{2,3}-?\d{7,8}/);
    if (landline) phone = landline[0];
    else errors.push('没有识别到有效手机号（应为 11 位，1 开头）');
  }
  let rest = phone ? raw.replace(phone, ' ') : raw;
  rest = rest.replace(/[，,。;；、:：|]/g, ' ').replace(/\s+/g, ' ').trim();

  const isAddressToken = (t) => /\d/.test(t) || /(省|市|区|县|镇|乡|村|路|街|道|巷|号|栋|幢|单元|室|楼|小区|大厦|广场|园|苑|工业区|开发区|组)/.test(t);
  const tokens = rest.split(' ').filter(Boolean);
  const addressParts = [];
  const names = [];
  for (const token of tokens) {
    if (/^[\u4e00-\u9fa5]{2,4}$/.test(token) && !isAddressToken(token)) names.push(token);
    else addressParts.push(token);
  }
  let contact = names[0] || '';
  let address = addressParts.join(' ');

  // 单个长串且末尾像姓名：地址+姓名（如「…文三路100号3幢501室张三」）
  if (!contact && address) {
    let matched = '';
    for (let len = 4; len >= 2; len -= 1) {
      if (address.length <= len) continue;
      const cand = address.slice(-len);
      if (!/^[\u4e00-\u9fa5]+$/.test(cand)) continue;
      if (/(省|市|区|县|镇|乡|村|路|街|道|巷|号|栋|幢|室|楼|园|苑|座|单元)/.test(cand)) continue;
      matched = cand;
      break;
    }
    if (matched) {
      const before = address.slice(0, -matched.length);
      if (before && /[0-9号栋幢室楼座单元]/.test(before.slice(-1))) {
        contact = matched;
        address = before;
      }
    }
  }
  if (!contact) errors.push('没有识别到收货人姓名');
  if (!address) errors.push('没有识别到收货地址');
  else if (address.length < 8 || !/(省|市|区|县|镇|路|街|道|号)/.test(address)) {
    warnings.push('地址可能不完整，请补全省市区和门牌号');
  }
  if (phone && !/^1[3-9]\d{9}$/.test(phone) && !/^0\d{2,3}-?\d{7,8}$/.test(phone)) {
    errors.push('手机号格式不正确');
  }
  return { contact, phone, address, errors, warnings };
}

function renderParseResult(parsed) {
  const box = document.querySelector('#sale-parse-result');
  if (!box) return;
  const parts = [];
  for (const msg of parsed.errors) parts.push(`<div class="parse-error-row">${icon('alert')}<span>${esc(msg)}</span></div>`);
  for (const msg of parsed.warnings) parts.push(`<div class="parse-warn-row">${icon('help')}<span>${esc(msg)}</span></div>`);
  if (!parts.length) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  box.hidden = false;
  box.innerHTML = `<div class="parse-result-inner">
    <div class="parse-result-title">识别结果需要确认</div>
    ${parts.join('')}
  </div>`;
}

function applyParsedReceiver() {
  const box = document.querySelector('#sale-parse-text');
  const parsed = parseReceiver(box?.value || '');
  if (!parsed.phone && !parsed.contact && !parsed.address) {
    renderParseResult({ errors: ['没有识别到内容，请粘贴完整的姓名、电话和地址'], warnings: [] });
    toast('没有识别到内容，请粘贴完整信息', 'warn');
    return;
  }
  if (parsed.contact) document.querySelector('#sale-contact').value = parsed.contact;
  if (parsed.phone) document.querySelector('#sale-phone').value = parsed.phone;
  if (parsed.address) document.querySelector('#sale-address').value = parsed.address;
  renderParseResult(parsed);
  const msg = parsed.errors.length
    ? `有 ${parsed.errors.length} 处需要修正`
    : parsed.warnings.length ? '已填入，部分信息建议核对' : '已自动填入收货信息';
  toast(msg, parsed.errors.length ? 'error' : parsed.warnings.length ? 'warn' : 'success', 3200);
}

/** 批量改状态：只改状态（可填物流），内容不可编辑 */
async function openBatchStatus() {
  const ids = [...selectedSaleIds];
  if (!ids.length) { toast('请先勾选销售单', 'warn'); return; }
  const docs = await store.docs('sales', ids);
  if (docs.length !== ids.length) { toast('部分单据已不存在，请刷新', 'warn'); return; }
  const selected = docs;
  openModal({
    title: `批量改状态（已选 ${selected.length} 张）`,
    subtitle: '只改状态和物流信息，单据内容不会被修改',
    size: 'md',
    body: `<form id="sale-batch-status" data-form="sale-batch-status">
      <div class="banner info">${icon('help')}<div>选中的 <strong>${selected.length}</strong> 张销售单会一起更新；若有不满足流转条件的单，整批不会生效。</div></div>
      <div class="field"><label>目标状态</label><select name="status">
        <option value="processing">处理中</option>
        <option value="shipped">已发货</option>
        <option value="completed">已完成</option>
      </select></div>
      <div class="form-grid cols-2">
        <div class="field"><label>物流公司（转已发货时用）</label><input name="shippingCompany" placeholder="选填，例如顺丰" maxlength="60" /></div>
        <div class="field"><label>物流单号（转已发货时用）</label><input name="trackingNo" placeholder="选填" maxlength="80" /></div>
      </div>
      <div class="report-note">转「已完成」会直接把订单闭环；已发货的单可再次修改物流单号。</div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="sale-batch-status">确认修改</button>`,
  });
}

/** 批量收款金额即时校验：超待收标红并禁用提交 */
function validateBatchAmounts() {
  const form = document.querySelector('#sale-batch-payment');
  if (!form) return true;
  let invalid = 0;
  let total = 0;
  form.querySelectorAll('.batch-row').forEach((row) => {
    const input = row.querySelector('.batch-amount');
    if (!input) return;
    const max = Number(row.dataset.max || 0);
    const value = Number(input.value) || 0;
    const bad = value > max + 0.005;
    input.classList.toggle('input-error', bad);
    if (bad) invalid += 1;
    total += value;
  });
  const hint = form.querySelector('#batch-total-hint');
  if (hint) {
    hint.textContent = invalid
      ? `有 ${invalid} 张单超过待收金额，请修改后再提交`
      : `本次合计 ${money(Math.round(total * 100) / 100)}`;
    hint.style.color = invalid ? 'var(--danger)' : '';
  }
  const submitBtn = document.querySelector('.modal-foot button[type=submit]');
  if (submitBtn) submitBtn.disabled = invalid > 0;
  return invalid === 0;
}

/** 展示「单号 ↔ 单据」对照，降低粘贴错位风险 */
function renderLogisticsMapping() {
  const box = document.querySelector('#logi-map-summary');
  if (!box) return;
  const rows = [...document.querySelectorAll('#sale-batch-logistics .logi-row')]
    .map((row) => ({
      no: row.querySelector('td')?.textContent.trim() || '',
      tracking: row.querySelector('.logi-tracking')?.value.trim() || '',
    }))
    .filter((x) => x.tracking);
  if (!rows.length) { box.textContent = ''; return; }
  box.innerHTML = `<strong>对照关系：</strong>${rows.map((x, i) => `第 ${i + 1} 行 ${esc(x.tracking)} → ${esc(x.no)}`).join('；')}`;
}

/** 删除销售单（管理员）：二次确认，服务端再校验一次 */
async function deleteSaleConfirm(id) {
  // 取回单据（关联的采购/退货/退款一并并入 state，影响预览仍用原逻辑）
  const sale = await loadSaleDoc(id);
  if (!sale) { toast('销售单不存在或已被删除', 'warn'); return; }
  const impact = saleDeleteImpact(store.state, id);
  if (!impact.ok) { toast(impact.error || '销售单不存在', 'warn'); return; }
  const lines = [
    `客户：<strong>${esc(impact.customerName)}</strong> · 金额 <strong>${money(sale.totalAmount)}</strong>`,
    impact.balanceChange !== 0
      ? `删除后客户余额将${impact.balanceChange > 0 ? '增加' : '减少'} <strong>${money(Math.abs(impact.balanceChange))}</strong>${impact.prepaymentIncrease > 0 ? `（已收 ${money(impact.prepaymentIncrease)} 元保留在收款单）` : ''}`
      : '删除后客户余额不变',
    impact.returnCount ? `同时删除 <strong>${impact.returnCount}</strong> 张退货单` : '',
    impact.autoPurchaseNos.length ? `同时删除自动采购单 <strong>${esc(impact.autoPurchaseNos.join('、'))}</strong>` : '',
    impact.manualPurchaseNos.length ? `同时删除手动采购单 <strong>${esc(impact.manualPurchaseNos.join('、'))}</strong>${impact.manualPurchasePaid > 0 ? `（含已付款 ${money(impact.manualPurchasePaid)}，付款记录一并删除）` : ''}` : '',
    impact.refundCount ? `该单已有 ${impact.refundCount} 笔退款（${money(impact.refundAmount)}），退款记录会保留为客诉退款` : '',
  ].filter(Boolean).map((line) => `<div style="margin:4px 0">${line}</div>`).join('');
  confirmDialog({
    title: '删除销售单 · 影响预览',
    message: `${lines}<div style="margin-top:10px;color:var(--muted)">删除后不可恢复，操作会写入审计日志。</div>`,
    confirmText: '确认删除',
    danger: true,
    onConfirm: async () => {
      try {
        await store.action('sale.delete', { id });
        toast('销售单已删除，客户余额已更新');
        appHooks.refresh();
      } catch (error) { toast(error.message, 'error', 5000); }
    },
  });
}

/** 批量收款：一次给多张单记收款，服务端原子写入 */
async function openSaleBatchPayment() {
  const ids = [...selectedSaleIds];
  if (!ids.length) { toast('请先勾选要收款的销售单', 'warn'); return; }
  const docs = await store.docs('sales', ids);
  if (docs.length !== ids.length) { toast('部分单据已不存在，请刷新', 'warn'); return; }
  const list = [...docs].sort((a, b) => `${a.date}${a.no}`.localeCompare(`${b.date}${b.no}`));
  const customers = [...new Set(list.map((s) => s.customerId))];
  if (customers.length > 1) { toast('批量收款只能选择同一客户的销售单，请按客户分开收', 'warn', 4500); return; }
  const rows = list.map((s) => {
    const unpaid = Math.max(0, Math.round((s.totalAmount - s.received) * 100) / 100);
    return `<tr class="batch-row" data-id="${esc(s.id)}" data-max="${unpaid}">
      <td class="code-text">${esc(s.no)}</td>
      <td class="muted">${esc(s.date)}</td>
      <td>${esc(s.customerName)}</td>
      <td class="num money">${money(unpaid)}</td>
      <td class="num"><input class="batch-amount" data-id="${esc(s.id)}" type="number" min="0" max="${unpaid}" step="0.01" value="${unpaid.toFixed(2)}" style="width:120px;text-align:right" /></td>
    </tr>`;
  }).join('');
  const totalUnpaid = list.reduce((sum, s) => sum + Math.max(0, s.totalAmount - s.received), 0);
  openModal({
    title: '批量收款',
    subtitle: `已选 ${list.length} 张单 · 待收合计 ${money(Math.round(totalUnpaid * 100) / 100)}`,
    size: 'lg',
    body: `<form id="sale-batch-payment" data-form="sale-batch-payment">
      <div class="banner info">${icon('help')}<div>金额默认是每张单的待收，可逐单修改；服务端会整批校验，<strong>任一张单超过待收金额则整批不生效</strong>。</div></div>
      <div class="batch-quick">
        <button class="btn sm" type="button" data-action="fill-batch-full">全部收清</button>
        <span class="batch-quick-split">或按总额分摊：</span>
        <input id="batch-total" type="number" min="0" step="0.01" placeholder="输入收到总额" style="width:140px" />
        <button class="btn sm ghost" type="button" data-action="allocate-batch-total">从最早单开始分摊</button>
      </div>
      <div class="report-note" id="batch-total-hint" style="margin-bottom:6px"></div>
      <div class="table-wrap" style="max-height:320px;overflow:auto"><table class="data-table batch-table">
        <thead><tr><th>单号</th><th>日期</th><th>客户</th><th class="num">待收</th><th class="num">本次收款</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
      <div class="form-grid cols-2" style="margin-top:10px">
        <div class="field"><label>收款日期</label><input name="date" type="date" value="${today()}" /></div>
        <div class="field"><label>收款方式</label><select name="method">${PAYMENT_METHODS.map((m) => `<option value="${m}">${m}</option>`).join('')}</select></div>
        <div class="field" style="grid-column:1/-1"><label>备注</label><input name="note" placeholder="选填，例如 11 月货款批量结清" maxlength="200" /></div>
      </div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="sale-batch-payment">${icon('check')} 确认收款</button>`,
  });
}

async function openSplitSale(id) {
  const sale = await loadSaleDoc(id);
  if (!sale) { toast('销售单不存在或已被删除', 'warn'); return; }
  const lines = sale.lines || [];
  if (lines.length < 2) { toast('只有一行商品，不需要拆单', 'warn'); return; }
  openModal({
    title: `拆单 · ${sale.no}`,
    subtitle: '选中的商品行会拆成一张新销售单，两张单同属一个订单组，可以分别采购和发货',
    size: 'lg',
    body: `<form id="sale-split-form" data-form="sale-split" data-id="${esc(id)}">
      <div class="banner info">${icon('help')}<div>拆单要求：未发货、没有包裹、没有关联采购单。拆出的新单状态是「待确认」，客户/地址/单价沿用原单。</div></div>
      <div class="table-wrap" style="max-height:36vh;overflow:auto"><table class="data-table"><thead><tr><th>拆出</th><th>商品</th><th class="num">数量</th><th class="num">单价</th><th class="num">金额</th></tr></thead><tbody>
        ${lines.map((l) => `<tr>
          <td><input type="checkbox" class="split-line" value="${esc(l.id)}" /></td>
          <td><div class="cell-title">${esc(l.name)}</div><div class="cell-sub code-text">${esc(l.code || '')}</div></td>
          <td class="num">${qty(l.qty)}</td>
          <td class="num">${money(l.price)}</td>
          <td class="num">${money(l.amount)}</td>
        </tr>`).join('')}
      </tbody></table></div>
      <div class="field" style="margin-top:10px;max-width:280px"><label>订单组号（留空自动生成 / 沿用原单）</label><input name="orderGroupNo" value="${esc(sale.orderGroupNo || '')}" placeholder="自动生成 DD..." maxlength="40" /></div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="sale-split-form">确认拆单</button>`,
  });
}

async function openSaleNewPackage(id) {
  const sale = await loadSaleDoc(id);
  if (!sale) { toast('销售单不存在', 'warn'); return; }
  const customer = store.state.customers.find((c) => c.id === sale.customerId);
  const lines = (sale.lines || []).filter((line) => Number(line.remainingQty || 0) > 0);
  if (!lines.length) { toast('没有剩余可发的商品', 'warn'); return; }
  const address = sale.address || customer?.address || '';
  openModal({
    title: '新建包裹',
    subtitle: `${sale.no} · ${sale.customerName} · 可部分发货`,
    size: 'md',
    body: `<form id="sale-new-package-form" data-form="sale-new-package" data-id="${esc(id)}">
      <div class="banner info">${icon('help')}<div>只生成待发货包裹，不直接改销售单状态；到「发货」页回填物流后变已发货。</div></div>
      <div class="form-grid cols-2">
        <div class="field span-2"><label>商品</label><select name="lineId" required>${lines.map((line) => `<option value="${esc(line.id)}" data-remaining="${Number(line.remainingQty || 0)}">${esc(line.name)} · 剩 ${qty(line.remainingQty)}</option>`).join('')}</select></div>
        <div class="field"><label>本包裹数量</label><input name="qty" type="number" min="0.001" step="0.001" value="1" required /></div>
        <div class="field"><label>收件人</label><input name="receiver" value="${esc(sale.contact || customer?.contact || '')}" maxlength="60" /></div>
        <div class="field"><label>电话</label><input name="phone" value="${esc(sale.phone || customer?.phone || '')}" maxlength="40" /></div>
        <div class="field span-2"><label>收货地址 <span style="color:var(--danger)">*</span></label><input name="address" value="${esc(address)}" placeholder="省市区 + 详细地址" maxlength="200" required /></div>
      </div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="sale-new-package-form">${icon('box')} 生成待发包裹</button>`,
  });
}

async function openSaleShip(id) {
  const sale = await loadSaleDoc(id);
  if (!sale) { toast('销售单不存在或已被删除', 'warn'); return; }
  const customer = store.state.customers.find((c) => c.id === sale.customerId);
  const address = sale.address || customer?.address || '';
  const pending = (store.state.packages || []).filter((p) => p.salesOrderId === id && p.status === 'pending');
  const remaining = (sale.lines || []).reduce((sum, line) => sum + Number(line.remainingQty || 0), 0);
  openModal({
    title: '一键发全部',
    subtitle: `${sale.no} · ${sale.customerName}`,
    size: 'md',
    body: `<form id="sale-ship-form" data-form="sale-ship" data-id="${esc(id)}">
      <div class="banner info">${icon('help')}<div>已有 <strong>${pending.length}</strong> 个待发货包裹会直接回填物流；剩余 <strong>${qty(remaining)}</strong> 件按客户默认地址生成包裹并立即发出；只发一部分请用「新建包裹」。</div></div>
      ${address ? `<div class="report-note">收货地址：${esc(address)}${address !== sale.address ? '（客户默认地址）' : ''}</div>`
    : `<div class="banner warn">${icon('alert')}<div>客户没有默认地址。可以在这里直接补一个（会存进客户档案），也可以到「发货管理」导入多地址。</div></div>
       <div class="form-grid cols-2" style="margin-top:8px">
         <div class="field"><label>收件人</label><input name="receiver" value="${esc(sale.contact || customer?.contact || '')}" maxlength="60" /></div>
         <div class="field"><label>电话</label><input name="phone" value="${esc(sale.phone || customer?.phone || '')}" maxlength="40" /></div>
         <div class="field" style="grid-column:1/-1"><label>收货地址</label><input name="address" value="${esc(sale.address || '')}" placeholder="省市区 + 详细地址" maxlength="200" /></div>
       </div>`}
      <div class="form-grid cols-2">
        <div class="field"><label>快递公司 <span style="color:var(--danger)">*</span></label><input name="expressCompany" placeholder="顺丰 / 京东 / 德邦" maxlength="60" required /></div>
        <div class="field"><label>物流单号 <span style="color:var(--danger)">*</span></label><input name="expressNo" placeholder="必填" maxlength="80" required /></div>
      </div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="sale-ship-form">${icon('truck')} 确认发货</button>`,
    onOpen: () => document.querySelector('#sale-ship-form [name="expressCompany"]')?.focus(),
  });
}

async function openSalePayment(id) {
  const sale = await loadSaleDoc(id);
  if (!sale) { toast('销售单不存在或已被删除', 'warn'); return; }
  const unpaid = Math.max(0, roundMoney(sale.totalAmount - sale.received));
  if (unpaid <= 0) {
    toast('这张单已经收清，无需再记收款', 'warn');
    return;
  }
  const payments = [...(sale.payments || [])].sort((a, b) => String(b.date + b.at).localeCompare(String(a.date + a.at)));
  openModal({
    title: '记一笔收款',
    subtitle: `${sale.no} · ${sale.customerName} · 订单 ${money(sale.totalAmount)} · 待收 ${money(unpaid)}`,
    body: `<form id="sale-payment-form" data-form="sale-payment" data-id="${esc(id)}" data-unpaid="${unpaid}">
      <div class="form-grid cols-2">
        <div class="field"><label>本次收款金额 <span style="color:var(--danger)">*</span></label>
          <input name="amount" type="number" min="0.01" max="${unpaid}" step="0.01" value="${unpaid.toFixed(2)}" required />
          <div class="btn-row" style="margin-top:4px"><button class="btn sm ghost" type="button" data-action="fill-payment" data-ratio="1" data-form="sale-payment-form">收全部 ${money(unpaid)}</button><button class="btn sm ghost" type="button" data-action="fill-payment" data-ratio="0.5" data-form="sale-payment-form">收一半 ${money(unpaid / 2)}</button></div>
        </div>
        <div class="field"><label>收款日期</label><input name="date" type="date" value="${today()}" /></div>
        <div class="field"><label>收款方式</label><select name="method">${PAYMENT_METHODS.map((m) => `<option value="${m}">${m}</option>`).join('')}</select></div>
        <div class="field"><label>备注</label><input name="note" placeholder="选填，例如首款 / 尾款" maxlength="200" /></div>
      </div>
      <div class="form-error" hidden></div>
      <div class="payment-history">
        <div class="payment-history-title">收款记录（${payments.length} 笔，累计 ${money(sale.received)}）</div>
        ${payments.length ? payments.map((p) => `<div class="payment-row">
          <span class="mono">${esc(p.date)}</span>
          <span class="badge gray">${esc(p.method)}</span>
          <strong>${money(p.amount)}</strong>
          <span class="payment-note">${esc(p.note || '')}${p.by ? ` · ${esc(p.by)}` : ''}</span>
          <button class="icon-btn sm danger" type="button" data-action="remove-sale-payment" data-id="${esc(id)}" data-payment-id="${esc(p.id)}" data-amount="${esc(p.amount.toFixed(2))}" data-date="${esc(p.date)}" title="删除这笔">${icon('trash', 13)}</button>
        </div>`).join('') : '<div class="report-note">还没有收款记录</div>'}
      </div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button>
      <button class="btn primary" type="submit" form="sale-payment-form">${icon('check')} 确认收款</button>`,
    onOpen: () => {
      const input = document.querySelector('#sale-payment-form [name="amount"]');
      if (input) { input.focus(); input.select(); }
    },
  });
}

async function openSaleFreight(id) {
  const sale = await loadSaleDoc(id);
  if (!sale) { toast('销售单不存在或已被删除', 'warn'); return; }
  openModal({
    title: '修改运费',
    subtitle: `${sale.no} · ${sale.customerName} · 当前订单金额 ${money(sale.totalAmount)}`,
    size: 'sm',
    body: `<form id="sale-freight-form" data-form="sale-freight" data-id="${esc(id)}">
      <div class="banner info">${icon('help')}<div>客户运费是<strong>报价/收入</strong>，计入订单金额和待收；实际采购运费是<strong>成本</strong>，会自动带入采购单。改客户运费只影响销售报价，<strong>不会改采购成本</strong>；要改采购成本请到关联采购单里改。</div></div>
      <div class="form-grid cols-2">
        <div class="field"><label>客户运费（报价）</label><input name="freight" type="number" min="0" step="0.01" value="${Number(sale.freight).toFixed(2)}" /></div>
        <div class="field"><label>实际采购运费（成本）</label><input name="freightCost" type="number" min="0" step="0.01" value="${Number(sale.freightCost || 0).toFixed(2)}" /></div>
      </div>
      <div class="report-note" style="margin-top:6px">商品金额 ${money(sale.goodsAmount)} · 已收款 ${money(sale.received)}</div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="sale-freight-form">保存运费</button>`,
    onOpen: () => {
      const input = document.querySelector('#sale-freight-form [name="freight"]');
      if (input) { input.focus(); input.select(); }
    },
  });
}

function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/* ============================================================
   注册
   ============================================================ */
async function openSalePriceModal(id) {
  const sale = await loadSaleDoc(id);
  if (!sale) { toast('销售单不存在', 'warn'); return; }
  if (sale.status === 'cancelled') { toast('已取消的订单不能改价', 'warn'); return; }
  const rows = (sale.lines || []).map((l) => `<tr>
    <td>${esc(l.name)}<div class="cell-sub">${esc(l.code || '')} · ${qty(l.qty)} × ${money(l.price)}</div></td>
    <td class="num"><input class="price-edit-input" data-line-id="${esc(l.id)}" type="number" min="0" step="0.01" value="${Number(l.price).toFixed(2)}" style="width:110px" /></td>
  </tr>`).join('');
  openModal({
    title: '更正销售单价',
    subtitle: `${sale.no} · ${sale.statusLabel || statusLabel('sale', sale.status)} · 改完自动重算毛利和客户余额`,
    size: 'md',
    body: `<form id="sale-price-form" data-form="sale-price" data-id="${esc(id)}">
      <div class="banner info" style="margin-bottom:10px"><div>已发货/已完成也能改；会留下变更记录。改价后如果已收款超过新金额，多出的部分会显示为异常提醒。</div></div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>商品</th><th class="num">新单价</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="field" style="margin-top:10px"><label>改价原因 <span style="color:var(--danger)">*</span></label><textarea name="reason" rows="2" maxlength="300" placeholder="例如：客户谈价 / 原价填错 / 补差价" required></textarea></div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="sale-price-form">确认改价</button>`,
  });
}

function openSaleViews() {
  const list = loadSaleViews();
  openModal({
    title: '查询视图',
    subtitle: '把当前筛选条件存成常用视图，下次一键打开',
    size: 'sm',
    body: `<form id="sale-save-view" data-form="sale-save-view">
      <div class="field"><label>保存当前筛选为</label><div style="display:flex;gap:8px"><input name="name" maxlength="30" placeholder="例如：我的待审核 / 本周待收款" /><button class="btn primary" type="submit">保存</button></div></div>
      <div class="form-error" hidden></div>
    </form>
    <div class="linked-box" style="margin-top:12px"><div class="linked-head"><strong>已保存（${list.length}）</strong></div>
      ${list.length ? list.map((v, i) => `<div class="linked-row" style="cursor:default"><span>${esc(v.name)}</span><span style="margin-left:auto;display:flex;gap:6px"><button class="btn sm" data-action="sale-apply-view" data-index="${i}" type="button">应用</button><button class="icon-btn sm danger" data-action="sale-delete-view" data-index="${i}" type="button" title="删除">${icon('trash', 13)}</button></span></div>`).join('') : '<div class="report-note">还没有保存的视图</div>'}
    </div>`,
    footer: '<button class="btn" data-action="close-modal" type="button">关闭</button>',
  });
}

function loadSaleViews() {
  try { const list = JSON.parse(localStorage.getItem('qc-sale-views') || '[]'); return Array.isArray(list) ? list : []; } catch { return []; }
}
function storeSaleViews(list) {
  try { localStorage.setItem('qc-sale-views', JSON.stringify(list)); } catch { /* 忽略 */ }
}

function parseOrderText(text) {
  const source = String(text || '');
  const lines = source.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const phone = (source.match(/1[3-9]\d{9}/) || [''])[0];
  const addressLine = lines.find((line) => /(省|市|区|县|路|街道|号)/.test(line) && !/商品|数量|单价|金额/.test(line)) || '';
  const customer = customers().find((c) => (phone && c.phone === phone) || source.includes(c.name)) || null;
  const discount = Math.min(100, Math.max(0, Number(customer?.discount || 0)));
  const parsedLines = [];
  for (const product of products()) {
    if (!product.name && !product.code) continue;
    const key = source.includes(product.name) ? product.name : (source.includes(product.code) ? product.code : '');
    if (!key) continue;
    const idx = source.indexOf(key);
    const near = source.slice(Math.max(0, idx - 20), idx + key.length + 30);
    const qtyMatch = near.match(/(?:×|x|\*|数量\s*[:：]?)\s*(\d+(?:\.\d+)?)/i);
    const priceMatch = near.match(/(?:¥|￥|单价\s*[:：]?)\s*(\d+(?:\.\d+)?)/);
    const qty = qtyMatch ? Number(qtyMatch[1]) : 1;
    const price = priceMatch ? Number(priceMatch[1]) : Math.round(Number(product.salePrice || 0) * (1 - discount / 100) * 100) / 100;
    parsedLines.push({ productId: product.id, code: product.code, name: product.name, price, qty, amount: Math.round(price * qty * 100) / 100 });
  }
  return {
    customerId: customer?.id || '',
    customerName: customer?.name || lines.find((line) => !/1[3-9]\d{9}/.test(line) && line !== addressLine) || '',
    contact: customer?.contact || '',
    phone,
    address: addressLine || customer?.address || '',
    lines: parsedLines,
  };
}

function openSmartOrder() {
  openModal({
    title: '智能识别订单（粘贴文字）',
    subtitle: '把客户发的微信文字粘进来，系统按本地规则提取客户、电话、地址和商品，生成草稿',
    size: 'lg',
    body: `<form id="smart-order-form" data-form="smart-order">
      <div class="field"><label>聊天内容</label><textarea name="text" rows="8" placeholder="例：张三 13800001111 杭州市西湖区文三路100号 要 新春礼盒A 10盒 单价85，礼盒B 2盒"></textarea></div>
      <div class="banner info"><div>识别结果只是草稿；商品名称需要和商品库接近，保存前请核对。</div></div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="smart-order-form">识别并预览</button>`,
  });
}

function applySmartDraft(draft) {
  sessionStorage.setItem('qc-ai-order', JSON.stringify(draft));
  try { localStorage.removeItem(SALE_DRAFT_KEY); } catch { /* ignore */ }
  closeModal();
  appHooks.navigate('#/sales/new');
}

function showSmartPreview(draft) {
  if (!draft.lines.length) { toast('没有识别到商品，请检查商品名称或改用导入', 'warn', 5000); return; }
  openModal({
    title: '识别结果',
    subtitle: `客户：${draft.customerName || '未识别'} · 商品 ${draft.lines.length} 行`,
    size: 'lg',
    body: `<div class="detail-info-grid"><div class="info-row"><span>客户</span><strong>${esc(draft.customerName || '未识别，需要手选')}</strong></div><div class="info-row"><span>电话</span><strong>${esc(draft.phone || '—')}</strong></div><div class="info-row span-2"><span>地址</span><strong>${esc(draft.address || '—')}</strong></div></div>
      <div class="table-wrap" style="margin-top:10px"><table class="data-table"><thead><tr><th>商品</th><th class="num">数量</th><th class="num">单价</th><th class="num">金额</th></tr></thead><tbody>${draft.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="num">${l.qty}</td><td class="num">${money(l.price)}</td><td class="num">${money(l.amount)}</td></tr>`).join('')}</tbody></table></div>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" data-action="apply-smart-order" type="button">带入新订单</button>`,
  });
  window.__smartDraft = draft;
}


async function toggleSaleChildren(el) {
  const row = el.closest('tr.sale-row');
  if (!row) return;
  const existing = row.nextElementSibling?.classList?.contains('sale-children') ? row.nextElementSibling : null;
  if (existing) {
    existing.hidden = !existing.hidden;
    el.textContent = existing.hidden ? '▸' : '▾';
    return;
  }
  const sale = await loadSaleDoc(el.dataset.id);
  if (!sale) { toast('销售单不存在或已删除', 'warn'); return; }
  const fStatus = { pending: '待处理', processing: '进行中', shipped: '已发货', signed: '已签收', cancelled: '已取消' };
  const purchases = (store.state.purchases || []).filter((p) => p.salesId === sale.id);
  const packages = (store.state.packages || []).filter((p) => p.salesOrderId === sale.id && p.status !== 'void');
  const children = (sale.fulfillments || []).map((f) => {
    const lines = (sale.lines || []).filter((l) => (f.lineIds || []).includes(l.id) || (l.supplierId && l.supplierId === f.supplierId));
    const qtyTotal = lines.reduce((sum, l) => sum + Number(l.qty || 0), 0);
    const po = purchases.filter((p) => p.supplierId === f.supplierId);
    const pkgs = packages.filter((p) => p.supplierId === f.supplierId);
    return `<tr>
      <td><strong>${esc(f.supplierName || '—')}</strong></td>
      <td class="code-text">${esc(f.no || '—')}</td>
      <td>${esc(lines.map((l) => l.name).filter(Boolean).join('、') || '—')}<div class="cell-sub">${qty(qtyTotal)} 件</div></td>
      <td>${po.length ? po.map((p) => `<button class="link-btn code-text" data-action="view-purchase" data-id="${esc(p.id)}" type="button">${esc(p.no)}</button> <span class="muted">${statusBadge('purchase', p.status)}</span>`).join('<br>') : '<span class="muted">—</span>'}</td>
      <td>${pkgs.length ? pkgs.map((p) => `<div>${esc(p.no)} <span class="badge ${p.status === 'signed' ? 'green' : p.status === 'shipped' ? 'blue' : 'amber'}">${esc({ pending: '待发', shipped: '已发', signed: '已签', exception: '异常' }[p.status] || p.status)}</span><div class="cell-sub code-text">${esc(p.expressNo || '')}</div></div>`).join('') : '<span class="muted">—</span>'}</td>
      <td><span class="badge ${f.status === 'signed' ? 'green' : f.status === 'shipped' ? 'blue' : 'amber'}">${esc(fStatus[f.status] || f.status || '待处理')}</span></td>
    </tr>`;
  }).join('');
  row.insertAdjacentHTML('afterend', `<tr class="sale-children"><td colspan="17"><div class="table-wrap" style="margin:6px 0"><table class="data-table" style="background:var(--surface-2)"><thead><tr><th>供应商</th><th>履约子单</th><th>商品 / 数量</th><th>采购单</th><th>包裹</th><th>子单状态</th></tr></thead><tbody>${children || '<tr><td colspan="6" class="table-empty">这张单还没有供应商子单</td></tr>'}</tbody></table></div></td></tr>`);
  el.textContent = '▾';
  applyColumnOrder?.();
}

registerActions({
  'toggle-sale-children': (el) => toggleSaleChildren(el),
  'restore-sale-draft': () => applySaleDraft(),
  'discard-sale-draft': () => { localStorage.removeItem(SALE_DRAFT_KEY); const slot = document.querySelector('#sale-draft-slot'); if (slot) slot.innerHTML = ''; toast('已丢弃草稿'); },
  'sale-saved-views': () => openSaleViews(),
  'smart-order': () => openSmartOrder(),
  'apply-smart-order': () => applySmartDraft(window.__smartDraft),
  'sale-apply-view': (el) => {
    const view = loadSaleViews()[Number(el.dataset.index)];
    if (!view) return;
    resetFilters('sale-table');
    for (const [key, value] of Object.entries(view.filters || {})) {
      if (value !== undefined && value !== null && value !== '') setFilter('sale-table', key, value);
    }
    closeModal();
    toast(`已应用视图：${view.name}`);
    appHooks.refresh();
  },
  'sale-delete-view': (el) => {
    const list = loadSaleViews();
    list.splice(Number(el.dataset.index), 1);
    storeSaleViews(list);
    openSaleViews();
  },
  'sale-reorder': async (el) => {
    const sale = await loadSaleDoc(el.dataset.id);
    if (!sale) { toast('销售单不存在', 'warn'); return; }
    const lines = (sale.lines || []).map((l) => ({
      productId: l.productId, code: l.code, name: l.name, spec: l.spec, unit: l.unit, price: l.price, qty: l.qty, amount: Number(l.price) * Number(l.qty),
    }));
    sessionStorage.setItem('qc-reorder-lines', JSON.stringify(lines));
    try { localStorage.removeItem(SALE_DRAFT_KEY); } catch { /* ignore */ }
    closeModal();
    appHooks.navigate('#/sales/new');
  },
  'sale-price': (el) => openSalePriceModal(el.dataset.id),
  'sale-audit': (el) => {
    confirmDialog({
      title: '异常审核通过',
      message: '确认已核对这张订单的售价/成本/地址；审核后会留下记录。',
      confirmText: '审核通过',
      onConfirm: async () => {
        try {
          await store.action('sale.audit', { id: el.dataset.id, note: '' });
          toast('已审核通过');
          appHooks.refresh();
          openSaleDetail(el.dataset.id);
        } catch (error) { toast(error.message, 'error'); }
      },
    });
  },
  'view-sale': (el) => openSaleDetail(el.dataset.id),
  'server-page': (el) => loadServerPage(Number(el.dataset.page) || 1),
  'toggle-server-paging': async () => {
    const next = !serverPaging();
    if (!next && store.slim) {
      // 关掉服务端分页需要整库数据，否则只能显示空列表；这里先拉一次完整状态
      try {
        await store.ensureFull();
      } catch (error) {
        toast(`加载完整数据失败：${error.message}`, 'error', 4000);
        return;
      }
    }
    serverMode = next;
    saleStats = null;
    try { localStorage.setItem('qc-server-paging', serverMode ? '1' : '0'); } catch { /* 忽略 */ }
    toast(serverMode ? '已开启服务端分页（每页 50 张）' : '已切回本地分页', 'success');
    appHooks.refresh();
  },
  'sale-partial-return': (el) => openPartialReturn(el.dataset.id),
  'sale-split': (el) => openSplitSale(el.dataset.id),
  'sale-share-link': async (el) => {
    const id = el.dataset.id;
    try {
      const data = await store.action('sale.h5Token', { id, days: 7 });
      const share = data?.result?.share;
      if (!share) throw new Error('生成分享链接失败');
      const url = `${location.origin}/h5?t=${share.token}`;
      openModal({
        title: `查单链接 · ${share.saleNo}`,
        subtitle: `有效期 ${share.days} 天（到 ${String(share.expiresAt).slice(0, 10)}）`,
        size: 'md',
        body: `<div class="banner info">${icon('help')}<div>把链接发给客户，他打开就能看到这张单的金额、收款和物流，<strong>不需要登录</strong>，也看不到成本、利润和完整手机号。到期自动失效。</div></div>
          <div class="field"><label>链接</label><input id="share-url" value="${esc(url)}" readonly onfocus="this.select()" /></div>`,
        footer: `<button class="btn" data-action="copy-share-url" type="button">${icon('clipboard')} 复制链接</button>
          <button class="btn danger" data-action="revoke-share" data-id="${esc(id)}" type="button">撤销链接</button>
          <button class="btn primary" data-action="close-modal" type="button">完成</button>`,
      });
    } catch (error) { toast(error.message, 'error', 5000); }
  },
  'copy-share-url': async () => {
    const value = document.querySelector('#share-url')?.value || '';
    if (!value) return;
    const copied = await copyText(value);
    toast(copied ? '链接已复制，可以发到微信' : '复制失败，请手动选中复制', copied ? 'success' : 'warn', 3000);
  },
  'revoke-share': (el) => {
    const saleId = el.dataset.id;
    confirmDialog({
      title: '撤销查单链接',
      message: '撤销后这个链接立刻失效，客户再打开会提示已撤销。需要时可在详情重新生成。',
      confirmText: '撤销', danger: true,
      onConfirm: async () => {
        try {
          await store.action('sale.h5Token.revoke', { saleId });
          toast('链接已撤销');
          closeModal();
        } catch (error) { toast(error.message, 'error', 4000); }
      },
    });
  },
  'sale-undo-return': async (el) => {
    const id = el.dataset.id;
    const sale = await loadSaleDoc(id);
    if (!sale) { toast('销售单不存在或已被删除', 'warn'); return; }
    confirmDialog({
      title: `撤销整单退货 · ${sale.no}`,
      message: `<div style="line-height:1.9;text-align:left">将冲回这张单的退货入账（${money(Math.abs(sale.returnedAmount || 0))}），客户余额同步恢复，销售单回到发货前的状态。<br/>对应的退货单记录会被删除，操作写入审计日志。</div>`,
      confirmText: '确认撤销',
      danger: true,
      onConfirm: async () => {
        try {
          await store.action('sale.undoReturn', { id });
          toast('已撤销整单退货，客户余额已恢复', 'success', 3000);
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  },
  'detail-scroll': (el) => {
    const target = el.dataset.target && document.getElementById(el.dataset.target);
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
  'open-purchase-sync': (el) => openPurchaseSync(el.dataset.id),
  'apply-purchase-sync': async (el) => {
    const selected = [...document.querySelectorAll('.purchase-sync-pick:checked')].map((x) => x.value);
    if (!selected.length) { toast('至少勾一条再应用', 'warn'); return; }
    try {
      await store.action('purchase.syncFromSale', { saleId: el.dataset.saleId, selected });
      closeModal();
      toast(`已同步 ${selected.length} 处修改到采购单`, 'success');
      appHooks.refresh();
    } catch (error) {
      toast(error.message, 'error');
    }
  },
  'sale-status-tab': (el) => {
    const view = el.dataset.view || 'all';
    setFilter('sale-table', 'status', '');
    setFilter('sale-table', 'audit', '');
    setFilter('sale-table', 'payment', '');
    if (view === 'audit') setFilter('sale-table', 'audit', 'pending');
    else if (view !== 'all') setFilter('sale-table', 'status', view);
    document.querySelectorAll('#sale-status-tabs .status-tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.view === view));
    applySaleFilters({ rerender: true });
  },
  'sale-batch-audit': () => openSaleBatchAudit(),
  'sale-batch-price': () => openSaleBatchPrice(),
  'sale-batch-status': () => openBatchStatus(),
  'open-column-settings': () => openColumnSettings(),
  'toggle-sale-filter': () => {
    saleFilterCollapsed = !saleFilterCollapsed;
    try { localStorage.setItem('qc-sale-filter-collapsed', saleFilterCollapsed ? '1' : '0'); } catch { /* 忽略 */ }
    document.querySelector('.sales-workbench')?.classList.toggle('filter-collapsed', saleFilterCollapsed);
    document.querySelectorAll('[data-action="toggle-sale-filter"]').forEach((btn) => {
      if (btn.textContent.trim().length > 1) btn.textContent = saleFilterCollapsed ? '展开筛选' : '收起筛选';
    });
    applyTableMetrics();
  },
  'move-sale-column': (el) => {
    const { key, dir } = el.dataset;
    const keys = saleColumnOrder.filter((k) => k !== 'ops');
    const vi = keys.indexOf(key);
    const target = dir === 'up' ? keys[vi - 1] : keys[vi + 1];
    if (vi < 0 || !target) return;
    const i = saleColumnOrder.indexOf(key);
    const j = saleColumnOrder.indexOf(target);
    [saleColumnOrder[i], saleColumnOrder[j]] = [saleColumnOrder[j], saleColumnOrder[i]];
    const list = document.querySelector('#col-setting-list');
    if (list) list.innerHTML = columnSettingsListHTML();
  },
  'save-sale-columns': () => {
    try { localStorage.setItem(SALE_COL_KEY, JSON.stringify(saleColumnOrder)); } catch { /* 忽略 */ }
    closeModal();
    applyColumnOrder();
    toast('列顺序已保存', 'success');
  },
  'reset-sale-metrics': () => {
    colWidths = { ...DEFAULT_COL_WIDTHS };
    saleRowHeight = 34;
    try {
      localStorage.removeItem(COL_WIDTH_KEY);
      localStorage.removeItem(ROW_HEIGHT_KEY);
    } catch { /* 忽略 */ }
    applyTableMetrics();
    const label = document.querySelector('#row-height-label');
    if (label) label.textContent = '44px';
    closeModal();
    toast('已恢复默认列宽与行高', 'success');
  },
  'void-partial-return': (el) => {
    const { id, returnId, amount } = el.dataset;
    confirmDialog({
      title: '撤销部分退货',
      message: `确定撤销这次退货吗？退货入账 <strong>${esc(amount)}</strong> 元会冲回，客户余额相应回落，已退数量恢复，核销尽量补回本单。`,
      confirmText: '撤销退货',
      danger: true,
      onConfirm: async () => {
        try {
          const res = await store.action('sale.partialReturn.void', { id, returnId });
          const shortfall = Number(res?.result?.shortfall || 0);
          if (shortfall > 0) {
            toast(`已撤销部分退货，但这笔退款已被其他单据占用 ${money(shortfall)}，本单保留相同金额的待收，请人工核对`, 'warn', 8000);
          } else {
            toast('已撤销部分退货，客户余额已更新');
          }
          appHooks.refresh();
          setTimeout(() => openSaleDetail(id), 120);
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  },
  'create-purchase-from-sale': (el) => { closeModal(); appHooks.navigate(`#/purchases/new?sale=${el.dataset.id}`, true); },
  'edit-sale': (el) => { closeModal(); appHooks.navigate(`#/sales/edit/${el.dataset.id}`, true); },
  'print-sale': (el) => printSale(el.dataset.id),
  'print-sale-internal': (el) => printSale(el.dataset.id, { internal: true }),
  'print-selected-internal': async () => {
    const ids = [...selectedSaleIds];
    if (!ids.length) { toast('请先勾选销售单', 'warn'); return; }
    // 批量打印仍由 print.js 从 state.sales 里拼文档，这里先把选中单据按需取齐
    const docs = await store.docs('sales', ids);
    if (docs.length !== ids.length) { toast('部分单据已不存在，请刷新', 'warn'); return; }
    const run = (mode) => {
      const count = printSalesBatch(ids, { mode });
      if (count) toast(`已生成 ${count} 页打印内容，请在打印窗口确认`, 'success', 3000);
    };
    if (ids.length > 20) {
      confirmDialog({
        title: '批量打印',
        message: `即将打印 <strong>${ids.length}</strong> 张销售单（客户联 + 内部联），确认继续？`,
        confirmText: '开始打印',
        onConfirm: () => run('both'),
      });
      return;
    }
    run('both');
  },
  'sale-batch-delete': async () => {
    const ids = [...selectedSaleIds];
    if (!ids.length) { toast('请先勾选销售单', 'warn'); return; }
    // 删除影响预览要算上关联采购/退货/收款：/api/docs 只回单张，精简模式下先拉一次整库（一次请求）
    if (store.slim) {
      try {
        await store.ensureFull();
      } catch (error) {
        toast(`加载完整数据失败：${error.message}`, 'error', 4000);
        return;
      }
    }
    const docs = await store.docs('sales', ids);
    if (docs.length !== ids.length) { toast('部分单据已不存在，请刷新', 'warn'); return; }
    const impacts = ids.map((id) => saleDeleteImpact(store.state, id)).filter((x) => x.ok);
    const prepayment = impacts.reduce((sum, x) => sum + x.prepaymentIncrease, 0);
    const returns = impacts.reduce((sum, x) => sum + x.returnCount, 0);
    const purchases = impacts.reduce((sum, x) => sum + x.autoPurchaseNos.length + x.manualPurchaseNos.length, 0);
    const purchasePaid = impacts.reduce((sum, x) => sum + (x.manualPurchasePaid || 0), 0);
    confirmDialog({
      title: `批量删除 ${ids.length} 张销售单`,
      message: `<div style="line-height:1.9;text-align:left">
        将删除 <strong>${ids.length}</strong> 张销售单<br/>
        已收款 <strong>${money(prepayment)}</strong> 将转为客户预收余额<br/>
        ${returns ? `同时删除 <strong>${returns}</strong> 张退货单<br/>` : ''}
        ${purchases ? `同时删除 <strong>${purchases}</strong> 张关联采购单${purchasePaid > 0 ? `（含已付款 <strong>${money(purchasePaid)}</strong>，付款记录一并删除）` : ''}<br/>` : ''}
        删除后不可恢复，操作会写入审计日志。</div>`,
      confirmText: '确认批量删除',
      danger: true,
      onConfirm: async () => {
        try {
          const result = await store.action('sale.batchDelete', { ids });
          selectedSaleIds.clear();
          try { sessionStorage.removeItem(SELECTION_KEY); } catch { /* 忽略 */ }
          toast(`已删除 ${ids.length} 张销售单${prepayment ? `，${money(prepayment)} 转为预收` : ''}`, 'success', 4200);
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  },
  'sale-batch-print': () => {
    const ids = [...selectedSaleIds];
    if (!ids.length) { toast('请先勾选销售单', 'warn'); return; }
    if (ids.length > 100) { toast('一次最多打印 100 张，请分批操作', 'warn', 4000); return; }
    openModal({
      title: `批量打印（已选 ${ids.length} 张）`,
      subtitle: '客户联给客户，内部联自己留档',
      size: 'sm',
      body: `<form id="sale-batch-print" data-form="sale-batch-print">
        <div class="field"><label>打印内容</label>
          <label class="check-inline" style="display:flex;gap:8px;margin:4px 0"><input type="radio" name="mode" value="both" checked /> 客户联 + 内部联（每张各一份）</label>
          <label class="check-inline" style="display:flex;gap:8px;margin:4px 0"><input type="radio" name="mode" value="customer" /> 只打客户联</label>
          <label class="check-inline" style="display:flex;gap:8px;margin:4px 0"><input type="radio" name="mode" value="internal" /> 只打内部联</label>
        </div>
        <div class="report-note">共 ${ids.length} 张销售单，打印时每张单独分页。</div>
        <div class="form-error" hidden></div>
      </form>`,
      footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="sale-batch-print">开始打印</button>`,
    });
  },
  'copy-tracking': async (el) => {
    const ok = await copyText(el.dataset.no);
    toast(ok ? '物流单号已复制' : '复制失败，请手动选择', ok ? 'success' : 'warn');
  },
  'copy-value': async (el) => {
    const ok = await copyText(el.dataset.value);
    toast(ok ? '已复制' : '复制失败，请手动选择', ok ? 'success' : 'warn');
  },
  'copy-sale-no': async (el) => {
    const ok = await copyText(el.dataset.no);
    toast(ok ? '单号已复制' : '复制失败，请手动选择', ok ? 'success' : 'warn');
  },
  'open-return-order': async (el) => {
    // 按需取退货单（关联原销售单会一并带进 state）
    const order = await store.doc('returnOrders', el.dataset.id);
    if (!order) { toast('退货单不存在', 'warn'); return; }
    confirmDialog({
      title: `退货单 ${order.no}`,
      message: `<div style="text-align:left;line-height:1.9">原销售单：<strong>${esc(order.originalSaleNo || '—')}</strong><br/>
        客户：<strong>${esc(order.customerName || '—')}</strong><br/>
        日期：${esc(order.date)}<br/>
        商品：${esc((order.items || []).map((i) => `${i.name}×${i.qty}（${money(i.amount)}）`).join('、') || '—')}<br/>
        退运费：${money(order.freight)}<br/>
        退货金额：<strong class="delta-minus">${money(order.amount)}</strong><br/>
        客户余额影响：<strong class="delta-plus">+${money(-order.amount)}</strong><br/>
        ${order.refundNo ? `历史退款单号：${esc(order.refundNo)}<br/>` : ''}
        原因：${esc(order.reason || '—')}<br/>
        <span class="muted">退货金额已计入客户余额；如需退款，请到「客户余额」做现金退款。</span></div>`,
      confirmText: '关闭',
      onConfirm: () => {},
    });
  },
  'delete-sale': (el) => deleteSaleConfirm(el.dataset.id),
  'parse-receiver': () => applyParsedReceiver(),
  'sale-payment': (el) => openSalePayment(el.dataset.id),
  'sale-batch-payment': () => openSaleBatchPayment(),
  'sale-batch-logistics': () => openSaleBatchLogistics(),
  'smart-distribute-logistics': () => {
    const text = document.querySelector('#logi-paste')?.value || '';
    const candidates = parseTrackingText(text);
    if (!candidates.length) { toast('请先粘贴物流单号', 'warn'); return; }
    const rows = [...document.querySelectorAll('#sale-batch-logistics .logi-row')];
    const targets = rows.map((row) => ({
      id: row.dataset.id,
      receiver: row.dataset.receiver || '',
      phone: row.dataset.phone || '',
    }));
    const result = assignTrackingToPackages(candidates, targets);
    let filled = 0;
    let skipped = 0;
    for (const item of result.rows) {
      if (item.status !== 'matched') { skipped += 1; continue; }
      const row = rows.find((r) => r.dataset.id === item.packageId);
      if (!row) { skipped += 1; continue; }
      row.querySelector('.logi-tracking').value = item.no;
      const companyInput = row.querySelector('.logi-company');
      if (item.courier) {
        companyInput.value = item.courier;
        companyInput.placeholder = '快递公司';
        row.classList.remove('logi-unknown');
      } else if (item.no) {
        companyInput.placeholder = '未识别，请手选';
        row.classList.add('logi-unknown');
      }
      filled += 1;
    }
    renderLogisticsMapping();
    // 匹配结果直接画在弹窗里：能配的绿标，配不上的列出来，不靠 toast 一闪而过
    rows.forEach(function (row) {
      var hit = result.rows.some(function (r) { return r.packageId === row.dataset.id; });
      row.dataset.matchState = hit ? 'matched' : 'pending';
    });
    var slot = document.querySelector('#logi-match-summary');
    if (slot) {
      var pendingRows = result.rows.filter(function (r) { return r.status !== 'matched'; });
      slot.hidden = false;
      slot.className = 'banner ' + (pendingRows.length ? 'warn' : 'info');
      var html = '<div><strong>智能匹配：</strong>配上 ' + filled + ' 行';
      if (pendingRows.length) {
        html += '，' + pendingRows.length + ' 个单号没配上';
        var list = pendingRows.slice(0, 8).map(function (r) {
          return r.no + (r.name ? '（' + r.name + '）' : '') + (r.status === 'ambiguous' ? ' · 有多个候选' : ' · 对不上');
        }).join('、');
        html += '<br/><span class="muted">没配上的：</span>' + esc(list) + (pendingRows.length > 8 ? ' …' : '');
        html += '<br/>这些行请用「按行填入」或手动指定，核对无误再保存。';
      }
      html += '</div>';
      slot.innerHTML = html;
    }
    if (skipped) {
      toast(`按收件人/手机号匹配上 ${filled} 行；${skipped} 个单号没配上，见弹窗顶部提示`, 'warn', 6000);
    } else {
      toast(`已自动匹配 ${filled} 行，请核对后保存`, 'success', 4000);
    }
  },
  'distribute-logistics': () => {
    const lines = (document.querySelector('#logi-paste')?.value || '')
      .split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    if (!lines.length) { toast('请先粘贴物流单号', 'warn'); return; }
    const rows = [...document.querySelectorAll('#sale-batch-logistics .logi-row')];
    let unknown = 0;
    rows.forEach((row, i) => {
      const tracking = lines[i] || '';
      row.querySelector('.logi-tracking').value = tracking;
      const companyInput = row.querySelector('.logi-company');
      const company = detectCourier(tracking);
      if (company) {
        companyInput.value = company;
        companyInput.placeholder = '快递公司';
        row.classList.remove('logi-unknown');
      } else if (tracking) {
        unknown += 1;
        companyInput.placeholder = '未识别，请手选';
        row.classList.add('logi-unknown');
      } else {
        row.classList.remove('logi-unknown');
      }
    });
    if (lines.length > rows.length) toast(`有 ${lines.length - rows.length} 个单号没有对应单据，未填入`, 'warn', 4000);
    if (unknown) toast(`${unknown} 行没识别出快递公司（如纯数字单号），请在右侧「快递公司」列手动选择`, 'warn', 6000);
    renderLogisticsMapping();
  },
  'clear-logistics': () => {
    document.querySelectorAll('#sale-batch-logistics .logi-row').forEach((row) => {
      row.querySelector('.logi-tracking').value = '';
      row.querySelector('.logi-company').value = '';
    });
  },
  'clear-sale-selection': () => {
    selectedSaleIds.clear();
    try { sessionStorage.removeItem(SELECTION_KEY); } catch { /* 忽略 */ }
    document.querySelectorAll('#sale-table .sale-select').forEach((box) => { box.checked = false; });
    updateSaleSelectionBar();
  },
  'select-all-filtered': () => {
    const state = getFilterState('sale-table');
    let added = 0;
    document.querySelectorAll('#sale-table tbody tr.sale-row').forEach((row) => {
      const box = row.querySelector('.sale-select');
      if (!box || box.disabled) return;
      if (!saleMatcher(row, state)) return;
      box.checked = true;
      selectedSaleIds.add(box.dataset.id);
      added += 1;
    });
    updateSaleSelectionBar();
    saveSelection();
    toast(added ? `已选中 ${added} 张符合条件的销售单` : '没有符合条件的销售单', added ? 'success' : 'warn');
  },
  'copy-selected-nos': async () => {
    const ids = [...selectedSaleIds];
    if (!ids.length) { toast('请先勾选销售单', 'warn'); return; }
    // 跨页勾选时当前页行缓存不全，按需取齐再复制
    const list = await store.docs('sales', ids);
    if (!list.length) { toast('请先勾选销售单', 'warn'); return; }
    const ok = await copyText(list.map((s) => s.no).join('\n'));
    toast(ok ? `已复制 ${list.length} 个单号` : '复制失败，请手动选择', ok ? 'success' : 'warn');
  },
  'copy-selected-tracking': async () => {
    const ids = [...selectedSaleIds];
    const list = (await store.docs('sales', ids)).filter((s) => s.trackingNo);
    if (!list.length) { toast('勾选的单里没有物流单号', 'warn'); return; }
    const ok = await copyText(list.map((s) => s.trackingNo).join('\n'));
    toast(ok ? `已复制 ${list.length} 个物流单号` : '复制失败，请手动选择', ok ? 'success' : 'warn');
  },
  'fill-batch-full': () => {
    document.querySelectorAll('#sale-batch-payment .batch-row').forEach((row) => {
      const input = row.querySelector('.batch-amount');
      input.value = Number(row.dataset.max || 0).toFixed(2);
    });
    validateBatchAmounts();
  },
  'allocate-batch-total': () => {
    const total = Number(document.querySelector('#batch-total')?.value) || 0;
    if (!(total > 0)) { toast('请先输入收到的总金额', 'warn'); return; }
    let remaining = Math.round(total * 100) / 100;
    document.querySelectorAll('#sale-batch-payment .batch-row').forEach((row) => {
      const max = Number(row.dataset.max || 0);
      const take = Math.min(max, Math.max(0, remaining));
      row.querySelector('.batch-amount').value = take.toFixed(2);
      remaining = Math.round((remaining - take) * 100) / 100;
    });
    validateBatchAmounts();
    if (remaining > 0.005) toast(`总额超出待收合计，剩余 ${money(remaining)} 未分配`, 'warn', 4000);
  },
  'edit-sale-freight': (el) => openSaleFreight(el.dataset.id),
  'fill-payment': (el) => {
    const form = document.getElementById(el.dataset.form);
    const input = form?.querySelector('[name="amount"]');
    const unpaid = Number(form?.dataset.unpaid || 0);
    if (input) input.value = (unpaid * Number(el.dataset.ratio || 1)).toFixed(2);
  },
  'sale-status': (el) => openSaleStatus(el.dataset.id, el.dataset.status),
  'sale-new-package': (el) => openSaleNewPackage(el.dataset.id),
  'ship-sale': (el) => openSaleShip(el.dataset.id),
  'add-sale-line': () => addSaleLine(),
  'pick-customer': (el) => pickCustomer(el.dataset.id),
  'pick-sale-product': (el) => pickSaleProduct(el.dataset.id),
  'remove-sale-line': (el) => removeSaleLine(el.closest('tr')),
  'open-sale-picker': () => openSaleProductPicker(),
  'copy-last-sale': () => copyLastSale(),
  'confirm-sale-picker': () => confirmSalePicker(),
  'quick-add-customer': () => quickAddCustomer(),
  'save-sale': (el) => saveSale(el.dataset.print === '1'),
  'preset-sale-filter': (el) => applySalePreset(el.dataset.preset),
  'remove-sale-payment': (el) => {
    const { id, paymentId, amount, date } = el.dataset;
    confirmDialog({
      title: '删除收款记录',
      message: `确定删除这笔收款吗？<br/><br/>金额 <strong>${esc(amount)}</strong> 元 · 日期 ${esc(date)}<br/>删除后订单待收金额会自动增加；如果这张收款单还有余额，余额会保留为<strong>客户预收</strong>，不会丢失。`,
      confirmText: '删除', danger: true,
      onConfirm: async () => {
        try {
          await store.action('sale.payment.remove', { id, paymentId });
          toast('收款记录已删除');
          openSaleDetail(id);
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error'); }
      },
    });
  },
});

// 选择器点击（按钮没有 data-action，单独处理）
document.addEventListener('click', (event) => {
  const picker = event.target.closest('[data-sale-picker-id]');
  if (picker) toggleSalePicker(picker);
});

document.addEventListener('input', (event) => {
  const t = event.target;
  if (t.id === 'sale-customer-search') { renderCustomerMatches(t.value); return; }
  if (t.id === 'sale-product-search') { renderProductMatches(t.value); return; }
  if (t.id === 'sale-picker-search') {
    const q = t.value.trim().toLowerCase();
    document.querySelectorAll('#sale-picker-list [data-picker-search]').forEach((item) => {
      item.hidden = Boolean(q) && !item.dataset.pickerSearch.includes(q);
    });
  }
  if (t.classList.contains('sale-line-code')) handleSaleCode(t);
  if (t.classList.contains('sale-line-price')) recalcSale();
  if (t.classList.contains('sale-line-qty')) recalcSale();
  if (t.id === 'sale-freight-cost') {
    const form = t.closest('#sale-form');
    const f = form?.querySelector('#sale-freight');
    // 客户运费默认等于实际采购运费；用户手动改过报价后不再覆盖
    if (f && (!Number(f.value) || form.dataset.freightAuto === '1')) {
      f.value = Number(t.value) ? Number(t.value).toFixed(2) : '0.00';
      form.dataset.freightAuto = '1';
    }
    recalcSale();
  } else if (t.id === 'sale-freight') {
    const form = t.closest('#sale-form');
    if (form) form.dataset.freightAuto = '0';
    recalcSale();
  } else if (t.id === 'sale-received') recalcSale();
  if (t.classList.contains('logi-tracking')) renderLogisticsMapping();
  if (t.classList.contains('pr-qty') || t.id === 'pr-freight') recalcPartialReturn();
  if (t.classList.contains('batch-amount')) validateBatchAmounts();
});
document.addEventListener('change', (event) => {
  const t = event.target;
  if (t.id === 'sale-check-all') {
    document.querySelectorAll('#sale-table tbody tr.sale-row:not([hidden]) .sale-select:not([disabled])').forEach((box) => {
      box.checked = t.checked;
      if (t.checked) selectedSaleIds.add(box.dataset.id);
      else selectedSaleIds.delete(box.dataset.id);
    });
    updateSaleSelectionBar();
    saveSelection();
    return;
  }
  if (t.classList.contains('sale-select')) {
    if (t.checked) selectedSaleIds.add(t.dataset.id);
    else selectedSaleIds.delete(t.dataset.id);
    updateSaleSelectionBar();
    saveSelection();
    return;
  }
  if (t.classList.contains('sale-line-name')) handleSaleName(t);
  if (t.classList.contains('sale-line-code')) handleSaleCode(t);
  if (t.id === 'sale-customer') {
    const c = store.state.customers.find((x) => x.id === t.value);
    if (c) {
      document.querySelector('#sale-contact').value = c.contact || '';
      document.querySelector('#sale-phone').value = c.phone || '';
      document.querySelector('#sale-address').value = c.address || '';
    }
  }
});

/** 销售单行匹配：搜索 + 状态 + 收款状态 + 日期 + 金额 + 制单人 */
function saleMatcher(row, s) {
  if (!matchKeyword(row, s.keyword)) return false;
  if (s.status && s.status !== 'all') { if (s.status === 'shipped') { if (!['shipped', 'partial'].includes(row.dataset.status)) return false; } else if (row.dataset.status !== s.status) return false; }
  if (s.payment && s.payment !== 'all' && row.dataset.pay !== s.payment) return false;
  if (!inDateRange(row.dataset.date, s.dateFrom, s.dateTo)) return false;
  if (!inRange(row.dataset.amount, s.amountMin, s.amountMax)) return false;
  if (s.createdBy && s.createdBy !== 'all' && row.dataset.by !== s.createdBy) return false;
  return true;
}

/** 销售列表筛选：搜索 + 状态 + 收款状态 + 日期 + 金额 + 制单人 全部可叠加，并分页 */
export function applySaleFilters(options = {}) {
  // 服务端分页：条件交给 /api/sales/page，这里只负责触发加载（空状态时列表骨架都不存在，也要能重新加载）
  if (serverPaging()) { scheduleServerLoad(); return 0; }
  const table = document.getElementById('sale-table');
  if (!table) return 0;
  const result = applyFilters('sale-table', {
    rowSelector: 'tbody tr.sale-row, tbody tr.return-row',
    countEl: '#sale-count',
    emptyEl: '#sale-empty',
    pagerEl: ['#sale-table-pager-top', '#sale-table-pager'],
    noun: '张单据',
    matcher: saleMatcher,
  });
  if (options.rerender) renderChips('sale-table', SALE_FILTER_FIELDS);
  renderSaleSummary(result);
  updateSaleSelectionBar();
  return result.total;
}

/** 统计当前筛出单据的金额与待收（按全部命中计算，不是只算本页） */
function renderSaleSummary(result) {
  const el = document.querySelector('#sale-sum');
  if (!el) return;
  if (!result || !result.total) { el.textContent = ''; return; }
  const amount = result.matched.reduce((sum, row) => sum + (Number(row.dataset.amount) || 0) * (row.dataset.return ? -1 : 1), 0);
  const unpaid = result.matched.reduce((sum, row) => sum + (Number(row.dataset.unpaid) || 0), 0);
  el.textContent = `筛选合计 ${money(amount)} · 待收 ${money(unpaid)}`;
}

/** 顶部卡片点击后应用预设筛选 */
export function applySalePreset(preset) {
  resetFilters('sale-table');
  if (preset === 'unpaid') setFilter('sale-table', 'payment', 'unpaid');
  if (preset === 'pending') setFilter('sale-table', 'status', 'pending');
  if (preset === 'ready' || preset === 'processing') setFilter('sale-table', 'status', 'processing');
  if (preset === 'returned') setFilter('sale-table', 'status', 'returned');
  // 重新渲染筛选栏，让下拉框显示为当前条件
  appHooks.refresh();
}

registerForms({
  'sale-new-package': async (form) => {
    const values = formValues(form);
    const select = form.querySelector('[name="lineId"]');
    const option = select?.selectedOptions?.[0];
    const remaining = Number(option?.dataset.remaining || 0);
    const qtyValue = Number(values.qty);
    if (!select?.value) { setFormError(form, '请选择商品'); return; }
    if (!(qtyValue > 0)) { setFormError(form, '包裹数量必须大于 0'); return; }
    if (qtyValue > remaining + 0.005) { setFormError(form, `最多只能发 ${remaining}`); return; }
    if (!String(values.address || '').trim()) { setFormError(form, '请填写收货地址'); return; }
    try {
      await store.action('package.import', {
        salesOrderId: form.dataset.id,
        source: 'sale-new-package',
        rows: [{
          salesOrderId: form.dataset.id,
          lineId: select.value,
          qty: qtyValue,
          receiver: values.receiver || '',
          phone: values.phone || '',
          region: '',
          address: values.address,
          freight: 0,
        }],
      });
      closeModal();
      toast('已生成待发货包裹，到「发货」页回填物流', 'success', 4500);
      appHooks.refresh();
    } catch (error) {
      setFormError(form, error.message);
    }
  },
  'smart-order': async (form) => {
    const values = formValues(form);
    const draft = parseOrderText(values.text || '');
    showSmartPreview(draft);
  },
  'sale-meta': async (form) => {
    const values = formValues(form);
    const priceItems = [...form.querySelectorAll('.sale-meta-price')]
      .map((input) => ({ lineId: input.dataset.lineId, price: Number(input.value), old: Number(input.dataset.price) }))
      .filter((item) => item.lineId && Number.isFinite(item.price) && Math.abs(item.price - item.old) > 0.005);
    if (priceItems.some((item) => item.price < 0)) { setFormError(form, '单价不能为负数'); return; }
    try {
      if (priceItems.length) {
        await store.action('sale.price', {
          id: form.dataset.id,
          items: priceItems.map((item) => ({ lineId: item.lineId, price: item.price })),
          reason: '详情页直接修改',
        });
      }
      await store.action('sale.update', {
        id: form.dataset.id,
        input: {
          customerOrderNo: values.customerOrderNo,
          date: values.date,
          contact: values.contact,
          phone: values.phone,
          address: values.address,
          note: values.note,
          freight: Number(values.freight) || 0,
          freightCost: Number(values.freightCost) || 0,
          depositAmount: Number(values.depositAmount) || 0,
          balanceDueDate: values.balanceDueDate || '',
          shippingCompany: values.shippingCompany,
          trackingNo: values.trackingNo,
        },
      });
      toast('信息已保存，相关页面已更新');
      appHooks.refresh();
      await openSaleDetail(form.dataset.id);
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'sale-save-view': async (form) => {
    const values = formValues(form);
    const name = String(values.name || '').trim();
    if (!name) { setFormError(form, '请填写视图名称'); return; }
    const list = loadSaleViews().filter((v) => v.name !== name);
    list.push({ name, filters: getFilterState('sale-table') || {} });
    storeSaleViews(list);
    closeModal();
    toast(`已保存视图：${name}`);
  },
  'sale-split': async (form) => {
    const ids = [...form.querySelectorAll('.split-line:checked')].map((box) => box.value);
    if (!ids.length) { setFormError(form, '请至少勾选一行要拆出去的商品'); return; }
    try {
      const res = await store.action('sale.split', {
        id: form.dataset.id,
        lineIds: ids,
        orderGroupNo: new FormData(form).get('orderGroupNo') || '',
      });
      const split = res?.result?.split;
      closeModal();
      toast(split ? `已拆出 ${split.newSaleNo}（订单组 ${split.orderGroupNo}）` : '拆单完成', 'success', 5000);
      appHooks.refresh();
      if (split?.newSaleId) setTimeout(() => openSaleDetail(split.newSaleId), 300);
    } catch (error) { setFormError(form, error.message); }
  },
  'sale-ship': async (form) => {    const values = formValues(form);
    try {
      await store.action('sale.ship', {
        id: form.dataset.id,
        input: {
          expressCompany: values.expressCompany,
          expressNo: values.expressNo,
          receiver: values.receiver || '',
          phone: values.phone || '',
          address: values.address || '',
        },
      });
      closeModal();
      toast('已发货，包裹已生成/回填', 'success');
      appHooks.refresh();
    } catch (error) {
      setFormError(form, error.message);
    }
  },
  'sale-batch-print': async (form) => {
    const mode = form.querySelector('[name="mode"]:checked')?.value || 'both';
    const ids = [...selectedSaleIds];
    closeModal();
    // 批量打印由 print.js 从 state.sales 拼文档，先把勾选的单据按需取齐
    const docs = await store.docs('sales', ids);
    if (docs.length !== ids.length) { toast('部分单据已不存在，请刷新', 'warn'); return; }
    const count = printSalesBatch(ids, { mode });
    toast(`已生成 ${count} 页打印内容，请在打印窗口确认`, 'success', 3000);
  },
  'sale-batch-status': async (form) => {
    const values = formValues(form);
    const ids = [...selectedSaleIds];
    if (!ids.length) { setFormError(form, '请先勾选销售单'); return; }
    try {
      await store.action('sale.status.batch', {
        ids,
        status: values.status,
        extra: { shippingCompany: values.shippingCompany, trackingNo: values.trackingNo },
      });
      closeModal();
      selectedSaleIds.clear();
      try { sessionStorage.removeItem(SELECTION_KEY); } catch { /* 忽略 */ }
      toast(`已更新 ${ids.length} 张销售单的状态`, 'success');
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'sale-partial-return': async (form) => {
    const items = [...form.querySelectorAll('.pr-row')]
      .map((row) => ({ lineId: row.dataset.lineId, qty: Number(row.querySelector('.pr-qty')?.value) || 0 }))
      .filter((item) => item.qty > 0);
    const values = formValues(form);
    const total = recalcPartialReturn();
    if (!items.length && !(Number(values.freight) > 0)) { setFormError(form, '请填写退货数量，或填写退运费'); return; }
    try {
      await store.action('sale.partialReturn', {
        id: form.dataset.id,
        items,
        freight: values.freight,
        date: values.date,
        reason: values.reason,
      });
      closeModal();
      toast(`部分退货已入账 ${money(total)} 元，客户余额已更新`, 'success', 4200);
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  sale: async () => { await saveSale(false); },
  'sale-status': async (form) => {
    const values = formValues(form);
    const target = (store.state.sales || []).find((s) => s.id === form.dataset.id);
    const targetStatus = form.dataset.status;
    // 取消：已收转为客户余额；退货：退货金额计入余额（不自动退款）
    const moved = targetStatus === 'cancelled' && target ? target.received : 0;
    try {
      await store.action('sale.status', {
        id: form.dataset.id,
        status: targetStatus,
        extra: {
          shippingCompany: values.shippingCompany,
          trackingNo: values.trackingNo,
          reason: values.reason,
        },
      });
      closeModal();
      const undoReturn = targetStatus === 'shipped' && target?.status === 'returned';
      toast(
        undoReturn ? '已撤销退货，退货入账已冲回，客户余额已更新'
          : targetStatus === 'returned' ? '已退货，退货金额已计入客户余额（未自动退款）'
            : moved > 0 ? `订单已取消，已收 ${money(moved)} 元已转为客户余额`
              : '销售单状态已更新',
        'success', moved > 0 ? 4400 : 3000,
      );
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'sale-batch-price': async (form) => {
    const values = formValues(form);
    if (!values.reason?.trim()) { setFormError(form, '请填写改价原因'); return; }
    const grouped = new Map();
    const oldGrouped = new Map();
    for (const row of form.querySelectorAll('.batch-price-row')) {
      const saleId = row.dataset.saleId;
      const lineId = row.dataset.lineId;
      const input = row.querySelector('.batch-line-price');
      const price = Number(input?.value);
      if (!saleId || !lineId) continue;
      if (!Number.isFinite(price) || price < 0) { setFormError(form, '单价不能为负数'); return; }
      if (!grouped.has(saleId)) grouped.set(saleId, []);
      grouped.get(saleId).push({ lineId, price });
      if (!oldGrouped.has(saleId)) oldGrouped.set(saleId, []);
      oldGrouped.get(saleId).push({ lineId, price: Number(row.dataset.oldPrice) });
    }
    if (!grouped.size) { setFormError(form, '没有可改价的商品行'); return; }
    if (grouped.size > 50) { setFormError(form, '一次最多批量改 50 张订单，请分批操作'); return; }
    try {
      let count = 0;
      for (const [saleId, items] of grouped) {
        await store.action('sale.price', { id: saleId, items, reason: values.reason.trim() });
        count += 1;
      }
      closeModal();
      toast(`已批量更正 ${count} 张订单的价格`);
      const undoRevision = store.state?.revision;
      showUndoBar(`已批量更正 ${count} 张订单`, async () => {
        if ((store.state?.revision ?? 0) !== undoRevision) { toast('数据已经变化，不能撤销上一次批量改价', 'warn', 4000); return; }
        for (const [saleId, items] of oldGrouped) {
          await store.action('sale.price', { id: saleId, items, reason: '撤销批量改价' });
        }
        appHooks.refresh();
        toast('已撤销上一次批量改价');
      });
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error', 5000); }
  },
  'sale-price': async (form) => {
    const values = formValues(form);
    const items = [...form.querySelectorAll('.price-edit-input')].map((input) => ({
      lineId: input.dataset.lineId,
      price: Number(input.value),
    })).filter((item) => item.lineId);
    if (!values.reason?.trim()) { setFormError(form, '请填写改价原因'); return; }
    if (items.some((item) => !Number.isFinite(item.price) || item.price < 0)) { setFormError(form, '单价不能为负数'); return; }
    try {
      await store.action('sale.price', { id: form.dataset.id, items, reason: values.reason.trim() });
      closeModal();
      toast('已更正单价，毛利和余额已重算');
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'sale-payment': async (form) => {
    const values = formValues(form);
    try {
      await store.action('sale.payment', {
        id: form.dataset.id,
        amount: values.amount,
        date: values.date,
        method: values.method,
        note: values.note,
      });
      closeModal();
      toast('收款已记录');
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'sale-freight': async (form) => {
    const values = formValues(form);
    try {
      await store.action('sale.freight', {
        id: form.dataset.id,
        input: { freight: values.freight, freightCost: values.freightCost },
      });
      closeModal();
      toast('运费已更新');
      appHooks.refresh();
      openSaleDetail(form.dataset.id);
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'sale-batch-payment': async (form) => {
    const values = formValues(form);
    if (!validateBatchAmounts()) { setFormError(form, '有金额超过待收，请先修改'); return; }
    const items = [...form.querySelectorAll('.batch-amount')]
      .map((input) => ({ id: input.dataset.id, amount: Number(input.value) || 0 }))
      .filter((item) => item.id);
    if (!items.some((item) => item.amount > 0)) {
      setFormError(form, '请至少填写一张单的收款金额');
      return;
    }
    try {
      await store.action('sale.payment.batch', {
        items,
        date: values.date,
        method: values.method,
        note: values.note,
      });
      selectedSaleIds.clear();
      closeModal();
      toast('批量收款已记录');
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'sale-batch-logistics': async (form) => {
    const items = [...form.querySelectorAll('.logi-row')].map((row) => ({
      id: row.dataset.id,
      trackingNo: row.querySelector('.logi-tracking').value.trim(),
      shippingCompany: row.querySelector('.logi-company').value.trim(),
    })).filter((item) => item.trackingNo || item.shippingCompany);
    if (!items.length) { setFormError(form, '请至少填写一张单的物流信息'); return; }
    if (!document.querySelector('#logi-map-confirm')?.checked) {
      setFormError(form, '请先核对「单号 ↔ 单据」对照关系，并勾选确认');
      return;
    }
    const bad = items.find((item) => item.trackingNo && !/^[A-Za-z0-9-]{4,40}$/.test(item.trackingNo));
    if (bad) { setFormError(form, `物流单号「${bad.trackingNo}」格式不正确（4-40 位字母数字，可含 -）`); return; }
    const seen = new Map();
    for (const item of items) {
      if (!item.trackingNo) continue;
      const key = item.trackingNo.toUpperCase();
      if (seen.has(key)) { setFormError(form, `物流单号 ${item.trackingNo} 重复填写`); return; }
      seen.set(key, true);
    }
    const markShipped = Boolean(document.querySelector('#logi-mark-shipped')?.checked);
    try {
      await store.action('sale.logistics.batch', { items, markShipped });
      selectedSaleIds.clear();
      closeModal();
      toast(markShipped ? `已填写 ${items.length} 张单的物流并置为已发货` : `已填写 ${items.length} 张单的物流，状态未变`);
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
});











