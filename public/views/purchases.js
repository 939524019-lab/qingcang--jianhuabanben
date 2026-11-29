import { PAYMENT_METHODS, PURCHASE_STATUS, purchasePaymentStatus, purchaseDeleteImpact, customerBalance } from '../shared/domain.mjs';
import { store } from '../store.js';
import { openSupplierForm } from './master.js';
import { printPurchase, purchaseDocumentHTML } from '../print.js';
import {
  appHooks, closeModal, confirmDialog, emptyState, esc, formValues, icon, money, openModal,
  paymentBadge, qty, registerActions, registerForms, setFormError, showUndoBar, statusBadge, statusLabel, toast, dateTime, today,
} from '../ui.js';
import { docPageHTML } from '../doc-page.js';
import {
  filterBarHTML, getFilterState, renderChips, resetFilters, setFilter,
} from '../filters.js';
import { downloadCSV } from '../csv.js';

function suppliers() {
  return store.state.suppliers.filter((s) => s.active).sort((a, b) => a.code.localeCompare(b.code, 'zh-CN'));
}
function customers() {
  return store.state.customers.filter((c) => c.active !== false).sort((a, b) => a.code.localeCompare(b.code, 'zh-CN'));
}
function purchaseCustomer(po) {
  // 客户资料是基础资料，瘦身后仍全量下发
  if (po.customerId) return store.state.customers.find((c) => c.id === po.customerId) || null;
  // 没有 customerId 时靠关联销售单推客户：store.doc('purchases', id) 会把关联销售单一起并进 state
  const sale = (store.state.sales || []).find((s) => s.id === po.salesId);
  return sale ? store.state.customers.find((c) => c.id === sale.customerId) || null : null;
}
function purchaseBalance(po) {
  const customer = purchaseCustomer(po);
  if (!customer) return 0;
  // 瘦身后余额由服务端算好（store.balanceOf）；拿不到时再退回整库口径
  const served = store.balanceOf(customer.id);
  return served === null ? customerBalance(store.state, customer.id) : served;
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

/* ============================================================
   采购单列表
   ============================================================ */
const PURCHASE_FILTER_FIELDS = [
  {
    key: 'status', label: '采购状态', type: 'select',
    options: Object.entries(PURCHASE_STATUS).filter(([, meta]) => !meta.legacy).map(([value, meta]) => ({ value, label: meta.label })),
  },
  {
    key: 'payment', label: '付款状态', type: 'select',
    options: [
      { value: 'unpaid', label: '未付款' },
      { value: 'partial', label: '部分付款' },
      { value: 'paid', label: '已付清' },
    ],
  },
  { key: 'dateFrom', label: '开始日期', type: 'date' },
  { key: 'dateTo', label: '结束日期', type: 'date' },
  { key: 'supplier', label: '供应商', type: 'select', options: [] },
  { key: 'customer', label: '客户', type: 'select', options: [] },
  { key: 'salesNo', label: '关联销售单', type: 'text', placeholder: '销售单号' },
  { key: 'amountMin', label: '金额≥', type: 'number', placeholder: '0' },
  { key: 'amountMax', label: '金额≤', type: 'number', placeholder: '不限' },
  { key: 'createdBy', label: '制单人', type: 'select', options: [] },
];

/* ============================================================
   v2.89（登录瘦身第 1 步）：采购列表改调 /api/purchases/page
   —— 只取当页 50 行（筛选/搜索/合计都在服务端做），不再依赖整库 purchases；
      统计卡与制单人选项也由接口返回，登录只发基础资料后仍能显示。
   ============================================================ */
const PURCHASE_PAGE_SIZE = 50;
let purchaseShipQueueCache = null;
const purchaseList = {
  page: 1,
  pages: 1,
  total: 0,
  sums: { amount: 0, unpaid: 0 },
  stats: null,
  rows: new Map(), // 当页行数据（勾选合计/操作入口用；完整单据仍按需 store.doc 取）
  seq: 0,
};

/**
 * v2.91（登录瘦身第 4 步）：登录只发基础资料，单据按需取。
 * 详情/编辑/操作弹窗统一先取单张采购单：slim 下走 store.doc（顺带取回关联销售单，
 * 自动并进 store.state），非 slim 时 store.doc 直接从整库里返回，不发请求。
 * 操作返回的增量也会并进 store.state，可能比 store.doc 的缓存新，所以按 updatedAt 取较新的那份
 * （例如删完付款记录重开详情，不会看到已经删掉的那笔）。
 */
async function loadPurchaseDoc(id) {
  if (!id) return null;
  const inState = (store.state.purchases || []).find((p) => p.id === id) || null;
  let doc = null;
  try {
    doc = await store.doc('purchases', id);
  } catch (error) {
    // 取单失败（网络中断/服务端版本过旧）：有缓存先用缓存，交给调用方决定提示
    console.error(error);
  }
  const found = doc && inState && String(inState.updatedAt || '') > String(doc.updatedAt || '') ? inState : (doc || inState);
  // 批量接口（store.docs）不带关联单据；关联销售单没进 state 时补取一次，
  // 详情里的客户/余额和「一键发货」才完整。
  if (found?.salesId && !(store.state.sales || []).some((s) => s.id === found.salesId)) {
    try { await store.doc('sales', found.salesId); } catch { /* 关联销售单可能已删除 */ }
  }
  return found;
}

function purchaseRowOpsHTML(p) {
  const id = esc(p.id);
  const unpaid = Number(p.unpaid) || 0;
  return `<div class="sp-ops">
    <button class="sp-op" data-action="view-purchase" data-id="${id}" type="button" title="查看">${icon('file')}</button>
    ${['pending', 'ordered'].includes(p.status) ? `<button class="sp-op" data-action="edit-purchase" data-id="${id}" type="button" title="改价/编辑">${icon('edit')}</button>` : ''}
    ${unpaid > 0 ? `<button class="sp-op" data-action="purchase-payment" data-id="${id}" type="button" title="记付款">${icon('wallet')}</button>` : ''}
    ${p.status === 'ordered' ? `<button class="sp-op" data-action="purchase-status" data-id="${id}" data-status="received" type="button" title="确认到货">${icon('check')}</button>` : ''}
    <button class="sp-op" data-action="print-purchase" data-id="${id}" type="button" title="打印">${icon('printer')}</button>
  </div>`;
}

function purchaseRowHTML(p) {
  const pay = { key: p.payKey, unpaid: Number(p.unpaid) || 0 };
  const balance = p.customerBalance;
  const kinds = Number(p.linesCount) || 0;
  const search = `${p.no} ${p.supplierName || ''} ${p.salesNo || ''} ${p.customerName || ''} ${p.orderGroupNo || ''} ${p.shippingCompany || ''} ${p.trackingNo || ''}`.toLowerCase();
  const payTone = pay.unpaid > 0 ? (Number(p.paid) > 0 ? 'sp-unpaid sp-unpaid-part' : 'sp-unpaid sp-unpaid-none') : 'sp-paid';
  return `<tr class="purchase-row" data-id="${esc(p.id)}" data-status="${esc(p.status)}" data-pay="${esc(pay.key || '')}" data-date="${esc(p.date)}" data-amount="${Number(p.totalAmount) || 0}" data-unpaid="${pay.unpaid}" data-by="${esc(p.createdByName || '')}" data-supplier="${esc(p.supplierId || '')}" data-customer="${esc(p.customerId || '')}" data-sales="${esc(p.salesNo || '')}" data-search="${esc(search)}">
    <td class="col-check sp-fix-1"><input type="checkbox" class="purchase-select" data-id="${esc(p.id)}" ${purchaseSelected.has(p.id) ? 'checked' : ''} /></td>
    <td class="sp-fix-2 sp-no-cell"><button class="link-btn code-text sp-no" data-action="view-purchase" data-id="${esc(p.id)}" type="button">${esc(p.no)}</button></td>
    <td class="sp-at mono" title="${esc(p.date)}">${esc(String(p.date || '').slice(5))}</td>
    <td class="sp-cust" title="${esc(p.supplierName || '')}">${esc(p.supplierName || '—')}</td>
    <td class="sp-by">${p.salesNo ? `<button class="link-btn code-text" data-action="view-sale-from-purchase" data-sales-no="${esc(p.salesNo)}" data-sales-id="${esc(p.salesId || '')}" type="button">${esc(p.salesNo)}</button>` : '<span class="sp-dash">—</span>'}</td>
    <td class="sp-cust">${p.customerId ? `<button class="link-btn" data-action="view-customer-statement" data-id="${esc(p.customerId)}" type="button">${esc(p.customerName || '—')}</button>` : esc(p.customerName || '—')}</td>
    <td class="num sp-qty">${kinds}</td>
    <td class="num sp-amount">${money(p.totalAmount)}</td>
    <td class="num ${payTone}">${pay.unpaid > 0 ? money(pay.unpaid) : '<span class="sp-dash">—</span>'}</td>
    <td class="sp-status">${statusBadge('purchase', p.status)}${p.auditStatus === 'pending' ? `<span class="sp-flag" title="${esc((p.auditReasons || []).join('；'))}">待审核</span>` : ''}${p.riskText ? `<span class="sp-flag" title="${esc(p.riskText)}">负毛利</span>` : ''}${Number(p.returnedQty) > 0 ? `<span class="sp-sub">已退 ${qty(p.returnedQty)}</span>` : ''}</td>
    <td class="sp-by" title="${esc(p.createdByName || '')}">${esc(p.createdByName || '—')}</td>
    <td class="col-ops sp-fix-end">${purchaseRowOpsHTML(p)}</td>
  </tr>`;
}

/** 统计卡数据：优先用接口返回（slim 后依然准确）；还没拉到接口数据时先用内存兜底 */
function purchaseStatSnapshot() {
  if (purchaseList.stats) return purchaseList.stats;
  const rows = store.state.purchases || [];
  let count = 0;
  let amount = 0;
  let unpaid = 0;
  let pending = 0;
  let ordered = 0;
  for (const p of rows) {
    if (p.status === 'cancelled') continue;
    count += 1;
    amount += Number(p.totalAmount) || 0;
    unpaid += Math.max(0, (Number(p.totalAmount) || 0) - (Number(p.paid) || 0));
    if (p.status === 'pending') pending += 1;
    if (p.status === 'ordered') ordered += 1;
  }
  return { count, amount: Math.round(amount * 100) / 100, unpaid: Math.round(unpaid * 100) / 100, pending, ordered, received: rows.filter((p) => p.status === 'received').length, cancelled: rows.filter((p) => p.status === 'cancelled').length, auditPending: rows.filter((p) => p.auditStatus === 'pending').length };
}

function purchaseCreators() {
  if (purchaseList.stats?.creators?.length) return purchaseList.stats.creators;
  return [...new Set((store.state.purchases || []).map((p) => p.createdByName).filter(Boolean))];
}

/** 把筛选栏状态转成分页接口参数（与 /api/purchases/page 的参数名一致） */
function purchaseQueryParams(page = 1) {
  const s = getFilterState('purchase-table') || {};
  const params = new URLSearchParams({ page: String(page), size: String(PURCHASE_PAGE_SIZE) });
  const map = { keyword: 'q', status: 'status', payment: 'pay', audit: 'audit', dateFrom: 'from', dateTo: 'to', amountMin: 'min', amountMax: 'max', createdBy: 'by', supplier: 'supplier', customer: 'customer', salesNo: 'salesNo' };
  for (const [key, target] of Object.entries(map)) {
    const value = s[key];
    if (value === undefined || value === null || value === '' || value === 'all') continue;
    params.set(target, String(value));
  }
  return params;
}

function purchaseHasFilter() {
  const s = getFilterState('purchase-table') || {};
  return Object.entries(s).some(([key, value]) => key !== 'keyword' && value !== undefined && value !== null && value !== '' && value !== 'all')
    || Boolean(String(s.keyword || '').trim());
}

function purchasePagerHTML(total, page, pages) {
  if (pages <= 1) return `<div class="pager"><span class="pager-info">共 ${total} 张 · 第 1/1 页</span></div>`;
  const btn = (p, label, disabled) => `<button class="btn sm" data-action="purchase-page" data-page="${p}" type="button" ${disabled ? 'disabled' : ''}>${label}</button>`;
  return `<div class="pager"><span class="pager-info">共 ${total} 张 · 第 ${page}/${pages} 页</span>
    ${btn(1, '首页', page <= 1)}${btn(page - 1, '上一页', page <= 1)}
    ${btn(page + 1, '下一页', page >= pages)}${btn(pages, '末页', page >= pages)}</div>`;
}

const PURCHASE_TABLE_HEAD = `<thead><tr>
  <th class="col-check sp-fix-1"><input type="checkbox" id="purchase-select-all" /></th>
  <th class="sp-fix-2">单号</th>
  <th>日期</th>
  <th>供应商</th>
  <th>关联销售单</th>
  <th>客户</th>
  <th class="num">商品数</th>
  <th class="num">金额</th>
  <th class="num">待付</th>
  <th>状态</th>
  <th>制单</th>
  <th class="col-ops sp-fix-end"></th>
</tr></thead>`;

/** 把接口返回的当页数据渲染进列表区（只重绘列表，不动筛选框） */
function applyPurchasePage(data) {
  purchaseList.page = Number(data.page) || 1;
  purchaseList.pages = Number(data.pages) || 1;
  purchaseList.total = Number(data.total) || 0;
  purchaseList.sums = { amount: Number(data.sums?.amount) || 0, unpaid: Number(data.sums?.unpaid) || 0 };
  purchaseList.rows = new Map((data.rows || []).map((row) => [row.id, row]));
  if (data.stats) purchaseList.stats = data.stats;
  const host = document.querySelector('#purchase-list-body');
  if (!host) return;
  if (!purchaseList.total && !purchaseHasFilter()) {
    host.innerHTML = emptyState('purchase', '还没有采购单', '销售下单后会自动按供应商生成采购单，也可以手工补单。', `<button class="btn primary" data-nav="#/purchases/new" type="button">${icon('plus')} 新建采购单</button>`);
  } else {
    const rows = data.rows || [];
    const pager = purchasePagerHTML(purchaseList.total, purchaseList.page, purchaseList.pages);
    host.innerHTML = `<div class="sp-card-top">
        <span class="sp-card-meta" id="purchase-count">共 ${purchaseList.total} 张采购单</span>
        <span class="sp-card-meta sp-sum" id="purchase-sum">合计 ${money(purchaseList.sums.amount)} · 待付 ${money(purchaseList.sums.unpaid)}</span>
        <div id="purchase-table-pager-top" class="sp-pager-top"></div>
      </div>
      <div class="table-wrap"><table class="data-table metric-table table-dense sp-table" id="purchase-table">${PURCHASE_TABLE_HEAD}<tbody>
        ${rows.map(purchaseRowHTML).join('')}<tr id="purchase-empty" ${rows.length ? 'hidden' : ''}><td colspan="12" class="table-empty">没有符合筛选条件的采购单</td></tr></tbody></table></div>
      <div class="sp-foot"><div id="purchase-table-pager" class="sp-pager">${pager}</div></div>`;
  }
  updatePurchaseCountAndSum();
  updatePurchaseStats();
  updatePurchaseBar();
}

function updatePurchaseCountAndSum() {
  const countEl = document.querySelector('#purchase-count');
  if (countEl) countEl.textContent = `共 ${purchaseList.total} 张采购单`;
  const sumEl = document.querySelector('#purchase-sum');
  if (sumEl) {
    const empty = !purchaseList.total && !purchaseHasFilter();
    sumEl.textContent = empty ? '' : `合计 ${money(purchaseList.sums.amount)} · 待付 ${money(purchaseList.sums.unpaid)}`;
  }
}

function updatePurchaseStats() {
  const stats = purchaseStatSnapshot();
  const setText = (selector, text) => { const el = document.querySelector(selector); if (el) el.textContent = text; };
  const setHTML = (selector, html) => { const el = document.querySelector(selector); if (el) el.innerHTML = html; };
  setText('#purchase-stat-amount', money(stats.amount));
  setText('#purchase-stat-amount-foot', `${stats.count} 张有效采购单`);
  setText('#purchase-stat-unpaid', money(stats.unpaid));
  setHTML('#purchase-stat-pending', `${stats.pending} <span class="unit">张</span>`);
  setHTML('#purchase-stat-ordered', `${stats.ordered} <span class="unit">张</span>`);
  const tabCounts = {
    all: (Number(stats.count) || 0) + (Number(stats.cancelled) || 0),
    audit: Number(stats.auditPending) || 0,
    pending: Number(stats.pending) || 0,
    ordered: Number(stats.ordered) || 0,
    received: Number(stats.received) || 0,
    cancelled: Number(stats.cancelled) || 0,
  };
  document.querySelectorAll('#purchase-status-tabs .status-tab').forEach((tab) => {
    const span = tab.querySelector('span');
    if (span && tabCounts[tab.dataset.view] !== undefined) span.textContent = tabCounts[tab.dataset.view];
  });
  // 制单人下拉选项也来自接口，避免 slim 后为空
  const select = document.querySelector('select[data-filter-table="purchase-table"][data-filter-key="createdBy"]');
  if (select) {
    const current = select.value;
    const names = purchaseCreators();
    if (names.length && select.options.length !== names.length + 1) {
      select.innerHTML = `<option value="">全部</option>${names.map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join('')}`;
      select.value = current;
    }
  }
}

/** 拉取采购列表当前页（page 从 1 开始；筛选条件来自筛选栏） */
async function loadPurchasePage(page = 1) {
  const host = document.querySelector('#purchase-list-body');
  if (!host) return;
  purchaseList.page = page;
  const seq = ++purchaseList.seq;
  const table = document.querySelector('#purchase-table');
  if (table) table.classList.add('is-loading');
  try {
    const response = await fetch(`/api/purchases/page?${purchaseQueryParams(page).toString()}`, { credentials: 'same-origin' });
    // 旧服务端（v2.81 之前）没有这个接口：给出明确提示，避免只看到「加载失败」
    if (response.status === 404 || response.status === 405) throw new Error('服务端版本过旧（缺少 /api/purchases/page），请重启服务或部署新版本');
    const data = await response.json();
    if (seq !== purchaseList.seq) return;
    if (!data.ok) throw new Error(data.error || '采购单加载失败');
    applyPurchasePage(data);
  } catch (error) {
    if (seq !== purchaseList.seq) return;
    const target = document.querySelector('#purchase-list-body');
    if (target) target.innerHTML = `<div class="table-empty">${esc(error.message || '采购单加载失败')}，<button class="link-btn" data-action="reload-purchase-page" type="button">重试</button></div>`;
    toast(error.message || '采购单加载失败', 'error');
  } finally {
    if (seq === purchaseList.seq) {
      const t = document.querySelector('#purchase-table');
      if (t) t.classList.remove('is-loading');
    }
  }
}

/** 只刷新列表（保留当前页），供翻页/操作后调用 */
function refreshPurchaseList() {
  return loadPurchasePage(purchaseList.page);
}

async function loadPurchaseShipQueue() {
  const host = document.querySelector('#purchase-ship-queue');
  if (!host) return;
  try {
    const res = await fetch('/api/purchases/ship-queue', { credentials: 'same-origin' });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || '直发队列加载失败');
    purchaseShipQueueCache = data.suppliers || [];
    if (!purchaseShipQueueCache.length) {
      host.innerHTML = '<div class="card-head"><div><h3 class="card-title">供应商直发队列</h3><p class="card-sub">按供应商聚合待下单采购单</p></div><span class="badge green">全部处理完</span></div><div class="card-body report-note">当前没有待直发的采购单。</div>';
      return;
    }
    host.innerHTML = `<div class="card-head"><div><h3 class="card-title">供应商直发队列</h3><p class="card-sub">按供应商聚合待下单采购单；可直接查看或登记直发</p></div><span class="badge amber">${data.total} 张待直发</span><button class="btn sm" data-action="export-purchase-ship-queue" type="button">${icon('download')} 导出</button><button class="btn sm" data-action="print-purchase-ship-queue" type="button">${icon('printer')} 打印</button><button class="btn sm ghost" data-action="refresh-purchase-ship-queue" type="button">刷新</button></div>` +
      purchaseShipQueueCache.map((g) => `<div style="border-top:1px solid var(--line);padding:10px 14px">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px"><strong>${esc(g.supplierName)}</strong><span class="badge">${g.count} 张</span><span class="muted">${qty(g.qty)} 件 · ${money(g.amount)}</span><button class="btn sm" data-action="purchase-queue-group-ship" data-supplier="${esc(g.supplierId)}" type="button" style="margin-left:auto">${icon('truck')} 整组直发</button></div>
        <div class="table-wrap"><table class="data-table"><thead><tr><th>采购单</th><th>日期</th><th>销售单</th><th>客户</th><th>商品 / 数量</th><th class="num">金额</th><th>操作</th></tr></thead><tbody>
          ${g.rows.map((p) => `<tr><td><button class="link-btn code-text" data-action="view-purchase" data-id="${esc(p.id)}" type="button">${esc(p.no)}</button></td><td class="muted">${esc(p.date)}</td><td class="code-text">${esc(p.salesNo || '—')}</td><td>${esc(p.customerName || '—')}</td><td>${esc(p.itemText || '—')}<div class="cell-sub">${qty(p.qty)} 件</div></td><td class="num money">${money(p.amount)}</td><td><button class="btn sm" data-action="ship-purchase" data-id="${esc(p.id)}" type="button">${icon('truck')} 登记直发</button> <button class="btn sm ghost" data-action="print-supplier-ship" data-id="${esc(p.id)}" type="button">${icon('printer')} 发货单</button></td></tr>`).join('')}
        </tbody></table></div>
      </div>`).join('');
  } catch (error) {
    host.innerHTML = `<div class="card-body report-note">直发队列加载失败：${esc(error.message)}</div>`;
  }
}

function exportPurchaseShipQueue() {
  const groups = purchaseShipQueueCache || [];
  if (!groups.length) { toast('当前没有待直发采购单', 'warn'); return; }
  const rows = [];
  for (const g of groups) for (const p of g.rows) rows.push([g.supplierName, p.no, p.date, p.salesNo, p.customerName, p.itemText, p.qty, p.amount]);
  downloadCSV(`供应商直发队列-${today()}.csv`, ['供应商', '采购单', '日期', '销售单', '客户', '商品', '数量', '金额'], rows);
}

async function printSupplierShipment(id) {
  const po = await loadPurchaseDoc(id);
  if (!po) { toast('采购单不存在或已被删除', 'warn'); return; }
  let sale = null;
  if (po.salesId) { try { sale = await store.doc('sales', po.salesId); } catch { /* 忽略 */ } }
  const customer = purchaseCustomer(po);
  const address = sale?.address || customer?.address || '';
  const contact = sale?.contact || customer?.contact || '';
  const phone = sale?.phone || customer?.phone || '';
  const items = (po.lines || []).map((l) => `<tr><td>${esc(l.code || '')}</td><td>${esc(l.name || '')}</td><td>${esc(l.spec || '')}</td><td>${qty(l.qty)}</td></tr>`).join('');
  const win = window.open('', '_blank', 'width=900,height=800');
  if (!win) { toast('浏览器拦截了打印窗口，请允许弹窗', 'warn'); return; }
  win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>供应商发货单 ${esc(po.no)}</title><style>
    body{font:13px/1.7 "Microsoft YaHei",sans-serif;color:#222;padding:28px}
    h1{font-size:22px;margin:0 0 4px}.sub{color:#666;margin-bottom:18px}
    .grid{display:grid;grid-template-columns:1fr 1fr;gap:8px 24px;margin:14px 0;padding:14px;border:1px solid #bbb}
    .grid div span{color:#666;display:inline-block;min-width:76px}
    table{width:100%;border-collapse:collapse;margin-top:14px}th,td{border:1px solid #aaa;padding:7px 8px;text-align:left}
    th{background:#f3f5f3}.num{text-align:right}.note{margin-top:18px;color:#555}.sign{margin-top:55px;display:flex;justify-content:space-between}
    @media print{body{padding:0}}
  </style></head><body>
    <h1>供应商发货单</h1>
    <div class="sub">采购单 ${esc(po.no)} · 打印时间 ${esc(dateTime(new Date().toISOString()))}</div>
    <div class="grid">
      <div><span>供应商</span>${esc(po.supplierName || '')}</div>
      <div><span>采购日期</span>${esc(po.date)}</div>
      <div><span>销售单</span>${esc(po.salesNo || sale?.no || '')}</div>
      <div><span>客户</span>${esc(po.customerName || customer?.name || '')}</div>
      <div><span>收件人</span>${esc(contact || '')}</div>
      <div><span>电话</span>${esc(phone || '')}</div>
      <div style="grid-column:1/-1"><span>收货地址</span>${esc(address || '—')}</div>
      ${po.shippingCompany || po.trackingNo ? `<div style="grid-column:1/-1"><span>物流</span>${esc(po.shippingCompany || '')} ${esc(po.trackingNo || '')}</div>` : ''}
    </div>
    <table><thead><tr><th>商品编码</th><th>品名</th><th>规格</th><th class="num">数量</th></tr></thead><tbody>${items || '<tr><td colspan="4">无商品</td></tr>'}</tbody></table>
    <div class="note">请按以上收货信息直接发货给客户。发货后把快递公司和物流单号回填到采购单，系统会自动生成客户包裹。</div>
    <div class="sign"><span>供应商发货人：</span><span>日期：</span></div>
  </body></html>`);
  win.document.close();
  setTimeout(() => { win.focus(); win.print(); }, 300);
}

function printPurchaseShipQueue() {
  const groups = purchaseShipQueueCache || [];
  if (!groups.length) { toast('当前没有待直发采购单', 'warn'); return; }
  const win = window.open('', '_blank', 'width=1100,height=800');
  if (!win) { toast('浏览器拦截了打印窗口，请允许弹窗', 'warn'); return; }
  const body = groups.map((g) => `<h3>${esc(g.supplierName)}（${g.count} 张 · ${qty(g.qty)} 件 · ${money(g.amount)}）</h3>
    <table><thead><tr><th>采购单</th><th>日期</th><th>销售单</th><th>客户</th><th>商品 / 数量</th><th>金额</th></tr></thead><tbody>
    ${g.rows.map((p) => `<tr><td>${esc(p.no)}</td><td>${esc(p.date)}</td><td>${esc(p.salesNo)}</td><td>${esc(p.customerName)}</td><td>${esc(p.itemText)}（${qty(p.qty)} 件）</td><td>${money(p.amount)}</td></tr>`).join('')}
    </tbody></table>`).join('');
  win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>供应商直发队列</title><style>body{font:12px/1.6 "Microsoft YaHei",sans-serif;color:#222;padding:24px}h1{font-size:20px}h3{margin-top:20px;font-size:14px}table{width:100%;border-collapse:collapse;margin-top:6px}th,td{border:1px solid #bbb;padding:6px 8px;text-align:left}th{background:#f3f5f3}@media print{body{padding:0}}</style></head><body><h1>供应商直发队列</h1><p>打印时间：${esc(dateTime(new Date().toISOString()))}</p>${body}</body></html>`);
  win.document.close();
  setTimeout(() => { win.focus(); win.print(); }, 300);
}

export function renderPurchases() {
  setTimeout(loadPurchaseShipQueue, 0);
  const stats = purchaseStatSnapshot();
  const fields = PURCHASE_FILTER_FIELDS.map((f) => {
    if (f.key === 'createdBy') return { ...f, options: purchaseCreators().map((name) => ({ value: name, label: name })) };
    if (f.key === 'supplier') return { ...f, options: suppliers().map((x) => ({ value: x.id, label: `${x.code} · ${x.name}` })) };
    if (f.key === 'customer') return { ...f, options: customers().map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` })) };
    return f;
  });
  const current = getFilterState('purchase-table') || {};
  const activeView = current.audit === 'pending' ? 'audit' : (current.status || 'all');
  const tabs = [
    { view: 'all', label: '全部', count: Number(stats.count) + Number(stats.cancelled || 0) },
    { view: 'audit', label: '待审核', count: stats.auditPending || 0, tone: 'is-audit' },
    { view: 'pending', label: '待下单', count: stats.pending || 0 },
    { view: 'ordered', label: '供应商已发', count: stats.ordered || 0 },
    { view: 'received', label: '已到货', count: stats.received || 0 },
    { view: 'cancelled', label: '已取消', count: stats.cancelled || 0 },
  ].map((t) => `<button class="status-tab ${activeView === t.view ? 'active' : ''} ${t.tone || ''}" data-action="purchase-status-tab" data-view="${t.view}" type="button">${t.label}<span>${t.count}</span></button>`).join('');
  return `<div class="section-stack sp-page">
    <div class="sp-head">
      <div class="sp-head-text"><h2>采购</h2><p>销售下单后按供应商自动生成 · 可改价 / 登记直发 / 付款</p></div>
      <div class="sp-head-actions">
        <button class="btn" data-action="purchase-filter-paid" type="button">${icon('wallet')} 已付款订单</button>
        <button class="btn" data-action="purchase-saved-views" type="button">${icon('search')} 视图</button>
        <button class="btn" data-action="import-purchases" type="button">${icon('upload')} 导入</button>
        <button class="btn" data-action="export-purchases" type="button">${icon('download')} 导出</button>
        <details class="sp-more">
          <summary class="btn ghost" title="更多操作">⋯ 更多</summary>
          <div class="sp-more-panel">
            <button class="sp-more-item" data-nav="#/purchase-returns" type="button">采购退货记录</button>
            <button class="sp-more-item" data-action="purchase-saved-views" type="button">保存的视图</button>
          </div>
        </details>
      </div>
    </div>

    <div class="sp-money">
      <div class="sp-money-cell"><span class="sp-money-k">采购金额</span><span class="sp-money-v" id="purchase-stat-amount">${money(stats.amount)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">待付</span><span class="sp-money-v ${Number(stats.unpaid) > 0 ? 'is-due' : 'is-zero'}" id="purchase-stat-unpaid">${money(stats.unpaid)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">待下单</span><span class="sp-money-v ${stats.pending ? 'is-due' : 'is-zero'}" id="purchase-stat-pending">${stats.pending} <em>张</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">供应商已发</span><span class="sp-money-v ${stats.ordered ? 'is-due' : 'is-zero'}" id="purchase-stat-ordered">${stats.ordered} <em>张</em></span></div>
      <div class="sp-money-note" id="purchase-stat-amount-foot">${stats.count} 张有效采购单</div>
    </div>

    <div class="sp-workbar">
      <div class="sp-tabs" id="purchase-status-tabs">${tabs}</div>
      <div class="sp-workbar-right">
        <button class="sp-tool" data-action="purchase-saved-views" type="button" title="保存的筛选视图">${icon('file')} 视图</button>
        <button class="sp-tool" data-nav="#/purchases/new" type="button" title="新建采购单">${icon('plus')} 新建</button>
      </div>
    </div>

    <div class="sp-filter">${filterBarHTML('purchase-table', fields)}</div>

    <div class="sp-card" id="purchase-list-body"><div class="sp-card-top"><span class="sp-card-meta">正在加载采购单…</span></div></div>
    <div class="batch-bar" id="purchase-batch-bar" hidden>
      <span class="batch-info" id="purchase-batch-info"></span>
      <button class="btn sm" data-action="purchase-batch-audit" type="button">批量审核</button>
      <button class="btn sm" data-action="purchase-batch-price" type="button">批量改价</button>
      <button class="btn sm" data-action="purchase-batch-payment" type="button">批量付款</button>
      <button class="btn sm" data-action="purchase-batch-ship" type="button">${icon('truck')} 批量登记直发</button>
      <button class="btn sm danger" data-action="purchase-batch-delete" type="button">批量删除</button>
    </div>

    <section class="card" id="purchase-ship-queue"><div class="card-body report-note">正在加载供应商直发队列…</div></section>
  </div>`;
}

function statCard(label, value, foot, iconName, tone, action = null, ids = {}) {
  const attrs = action?.preset
    ? `data-action="preset-purchase-filter" data-preset="${esc(action.preset)}"`
    : action?.nav ? `data-nav="${esc(action.nav)}"` : '';
  const tag = attrs ? 'button' : 'div';
  return `<${tag} class="stat-card interactive" ${attrs} type="button">
    <div class="stat-top"><span class="stat-label">${esc(label)}</span><span class="stat-icon ${tone}">${icon(iconName, 17)}</span></div>
    <div class="stat-value"${ids.valueId ? ` id="${ids.valueId}"` : ''}>${value}</div>
    <div class="stat-foot"${ids.footId ? ` id="${ids.footId}"` : ''}>${foot}</div>
  </${tag}>`;
}

/* ============================================================
   采购单表单
   ============================================================ */
export function renderPurchaseForm(route) {
  // 编辑页：app.js 在渲染前已 store.doc('purchases', id) 取回单据并放进 state；这里保持同步渲染
  const po = route.id ? (store.state.purchases || []).find((p) => p.id === route.id) : null;
  if (route.id && !po) return `<div class="section-stack"><div class="card">${emptyState('alert', '采购单不存在或正在加载', '如果刚刷新页面，请稍等片刻再重试；单据已被删除时无法编辑。', '<button class="btn" data-nav="#/purchases" type="button">返回列表</button>')}</div></div>`;
  if (po && !['pending', 'ordered'].includes(po.status)) return `<div class="section-stack"><div class="card">${emptyState('alert', '该采购单当前不能编辑', `状态为「${statusLabel('purchase', po.status) || po.status}」，只有「待下单 / 供应商已发」可以编辑；运费可在详情里单独修改。`, '<button class="btn" data-nav="#/purchases" type="button">返回列表</button>')}</div></div>`;
  const isEdit = Boolean(po);
  const list = suppliers().filter((s) => s.active || s.id === po?.supplierId);
  const linkedSaleId = po?.salesId || route.params?.get('sale') || '';
  const linkedSale = linkedSaleId ? (store.state.sales || []).find((s) => s.id === linkedSaleId) : null;
  // v2.91：slim 下 state.sales 只是稀疏缓存，下拉选项由 loadPurchaseSaleOptions 渲染后异步补齐
  const linkedSales = store.slim
    ? (linkedSale ? [linkedSale] : [])
    : (store.state.sales || []).filter((s) => s.status !== 'cancelled').sort((a, b) => b.date.localeCompare(a.date));
  const linkedSaleMissing = store.slim && Boolean(linkedSaleId) && !linkedSale;
  const initialLines = po?.lines?.length ? po.lines : [{}];
  const initialGoods = po?.goodsAmount ?? initialLines.reduce((sum, l) => sum + (Number(l.amount) || 0), 0);
  // 新建采购（从销售单带入）时，默认使用销售单的实际采购运费；没有则用客户运费
  const initialFreight = po
    ? po.freight
    : (linkedSale ? (Number(linkedSale.freightCost) > 0 ? Number(linkedSale.freightCost) : Number(linkedSale.freight) || 0) : 0);
  const initialAmount = po?.totalAmount || (initialGoods + initialFreight);
  const initialQty = po?.totalQty || 0;
  const initialPaid = Math.min(initialAmount, po?.paid || 0);
  const initialKinds = po?.lines?.length || 0;
  const html = `<form id="purchase-form" data-form="purchase" data-id="${po?.id || ''}" data-expected-at="${po?.updatedAt || ''}" class="order-layout" autocomplete="off">
    ${po && po.createdBy && store.user?.id && po.createdBy !== store.user.id ? `<div class="banner warn" style="margin-bottom:10px">${icon('help')}<div>该采购单由 <strong>${esc(po.createdByName || '其他成员')}</strong> 创建，你正在修改他人单据，保存后会记录本次修改人。</div></div>` : ''}
    ${po && po.autoGenerated && po.salesId ? `<div class="banner info" style="margin-bottom:10px">${icon('help')}<div>这张采购单由销售单自动生成：改<strong>实际单价 / 实际运费</strong>会同步回写销售单成本，商品排行和退货成本也会用实际价。</div></div>` : ''}
    ${po && Number(po.paid) > 0 ? `<div class="banner warn" style="margin-bottom:10px">${icon('help')}<div>该采购单已付款 <strong>${money(po.paid)}</strong> 元；改价后采购金额低于已付款会被拒绝，请先处理付款。</div></div>` : ''}
    <div class="order-main">
      <section class="card">
        <div class="card-head"><div><h3 class="card-title">基本信息</h3><p class="card-sub">向供应商下单，记录采购成本和物流，不进入自有仓库</p></div></div>
        <div class="card-body"><div class="doc-meta">
          <div class="field"><label>采购单号</label><input value="${esc(po?.no || '保存后自动生成')}" readonly /></div>
          <div class="field"><label>下单日期</label><input type="date" id="purchase-date" value="${esc(po?.date || today())}" /></div>
          <div class="field"><label>供应商 <span style="color:var(--danger)">*</span></label><div style="display:flex;gap:6px"><select id="purchase-supplier">${list.length ? `<option value="">请选择供应商</option>${list.map((s) => `<option value="${esc(s.id)}" ${po?.supplierId === s.id ? 'selected' : ''}>${esc(s.code)} · ${esc(s.name)}</option>`).join('')}` : '<option value="">请先新增供应商</option>'}</select><button class="icon-btn" data-action="quick-add-supplier" type="button" title="新增供应商">${icon('plus', 15)}</button></div></div>
          <div class="field"><label>预计到货</label><input type="date" id="purchase-expected" value="${esc(po?.expectedDate || '')}" /></div>
        </div></div>
      </section>

      <section class="card">
        <div class="card-head"><div><h3 class="card-title">关联与备注</h3><p class="card-sub">可以关联到具体销售单，方便追溯这单采购是给哪个客户</p></div></div>
        <div class="card-body"><div class="form-grid cols-2">
          <div class="field"><label>关联销售单</label><div style="display:flex;gap:6px"><select id="purchase-sales"><option value="">不关联</option>${linkedSales.map((s) => `<option value="${esc(s.id)}" ${linkedSaleId === s.id ? 'selected' : ''}>${esc(s.no)} · ${esc(s.customerName)} · ${money(s.totalAmount)}</option>`).join('')}${linkedSaleMissing ? `<option value="${esc(linkedSaleId)}" selected>已选销售单（正在加载…）</option>` : ''}</select><button class="btn sm" data-action="fill-purchase-from-sale" type="button" title="把销售单商品带入">重新带入</button></div><span class="hint">选择销售单后会自动带入商品和数量</span></div>
          <div class="field"><label>备注</label><input id="purchase-note" value="${esc(po?.note || '')}" placeholder="定制要求、发票、发货方式" maxlength="500" /></div>
        </div></div>
      </section>

      <section class="card lines-card">
        <div class="card-head"><div><h3 class="card-title">采购明细</h3><p class="card-sub">输入编码或名称带出默认采购价</p></div><div class="btn-row"><button class="btn sm" data-action="copy-last-purchase" type="button">${icon('clipboard')} 复制上一张</button><button class="btn sm" data-action="open-purchase-picker" type="button">${icon('search')} 选择商品</button><button class="btn sm" data-action="add-purchase-line" type="button">${icon('plus')} 添加行</button></div></div>
        <div class="table-wrap"><table class="line-table"><thead><tr><th class="col-idx">#</th><th class="col-code">商品编码</th><th class="col-name">品名 / 规格</th><th class="col-price">采购价</th><th class="col-qty">数量</th><th class="col-amount">金额</th><th class="col-action"></th></tr></thead><tbody id="purchase-lines">${initialLines.map((l, i) => purchaseLineHTML(l, i + 1)).join('')}</tbody></table></div>
        <div class="line-actions"><button class="btn sm ghost" data-action="add-purchase-line" type="button">${icon('plus')} 添加一行</button></div>
        <datalist id="purchase-product-codes">${products().map((p) => `<option value="${esc(p.code)}">${esc(p.name)}</option>`).join('')}</datalist>
        <datalist id="purchase-product-names">${products().map((p) => `<option value="${esc(p.name)}">${esc(p.code)}</option>`).join('')}</datalist>
      </section>
    </div>
    <aside class="order-summary">
      <section class="card summary-card">
        <div class="summary-head"><h3>本单汇总</h3><p>采购成本与付款</p></div>
        <div class="summary-body">
          <div class="total-qty-line"><span>数量合计</span><strong id="purchase-sum-qty">${qty(initialQty)}</strong></div>
          <div class="summary-row"><span>商品种类</span><strong id="purchase-sum-kinds">${initialKinds} 种</strong></div>
          <div class="summary-row"><span>商品金额</span><strong id="purchase-sum-goods">${money(initialGoods)}</strong></div>
          <div class="field" style="margin-top:6px"><label>实际采购运费（成本）</label><input id="purchase-freight" type="number" min="0" step="0.01" value="${Number(initialFreight).toFixed(2)}" /><span class="hint">计入采购金额；从销售单带入时默认为销售单的实际采购运费，可改</span></div>
          <div class="summary-total"><span>采购金额</span><strong id="purchase-sum-amount">${money(initialAmount)}</strong></div>
          ${isEdit
    ? `<div class="summary-row"><span>已付款</span><strong>${money(po.paid)}</strong></div>
          <div class="summary-row"><span>待付款</span><strong id="purchase-sum-unpaid">${money(initialAmount - initialPaid)}</strong></div>
          <div class="summary-note muted" style="font-size:11px">付款改为按流水记录，请在详情里「记付款」；编辑页不再直接改付款。</div>`
    : `<div class="field" style="margin-top:6px"><label>首期付款（选填）</label><input id="purchase-paid" type="number" min="0" step="0.01" value="${Number(initialPaid).toFixed(2)}" /><span class="hint">下单时已付的订金，可留空</span></div>
          <div class="summary-row"><span>待付款</span><strong id="purchase-sum-unpaid">${money(initialAmount - initialPaid)}</strong></div>`}
          <div class="summary-note">保存后自动进入「待下单」。下单、供应商发货、到货都可以在详情里更新。</div>
        </div>
      </section>
    </aside>
  </form>`;
  // v2.91：slim 下不再用整库 sales 渲染下拉，渲染完再异步补「最近 200 张」的选项，不阻塞首屏
  if (store.slim) setTimeout(loadPurchaseSaleOptions, 0);
  // 统一单据页模板：页头 + 正文 + 底部操作条（和销售单新建页同一套骨架）
  return docPageHTML({
    title: isEdit ? `编辑 ${po?.no || '采购单'}` : '新建采购单',
    badge: `<span class="badge ${po ? PURCHASE_STATUS[po.status]?.tone : 'amber'}">${po ? statusLabel('purchase', po.status) : '待下单'}</span>`,
    subtitle: `${esc(po?.supplierName || linkedSale?.supplierName || '未选供应商')} · ${esc(po?.date || today())} · 制单 ${esc(store.user?.name || '—')}`,
    backHref: '#/purchases',
    body: html,
    footer: `<button class="btn ghost" data-nav="#/purchases" type="button">取消</button>
      <span class="sp-doc-foot-spacer"></span>
      <button class="btn" data-action="save-purchase-print" type="button">${icon('printer')} 保存并打印</button>
      <button class="btn primary" data-action="save-purchase" type="button">${icon('check')} ${isEdit ? '保存修改' : '保存采购单'}</button>`,
    className: 'sp-doc-form',
    scrollBody: false,
  });
}

/**
 * v2.91：slim 下补「关联销售单」下拉的选项（最近 200 张）。
 * 只取列表字段，选中的销售单再按需 store.doc 取明细；失败就保留「不关联」，不影响手工填单。
 */
async function loadPurchaseSaleOptions() {
  const select = document.querySelector('#purchase-sales');
  if (!select || !store.slim) return;
  const form = select.closest('#purchase-form');
  const selected = select.value;
  try {
    const response = await fetch('/api/sales/page?page=1&size=200', { credentials: 'same-origin', cache: 'no-store' });
    if (response.status === 404 || response.status === 405) throw new Error('服务端版本过旧（缺少 /api/sales/page）');
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || '关联销售单加载失败');
    const rows = data.rows || [];
    const options = rows.map((s) => `<option value="${esc(s.id)}">${esc(s.no)} · ${esc(s.customerName || '')} · ${money(s.totalAmount)}</option>`);
    // 已经选中的销售单不在最近 200 张里（例如从销售单「新建采购」带过来）时补一条，避免保存时丢掉关联
    if (selected && !rows.some((s) => s.id === selected)) {
      const sale = await store.doc('sales', selected).catch(() => null);
      const label = sale ? `${sale.no} · ${sale.customerName || ''} · ${money(sale.totalAmount)}` : '已选销售单';
      options.unshift(`<option value="${esc(selected)}">${esc(label)}</option>`);
    }
    select.innerHTML = `<option value="">不关联</option>${options.join('')}`;
    select.value = selected || '';
    // 新建采购（从销售单带入）时，运费默认取销售单的实际采购运费；编辑页保持单据原值
    if (!form?.dataset.id) await fillFreightFromLinkedSale(form, select.value);
  } catch { /* 接口失败：下拉里仍有「不关联」，不影响手工填单 */ }
}

/** slim 下渲染时还没拿到关联销售单，这里补一次「实际采购运费」默认值（仅新建、且用户还没填时） */
async function fillFreightFromLinkedSale(form, saleId) {
  if (!form || !saleId) return;
  const input = form.querySelector('#purchase-freight');
  if (!input || Number(input.value) > 0) return;
  const sale = await store.doc('sales', saleId).catch(() => null);
  if (!sale) return;
  const suggested = Number(sale.freightCost) > 0 ? Number(sale.freightCost) : Number(sale.freight) || 0;
  if (suggested > 0 && !Number(input.value)) {
    input.value = suggested.toFixed(2);
    input.dataset.autoFreight = '1';
    // 多标签时别的采购单可能已切到前台：只重算仍挂在页面上的这张表单
    if (form.isConnected) recalcPurchase();
  }
}

function purchaseLineHTML(line, index) {
  const p = line.productId ? store.state.products.find((x) => x.id === line.productId) : null;
  const cost = line.cost ?? p?.costPrice ?? '';
  return `<tr data-product-id="${p ? esc(p.id) : ''}">
    <td class="col-idx row-index">${index}</td>
    <td class="col-code"><input class="purchase-line-code" list="purchase-product-codes" value="${esc(line.code || p?.code || '')}" placeholder="输入编码" maxlength="60" /><div class="line-hint" hidden></div></td>
    <td class="col-name"><input class="purchase-line-name" list="purchase-product-names" value="${esc(line.name || p?.name || '')}" placeholder="品名" maxlength="120" /></td>
    <td class="col-price"><input class="purchase-line-price input-money" type="number" min="0" step="0.01" value="${cost === '' ? '' : Number(cost).toFixed(2)}" /></td>
    <td class="col-qty"><input class="purchase-line-qty input-qty" type="number" min="0.001" step="0.001" value="${line.qty ?? 1}" /></td>
    <td class="col-amount purchase-line-amount">${money(line.amount || 0)}</td>
    <td class="col-action"><button class="icon-btn sm danger" data-action="remove-purchase-line" type="button" title="删除">${icon('trash', 14)}</button></td>
  </tr>`;
}

function purchaseForm() { return document.querySelector('#purchase-form'); }
function purchaseRows() { return [...(purchaseForm()?.querySelectorAll('#purchase-lines tr') || [])]; }

function applyProductToPurchaseRow(row, product, source = 'code') {
  const previous = row.dataset.productId;
  row.dataset.productId = product.id;
  if (source === 'code') row.querySelector('.purchase-line-code').value = product.code;
  if (source === 'name' || !row.querySelector('.purchase-line-name').value.trim()) row.querySelector('.purchase-line-name').value = product.name;
  if (previous !== product.id || !row.querySelector('.purchase-line-price').value) {
    row.querySelector('.purchase-line-price').value = Number(product.costPrice).toFixed(2);
  }
  recalcPurchase();
}
function handlePurchaseCode(input) {
  const row = input.closest('tr');
  const code = input.value.trim();
  const product = findProductByCode(code);
  if (product) { applyProductToPurchaseRow(row, product, 'code'); row.querySelector('.line-hint').hidden = true; return; }
  row.dataset.productId = '';
  const hint = row.querySelector('.line-hint');
  hint.textContent = code ? '未找到该编码' : '';
  hint.hidden = !code;
  recalcPurchase();
}
function handlePurchaseName(input) {
  const row = input.closest('tr');
  if (row.dataset.productId) return;
  const product = findProductByName(input.value);
  if (product) { applyProductToPurchaseRow(row, product, 'name'); row.querySelector('.line-hint').hidden = true; }
}
function recalcPurchase() {
  const form = purchaseForm();
  if (!form) return;
  let qtySum = 0, amount = 0;
  const ids = new Set();
  for (const row of purchaseRows()) {
    const q = Number(row.querySelector('.purchase-line-qty').value) || 0;
    const cost = Number(row.querySelector('.purchase-line-price').value) || 0;
    qtySum += q;
    amount += Math.round(q * cost * 100) / 100;
    if (row.dataset.productId) ids.add(row.dataset.productId);
    row.querySelector('.purchase-line-amount').textContent = money(q * cost);
  }
  const freight = Math.max(0, Number(form.querySelector('#purchase-freight')?.value) || 0);
  const total = amount + freight;
  const paidEl = form.querySelector('#purchase-paid');
  const editPo = form.dataset.id ? (store.state.purchases || []).find((p) => p.id === form.dataset.id) : null;
  const paid = paidEl ? Math.min(total, Math.max(0, Number(paidEl.value) || 0)) : (editPo?.paid || 0);
  document.querySelector('#purchase-sum-qty').textContent = qty(qtySum);
  document.querySelector('#purchase-sum-kinds').textContent = `${ids.size} 种`;
  document.querySelector('#purchase-sum-goods').textContent = money(amount);
  document.querySelector('#purchase-sum-amount').textContent = money(total);
  document.querySelector('#purchase-sum-unpaid').textContent = money(Math.max(0, total - paid));
}
function addPurchaseLine(focus = true) {
  const body = purchaseForm()?.querySelector('#purchase-lines');
  if (!body) return;
  body.insertAdjacentHTML('beforeend', purchaseLineHTML({}, body.querySelectorAll('tr').length + 1));
  renumberPurchase();
  recalcPurchase();
  if (focus) body.lastElementChild.querySelector('.purchase-line-code').focus();
}
function renumberPurchase() { purchaseRows().forEach((row, i) => { row.querySelector('.row-index').textContent = i + 1; }); }
function removePurchaseLine(row) {
  const body = purchaseForm()?.querySelector('#purchase-lines');
  if (!body) return;
  if (body.querySelectorAll('tr').length <= 1) {
    row.querySelector('.purchase-line-code').value = '';
    row.querySelector('.purchase-line-name').value = '';
    row.querySelector('.purchase-line-price').value = '';
    row.querySelector('.purchase-line-qty').value = '1';
    row.dataset.productId = '';
    row.querySelector('.purchase-line-amount').textContent = money(0);
    recalcPurchase();
    return;
  }
  row.remove(); renumberPurchase(); recalcPurchase();
}
function collectPurchase() {
  const form = purchaseForm();
  if (!form) return null;
  const lines = [];
  for (const row of purchaseRows()) {
    const code = row.querySelector('.purchase-line-code').value.trim();
    const name = row.querySelector('.purchase-line-name').value.trim();
    let productId = row.dataset.productId;
    if (!productId && (code || name)) {
      const p = findProductByCode(code) || findProductByName(name);
      productId = p?.id || '';
    }
    if (!productId && !code && !name) continue;
    lines.push({ productId, code, name, cost: Number(row.querySelector('.purchase-line-price').value) || 0, qty: Number(row.querySelector('.purchase-line-qty').value) || 0 });
  }
  return {
    supplierId: form.querySelector('#purchase-supplier').value,
    date: form.querySelector('#purchase-date').value,
    expectedDate: form.querySelector('#purchase-expected').value,
    salesId: form.querySelector('#purchase-sales').value,
    note: form.querySelector('#purchase-note').value,
    freight: Number(form.querySelector('#purchase-freight')?.value) || 0,
    paid: Number(form.querySelector('#purchase-paid')?.value) || 0,
    expectedUpdatedAt: form.dataset.expectedAt || '',
    lines,
  };
}
function validatePurchase(input) {
  if (!input.supplierId) return '请选择供应商';
  if (!input.lines.length) return '请至少添加一个商品';
  for (let i = 0; i < input.lines.length; i += 1) {
    if (!input.lines[i].productId) return `第 ${i + 1} 行商品没有匹配`;
    if (!(input.lines[i].qty > 0)) return `第 ${i + 1} 行数量必须大于 0`;
    if (input.lines[i].cost < 0) return `第 ${i + 1} 行采购价不能为负数`;
  }
  return '';
}
async function savePurchase(print) {
  const form = purchaseForm();
  if (!form) return;
  const input = collectPurchase();
  const error = validatePurchase(input);
  if (error) { toast(error, 'error', 4500); return; }
  const id = form.dataset.id;
  // 登录瘦身后 state.purchases 是稀疏缓存，但 store.action 的增量会把新建/修改的单据并进来，
  // 所以保存后用「保存前 id 集合」找新增；找不到（saved 为空）就跳过打印，不报错。
  const before = new Set((store.state.purchases || []).map((p) => p.id));
  const buttons = [...form.querySelectorAll('[data-action="save-purchase"], [data-action="save-purchase-print"]')];
  buttons.forEach((b) => { b.disabled = true; });
  try {
    await store.action(id ? 'purchase.update' : 'purchase.create', id ? { id, input } : { input });
    const docs = store.state.purchases || [];
    const saved = id ? docs.find((p) => p.id === id) : [...docs].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).find((p) => !before.has(p.id));
    toast(id ? '采购单已更新' : '采购单已创建');
    appHooks.navigate('#/purchases', true);
    if (print && saved) setTimeout(() => printPurchase(saved.id), 350);
  } catch (err) { setFormError(form, err.message); toast(err.message, 'error', 5000); }
  finally { buttons.forEach((b) => { b.disabled = false; }); }
}

/* ============================================================
   商品选择 / 供应商快捷新增
   ============================================================ */
async function fillPurchaseFromSale() {
  const saleId = document.querySelector('#purchase-sales')?.value;
  if (!saleId) { toast('请先选择关联销售单', 'warn'); return; }
  // 瘦身后下拉选项来自 /api/sales/page（只有列表字段），带入商品前按需取回完整销售单
  const sale = await store.doc('sales', saleId).catch(() => null);
  if (!sale) { toast('销售单不存在或已被删除', 'warn'); return; }
  const existing = new Set(purchaseRows().map((r) => r.dataset.productId).filter(Boolean));
  let added = 0;
  for (const line of sale.lines) {
    if (existing.has(line.productId)) continue;
    const product = store.state.products.find((p) => p.id === line.productId);
    if (!product) continue;
    let row = purchaseRows().find((r) => !r.dataset.productId && !r.querySelector('.purchase-line-code').value.trim() && !r.querySelector('.purchase-line-name').value.trim());
    if (!row) { addPurchaseLine(false); row = purchaseRows().at(-1); }
    applyProductToPurchaseRow(row, product, 'code');
    row.querySelector('.purchase-line-qty').value = String(line.qty);
    added += 1;
  }
  const supplierSelect = document.querySelector('#purchase-supplier');
  if (!supplierSelect.value) {
    const supplierIds = [...new Set(sale.lines.map((l) => store.state.products.find((p) => p.id === l.productId)?.supplierId).filter(Boolean))];
    if (supplierIds.length === 1) supplierSelect.value = supplierIds[0];
  }
  const freightInput = document.querySelector('#purchase-freight');
  if (freightInput && !Number(freightInput.value)) {
    const suggested = Number(sale.freightCost) > 0 ? Number(sale.freightCost) : Number(sale.freight);
    if (suggested > 0) {
      freightInput.value = suggested.toFixed(2);
      freightInput.dataset.autoFreight = '1';
    }
  }
  recalcPurchase();
  const suppliersInSale = new Set(sale.lines.map((l) => store.state.products.find((p) => p.id === l.productId)?.supplierId).filter(Boolean));
  toast(added ? `已带入 ${added} 个商品${suppliersInSale.size > 1 ? '，涉及多个供应商，请核对' : ''}` : '销售单商品已全部在采购单中', added ? 'success' : 'warn');
}

/** 复制上一张采购单的商品明细，常用的固定组合不用每次重录 */
async function copyLastPurchase() {
  const form = purchaseForm();
  if (!form) return;
  const currentId = form.dataset.id;
  let last = null;
  if (store.slim) {
    // 瘦身后 state.purchases 是稀疏缓存：先问分页接口要最近几张，再按 id 取明细
    try {
      const response = await fetch('/api/purchases/page?page=1&size=5', { credentials: 'same-origin', cache: 'no-store' });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || '采购单加载失败');
      const row = (data.rows || []).find((r) => r.id !== currentId && r.status !== 'cancelled') || null;
      if (row) last = await store.doc('purchases', row.id);
    } catch (error) {
      toast(error.message || '获取上一张采购单失败', 'error', 4500);
      return;
    }
  } else {
    last = [...(store.state.purchases || [])]
      .filter((p) => p.id !== currentId && p.status !== 'cancelled')
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] || null;
  }
  if (!last) { toast('还没有可复制的历史采购单', 'warn'); return; }
  const supplierSelect = document.querySelector('#purchase-supplier');
  if (!supplierSelect.value) {
    supplierSelect.value = last.supplierId;
    supplierSelect.dispatchEvent(new Event('change', { bubbles: true }));
  }
  let added = 0;
  for (const line of last.lines) {
    const product = store.state.products.find((p) => p.id === line.productId);
    if (!product) continue;
    let row = purchaseRows().find((r) => !r.dataset.productId && !r.querySelector('.purchase-line-code').value.trim() && !r.querySelector('.purchase-line-name').value.trim());
    if (!row) { addPurchaseLine(false); row = purchaseRows().at(-1); }
    applyProductToPurchaseRow(row, product, 'code');
    row.querySelector('.purchase-line-qty').value = String(line.qty);
    row.querySelector('.purchase-line-price').value = Number(line.cost).toFixed(2);
    added += 1;
  }
  recalcPurchase();
  toast(added ? `已复制上一张采购单 ${last.no} 的 ${added} 个商品` : '上一张采购单没有可用商品', added ? 'success' : 'warn');
}

function openPurchaseProductPicker() {
  const list = products();
  if (!list.length) { toast('还没有商品，请先在商品库新增', 'warn'); return; }
  openModal({
    title: '选择商品', subtitle: '勾选后加入采购单', size: 'lg',
    body: `<div class="picker-search">${icon('search')}<input id="purchase-picker-search" placeholder="搜索编码或品名…" /></div><div class="picker-list" id="purchase-picker-list">${list.map((p) => `<button class="picker-item" data-purchase-picker-id="${esc(p.id)}" data-picker-search="${esc(`${p.code} ${p.name} ${p.spec}`.toLowerCase())}" type="button"><span class="picker-check">${icon('check', 12)}</span><span class="picker-main"><span class="picker-name">${esc(p.name)}</span><span class="picker-meta">${esc(p.code)}${p.spec ? ` · ${esc(p.spec)}` : ''}</span></span><span class="picker-nums"><strong>${money(p.costPrice)}</strong>采购价</span></button>`).join('')}</div>`,
    footer: `<span class="left card-sub" id="purchase-picker-count">已选 0 个</span><button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" data-action="confirm-purchase-picker" type="button" id="purchase-picker-confirm" disabled>加入单据</button>`,
  });
}
function togglePurchasePicker(button) {
  button.classList.toggle('selected');
  const count = document.querySelectorAll('#purchase-picker-list .picker-item.selected').length;
  const label = document.querySelector('#purchase-picker-count');
  const confirm = document.querySelector('#purchase-picker-confirm');
  if (label) label.textContent = `已选 ${count} 个`;
  if (confirm) confirm.disabled = count === 0;
}
function confirmPurchasePicker() {
  const selected = [...document.querySelectorAll('#purchase-picker-list .picker-item.selected')].map((el) => el.dataset.purchasePickerId);
  const form = purchaseForm();
  if (!form) { closeModal(); return; }
  const existing = new Set(purchaseRows().map((r) => r.dataset.productId).filter(Boolean));
  let added = 0;
  for (const id of selected) {
    if (existing.has(id)) continue;
    const product = store.state.products.find((p) => p.id === id);
    if (!product) continue;
    let row = purchaseRows().find((r) => !r.dataset.productId && !r.querySelector('.purchase-line-code').value.trim() && !r.querySelector('.purchase-line-name').value.trim());
    if (!row) { addPurchaseLine(false); row = purchaseRows().at(-1); }
    applyProductToPurchaseRow(row, product, 'code');
    row.querySelector('.purchase-line-qty').value = '1';
    added += 1;
  }
  closeModal();
  recalcPurchase();
  toast(added ? `已加入 ${added} 个商品` : '所选商品已在单据中', added ? 'success' : 'warn');
}
function quickAddSupplier() {
  openSupplierForm('', (supplier) => {
    if (!supplier) return;
    const select = document.querySelector('#purchase-supplier');
    if (!select) return;
    const option = document.createElement('option');
    option.value = supplier.id;
    option.textContent = `${supplier.code} · ${supplier.name}`;
    select.appendChild(option);
    select.value = supplier.id;
    toast('供应商已新增并选中');
  });
}

/* ============================================================
   采购单详情
   ============================================================ */
/**
 * 一键发货弹窗要显示「已有几个待发货包裹」：slim 下采购单只带关联销售单、不带包裹，
 * 这里按销售单单独查一次（/api/doc?kind=sales&with=1 会带 packages）；查不到就退回本地缓存。
 */
async function pendingPackagesOfSale(sale) {
  const local = (store.state.packages || []).filter((p) => p.salesOrderId === sale.id && p.status === 'pending');
  if (!store.slim) return local;
  try {
    const response = await fetch(`/api/doc?kind=sales&id=${encodeURIComponent(sale.id)}&with=1`, { credentials: 'same-origin', cache: 'no-store' });
    const data = await response.json();
    if (response.ok && data.ok) return (data.related?.packages || []).filter((p) => p.status === 'pending');
  } catch { /* 忽略：拿不到就按本地缓存展示，实际发货由服务端处理 */ }
  return local;
}

async function openPurchaseShip(id) {
  const po = await loadPurchaseDoc(id);
  if (!po) { toast('采购单不存在或已被删除', 'warn'); return; }
  const sale = (store.state.sales || []).find((s) => s.id === po.salesId);
  if (!sale) {
    toast('采购单没有关联销售单，不能一键发货', 'warn');
    return;
  }
  const customer = store.state.customers.find((c) => c.id === sale.customerId || c.id === po.customerId);
  const address = sale.address || customer?.address || '';
  const pending = await pendingPackagesOfSale(sale);
  const remaining = (sale.lines || [])
    .filter((line) => (po.lines || []).some((l) => l.productId === line.productId))
    .reduce((sum, line) => sum + Number(line.remainingQty || 0), 0);
  openModal({
    title: '登记供应商直发',
    subtitle: `${po.no} · ${po.supplierName} · 供应商 → 客户`,
    size: 'md',
    body: `<form id="purchase-ship-form" data-form="purchase-ship" data-id="${esc(id)}">
      <div class="banner info">${icon('help')}<div>供应商直接把货发给客户：填供应商快递公司和单号。保存后会自动生成/更新客户包裹、写入客户物流，并把销售单置为已发货。</div></div>
      <div class="report-note">关联销售单 ${esc(sale.no)} · ${esc(sale.customerName)}${address ? ` · ${esc(address)}` : ''}</div>
      <div class="form-grid cols-2">
        <div class="field"><label>供应商快递公司 <span style="color:var(--danger)">*</span></label><input name="expressCompany" placeholder="顺丰 / 京东 / 德邦" maxlength="60" required /></div>
        <div class="field"><label>供应商物流单号 <span style="color:var(--danger)">*</span></label><input name="expressNo" placeholder="必填" maxlength="80" required /></div>
      </div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="purchase-ship-form">${icon('truck')} 保存供应商直发</button>`,
    onOpen: () => document.querySelector('#purchase-ship-form [name="expressCompany"]')?.focus(),
  });
}

function bindPurchaseDetailTabs() {
  const root = document.querySelector('.modal.drawer');
  if (!root) return;
  const buttons = [...root.querySelectorAll('[data-purchase-tab]')];
  const groups = [...root.querySelectorAll('[data-purchase-group]')];
  const show = (key) => {
    groups.forEach((el) => { el.hidden = el.dataset.purchaseGroup !== key; });
    buttons.forEach((btn) => btn.classList.toggle('active', btn.dataset.purchaseTab === key));
  };
  buttons.forEach((btn) => btn.addEventListener('click', () => show(btn.dataset.purchaseTab)));
  show('overview');
}

/** 采购单详情的全部内容（同步构建）：抽屉和整页共用同一份 */
function purchaseDetailParts(po, risk = null) {
  const id = po.id;
  // 优先用采购单上快照的风险（生成时就算好），没有再退回外部传入的异步结果
  const riskText = risk?.text
    || (po.riskBelowCost
      ? `关联订单 ${po.salesNo || ''} 的售价低于成本${Number(po.riskProfit) < -0.005 ? `，整单毛利 ${money(po.riskProfit)}` : ''}`
      : (Number(po.riskProfit || 0) < -0.005 ? `关联订单 ${po.salesNo || ''} 整单毛利 ${money(po.riskProfit)}` : ''));
  const pay = purchasePaymentStatus(po.totalAmount, po.paid);
  const customer = purchaseCustomer(po);
  const balance = purchaseBalance(po);
  const poPackages = (store.state.packages || []).filter((p) => p.purchaseId === po.id || (po.salesId && p.salesOrderId === po.salesId && p.supplierId === po.supplierId));
  const nextButtons = (PURCHASE_STATUS[po.status]?.next || []).filter((status) => !PURCHASE_STATUS[status]?.legacy).map((status) => {
    if (status === 'cancelled') return `<button class="btn danger" data-action="purchase-status" data-id="${esc(id)}" data-status="cancelled" type="button">${icon('rotate')} 取消</button>`;
    return `<button class="btn ${status === 'received' ? 'primary' : ''}" data-action="purchase-status" data-id="${esc(id)}" data-status="${status}" type="button">${icon('arrowRight')} 转为${PURCHASE_STATUS[status].label}</button>`;
  }).join('');
  return {
    subtitle: `${po.no} · ${po.date}`,
    body: `<div class="detail-topline">
      <div class="detail-pill"><span>采购状态</span>${statusBadge('purchase', po.status)}</div>
      <div class="detail-pill"><span>付款</span>${paymentBadge(po.totalAmount, po.paid, true)} <strong>${money(po.paid)}</strong> / ${money(po.totalAmount)}</div>
      <div class="detail-pill"><span>待付</span><strong class="${pay.unpaid ? 'delta-minus' : ''}">${money(pay.unpaid)}</strong></div>
      ${po.paid > po.totalAmount + 0.005 ? `<div class="detail-pill"><span>供应商应退/预付</span><strong class="delta-plus">${money(po.paid - po.totalAmount)}</strong></div>` : ''}
      <div class="detail-pill"><span>实际采购运费</span><strong>${money(po.freight)}</strong>${po.freightAuto ? '<span class="muted"> · 自动带入</span>' : ''}
        <button class="link-btn" data-action="edit-purchase-freight" data-id="${esc(id)}" type="button">修改</button></div>
      ${Number(po.returnedQty) > 0 ? `<div class="detail-pill"><span>已退供应商</span><strong>${qty(po.returnedQty)} 件 · ${money(po.returnedGoodsAmount + po.returnedFreight)}</strong></div>` : ''}
      ${po.shippingCompany || po.trackingNo ? `<div class="detail-pill"><span>供应商物流</span><strong>${esc(po.shippingCompany || '—')} ${esc(po.trackingNo || '')}</strong></div>` : ''}
      <div class="detail-pill"><span>客户</span><strong>${esc(po.customerName || customer?.name || '—')}</strong>${customer ? `<span class="muted"> · 余额 ${money(balance)}</span>` : ''}</div>
      <div class="detail-pill"><span>关联销售单</span><strong class="code-text">${esc(po.salesNo || '—')}</strong>${po.orderGroupNo ? `<span class="muted"> · ${esc(po.orderGroupNo)}</span>` : ''}</div>
      <div class="detail-pill"><span>制单</span><strong>${esc(po.createdByName || '—')}</strong></div>
    </div>
    <div class="detail-tabs" id="purchase-detail-tabs">
      <button data-purchase-tab="overview" type="button">概览</button>
      <button data-purchase-tab="upstream" type="button">上游销售单</button>
      <button data-purchase-tab="downstream" type="button">下游包裹 / 付款</button>
      <button data-purchase-tab="returns" type="button">退货</button>
      <button data-purchase-tab="log" type="button">日志</button>
    </div>
    <div data-purchase-group="overview">
    ${riskText ? `<div class="banner danger" style="margin:10px 0"><div><strong>负毛利提醒：</strong>${esc(riskText)}。请先核对销售单价，再决定是否付款。</div></div>` : ''}
    ${po.auditStatus === 'pending' ? `<div class="banner danger" style="margin:10px 0"><div><strong>待审核：</strong>${esc((po.auditReasons || []).join('；'))}<br/>采购单可以继续付款，但建议先确认价格。</div>
      ${store.user?.role === 'admin' ? `<button class="btn sm" data-action="purchase-audit" data-id="${esc(id)}" type="button">审核通过</button>` : ''}
    </div>` : ''}
    ${purchaseDocumentHTML(po, store.state.settings, { internal: true })}
    </div>
    <div data-purchase-group="upstream" hidden>
      <div class="linked-box">
        <div class="linked-head"><strong>上游销售单</strong><span class="muted">采购需求来源</span></div>
        ${po.salesId ? `<div class="detail-info-grid">
          <div class="info-row"><span>销售单</span><button class="link-btn code-text" data-action="view-sale" data-id="${esc(po.salesId)}" type="button">${esc(po.salesNo || '—')}</button></div>
          <div class="info-row"><span>订单组</span><strong class="mono">${esc(po.orderGroupNo || '—')}</strong></div>
          <div class="info-row"><span>客户</span><strong>${esc(po.customerName || customer?.name || '—')}</strong></div>
          <div class="info-row"><span>履约子单</span><strong class="mono">${esc(po.fulfillmentNo || '—')}</strong></div>
        </div>` : '<div class="report-note">这张采购单没有关联销售单。</div>'}
      </div>
    </div>
    <div data-purchase-group="downstream" hidden>
    <div class="linked-box">
      <div class="linked-head"><strong>下游包裹（${poPackages.length} 个）</strong><span class="muted">供应商直发到客户</span></div>
      ${poPackages.length ? poPackages.map((pkg) => `<div class="payment-row">
        <button class="link-btn code-text" data-action="package-detail" data-id="${esc(pkg.id)}" type="button">${esc(pkg.no)}</button>
        <span class="badge ${pkg.status === 'signed' ? 'green' : pkg.status === 'shipped' ? 'blue' : 'amber'}">${esc({ pending: '待发', shipped: '已发', signed: '已签', exception: '异常', void: '已作废' }[pkg.status] || pkg.status)}</span>
        <span class="mono">${esc(pkg.expressNo || '—')}</span>
        <span class="payment-note">${esc(pkg.receiver || '')} ${esc(pkg.phone || '')}</span>
      </div>`).join('') : '<div class="report-note">还没有生成包裹。登记供应商直发后会自动生成。</div>'}
    </div>
    <div class="linked-box">
      <div class="linked-head"><strong>付款记录（${(po.payments || []).length} 笔）</strong>
        ${pay.unpaid > 0 ? `<button class="link-btn" data-action="purchase-payment" data-id="${esc(id)}" type="button">+ 记一笔付款</button>` : '<span class="badge green">已付清</span>'}
      </div>
      ${(po.payments || []).length ? [...po.payments].sort((a, b) => String(b.date + b.at).localeCompare(String(a.date + a.at))).map((p) => `<div class="payment-row">
        <span class="mono">${esc(p.date)}</span>
        <span class="badge gray">${esc(p.method)}</span>
        <strong>${money(p.amount)}</strong>
        <span class="payment-note">${esc(p.note || '')}${p.by ? ` · ${esc(p.by)}` : ''}</span>
        <button class="icon-btn sm danger" type="button" data-action="remove-purchase-payment" data-id="${esc(id)}" data-payment-id="${esc(p.id)}" data-amount="${esc(p.amount.toFixed(2))}" data-date="${esc(p.date)}" title="删除这笔">${icon('trash', 13)}</button>
      </div>`).join('') : '<div class="report-note">还没有付款记录。付给供应商后在这里记一笔，累计金额会自动汇总。</div>'}
    </div>
    </div>
    <div data-purchase-group="returns" hidden>
    ${(po.returns || []).length ? `<div class="linked-box">
      <div class="linked-head"><strong>采购退货记录（${po.returns.length} 条）</strong><span class="muted">退回供应商，冲减采购成本</span></div>
      ${[...po.returns].sort((a, b) => String(b.date + b.at).localeCompare(String(a.date + a.at))).map((r) => { const st = r.status || 'approved'; const tone = st === 'pending' ? 'amber' : st === 'rejected' ? 'red' : 'green'; const label = st === 'pending' ? '待审批' : st === 'rejected' ? '已驳回' : '已通过'; return `<div class="payment-row">
        <span class="mono">${esc(r.no)}</span><span class="muted">${esc(r.date)}</span>
        <strong>${money(r.amount)}</strong>
        <span class="payment-note">${(r.items || []).map((i) => `${esc(i.name)}×${qty(i.qty)}`).join('、')}${r.freight ? ` · 退运费 ${money(r.freight)}` : ''}${r.reason ? ` · ${esc(r.reason)}` : ''}</span>
        <span class="badge ${tone}">${label}</span>
        ${st === 'pending' && store.user?.role === 'admin' ? `<button class="btn sm" data-action="purchase-return-approve" data-id="${esc(po.id)}" data-return-id="${esc(r.id)}" type="button">通过</button><button class="btn sm danger" data-action="purchase-return-reject" data-id="${esc(po.id)}" data-return-id="${esc(r.id)}" type="button">驳回</button>` : ''}
      </div>`; }).join('')}
    </div>` : ''}
    </div>
    <div data-purchase-group="log" hidden>
    ${(po.priceHistory || []).length ? `<div class="linked-box">
      <div class="linked-head"><strong>改价记录（${po.priceHistory.length} 条）</strong><span class="muted">最近 10 条</span></div>
      ${[...po.priceHistory].slice(-10).reverse().map((h) => `<div class="payment-row">
        <span class="mono">${esc(dateTime(h.at))}</span>
        <span>${esc(h.name || h.code || '')}</span>
        <strong>${money(h.from)} → ${money(h.to)}</strong>
        <span class="payment-note">${esc(h.byName || '')}</span>
      </div>`).join('')}
    </div>` : ''}
    <div class="audit-mini">最近更新：${esc(po.updatedByName || po.createdByName || '')} · ${esc(dateTime(po.updatedAt))}</div>
    </div>`,
    footer: `${['received', 'ordered', 'cancelled'].includes(po.status) ? `<button class="btn" data-action="purchase-reopen" data-id="${esc(po.id)}" data-to="${po.status === 'received' ? 'ordered' : 'pending'}" type="button">↩ 回退到「${po.status === 'received' ? '供应商已发' : '待下单'}」</button>` : ''}<button class="btn" data-action="close-modal" type="button">关闭</button>
      ${po.auditStatus === 'pending' && store.user?.role === 'admin' ? `<button class="btn" data-action="purchase-audit" data-id="${esc(id)}" type="button">审核通过</button>` : ''}
      ${store.user?.role !== 'readonly' && po.status !== 'cancelled' ? `<button class="btn" data-action="purchase-price" data-id="${esc(id)}" type="button">${icon('edit')} 更正价</button>` : ''}
      ${['pending', 'ordered'].includes(po.status) ? `<button class="btn" data-action="edit-purchase" data-id="${esc(id)}" type="button">${icon('edit')} 编辑</button>` : ''}
      ${po.salesId && po.status !== 'cancelled' ? `<button class="btn" data-action="ship-purchase" data-id="${esc(id)}" type="button">${icon('truck')} 登记供应商直发</button>` : ''}
      ${po.status === 'received' && (po.lines || []).some((line) => Number(line.qty) - Number(line.returnedQty || 0) > 0) ? `<button class="btn" data-action="purchase-return" data-id="${esc(id)}" type="button">${icon('rotate')} 采购退货</button>` : ''}
      ${pay.unpaid > 0 ? `<button class="btn primary" data-action="purchase-payment" data-id="${esc(id)}" type="button">${icon('wallet')} 记付款</button>` : ''}
      <button class="btn" data-action="print-purchase" data-id="${esc(id)}" type="button">${icon('printer')} 打印</button>
      ${po.salesId ? `<button class="btn" data-action="print-supplier-ship" data-id="${esc(id)}" type="button">${icon('printer')} 供应商发货单</button>` : ''}
      ${store.user?.role !== 'readonly' ? `<button class="btn" data-action="push-purchase" data-id="${esc(id)}" type="button">${icon('upload')} 推送采购群</button>` : ''}
      ${nextButtons}`,
  };
}
/** 打开采购单详情：走整页路由 */
export async function openPurchaseDetail(id) {
  const po = await loadPurchaseDoc(id);
  if (!po) { toast('采购单不存在或已被删除', 'warn'); return; }
  appHooks.navigate(`#/purchases/view/${po.id}`, true);
}

/** 采购单详情整页（单据页模板） */
export function renderPurchaseDetail(route) {
  const id = String(route.id || '');
  const po = (store.state.purchases || []).find((p) => p.id === id);
  if (!po) {
    return `<div class="section-stack sp-page"><div class="card"><div class="card-body">采购单不存在或正在加载，请返回列表重试。</div></div></div>`;
  }
  const parts = purchaseDetailParts(po);
  const footer = parts.footer.replace('<button class="btn" data-action="close-modal" type="button">关闭</button>', '<button class="btn ghost" data-nav="#/purchases" type="button">返回列表</button>');
  setTimeout(() => bindPurchaseDetailTabs(), 0);
  return docPageHTML({
    title: esc(po.no),
    badge: statusBadge('purchase', po.status),
    subtitle: `${esc(po.supplierName || '—')} · ${esc(po.date)} · 制单 ${esc(po.createdByName || '—')}`,
    backHref: '#/purchases',
    body: parts.body,
    footer,
    className: 'sp-detail',
  });
}

async function openPurchaseFreight(id) {
  const po = await loadPurchaseDoc(id);
  if (!po) { toast('采购单不存在或已被删除', 'warn'); return; }
  openModal({
    title: '修改运费',
    subtitle: `${po.no} · ${po.supplierName} · 当前采购金额 ${money(po.totalAmount)}`,
    size: 'sm',
    body: `<form id="purchase-freight-form" data-form="purchase-freight" data-id="${esc(id)}">
      <div class="banner info">${icon('help')}<div>采购运费是<strong>实际成本</strong>，会计入采购金额；改这里会同时影响关联销售单的毛利。${po.freightAuto ? '这是从销售单自动带入的值，手工改过之后不再跟随销售单。' : ''}${Number(po.paid) > 0 ? ` 已付款 ${money(po.paid)} 元；改后采购金额低于已付款会被拒绝。` : ''}</div></div>
      <div class="field"><label>实际采购运费（成本）</label><input name="freight" type="number" min="0" step="0.01" value="${Number(po.freight).toFixed(2)}" /></div>
      <div class="report-note" style="margin-top:6px">商品金额 ${money(po.goodsAmount)} · 已付款 ${money(po.paid)}</div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="purchase-freight-form">保存运费</button>`,
    onOpen: () => {
      const input = document.querySelector('#purchase-freight-form [name="freight"]');
      if (input) { input.focus(); input.select(); }
    },
  });
}

async function openPurchaseReturn(id) {
  const po = await loadPurchaseDoc(id);
  if (!po) { toast('采购单不存在或已被删除', 'warn'); return; }
  if (po.status !== 'received') { toast('请先确认到货，再做采购退货', 'warn'); return; }
  const pendingQty = (line) => (po.returns || []).filter((r) => r.status === 'pending').flatMap((r) => r.items || []).filter((i) => i.productId === line.productId).reduce((s, i) => s + Number(i.qty || 0), 0);
  const rows = (po.lines || []).map((line) => {
    const available = Math.max(0, Number(line.qty) - Number(line.returnedQty || 0) - pendingQty(line));
    return `<tr class="pret-row" data-product-id="${esc(line.productId)}" data-cost="${line.cost}" data-max="${available}">
      <td>${esc(line.name)}<div class="cell-sub">${esc(line.code || '')}</div></td>
      <td class="num">${money(line.cost)}</td>
      <td class="num muted">${qty(line.returnedQty || 0)} / ${qty(line.qty)}</td>
      <td class="num">${available > 0 ? `<input class="pret-qty" type="number" min="0" max="${available}" step="1" value="0" style="width:88px;text-align:right" />` : '<span class="muted">已退完</span>'}</td>
      <td class="num pret-amount">¥0.00</td>
    </tr>`;
  }).join('');
  const pendingFreight = (po.returns || []).filter((r) => r.status === 'pending').reduce((s, r) => s + Number(r.freight || 0), 0);
  const remainingFreight = Math.max(0, Number(po.freight || 0) - Number(po.returnedFreight || 0) - pendingFreight);
  openModal({
    title: '采购退货',
    subtitle: `${po.no} · ${po.supplierName}`,
    size: 'lg',
    body: `<form id="purchase-return-form" data-form="purchase-return" data-id="${esc(id)}">
      <div class="banner info">${icon('help')}<div>采购退货提交后<strong>待管理员审批</strong>；审批通过才冲减采购金额和关联销售成本。审批前会占用可退数量，不影响客户退货单。</div></div>
      <div class="table-wrap" style="max-height:320px;overflow:auto"><table class="data-table"><thead><tr><th>商品</th><th class="num">成本价</th><th class="num">已退/采购</th><th class="num">本次退货</th><th class="num">小计</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="form-grid cols-2" style="margin-top:10px">
        <div class="field"><label>供应商退运费</label><input name="freight" id="pret-freight" type="number" min="0" step="0.01" value="0" /><small class="muted">最多可退 ${money(remainingFreight)}；退运费会冲减采购成本</small></div>
        <div class="field"><label>退货日期</label><input name="date" type="date" value="${today()}" /></div>
        <div class="field span-all"><label>退货原因</label><input name="reason" placeholder="选填，例如包装破损退供应商" maxlength="200" /></div>
      </div>
      <div class="summary-row"><span>本次退货金额</span><strong id="pret-total" style="font-size:16px">¥0.00</strong></div>
      <div class="report-note">退货后采购单总额、关联销售成本会同步减少；客户侧不产生退款。</div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="purchase-return-form">确认采购退货</button>`,
  });
}

function recalcPurchaseReturn() {
  const form = document.querySelector('#purchase-return-form');
  if (!form) return 0;
  let total = 0;
  form.querySelectorAll('.pret-row').forEach((row) => {
    const qtyValue = Math.min(Number(row.querySelector('.pret-qty')?.value) || 0, Number(row.dataset.max) || 0);
    const amount = Math.round(Math.max(0, qtyValue) * Number(row.dataset.cost || 0) * 100) / 100;
    total += amount;
    const cell = row.querySelector('.pret-amount');
    if (cell) cell.textContent = money(amount);
  });
  total += Number(form.querySelector('#pret-freight')?.value) || 0;
  total = Math.round(total * 100) / 100;
  const el = form.querySelector('#pret-total');
  if (el) el.textContent = money(total);
  return total;
}

export async function openPurchaseReturnReview(purchaseId, returnId, mode = 'approve') {
  const po = await loadPurchaseDoc(purchaseId);
  const record = (po?.returns || []).find((r) => r.id === returnId);
  if (!po || !record) { toast('采购退货单不存在', 'warn'); return; }
  const isReject = mode === 'reject';
  openModal({
    title: isReject ? '驳回采购退货' : '审批采购退货',
    subtitle: `${record.no} · ${po.no} · ${po.supplierName}`,
    size: 'sm',
    body: `<form id="purchase-return-review-form" data-form="purchase-return-review" data-id="${esc(po.id)}" data-return-id="${esc(record.id)}" data-mode="${isReject ? 'reject' : 'approve'}">
      <div class="banner ${isReject ? 'warn' : 'info'}">${icon('help')}<div>${isReject ? '驳回后不冲减采购金额和成本。' : '通过后才会冲减采购金额和关联销售成本。'}</div></div>
      <div class="field"><label>${isReject ? '驳回原因' : '审批意见（选填）'}</label><textarea name="note" rows="3" maxlength="200" placeholder="${isReject ? '请填写驳回原因' : '选填，例如核对无误'}">${esc(isReject ? (record.rejectReason || '') : (record.approvalNote || ''))}</textarea></div>
      <div class="report-note">退货金额 ${money(record.amount)} · 退货数量 ${qty((record.items || []).reduce((sum, item) => sum + Number(item.qty || 0), 0))}</div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn ${isReject ? 'danger' : 'primary'}" type="submit" form="purchase-return-review-form">${isReject ? '确认驳回' : '通过审批'}</button>`,
  });
}

async function openPurchaseStatus(id, status) {
  const po = await loadPurchaseDoc(id);
  if (!po) { toast('采购单不存在或已被删除', 'warn'); return; }
  const meta = PURCHASE_STATUS[status];
  openModal({
    title: `转为「${meta.label}」`, subtitle: `${po.no} · ${po.supplierName}`, size: 'sm',
    body: `<form id="purchase-status-form" data-form="purchase-status" data-id="${esc(id)}" data-status="${esc(status)}">
      ${status === 'shipped' ? `<div class="form-grid cols-2"><div class="field"><label>物流公司</label><input name="shippingCompany" placeholder="选填" maxlength="60" /></div><div class="field"><label>物流单号</label><input name="trackingNo" placeholder="选填" maxlength="80" /></div></div>` : ''}
      ${status === 'cancelled' ? `<div class="field"><label>取消原因</label><input name="reason" placeholder="选填" maxlength="200" /></div>` : ''}
      ${status === 'received' ? `<div class="field"><label>本次付款金额</label><input name="paid" type="number" min="0" step="0.01" value="0" max="${Math.max(0, po.totalAmount - po.paid)}" /><span class="hint">本次到货时再付多少；不付就留 0</span></div>` : ''}
      ${!['shipped', 'cancelled', 'received'].includes(status) ? `<div class="banner info">${icon('help')}<div>确认将采购单更新为「${meta.label}」？</div></div>` : ''}
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn ${status === 'cancelled' ? 'danger' : 'primary'}" type="submit" form="purchase-status-form">确认</button>`,
  });
}
async function purchaseRiskOf(po) {
  if (!po?.salesId) return null;
  let sale = null;
  try { sale = await store.doc('sales', po.salesId); } catch { sale = null; }
  if (!sale) return null;
  const belowCost = (sale.lines || []).some((l) => Number(l.price) < Number(l.unitCost) - 0.005);
  const profit = Number(sale.profit || 0);
  if (!belowCost && profit >= -0.005) return null;
  return {
    belowCost,
    profit,
    text: belowCost
      ? `关联订单 ${sale.no} 的售价低于成本${profit < -0.005 ? `，整单毛利 ${money(profit)}` : ''}`
      : `关联订单 ${sale.no} 整单毛利 ${money(profit)}`,
  };
}

async function openPurchaseBatchAudit() {
  const ids = [...purchaseSelected];
  const docs = (await store.docs('purchases', ids)).filter(Boolean);
  const pending = docs.filter((p) => p.auditStatus === 'pending');
  if (!pending.length) { toast('选中的采购单没有待审核的', 'warn'); return; }
  confirmDialog({
    title: `批量审核通过 ${pending.length} 张`,
    message: pending.map((p) => esc(p.no)).slice(0, 8).join('、'),
    confirmText: '全部通过',
    onConfirm: async () => {
      try {
        for (const po of pending) await store.action('purchase.audit', { id: po.id, note: '批量审核' });
        toast(`已审核通过 ${pending.length} 张`);
        appHooks.refresh();
      } catch (error) { toast(error.message, 'error', 5000); }
    },
  });
}

async function openPurchaseBatchPrice() {
  const ids = [...purchaseSelected];
  const docs = (await store.docs('purchases', ids)).filter((p) => p && p.status !== 'cancelled');
  if (!docs.length) { toast('没有可改价的采购单', 'warn'); return; }
  const rows = docs.flatMap((po) => (po.lines || []).map((line) => `<tr class="batch-purchase-price-row" data-id="${esc(po.id)}" data-line-id="${esc(line.id)}" data-qty="${Number(line.qty) || 0}" data-old-price="${Number(line.cost).toFixed(2)}">
    <td><div class="code-text">${esc(po.no)}</div><div class="cell-sub">${esc(po.supplierName || '')}</div></td>
    <td>${esc(line.name)}<div class="cell-sub">${esc(line.code || '')}</div></td>
    <td class="num">${qty(line.qty)}</td>
    <td class="num">${money(line.cost)}</td>
    <td><input class="batch-purchase-line-price" type="number" min="0" step="0.01" value="${Number(line.cost).toFixed(2)}" style="width:100px" /></td>
    <td class="num" data-preview>${money(Number(line.cost) * Number(line.qty))}</td>
  </tr>`)).join('');
  if (!rows) { toast('选中的采购单没有商品行', 'warn'); return; }
  openModal({
    title: `批量更正采购价（${docs.length} 张 · ${docs.reduce((n, p) => n + (p.lines || []).length, 0)} 行）`,
    subtitle: '汇总所有已选单据，直接填新采购价；不用进入每张采购单的编辑页',
    size: 'xl',
    body: `<form id="purchase-batch-price" data-form="purchase-batch-price">
      <div class="form-grid cols-2">
        <div class="field"><label>统一采购价（可选）</label><div style="display:flex;gap:8px"><input id="purchase-batch-unified-price" type="number" min="0" step="0.01" placeholder="填一个单价，应用到下面所有行" /><button class="btn sm" type="button" id="purchase-batch-apply-price">应用到全部行</button></div></div>
        <div class="field"><label>改价原因 <span style="color:var(--danger)">*</span></label><input name="reason" maxlength="300" placeholder="例如：供应商统一调价" required /></div>
      </div>
      <div class="table-wrap" style="margin-top:10px"><table class="data-table"><thead><tr><th>采购单</th><th>商品</th><th class="num">数量</th><th class="num">当前采购价</th><th>新采购价</th><th class="num">小计</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="purchase-batch-price">确认批量改价</button>`,
    onOpen: () => {
      const recalc = () => {
        document.querySelectorAll('#purchase-batch-price .batch-purchase-price-row').forEach((row) => {
          const price = Number(row.querySelector('.batch-purchase-line-price')?.value) || 0;
          row.querySelector('[data-preview]').textContent = money(price * (Number(row.dataset.qty) || 0));
        });
      };
      document.querySelectorAll('#purchase-batch-price .batch-purchase-line-price').forEach((input) => input.addEventListener('input', recalc));
      document.querySelector('#purchase-batch-apply-price')?.addEventListener('click', () => {
        const value = document.querySelector('#purchase-batch-unified-price')?.value;
        if (value === '' || !Number.isFinite(Number(value)) || Number(value) < 0) { toast('请填写正确的统一采购价', 'warn'); return; }
        document.querySelectorAll('#purchase-batch-price .batch-purchase-line-price').forEach((input) => { input.value = Number(value).toFixed(2); });
        recalc();
      });
    },
  });
}

async function openBatchPurchasePayment() {
  const ids = [...document.querySelectorAll('#purchase-table .purchase-select')].filter((box) => box.checked).map((box) => box.dataset.id);
  if (!ids.length) { toast('请先勾选采购单', 'warn'); return; }
  const docs = (await Promise.all(ids.map(loadPurchaseDoc))).filter(Boolean);
  const payable = docs.filter((p) => Math.max(0, Number(p.totalAmount) - Number(p.paid)) > 0.005);
  if (!payable.length) { toast('选中的采购单都已付清', 'warn'); return; }
  const risks = await Promise.all(payable.map((p) => purchaseRiskOf(p)));
  const riskRows = payable.filter((p, i) => risks[i]);
  const rows = payable.map((p, i) => {
    const unpaid = Math.max(0, Math.round((Number(p.totalAmount) - Number(p.paid)) * 100) / 100);
    return `<tr>
      <td><div class="code-text">${esc(p.no)}</div><div class="cell-sub">${esc(p.supplierName || '')}${p.salesNo ? ` · ${esc(p.salesNo)}` : ''}</div></td>
      <td class="num">${money(p.totalAmount)}</td>
      <td class="num">${money(unpaid)}</td>
      <td><input class="batch-pay-amount" data-id="${esc(p.id)}" data-unpaid="${unpaid}" type="number" min="0" max="${unpaid}" step="0.01" value="${unpaid.toFixed(2)}" style="width:110px" /></td>
      <td>${risks[i] ? `<span class="badge red" title="${esc(risks[i].text)}">负毛利</span>` : '<span class="muted">—</span>'}</td>
    </tr>`;
  }).join('');
  openModal({
    title: `批量付款（${payable.length} 张）`,
    subtitle: '默认按每张待付金额付清；可改成部分付款',
    size: 'lg',
    body: `<form id="purchase-batch-payment-form" data-form="purchase-batch-payment">
      <div class="table-wrap"><table class="data-table"><thead><tr><th>采购单</th><th class="num">采购金额</th><th class="num">待付</th><th>本次付款</th><th>提醒</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="form-grid cols-2" style="margin-top:10px">
        <div class="field"><label>付款日期</label><input name="date" type="date" value="${today()}" required /></div>
        <div class="field"><label>付款方式</label><select name="method">${PAYMENT_METHODS.map((m) => `<option>${esc(m)}</option>`).join('')}</select></div>
      </div>
      ${riskRows.length ? `<div class="banner danger" style="margin-top:10px"><div><strong>${riskRows.length} 张关联负毛利订单：</strong>${riskRows.map((p) => esc(p.no)).join('、')}<br/>可以付款，但请先确认售价是否填错。</div></div>
      <label style="display:flex;gap:8px;align-items:flex-start;margin-top:8px"><input type="checkbox" name="riskConfirm" required style="margin-top:3px" /><span>我已核对负毛利订单，仍要按当前金额付款</span></label>` : ''}
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="purchase-batch-payment-form">确认付款</button>`,
  });
}

async function openPurchasePriceModal(id) {
  const po = await loadPurchaseDoc(id);
  if (!po) { toast('采购单不存在', 'warn'); return; }
  if (po.status === 'cancelled') { toast('已取消的采购单不能改价', 'warn'); return; }
  const rows = (po.lines || []).map((l) => `<tr>
    <td>${esc(l.name)}<div class="cell-sub">${esc(l.code || '')} · ${qty(l.qty)} × ${money(l.cost)}</div></td>
    <td class="num"><input class="purchase-price-input" data-line-id="${esc(l.id)}" type="number" min="0" step="0.01" value="${Number(l.cost).toFixed(2)}" style="width:110px" /></td>
  </tr>`).join('');
  openModal({
    title: '更正采购价',
    subtitle: `${po.no} · ${po.supplierName} · 已付款 ${money(po.paid)} / ${money(po.totalAmount)}`,
    size: 'md',
    body: `<form id="purchase-price-form" data-form="purchase-price" data-id="${esc(id)}">
      <div class="banner info" style="margin-bottom:10px"><div>已付款也可以改；差额会转成供应商应付/预付。已封账季度需要管理员强制修改。</div></div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>商品</th><th class="num">新采购价</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="field" style="margin-top:10px"><label>改价原因 <span style="color:var(--danger)">*</span></label><textarea name="reason" rows="2" maxlength="300" placeholder="例如：供应商调价 / 原价填错" required></textarea></div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="purchase-price-form">确认改价</button>`,
  });
}

async function openPurchasePayment(id) {
  const po = await loadPurchaseDoc(id);
  if (!po) { toast('采购单不存在或已被删除', 'warn'); return; }
  const risk = await purchaseRiskOf(po);  const unpaid = Math.max(0, Math.round((po.totalAmount - po.paid) * 100) / 100);
  if (unpaid <= 0) {
    toast('这张采购单已经付清，无需再记付款', 'warn');
    return;
  }
  const payments = [...(po.payments || [])].sort((a, b) => String(b.date + b.at).localeCompare(String(a.date + a.at)));
  openModal({
    title: '记一笔付款',
    subtitle: `${po.no} · ${po.supplierName} · 采购金额 ${money(po.totalAmount)} · 待付 ${money(unpaid)}`,
    body: `<form id="purchase-payment-form" data-form="purchase-payment" data-id="${esc(id)}" data-unpaid="${unpaid}">
      <div class="form-grid cols-2">
        <div class="field"><label>本次付款金额 <span style="color:var(--danger)">*</span></label>
          <input name="amount" type="number" min="0.01" max="${unpaid}" step="0.01" value="${unpaid.toFixed(2)}" required />
          <div class="btn-row" style="margin-top:4px"><button class="btn sm ghost" type="button" data-action="fill-payment" data-ratio="1" data-form="purchase-payment-form">付全部 ${money(unpaid)}</button><button class="btn sm ghost" type="button" data-action="fill-payment" data-ratio="0.5" data-form="purchase-payment-form">付一半 ${money(unpaid / 2)}</button></div>
        </div>
        <div class="field"><label>付款日期</label><input name="date" type="date" value="${today()}" /></div>
        <div class="field"><label>付款方式</label><select name="method">${PAYMENT_METHODS.map((m) => `<option value="${m}">${m}</option>`).join('')}</select></div>
        <div class="field"><label>备注</label><input name="note" placeholder="选填，例如订金 / 尾款" maxlength="200" /></div>
      </div>
      <div class="form-error" hidden></div>
      ${risk ? `<div class="banner danger" style="margin-bottom:10px"><div><strong>负毛利提醒：</strong>${esc(risk.text)}。<br/>采购单可以继续付款，但请先确认售价是否填错。</div></div>
      <label class="check-row" style="display:flex;gap:8px;align-items:flex-start;margin-bottom:10px"><input type="checkbox" name="riskConfirm" required style="margin-top:3px" /><span>我已核对，仍要按当前金额付款</span></label>` : ''}
      <div class="payment-history">
        <div class="payment-history-title">付款记录（${payments.length} 笔，累计 ${money(po.paid)}）</div>
        ${payments.length ? payments.map((p) => `<div class="payment-row">
          <span class="mono">${esc(p.date)}</span>
          <span class="badge gray">${esc(p.method)}</span>
          <strong>${money(p.amount)}</strong>
          <span class="payment-note">${esc(p.note || '')}${p.by ? ` · ${esc(p.by)}` : ''}</span>
          <button class="icon-btn sm danger" type="button" data-action="remove-purchase-payment" data-id="${esc(id)}" data-payment-id="${esc(p.id)}" data-amount="${esc(p.amount.toFixed(2))}" data-date="${esc(p.date)}" title="删除这笔">${icon('trash', 13)}</button>
        </div>`).join('') : '<div class="report-note">还没有付款记录</div>'}
      </div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="purchase-payment-form">${icon('check')} 确认付款</button>`,
    onOpen: () => {
      const input = document.querySelector('#purchase-payment-form [name="amount"]');
      if (input) { input.focus(); input.select(); }
    },
  });
}

/* ============================================================
   筛选/导出/注册
   ============================================================ */
/** 采购列表筛选：条件交给服务端分页接口，筛选变化回到第 1 页 */
export function applyPurchaseFilters(options = {}) {
  // v2.89：分页/筛选都走 /api/purchases/page；切换筛选回第 1 页，操作后刷新保留当前页
  if (!options.keepPage) purchaseList.page = 1;
  if (options.rerender) renderChips('purchase-table', PURCHASE_FILTER_FIELDS);
  return loadPurchasePage(purchaseList.page);
}
export function applyPurchasePreset(preset) {
  resetFilters('purchase-table');
  purchaseList.page = 1;
  if (preset === 'unpaid') setFilter('purchase-table', 'payment', 'unpaid');
  if (preset === 'pending') setFilter('purchase-table', 'status', 'pending');
  if (preset === 'ordered') setFilter('purchase-table', 'status', 'ordered');
  appHooks.refresh();
}

/* 批量选择与删除：勾选跨页保留，合计用接口返回的金额 */
const purchaseSelected = new Set();
const purchaseSelectedAmount = new Map();
function selectPurchaseRow(id, amount) {
  purchaseSelected.add(id);
  purchaseSelectedAmount.set(id, Number(amount) || 0);
}
function unselectPurchaseRow(id) {
  purchaseSelected.delete(id);
  purchaseSelectedAmount.delete(id);
}
function updatePurchaseBar() {
  const bar = document.querySelector('#purchase-batch-bar');
  const info = document.querySelector('#purchase-batch-info');
  if (!bar || !info) return;
  if (!purchaseSelected.size) { bar.hidden = true; info.textContent = ''; return; }
  bar.hidden = false;
  const total = [...purchaseSelectedAmount.values()].reduce((sum, amount) => sum + amount, 0);
  info.textContent = `已选 ${purchaseSelected.size} 张采购单 · 合计 ${money(total)}`;
}
document.addEventListener('change', (event) => {
  const t = event.target;
  if (t.id === 'purchase-select-all') {
    document.querySelectorAll('#purchase-table .purchase-select').forEach((box) => {
      box.checked = t.checked;
      const row = purchaseList.rows.get(box.dataset.id);
      if (t.checked) selectPurchaseRow(box.dataset.id, row?.totalAmount);
      else unselectPurchaseRow(box.dataset.id);
    });
    updatePurchaseBar();
    return;
  }
  if (t.classList.contains('purchase-select')) {
    const row = purchaseList.rows.get(t.dataset.id);
    if (t.checked) selectPurchaseRow(t.dataset.id, row?.totalAmount);
    else unselectPurchaseRow(t.dataset.id);
    updatePurchaseBar();
  }
});

function openBatchPurchaseShip(presetRows = null) {
  const rows = presetRows
    ? presetRows.filter((p) => p && (p.status ? p.status === 'pending' : true))
    : [...purchaseSelected].map((id) => purchaseList.rows.get(id)).filter((p) => p && p.status === 'pending');
  if (!rows.length) { toast('选中的采购单里没有待下单的，已下单/已到货不需要再登记', 'warn'); return; }
  openModal({
    title: '批量登记供应商直发',
    subtitle: presetRows ? `本组 ${rows.length} 张待直发` : `已选 ${purchaseSelected.size} 张，其中待下单 ${rows.length} 张`,
    size: 'xl',
    body: `<form id="purchase-batch-ship-form" data-form="purchase-batch-ship">
      <div class="banner info">${icon('help')}<div>只处理待下单采购单；填快递公司和物流单号后，系统会自动生成客户包裹、写客户物流、扣减剩余数量。</div></div>
      <div class="table-wrap" style="max-height:50vh;overflow:auto"><table class="data-table"><thead><tr><th>采购单</th><th>供应商</th><th>销售单 / 客户</th><th>快递公司</th><th>物流单号</th></tr></thead><tbody>
        ${rows.map((p) => `<tr data-purchase-id="${esc(p.id)}" data-no="${esc(p.no)}">
          <td class="code-text">${esc(p.no)}</td><td>${esc(p.supplierName || '—')}</td>
          <td><div class="code-text">${esc(p.salesNo || '—')}</div><div class="cell-sub">${esc(p.customerName || '')}</div></td>
          <td><input class="batch-ship-company" list="batch-ship-carriers" placeholder="快递公司" style="width:120px" /></td>
          <td><input class="batch-ship-no" placeholder="物流单号" style="width:200px" /></td>
        </tr>`).join('')}
      </tbody></table></div>
      <datalist id="batch-ship-carriers">${['顺丰', '京东', '德邦', '圆通', '中通', '韵达', '极兔', '申通', '邮政'].map((c) => `<option value="${c}"></option>`).join('')}</datalist>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="purchase-batch-ship-form">确认直发</button>`,
  });
}

function openPurchaseViews() {
  const list = loadPurchaseViews();
  openModal({
    title: '采购查询视图',
    subtitle: '把当前筛选条件存成常用视图',
    size: 'sm',
    body: `<form id="purchase-save-view" data-form="purchase-save-view">
      <div class="field"><label>保存当前筛选为</label><div style="display:flex;gap:8px"><input name="name" maxlength="30" placeholder="例如：待付供应商" /><button class="btn primary" type="submit">保存</button></div></div>
      <div class="form-error" hidden></div>
    </form>
    <div class="linked-box" style="margin-top:12px"><div class="linked-head"><strong>已保存（${list.length}）</strong></div>
      ${list.length ? list.map((v, i) => `<div class="linked-row" style="cursor:default"><span>${esc(v.name)}</span><span style="margin-left:auto;display:flex;gap:6px"><button class="btn sm" data-action="purchase-apply-view" data-index="${i}" type="button">应用</button><button class="icon-btn sm danger" data-action="purchase-delete-view" data-index="${i}" type="button" title="删除">${icon('trash', 13)}</button></span></div>`).join('') : '<div class="report-note">还没有保存的视图</div>'}
    </div>`,
    footer: '<button class="btn" data-action="close-modal" type="button">关闭</button>',
  });
}
function loadPurchaseViews() {
  try { const list = JSON.parse(localStorage.getItem('qc-purchase-views') || '[]'); return Array.isArray(list) ? list : []; } catch { return []; }
}
function storePurchaseViews(list) {
  try { localStorage.setItem('qc-purchase-views', JSON.stringify(list)); } catch { /* 忽略 */ }
}

registerActions({
  'save-purchase': () => savePurchase(false),
  'save-purchase-print': () => savePurchase(true),
  'purchase-saved-views': () => openPurchaseViews(),
  'purchase-apply-view': (el) => {
    const view = loadPurchaseViews()[Number(el.dataset.index)];
    if (!view) return;
    resetFilters('purchase-table');
    for (const [key, value] of Object.entries(view.filters || {})) {
      if (value !== undefined && value !== null && value !== '') setFilter('purchase-table', key, value);
    }
    closeModal();
    toast(`已应用视图：${view.name}`);
    appHooks.refresh();
  },
  'purchase-delete-view': (el) => {
    const list = loadPurchaseViews();
    list.splice(Number(el.dataset.index), 1);
    storePurchaseViews(list);
    openPurchaseViews();
  },
  'purchase-page': (el) => {
    const page = Number(el.dataset.page) || 1;
    loadPurchasePage(page);
  },
  'reload-purchase-page': () => loadPurchasePage(purchaseList.page),
  'purchase-filter-paid': () => {
    resetFilters('purchase-table');
    setFilter('purchase-table', 'payment', 'paid');
    applyPurchaseFilters({ rerender: true });
    toast('已筛选：已付清采购单');
  },
  'clear-purchase-selection': () => {
    purchaseSelected.clear();
    purchaseSelectedAmount.clear();
    document.querySelectorAll('#purchase-table .purchase-select').forEach((box) => { box.checked = false; });
    updatePurchaseBar();
  },
  'purchase-status-tab': (el) => {
    const view = el.dataset.view || 'all';
    setFilter('purchase-table', 'audit', view === 'audit' ? 'pending' : '');
    setFilter('purchase-table', 'status', view === 'audit' || view === 'all' ? '' : view);
    setFilter('purchase-table', 'payment', '');
    document.querySelectorAll('#purchase-status-tabs .status-tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.view === view));
    applyPurchaseFilters({ rerender: true });
  },
  'refresh-purchase-ship-queue': () => loadPurchaseShipQueue(),
  'export-purchase-ship-queue': () => exportPurchaseShipQueue(),
  'print-purchase-ship-queue': () => printPurchaseShipQueue(),
  'print-supplier-ship': (el) => printSupplierShipment(el.dataset.id),
  'purchase-queue-group-ship': (el) => {
    const group = (purchaseShipQueueCache || []).find((g) => g.supplierId === el.dataset.supplier);
    if (!group) { toast('直发队列已变化，请刷新后重试', 'warn'); return; }
    openBatchPurchaseShip(group.rows.map((p) => ({ ...p, status: 'pending', supplierName: group.supplierName })));
  },
  'purchase-batch-audit': () => openPurchaseBatchAudit(),
  'purchase-batch-ship': () => openBatchPurchaseShip(),
  'purchase-batch-price': () => openPurchaseBatchPrice(),
  'purchase-batch-payment': () => openBatchPurchasePayment(),
  'purchase-batch-delete': async () => {
    const ids = [...purchaseSelected];
    if (!ids.length) { toast('请先勾选采购单', 'warn'); return; }
    // 批量动作先把选中的单据按需取回来（含跨页勾选），删除影响只依赖采购单本身
    const docs = await store.docs('purchases', ids).catch(() => []);
    if (docs.length < ids.length) { toast('部分采购单不存在或已被删除，请刷新后重试', 'warn', 4500); return; }
    const impacts = ids.map((id) => purchaseDeleteImpact(store.state, id));
    if (impacts.some((x) => !x.ok)) { toast('单据数据不完整（可能已被别人删除），请刷新后重试', 'warn', 4500); return; }
    const paidTotal = impacts.reduce((sum, x) => sum + x.paid, 0);
    confirmDialog({
      title: `批量删除 ${ids.length} 张采购单`,
      message: `<div style="line-height:1.9;text-align:left">
        已付款合计 <strong>${money(paidTotal)}</strong>，删除后付款记录一并删除、供应商应付同步减少<br/>
        采购成本会从报表移除，与销售单的关联会解除，操作写入审计日志。</div>`,
      confirmText: '确认删除',
      danger: true,
      onConfirm: async () => {
        try {
          await store.action('purchase.batchDelete', { ids });
          purchaseSelected.clear();
          purchaseSelectedAmount.clear();
          toast(`已删除 ${ids.length} 张采购单`, 'success', 3000);
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  },
});

registerActions({
  // 采购表单的行内按钮（补回遗漏的注册，之前这些按钮点了没反应）
  'add-purchase-line': () => addPurchaseLine(),
  'remove-purchase-line': (el) => removePurchaseLine(el.closest('tr')),
  'copy-last-purchase': () => copyLastPurchase(),
  'open-purchase-picker': () => openPurchaseProductPicker(),
  'confirm-purchase-picker': () => confirmPurchasePicker(),
  'fill-purchase-from-sale': () => fillPurchaseFromSale(),
  'quick-add-supplier': () => quickAddSupplier(),
});

registerActions({
  'view-purchase': (el) => openPurchaseDetail(el.dataset.id),
  'ship-purchase': (el) => openPurchaseShip(el.dataset.id),
  'push-purchase': async (el) => {
    const id = el.dataset.id;
    el.disabled = true;
    try {
      const data = await store.action('purchase.push', { id });
      if (data.pushed) {
        toast('已推送到采购群', 'success', 3000);
      } else {
        const copied = await copyPurchaseText(data.text || '');
        toast(
          copied
            ? `未推送（${data.reason || '未配置 webhook'}），下单文本已复制，可直接粘贴到群里`
            : `未推送：${data.reason || '未配置 webhook'}；复制失败，请手动复制`,
          'warn', 7000,
        );
      }
    } catch (error) {
      toast(error.message || '推送失败', 'error', 5000);
    } finally {
      el.disabled = false;
    }
  },
  'purchase-reopen': (el) => {
    const to = el.dataset.to === 'ordered' ? '供应商已发' : '待下单';
    confirmDialog({
      title: '回退采购单状态',
      message: `这张采购单会回退到「${to}」。\n回退只用于纠错，会记入时间线；如果货已经收到要退给供应商，请走「采购退货」。`,
      confirmText: '确认回退',
      onConfirm: async () => {
        try {
          await store.action('purchase.reopen', { id: el.dataset.id });
          toast('已回退', 'success');
          appHooks.refresh();
        } catch (error) {
          toast(error.message, 'error');
        }
      },
    });
  },
  'purchase-status': (el) => openPurchaseStatus(el.dataset.id, el.dataset.status),
  'purchase-return': (el) => openPurchaseReturn(el.dataset.id),
  'purchase-return-approve': (el) => openPurchaseReturnReview(el.dataset.id, el.dataset.returnId, 'approve'),
  'purchase-return-reject': (el) => openPurchaseReturnReview(el.dataset.id, el.dataset.returnId, 'reject'),
  'toggle-purchase-status-menu': () => {
    const menu = document.querySelector('#purchase-status-menu');
    if (menu) menu.hidden = !menu.hidden;
  },
  'purchase-batch-status': async (el) => {
    const ids = [...purchaseSelected];
    if (!ids.length) { toast('请先勾选采购单，再选目标状态', 'warn'); return; }
    const status = el.dataset.status;
    const meta = PURCHASE_STATUS[status];
    if (!meta) return;
    closePurchaseStatusMenu();
    // 批量动作先按需把选中的单据取回来（跨页勾选也覆盖），取不到就提示刷新
    const docs = await store.docs('purchases', ids).catch(() => []);
    if (docs.length < ids.length) { toast('部分采购单不存在或已被删除，请刷新后重试', 'warn', 4500); return; }
    confirmDialog({
      title: `批量转为「${meta.label}」`,
      message: `<div style="line-height:1.9;text-align:left">已选 <strong>${ids.length}</strong> 张采购单，将一起改为「${esc(meta.label)}」。<br/>若其中有已取消或不满足条件的单，整批不会生效。</div>`,
      confirmText: '确认转换',
      danger: status === 'cancelled',
      onConfirm: async () => {
        try {
          await store.action('purchase.batchStatus', { ids, status, extra: {} });
          purchaseSelected.clear();
          purchaseSelectedAmount.clear();
          toast(`已把 ${ids.length} 张采购单转为「${meta.label}」`, 'success', 3000);
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  },
  'purchase-status-submenu': (el) => {
    const wrap = el.closest('.context-submenu');
    if (!wrap) return;
    wrap.classList.toggle('open');
    const list = wrap.querySelector('.context-submenu-list');
    if (list && wrap.classList.contains('open')) {
      const rect = list.getBoundingClientRect();
      if (rect.right > window.innerWidth - 8) {
        list.style.left = 'auto';
        list.style.right = 'calc(100% + 2px)';
      } else {
        list.style.left = '';
        list.style.right = '';
      }
    }
  },
  'purchase-menu-status': async (el) => {
    const { id, status } = el.dataset;
    closePurchaseMenu();
    // 右键菜单里的单据也要先取回来（slim 下当页行缓存没有完整字段）
    const po = await loadPurchaseDoc(id);
    if (!po) { toast('采购单不存在或已被删除', 'warn'); return; }
    if (po.status === status) { toast('已经是这个状态', 'warn'); return; }
    const meta = PURCHASE_STATUS[status];
    if (status === 'cancelled') {
      confirmDialog({
        title: '取消采购单',
        message: `确定把 <strong>${esc(po.no)}</strong>（${esc(po.supplierName)} · ${money(po.totalAmount)} 元）改为「已取消」吗？<br/><br/>取消后该采购成本不再计入毛利；如已付款，请先确认付款处理。`,
        confirmText: '确认取消', danger: true,
        onConfirm: async () => {
          try {
            await store.action('purchase.status', { id, status, extra: {}, options: { skipFlow: true } });
            toast('采购单已取消', 'success');
            appHooks.refresh();
          } catch (error) { toast(error.message, 'error', 5000); }
        },
      });
      return;
    }
    store.action('purchase.status', { id, status, extra: {}, options: { skipFlow: true } })
      .then(() => { toast(`已转为「${meta.label}」`, 'success'); appHooks.refresh(); })
      .catch((error) => toast(error.message, 'error', 5000));
  },
  'delete-purchase': async (el) => {
    // 删除影响只依赖采购单本身；slim 下先按需取回完整单据（含付款记录）
    const po = await loadPurchaseDoc(el.dataset.id);
    if (!po) { toast('采购单不存在或已被删除', 'warn'); return; }
    const impact = purchaseDeleteImpact(store.state, po.id);
    if (!impact.ok) { toast('单据数据不完整（可能已被别人删除），请刷新后重试', 'warn', 4500); return; }
    const paymentCount = impact.paymentCount;
    confirmDialog({
      title: '删除采购单 · 影响预览',
      message: `<div style="line-height:1.9;text-align:left">
        供应商：<strong>${esc(po.supplierName)}</strong> · 金额 <strong>${money(po.totalAmount)}</strong><br/>
        已付款：<strong>${money(po.paid)}</strong>（${paymentCount} 笔）${po.paid > 0 ? '，删除后付款记录一并删除、供应商应付同步减少' : ''}<br/>
        ${po.salesNo ? `解除与销售单 <strong>${esc(po.salesNo)}</strong> 的关联<br/>` : ''}
        采购成本会从报表移除，删除后不可恢复。</div>`,
      confirmText: '确认删除',
      danger: true,
      onConfirm: async () => {
        try {
          await store.action('purchase.delete', { id: po.id });
          toast('采购单已删除');
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  },
  'edit-purchase': (el) => { closeModal(); appHooks.navigate(`#/purchases/edit/${el.dataset.id}`, true); },
  'print-purchase': async (el) => {
    // 打印前先把单据取回来：print.js 从 store.state 读，slim 下没取过就会打空白
    const po = await loadPurchaseDoc(el.dataset.id);
    if (!po) { toast('采购单不存在或已被删除', 'warn'); return; }
    await printPurchase(po.id);
  },
  'purchase-price': (el) => openPurchasePriceModal(el.dataset.id),
  'purchase-audit': (el) => {
    confirmDialog({
      title: '采购异常审核通过',
      message: '确认已核对采购价/运费/负毛利；审核后会留下记录。',
      confirmText: '审核通过',
      onConfirm: async () => {
        try {
          await store.action('purchase.audit', { id: el.dataset.id, note: '' });
          toast('已审核通过');
          appHooks.refresh();
          openPurchaseDetail(el.dataset.id);
        } catch (error) { toast(error.message, 'error'); }
      },
    });
  },
  'purchase-payment': (el) => openPurchasePayment(el.dataset.id),
  'edit-purchase-freight': (el) => openPurchaseFreight(el.dataset.id),
  'preset-purchase-filter': (el) => applyPurchasePreset(el.dataset.preset),
  'fill-payment': (el) => {
    const form = document.getElementById(el.dataset.form);
    const input = form?.querySelector('[name="amount"]');
    const unpaid = Number(form?.dataset.unpaid || 0);
    if (input) input.value = (unpaid * Number(el.dataset.ratio || 1)).toFixed(2);
  },
  'remove-purchase-payment': (el) => {
    const { id, paymentId, amount, date } = el.dataset;
    confirmDialog({
      title: '删除付款记录',
      message: `确定删除这笔付款吗？<br/><br/>金额 <strong>${esc(amount)}</strong> 元 · 日期 ${esc(date)}<br/>删除后采购单待付金额会自动增加。`,
      confirmText: '删除', danger: true,
      onConfirm: async () => {
        try {
          await store.action('purchase.payment.remove', { id, paymentId });
          toast('付款记录已删除');
          await openPurchaseDetail(id);
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error'); }
      },
    });
  },
});

function closePurchaseStatusMenu() {
  const menu = document.querySelector('#purchase-status-menu');
  if (menu) menu.hidden = true;
}

/** 右键菜单序号：取单据是异步的，连点两行/点到别处时只让最后一次生效 */
let purchaseMenuSeq = 0;

function closePurchaseMenu() {
  purchaseMenuSeq += 1;
  document.querySelector('#purchase-context-menu')?.remove();
}

/** 采购单右键菜单：一级「转换状态」+ 二级具体状态；菜单常驻，点击外部/Esc 关闭 */
async function openPurchaseMenu(event, row) {
  closePurchaseMenu();
  closePurchaseStatusMenu();
  const checked = [...document.querySelectorAll('#purchase-table .purchase-select')].filter((box) => box.checked);
  if (checked.length > 1) {
    const statusButtons = Object.entries(PURCHASE_STATUS).filter(([, meta]) => !meta.legacy)
      .map(([value, meta]) => `<button type="button" data-action="purchase-batch-status" data-status="${value}">批量设为${esc(meta.label)}（${checked.length} 张）</button>`).join('');
    const menu = document.createElement('div');
    menu.id = 'purchase-context-menu';
    menu.className = 'context-menu';
    menu.innerHTML = `${statusButtons}
      <button type="button" data-action="purchase-batch-audit">批量审核通过（${checked.length} 张）</button>
      <button type="button" data-action="purchase-batch-price">批量更正价（${checked.length} 张）</button>
      <button type="button" data-action="purchase-batch-payment">批量付款（${checked.length} 张）</button>
      <button type="button" class="danger" data-action="purchase-batch-delete">批量删除（${checked.length} 张）</button>
      <button type="button" data-action="clear-purchase-selection">清空选择</button>`;
    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(event.clientX, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(event.clientY, window.innerHeight - rect.height - 8))}px`;
    return;
  }
  const seq = purchaseMenuSeq;
  // 当页行缓存没有完整字段（付款记录等），slim 下先按 id 取回整张单据
  const po = await loadPurchaseDoc(row.dataset.id);
  if (seq !== purchaseMenuSeq) return;
  if (!po) { toast('采购单不存在或已被删除', 'warn'); return; }
  const pay = purchasePaymentStatus(po.totalAmount, po.paid);
  const statuses = Object.entries(PURCHASE_STATUS).filter(([, meta]) => !meta.legacy).map(([value, meta]) => `<button type="button" data-action="purchase-menu-status" data-id="${esc(po.id)}" data-status="${value}" ${po.status === value ? 'disabled' : ''}>${esc(meta.label)}</button>`).join('');
  const menu = document.createElement('div');
  menu.id = 'purchase-context-menu';
  menu.className = 'context-menu';
  menu.innerHTML = `
    <button type="button" data-action="view-purchase" data-id="${esc(po.id)}">查看详情</button>
    <div class="context-submenu">
      <button type="button" class="submenu-parent" data-action="purchase-status-submenu">转换状态<span class="submenu-arrow">›</span></button>
      <div class="context-submenu-list">${statuses}</div>
    </div>
    ${pay.unpaid > 0 ? `<button type="button" data-action="purchase-payment" data-id="${esc(po.id)}">记付款</button>` : ''}
    <button type="button" data-action="print-purchase" data-id="${esc(po.id)}">打印采购单</button>
    ${['pending', 'ordered'].includes(po.status) ? `<button type="button" data-action="edit-purchase" data-id="${esc(po.id)}">编辑单据</button>` : ''}
    ${store.user?.role === 'admin' || po.createdBy === store.user?.id ? `<button type="button" class="danger" data-action="delete-purchase" data-id="${esc(po.id)}">删除采购单</button>` : ''}`;
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  const x = Math.min(event.clientX, window.innerWidth - rect.width - 8);
  const y = Math.min(event.clientY, window.innerHeight - rect.height - 8);
  menu.style.left = `${Math.max(8, x)}px`;
  menu.style.top = `${Math.max(8, y)}px`;
}

document.addEventListener('contextmenu', (event) => {
  const row = event.target.closest('#purchase-table tbody tr.purchase-row');
  if (!row) return;
  event.preventDefault();
  openPurchaseMenu(event, row);
});

document.addEventListener('click', (event) => {
  if (!event.target.closest('#purchase-context-menu')) closePurchaseMenu();
  if (!event.target.closest('#purchase-status-wrap')) closePurchaseStatusMenu();
}, true);
document.addEventListener('scroll', () => { closePurchaseMenu(); closePurchaseStatusMenu(); }, true);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { closePurchaseMenu(); closePurchaseStatusMenu(); }
});

document.addEventListener('click', (event) => {
  const picker = event.target.closest('[data-purchase-picker-id]');
  if (picker) togglePurchasePicker(picker);
});
document.addEventListener('input', (event) => {
  const t = event.target;
  if (t.id === 'purchase-picker-search') {
    const q = t.value.trim().toLowerCase();
    document.querySelectorAll('#purchase-picker-list [data-picker-search]').forEach((item) => {
      item.hidden = Boolean(q) && !item.dataset.pickerSearch.includes(q);
    });
  }
  if (t.classList.contains('purchase-line-code')) handlePurchaseCode(t);
  if (t.classList.contains('purchase-line-price')) recalcPurchase();
  if (t.classList.contains('purchase-line-qty')) recalcPurchase();
  if (t.id === 'purchase-freight' || t.id === 'purchase-paid') recalcPurchase();
  if (t.classList.contains('pret-qty') || t.id === 'pret-freight') recalcPurchaseReturn();
});
document.addEventListener('change', (event) => {
  const t = event.target;
  if (t.classList.contains('purchase-line-name')) handlePurchaseName(t);
  if (t.classList.contains('purchase-line-code')) handlePurchaseCode(t);
  // 选了关联销售单：自动带入商品明细，减少重复录入
  if (t.id === 'purchase-sales' && t.value) {
    const hasLines = purchaseRows().some((row) => row.dataset.productId);
    if (!hasLines) {
      fillPurchaseFromSale();
    } else {
      toast('已选择关联销售单，点「重新带入」可覆盖当前明细', 'warn', 3000);
    }
  }
});

/** 采购到货后，提示把关联销售单置为已发货 */
registerForms({
  'purchase-save-view': async (form) => {
    const values = formValues(form);
    const name = String(values.name || '').trim();
    if (!name) { setFormError(form, '请填写视图名称'); return; }
    const list = loadPurchaseViews().filter((v) => v.name !== name);
    list.push({ name, filters: getFilterState('purchase-table') || {} });
    storePurchaseViews(list);
    closeModal();
    toast(`已保存视图：${name}`);
  },
  'purchase-return': async (form) => {
    const values = formValues(form);
    const items = [...form.querySelectorAll('.pret-row')].map((row) => ({
      productId: row.dataset.productId,
      qty: Number(row.querySelector('.pret-qty')?.value) || 0,
    })).filter((item) => item.qty > 0);
    if (!items.length) { setFormError(form, '请填写要退的商品数量'); return; }
    try {
      await store.action('purchase.return', { id: form.dataset.id, input: { items, freight: values.freight, date: values.date, reason: values.reason } });
      closeModal();
      toast('采购退货已提交，等待管理员审批', 'success');
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); }
  },
  'purchase-return-review': async (form) => {
    const values = formValues(form);
    const note = String(values.note || '').trim();
    const mode = form.dataset.mode;
    if (mode === 'reject' && !note) { setFormError(form, '请填写驳回原因'); return; }
    try {
      if (mode === 'reject') {
        await store.action('purchase.return.reject', { id: form.dataset.id, returnId: form.dataset.returnId, reason: note });
        toast('采购退货已驳回', 'success');
      } else {
        await store.action('purchase.return.approve', { id: form.dataset.id, returnId: form.dataset.returnId, note });
        toast('采购退货已通过', 'success');
      }
      closeModal();
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); }
  },
  'purchase-ship': async (form) => {
    const values = formValues(form);
    try {
      await store.action('purchase.supplierShip', { id: form.dataset.id, input: { expressCompany: values.expressCompany, expressNo: values.expressNo } });
      closeModal();
      toast('已登记供应商直发', 'success');
      appHooks.refresh();
    } catch (error) {
      setFormError(form, error.message);
    }
  },
  purchase: async () => { await savePurchase(false); },
  'purchase-status': async (form) => {
    const values = formValues(form);
    const targetStatus = form.dataset.status;
    try {
      await store.action('purchase.status', { id: form.dataset.id, status: targetStatus, extra: { shippingCompany: values.shippingCompany, trackingNo: values.trackingNo, reason: values.reason, paid: values.paid } });
      closeModal(); toast('采购单状态已更新'); appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'purchase-batch-price': async (form) => {
    const values = formValues(form);
    if (!values.reason?.trim()) { setFormError(form, '请填写改价原因'); return; }
    const grouped = new Map();
    const oldGrouped = new Map();
    for (const row of form.querySelectorAll('.batch-purchase-price-row')) {
      const poId = row.dataset.id;
      const lineId = row.dataset.lineId;
      const price = Number(row.querySelector('.batch-purchase-line-price')?.value);
      if (!poId || !lineId) continue;
      if (!Number.isFinite(price) || price < 0) { setFormError(form, '采购价不能为负数'); return; }
      if (!grouped.has(poId)) grouped.set(poId, []);
      grouped.get(poId).push({ lineId, cost: price });
      if (!oldGrouped.has(poId)) oldGrouped.set(poId, []);
      oldGrouped.get(poId).push({ lineId, cost: Number(row.dataset.oldPrice) });
    }
    if (!grouped.size) { setFormError(form, '没有可改价的商品行'); return; }
    if (grouped.size > 50) { setFormError(form, '一次最多批量改 50 张采购单，请分批操作'); return; }
    try {
      let count = 0;
      for (const [poId, items] of grouped) {
        await store.action('purchase.price', { id: poId, items, reason: values.reason.trim() });
        count += 1;
      }
      closeModal();
      toast(`已批量更正 ${count} 张采购单的价格`);
      const undoRevision = store.state?.revision;
      showUndoBar(`已批量更正 ${count} 张采购单`, async () => {
        if ((store.state?.revision ?? 0) !== undoRevision) { toast('数据已经变化，不能撤销上一次批量改价', 'warn', 4000); return; }
        for (const [poId, items] of oldGrouped) {
          await store.action('purchase.price', { id: poId, items, reason: '撤销批量改价' });
        }
        appHooks.refresh();
        toast('已撤销上一次批量改价');
      });
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error', 5000); }
  },
  'purchase-price': async (form) => {
    const values = formValues(form);
    const items = [...form.querySelectorAll('.purchase-price-input')].map((input) => ({
      lineId: input.dataset.lineId,
      cost: Number(input.value),
    })).filter((item) => item.lineId);
    if (!values.reason?.trim()) { setFormError(form, '请填写改价原因'); return; }
    if (items.some((item) => !Number.isFinite(item.cost) || item.cost < 0)) { setFormError(form, '采购价不能为负数'); return; }
    try {
      await store.action('purchase.price', { id: form.dataset.id, items, reason: values.reason.trim() });
      closeModal();
      toast('已更正采购价，成本和毛利已重算');
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'purchase-batch-ship': async (form) => {
    const rows = [...form.querySelectorAll('tr[data-purchase-id]')].map((tr) => ({
      id: tr.dataset.purchaseId,
      no: purchaseList.rows.get(tr.dataset.purchaseId)?.no || tr.dataset.no || '',
      expressCompany: tr.querySelector('.batch-ship-company')?.value.trim() || '',
      expressNo: tr.querySelector('.batch-ship-no')?.value.trim() || '',
    })).filter((r) => r.expressNo);
    if (!rows.length) { setFormError(form, '请至少填写一张采购单的物流单号'); return; }
    let ok = 0;
    const failed = [];
    for (const row of rows) {
      try {
        await store.action('purchase.supplierShip', { id: row.id, input: { expressCompany: row.expressCompany, expressNo: row.expressNo } });
        ok += 1;
      } catch (error) {
        failed.push(`${row.no || row.id}：${error.message}`);
      }
    }
    closeModal();
    if (failed.length) toast(`已直发 ${ok} 张；失败 ${failed.length} 张：${failed[0]}`, 'warn', 8000);
    else toast(`已登记 ${ok} 张采购单直发，包裹已生成`, 'success');
    appHooks.refresh();
  },
  'purchase-batch-payment': async (form) => {
    const values = formValues(form);
    const riskConfirm = form.querySelector('[name="riskConfirm"]');
    if (riskConfirm && !riskConfirm.checked) { setFormError(form, '选中的采购单里有负毛利订单，请先勾选确认再付款'); return; }
    const items = [...form.querySelectorAll('.batch-pay-amount')]
      .map((input) => ({ id: input.dataset.id, amount: Number(input.value) || 0, unpaid: Number(input.dataset.unpaid) || 0 }))
      .filter((item) => item.amount > 0.005);
    if (!items.length) { setFormError(form, '请至少填写一张采购单的付款金额'); return; }
    const over = items.find((item) => item.amount > item.unpaid + 0.005);
    if (over) { setFormError(form, `有采购单付款金额超过待付（${over.unpaid.toFixed(2)} 元）`); return; }
    try {
      let total = 0;
      for (const item of items) {
        await store.action('purchase.payment', {
          id: item.id,
          amount: item.amount,
          date: values.date,
          method: values.method,
          note: values.note || '批量付款',
        });
        total += item.amount;
      }
      closeModal();
      toast(`已付款 ${items.length} 张，合计 ${money(total)}`, 'success', 3500);
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error', 5000); }
  },
  'purchase-payment': async (form) => {
    const values = formValues(form);
    const riskConfirm = form.querySelector('[name="riskConfirm"]');
    if (riskConfirm && !riskConfirm.checked) { setFormError(form, '这张采购单关联负毛利订单，请先勾选确认再付款'); return; }
    try {
      await store.action('purchase.payment', {
        id: form.dataset.id,
        amount: values.amount,
        date: values.date,
        method: values.method,
        note: values.note,
      });
      closeModal(); toast('付款已记录'); appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'purchase-freight': async (form) => {
    const values = formValues(form);
    try {
      await store.action('purchase.freight', { id: form.dataset.id, input: { freight: values.freight } });
      closeModal();
      toast('运费已更新');
      appHooks.refresh();
      await openPurchaseDetail(form.dataset.id);
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
});

/** 复制下单文本：优先 Clipboard API，局域网 http 下回退到 execCommand */
async function copyPurchaseText(text) {
  if (!text) return false;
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

document.addEventListener('dblclick', (event) => {
  if (event.target.closest('button, a, input, select')) return;
  const row = event.target.closest('#purchase-table tbody tr.purchase-row');
  if (row) openPurchaseDetail(row.dataset.id);
});

