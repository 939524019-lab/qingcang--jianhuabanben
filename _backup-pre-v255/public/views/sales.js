import {
  SALE_STATUS, generateDocumentNo, paymentStatus, PAYMENT_METHODS, saleDeleteImpact, customerBalance,
} from '../shared/domain.mjs';
import { store } from '../store.js';
import { openCustomerForm } from './master.js';
import { printSale, printSalesBatch, saleDocumentHTML } from '../print.js';
import {
  appHooks, closeModal, confirmDialog, emptyState, esc, formValues, icon, money, openModal,
  paymentBadge, qty, registerActions, registerForms, setFormError, statusBadge, statusLabel, toast, dateTime, today,
} from '../ui.js';
import {
  applyFilters, bindFilterInputs, filterBarHTML, getFilterState, inDateRange, inRange, matchKeyword,
  renderChips, resetFilters, setFilter,
} from '../filters.js';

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

function saveSelection() {
  try { sessionStorage.setItem(SELECTION_KEY, JSON.stringify([...selectedSaleIds])); } catch { /* 忽略 */ }
}

function restoreSelection() {
  try {
    const raw = sessionStorage.getItem(SELECTION_KEY);
    if (!raw) return;
    const ids = JSON.parse(raw);
    const alive = new Set(store.state.sales.map((s) => s.id));
    for (const id of ids) if (alive.has(id)) selectedSaleIds.add(id);
  } catch { /* 忽略 */ }
}

function selectedSales() {
  return store.state.sales.filter((s) => selectedSaleIds.has(s.id));
}

function updateSaleSelectionBar() {
  const bar = document.querySelector('#sale-batch-bar');
  const info = document.querySelector('#sale-batch-info');
  if (!bar || !info) return;
  const list = selectedSales();
  const unpaid = list.reduce((sum, s) => sum + Math.max(0, s.totalAmount - s.received), 0);
  if (!list.length) { bar.hidden = true; info.textContent = ''; return; }
  bar.hidden = false;
  info.textContent = `已选 ${list.length} 单 · 待收合计 ${money(Math.round(unpaid * 100) / 100)}`;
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
    options: Object.entries(SALE_STATUS).map(([value, meta]) => ({ value, label: meta.label })),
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
let serverMode = false;
try { serverMode = localStorage.getItem('qc-server-paging') === '1'; } catch { /* 忽略 */ }
let serverPage = 1;
let serverLoadTimer = null;
let serverRequestSeq = 0;
const SERVER_PAGE_SIZE = 50;

function saleRowHTML(s) {
  const pay = { key: s.payKey, unpaid: s.unpaid };
  const lines = s.lines || [];
  const rowQty = Number(s.totalQty) || lines.reduce((sum, l) => sum + Number(l.qty || 0), 0);
  return `<tr class="sale-row" data-id="${esc(s.id)}" data-no="${esc(s.no)}" data-customer="${esc(s.customerName)}" data-contact="${esc(s.contact || '')}" data-freight="${s.freight || 0}" data-qty="${rowQty}" data-price="${rowQty ? (s.totalAmount / rowQty).toFixed(2) : 0}" data-status="${esc(s.status)}" data-pay="${esc(pay.key || '')}" data-date="${esc(s.date)}" data-amount="${esc(String(s.totalAmount))}" data-unpaid="${esc(String(pay.unpaid))}" data-by="${esc(s.createdByName || '')}" data-search="">
    <td class="col-check"><input type="checkbox" class="sale-select" data-id="${esc(s.id)}" ${selectedSaleIds.has(s.id) ? 'checked' : ''}  /></td>
    <td><button class="link-btn code-text" data-action="view-sale" data-id="${esc(s.id)}" type="button">${esc(s.no)}</button><div class="cell-sub">${lines.length} 种商品</div></td>
    <td class="muted">${esc(s.date)}</td>
    <td><div class="cell-title">${esc(s.customerName)}</div></td>
    <td>${esc(s.contact || '—')}</td>
    <td style="max-width:180px"><div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(lines[0]?.name || '—')}${lines.length > 1 ? `<span class="muted"> 等 ${lines.length} 种</span>` : ''}</div></td>
    <td class="num">${qty(lines.reduce((sum, l) => sum + Number(l.qty || 0), 0))}</td>
    <td class="num">${(() => { const totalQty = lines.reduce((sum, l) => sum + Number(l.qty || 0), 0); return totalQty > 0 ? money(s.totalAmount / totalQty) : '—'; })()}</td>
    <td class="logi-cell">${s.shippingCompany || s.trackingNo ? `<div class="logi-co">${esc(s.shippingCompany || '—')}</div><div class="cell-sub code-text">${esc(s.trackingNo || '')}</div>` : '<span class="muted">—</span>'}</td>
    <td class="num money strong">${money(s.totalAmount)}</td><td class="num muted">${s.freight > 0 ? money(s.freight) : ''}</td>
    <td class="num ${pay.unpaid > 0 ? 'delta-minus' : 'muted'}">${money(pay.unpaid)}</td>
    <td>${statusBadge('sale', s.status)}</td>
    <td>${paymentBadge(s.totalAmount, s.received)}</td>
    <td class="muted">${esc(s.createdByName || '')}</td>
  </tr>`;
}

function serverPagerHTML(total, page, pages) {
  if (pages <= 1) return `<div class="pager"><span class="pager-info">共 ${total} 张 · 第 1/1 页</span></div>`;
  const btn = (p, label, disabled) => `<button class="btn sm ${disabled ? '' : ''}" data-action="server-page" data-page="${p}" type="button" ${disabled ? 'disabled' : ''}>${label}</button>`;
  return `<div class="pager"><span class="pager-info">共 ${total} 张 · 第 ${page}/${pages} 页</span>
    ${btn(1, '首页', page <= 1)}${btn(page - 1, '上一页', page <= 1)}
    ${btn(page + 1, '下一页', page >= pages)}${btn(pages, '末页', page >= pages)}</div>`;
}

async function loadServerPage(page = 1) {
  serverPage = page;
  const table = document.querySelector('#sale-table');
  if (!table) return;
  const state = getFilterState('sale-table');
  const params = new URLSearchParams({ page: String(page), size: String(SERVER_PAGE_SIZE) });
  for (const key of ['keyword', 'status', 'payment', 'dateFrom', 'dateTo', 'amountMin', 'amountMax', 'createdBy']) {
    if (state[key]) params.set({ keyword: 'q', payment: 'pay', dateFrom: 'from', dateTo: 'to', amountMin: 'min', amountMax: 'max', createdBy: 'by' }[key] || key, state[key]);
  }
  const seq = ++serverRequestSeq;
  table.classList.add('is-loading');
  try {
    const response = await fetch(`/api/sales/page?${params.toString()}`, { credentials: 'same-origin' });
    const data = await response.json();
    if (seq !== serverRequestSeq) return;
    if (!data.ok) throw new Error(data.error || '加载失败');
    const tbody = table.querySelector('tbody');
    tbody.innerHTML = data.rows.map(saleRowHTML).join('') + `<tr id="sale-empty" ${data.rows.length ? 'hidden' : ''}><td colspan="15" class="table-empty">没有符合筛选条件的销售单</td></tr>`;
    applyColumnOrder();
    ensureColumnResizers();
    applyTableMetrics();
    const countEl = document.querySelector('#sale-count');
    if (countEl) countEl.textContent = `共 ${data.total} 张销售单`;
    const sumEl = document.querySelector('#sale-sum');
    if (sumEl) sumEl.textContent = `合计 ${money(data.sums.amount)} · 待收 ${money(data.sums.unpaid)}`;
    const pager = serverPagerHTML(data.total, data.page, data.pages);
    for (const id of ['#sale-table-pager-top', '#sale-table-pager']) {
      const el = document.querySelector(id);
      if (el) el.innerHTML = pager;
    }
  } catch (error) {
    toast(error.message || '服务端分页加载失败', 'error');
  } finally {
    if (seq === serverRequestSeq) table.classList.remove('is-loading');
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
  const rows = [...tbody.querySelectorAll('tr.sale-row')];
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
  { key: 'check', label: '勾选' }, { key: 'no', label: '单号' }, { key: 'date', label: '日期' },
  { key: 'customer', label: '客户' }, { key: 'contact', label: '联系人' }, { key: 'items', label: '商品' },
  { key: 'qty', label: '数量' }, { key: 'price', label: '单价' }, { key: 'logi', label: '物流' },
  { key: 'amount', label: '金额' }, { key: 'freight', label: '运费' }, { key: 'unpaid', label: '待收' },
  { key: 'status', label: '状态' }, { key: 'pay', label: '收款' }, { key: 'by', label: '制单' },
];
const SALE_COL_KEY = 'qc-sale-columns';
function loadColumnOrder() {
  try {
    const saved = JSON.parse(localStorage.getItem(SALE_COL_KEY) || '[]');
    const keys = SALE_COLUMNS.map((c) => c.key);
    const clean = saved.filter((k) => keys.includes(k));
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

function openColumnSettings() {
  const renderList = () => saleColumnOrder.map((key, i) => {
    const col = SALE_COLUMNS.find((c) => c.key === key);
    return `<div class="col-setting-row"><span>${esc(col?.label || key)}</span>
      <span class="btn-row">
        <button class="icon-btn sm" data-action="move-sale-column" data-key="${key}" data-dir="up" type="button" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="icon-btn sm" data-action="move-sale-column" data-key="${key}" data-dir="down" type="button" ${i === saleColumnOrder.length - 1 ? 'disabled' : ''}>↓</button>
      </span></div>`;
  }).join('');
  openModal({
    title: '列设置',
    subtitle: '调整销售单列表的显示顺序，保存后生效',
    size: 'sm',
    body: `<div id="col-setting-list">${renderList()}</div>`,
    footer: `<button class="btn ghost" data-action="reset-sale-metrics" type="button">恢复默认宽高</button><button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" data-action="save-sale-columns" type="button">保存顺序</button>`,
  });
}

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

function showHoverCard(row) {
  const sale = store.state.sales.find((s) => s.id === row.dataset.id);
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
    hideTimer = setTimeout(closeHoverCard, 250);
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
  hideTimer = setTimeout(closeHoverCard, 900);
});

document.addEventListener('scroll', closeHoverCard, true);
document.addEventListener('click', (event) => {
  if (!event.target.closest('#sale-hover-card')) closeHoverCard();
}, true);

/** 列宽 / 行高：鼠标拖动调整，记住在本机 */
const COL_WIDTH_KEY = 'qc-sale-col-widths';
const ROW_HEIGHT_KEY = 'qc-sale-row-height';
const DEFAULT_COL_WIDTHS = {
  check: 42, no: 150, date: 104, customer: 160, contact: 100, items: 180, qty: 72, price: 96,
  logi: 150, amount: 112, freight: 88, unpaid: 100, status: 92, pay: 92, by: 82, actions: 168,
};
let colWidths = (() => {
  try { return { ...DEFAULT_COL_WIDTHS, ...(JSON.parse(localStorage.getItem(COL_WIDTH_KEY) || '{}') || {}) }; }
  catch { return { ...DEFAULT_COL_WIDTHS }; }
})();
let saleRowHeight = (() => {
  const saved = Number(localStorage.getItem(ROW_HEIGHT_KEY));
  return saved >= 28 && saved <= 140 ? saved : 44;
})();

function applyTableMetrics() {
  const table = document.querySelector('#sale-table');
  if (!table) return;
  table.classList.add('metric-table');
  table.style.tableLayout = 'fixed';
  table.style.setProperty('--sale-row-h', `${saleRowHeight}px`);
  let total = 0;
  for (const col of table.querySelectorAll('colgroup col')) {
    const key = col.dataset.col;
    if (!key) continue;
    const width = Number(colWidths[key]) || DEFAULT_COL_WIDTHS[key] || 100;
    col.style.width = `${width}px`;
    total += width;
  }
  table.style.width = `${Math.max(total, 100)}px`;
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
    saleRowHeight = 44;
    try { localStorage.setItem(ROW_HEIGHT_KEY, '44'); } catch { /* 忽略 */ }
    const table = document.querySelector('#sale-table');
    if (table) table.style.setProperty('--sale-row-h', '44px');
    const label = document.querySelector('#row-height-label');
    if (label) label.textContent = '44px';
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

export function renderSales() {
  selectedSaleIds.clear();
  restoreSelection();
  const sales = [...store.state.sales].sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`));
  const active = sales.filter((s) => s.status !== 'cancelled' && s.status !== 'returned');
  const total = active.reduce((sum, s) => sum + s.totalAmount, 0);
  const receivable = active.reduce((sum, s) => sum + Math.max(0, s.totalAmount - s.received), 0);
  const pending = active.filter((s) => s.status === 'pending').length;
  const processing = active.filter((s) => s.status === 'processing').length;
  const creators = [...new Set(sales.map((s) => s.createdByName).filter(Boolean))]
    .map((name) => ({ value: name, label: name }));
  const fields = SALE_FILTER_FIELDS.map((f) => (f.key === 'createdBy' ? { ...f, options: creators } : f));
  setTimeout(() => { applyColumnOrder(); ensureColumnResizers(); applyTableMetrics(); if (serverMode) loadServerPage(1); }, 0);
  return `<div class="section-stack">
    <section class="stat-grid">
      ${statCard('销售金额', money(total), `${active.length} 张有效销售单`, 'sale', '', { nav: '#/sales' })}
      ${statCard('待收款', money(receivable), '未收 + 部分收款', 'wallet', 'amber', { preset: 'unpaid' })}
      ${statCard('待确认', `${pending} <span class="unit">张</span>`, '需要确认客户订单', 'clipboard', pending ? 'blue' : '', { preset: 'pending' })}
      ${statCard('处理中', `${processing} <span class="unit">张</span>`, '采购/备货中，等待发出', 'truck', processing ? 'red' : '', { preset: 'processing' })}
    </section>

    <section class="card">
      <div class="toolbar">
        <div class="toolbar-left">
          <span class="card-sub" id="sale-count">共 ${sales.length} 张销售单</span>
          <span class="card-sub" id="sale-sum"></span>
        </div>
        <div class="toolbar-right">
          <button class="btn" data-action="preset-sale-filter" data-preset="returned" type="button">退货单</button>
          <button class="btn ghost" data-action="open-column-settings" type="button" title="调整列顺序">${icon('settings')} 列设置</button>
          <span class="row-height-handle" data-row-height-handle title="上下拖动调整行高（双击恢复默认）">↕ 行高 <em id="row-height-label">${saleRowHeight}px</em></span>
          <button class="btn ghost" data-action="toggle-server-paging" type="button" title="数据量大时开启，只加载当前页">${icon('refresh')} ${serverMode ? '分页模式：开' : '分页模式'}</button>
          <button class="btn" data-action="import-sales" type="button">${icon('upload')} 导入</button>
          <button class="btn" data-action="export-sales" type="button">${icon('download')} 导出</button>
          <button class="btn primary" data-nav="#/sales/new" type="button">${icon('plus')} 新建销售单</button>
        </div>
      </div>
      ${filterBarHTML('sale-table', fields)}
      <div class="report-note" style="padding:0 18px 6px">提示：在订单行上<strong>右键</strong>可打开全部操作（查看、退货、收款、打印、删除等）。</div>
      <div id="sale-table-pager-top" class="pager-top"></div>
      <div class="batch-bar" id="sale-batch-bar" hidden>
        <span class="batch-info" id="sale-batch-info"></span>
        <button class="btn sm" data-action="sale-batch-status" type="button">${icon('refresh')} 批量改状态</button>
        <button class="btn sm" data-action="sale-batch-payment" type="button">${icon('wallet')} 批量收款</button>
        <button class="btn sm" data-action="sale-batch-logistics" type="button">${icon('truck')} 批量填物流</button>
        <button class="btn sm" data-action="sale-batch-print" type="button">${icon('printer')} 批量打印</button>
        <button class="btn sm danger" data-action="sale-batch-delete" type="button">${icon('trash')} 批量删除</button>
        <button class="btn sm" data-action="export-selected-sales" type="button">${icon('download')} 导出选中</button>
        <button class="btn sm" data-action="select-all-filtered" type="button">选中全部筛选结果</button>
        <button class="btn sm ghost" data-action="copy-selected-nos" type="button">复制单号</button>
        <button class="btn sm ghost" data-action="copy-selected-tracking" type="button">复制物流单号</button>
        <button class="btn sm ghost" data-action="clear-sale-selection" type="button">清空选择</button>
      </div>
      ${sales.length ? `<div class="table-wrap"><table class="data-table metric-table" id="sale-table">
        <colgroup>${SALE_COLUMNS.map((c) => `<col data-col="${c.key}" />`).join('')}</colgroup>
        <thead><tr><th class="col-check"><input type="checkbox" id="sale-check-all" title="全选本页未收清的单" /></th><th class="sortable" data-sort="no">单号</th><th class="sortable" data-sort="date">日期</th><th class="sortable" data-sort="customer">客户</th><th class="sortable" data-sort="contact">联系人</th><th>商品</th><th class="num sortable" data-sort="qty">数量</th><th class="num sortable" data-sort="price">单价</th><th>物流</th><th class="num sortable" data-sort="amount">金额</th><th class="num sortable" data-sort="freight">运费</th><th class="num sortable" data-sort="unpaid">待收</th><th class="sortable" data-sort="status">状态</th><th>收款</th><th>制单</th></tr></thead>
        <tbody>${serverMode ? '' : sales.map((s) => {
          const pay = paymentStatus(s.totalAmount, s.received);
          return `<tr class="sale-row" data-id="${esc(s.id)}" data-no="${esc(s.no)}" data-customer="${esc(s.customerName)}" data-contact="${esc(s.contact || '')}" data-freight="${s.freight || 0}" data-qty="${s.totalQty || 0}" data-price="${s.totalQty ? (s.totalAmount / s.totalQty).toFixed(2) : 0}" data-status="${s.status}" data-pay="${pay.key}" data-date="${s.date}" data-amount="${s.totalAmount}" data-unpaid="${pay.unpaid}" data-by="${esc(s.createdByName || '')}" data-search="${esc(`${s.no} ${s.customerName} ${s.contact} ${s.phone} ${s.address} ${s.shippingCompany || ''} ${s.trackingNo || ''} ${s.lines.map((l) => `${l.code} ${l.name}`).join(' ')}`.toLowerCase())}">
            <td class="col-check"><input type="checkbox" class="sale-select" data-id="${esc(s.id)}" ${selectedSaleIds.has(s.id) ? 'checked' : ''}  /></td>
            <td><button class="link-btn code-text" data-action="view-sale" data-id="${esc(s.id)}" type="button">${esc(s.no)}</button><div class="cell-sub">${s.lines.length} 种商品</div></td>
            <td class="muted">${esc(s.date)}</td>
            <td><div class="cell-title">${esc(s.customerName)}</div></td>
    <td>${esc(s.contact || '—')}</td>
            <td style="max-width:180px"><div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.lines[0]?.name || '—')}${s.lines.length > 1 ? `<span class="muted"> 等 ${s.lines.length} 种</span>` : ''}</div></td>
            <td class="num">${qty(s.totalQty || s.lines.reduce((sum, l) => sum + Number(l.qty || 0), 0))}</td>
            <td class="num">${(() => { const q = Number(s.totalQty) || s.lines.reduce((sum, l) => sum + Number(l.qty || 0), 0); return q > 0 ? money(s.totalAmount / q) : '—'; })()}</td>
            <td class="logi-cell">${s.shippingCompany || s.trackingNo ? `<div class="logi-co">${esc(s.shippingCompany || '—')}</div><div class="cell-sub code-text">${esc(s.trackingNo || '')}</div>` : '<span class="muted">—</span>'}</td>
            <td class="num money strong">${money(s.totalAmount)}</td><td class="num muted">${s.freight > 0 ? money(s.freight) : ''}</td>
            <td class="num money ${pay.unpaid ? 'delta-minus' : 'muted'}">${money(pay.unpaid)}</td>
            <td>${statusBadge('sale', s.status)}</td>
            <td>${paymentBadge(s.totalAmount, s.received)}</td>
            <td class="muted" style="white-space:nowrap">${esc(s.createdByName || '—')}</td>
          </tr>`;
        }).join('')}
        <tr id="sale-empty" hidden><td colspan="15" class="table-empty">没有符合筛选条件的销售单</td></tr>
        </tbody></table></div><div id="sale-table-pager"></div>` : emptyState('sale', '还没有销售单', '客户确认礼盒需求后，创建第一张销售单，后续采购、发货、收款都围绕它记录。', `<button class="btn primary" data-nav="#/sales/new" type="button">${icon('plus')} 新建销售单</button>`)}
    </section>
  </div>`;
}

function statCard(label, value, foot, iconName, tone, action = null) {
  const attrs = action?.preset
    ? `data-action="preset-sale-filter" data-preset="${esc(action.preset)}"`
    : action?.nav ? `data-nav="${esc(action.nav)}"` : '';
  const tag = attrs ? 'button' : 'div';
  return `<${tag} class="stat-card interactive" ${attrs} type="button">
    <div class="stat-top"><span class="stat-label">${esc(label)}</span><span class="stat-icon ${tone}">${icon(iconName, 17)}</span></div>
    <div class="stat-value">${value}</div>
    <div class="stat-foot">${foot}</div>
  </${tag}>`;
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
      target.querySelector('.sale-line-price').value = Number(product.salePrice).toFixed(2);
      target.querySelector('.sale-line-qty').value = '1';
      recalcSale();
    } else {
      body.insertAdjacentHTML('beforeend', saleLineHTML({ productId: product.id, code: product.code, name: product.name, price: product.salePrice, qty: 1 }, rows.length + 1));
      renumberSale();
      recalcSale();
    }
  }
  const box = document.querySelector('#sale-product-list');
  if (box) box.hidden = true;
  const search = document.querySelector('#sale-product-search');
  if (search) search.value = '';
}

export function renderSaleForm(route) {
  const sale = route.id ? store.state.sales.find((s) => s.id === route.id) : null;
  if (route.id && !sale) return `<div class="section-stack"><div class="card">${emptyState('alert', '销售单不存在', '它可能已被取消或删除。', '<button class="btn" data-nav="#/sales" type="button">返回列表</button>')}</div></div>`;
  if (sale && !['pending', 'processing'].includes(sale.status)) {
    return `<div class="section-stack"><div class="card">${emptyState('alert', '该销售单当前不能编辑', `状态为「${statusLabel('sale', sale.status) || sale.status}」，只有「待确认 / 处理中」可以编辑；运费可在详情里单独修改。`, '<button class="btn" data-nav="#/sales" type="button">返回列表</button>')}</div></div>`;
  }
  const isEdit = Boolean(sale);
  const customerList = customers().filter((c) => c.active || c.id === sale?.customerId);
  const selectedCustomerLabel = sale
    ? (() => { const c = customerList.find((x) => x.id === sale.customerId); return c ? `${c.code} · ${c.name}` : ''; })()
    : '';
  const no = sale?.no || '保存后自动生成';
  const initialLines = sale?.lines?.length ? sale.lines : [{}];
  const initialGoods = sale?.goodsAmount ?? (initialLines.reduce((sum, l) => sum + (Number(l.amount) || 0), 0));
  const initialFreight = sale?.freight || 0;
  const initialFreightCost = sale?.freightCost || 0;
  const initialAmount = sale?.totalAmount || (initialGoods + initialFreight);
  const initialCost = sale?.totalCost || 0;
  const initialQty = sale?.totalQty || 0;
  const initialReceived = Math.min(initialAmount, sale?.received || 0);
  const initialKinds = sale?.lines?.length || 0;
  const currentCustomerBalance = customerBalance(store.state, sale?.customerId || '');
  const balanceAfter = Math.round((currentCustomerBalance - initialAmount) * 100) / 100;
  return `<form id="sale-form" data-form="sale" data-id="${sale?.id || ''}" data-expected-at="${sale?.updatedAt || ''}" class="order-layout" autocomplete="off">
    ${sale && sale.createdBy && store.user?.id && sale.createdBy !== store.user.id ? `<div class="banner warn" style="margin-bottom:10px">${icon('help')}<div>该单由 <strong>${esc(sale.createdByName || '其他成员')}</strong> 创建，你正在修改他人单据，保存后会记录本次修改人。</div></div>` : ''}
    <div class="order-main">
      <section class="card">
        <div class="card-head"><div><h3 class="card-title">${isEdit ? '编辑销售单' : '新建销售单'}</h3><p class="card-sub">先记录客户需求，再去采购；系统不要求现货库存</p></div><span class="badge ${sale ? SALE_STATUS[sale.status]?.tone : 'amber'}">${sale ? statusLabel('sale', sale.status) : '待确认'}</span></div>
        <div class="card-body">
          <div class="doc-meta">
            <div class="field"><label>单据编号</label><input value="${esc(no)}" readonly /></div>
            <div class="field"><label>下单日期</label><input type="date" id="sale-date" value="${esc(sale?.date || today())}" /></div>
            <div class="field"><label>客户 <span style="color:var(--danger)">*</span></label><div class="combo-wrap" style="display:flex;gap:6px"><div class="combo" style="flex:1"><input id="sale-customer-search" autocomplete="off" placeholder="输入客户名称 / 编码 / 电话搜索" value="${esc(selectedCustomerLabel)}" /><input type="hidden" id="sale-customer" value="${esc(sale?.customerId || '')}" /><div class="combo-list" id="sale-customer-list" hidden></div></div><button class="icon-btn" data-action="quick-add-customer" type="button" title="新增客户">${icon('plus', 15)}</button></div></div>
            <div class="field"><label>订单备注</label><input id="sale-note" value="${esc(sale?.note || '')}" placeholder="例如：企业logo、定制卡片" maxlength="500" /></div>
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
            <div class="field"><label>收货人</label><input id="sale-contact" value="${esc(sale?.contact || '')}" maxlength="60" placeholder="姓名" /></div>
            <div class="field"><label>联系电话</label><input id="sale-phone" value="${esc(sale?.phone || '')}" maxlength="40" placeholder="手机号" /></div>
            <div class="field span-all"><label>收货地址</label><input id="sale-address" value="${esc(sale?.address || '')}" maxlength="200" placeholder="省市区、街道、门牌号" /></div>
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
          <div class="field" style="margin-top:6px"><label>运费（客户承担）</label><input id="sale-freight" type="number" min="0" step="0.01" value="${Number(initialFreight).toFixed(2)}" /><span class="hint">计入订单金额；后期可在详情里随时改</span></div>
          <div class="field" style="margin-top:6px"><label>实付运费（选填）</label><input id="sale-freight-cost" type="number" min="0" step="0.01" value="${Number(initialFreightCost).toFixed(2)}" /><span class="hint">我们实际付给物流的钱，计入成本</span></div>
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
          <button class="btn primary lg block" data-action="save-sale" data-print="0" type="button">${icon('check')} ${isEdit ? '保存修改' : '保存销售单'}</button>
          <button class="btn block" data-action="save-sale" data-print="1" type="button">${icon('printer')} 保存并打印</button>
          <button class="btn ghost block" data-nav="#/sales" type="button">取消</button>
        </div>
      </section>
    </aside>
  </form>`;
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
  if (previous !== product.id || !price.value) price.value = Number(product.salePrice).toFixed(2);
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
  const customerId = form.querySelector('#sale-customer')?.value || '';
  const currentBalance = customerBalance(store.state, customerId);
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
    const editSale = form.dataset.id ? store.state.sales.find((s) => s.id === form.dataset.id) : null;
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

async function saveSale(print) {
  const form = saleForm();
  if (!form) return;
  const input = collectSale();
  const error = validateSale(input);
  if (error) { toast(error, 'error', 4500); return; }
  const id = form.dataset.id;
  const before = new Set(store.state.sales.map((s) => s.id));
  const buttons = [...form.querySelectorAll('[data-action="save-sale"]')];
  buttons.forEach((b) => { b.disabled = true; });
  try {
    await store.action(id ? 'sale.update' : 'sale.create', id ? { id, input } : { input });
    const saved = id ? store.state.sales.find((s) => s.id === id) : [...store.state.sales].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).find((s) => !before.has(s.id));
    toast(id ? '销售单已更新' : '销售单已创建');
    appHooks.navigate('#/sales', true);
    if (print && saved) setTimeout(() => printSale(saved.id), 350);
  } catch (err) {
    setFormError(form, err.message);
    toast(err.message, 'error', 5000);
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
}

/* ============================================================
   商品选择器 / 客户快捷新增
   ============================================================ */
/** 复制上一张销售单的商品明细，用于周期性补货 */
function copyLastSale() {
  const form = saleForm();
  if (!form) return;
  const currentId = form.dataset.id;
  const last = [...store.state.sales]
    .filter((s) => s.id !== currentId && s.status !== 'cancelled')
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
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

function openSaleMenu(event, row) {
  closeSaleMenu();
  const sale = store.state.sales.find((s) => s.id === row.dataset.id);
  if (!sale) return;
  const items = [{ action: 'view-sale', label: '查看详情' }];
  if (!['cancelled', 'returned'].includes(sale.status)) {
    items.push({ action: 'sale-status', status: 'returned', label: '整单退货', danger: true });
    items.push({ action: 'sale-partial-return', label: '部分退货（按件 / 运费）' });
  }
  if (sale.status === 'shipped') {
    items.push({ action: 'sale-status', status: 'completed', label: '手动确认收货（完成）' });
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

document.addEventListener('contextmenu', (event) => {
  const row = event.target.closest('#sale-table tbody tr.sale-row');
  if (!row) return;
  event.preventDefault();
  openSaleMenu(event, row);
});

document.addEventListener('click', (event) => {
  if (!event.target.closest('#sale-context-menu')) closeSaleMenu();
}, true);
document.addEventListener('scroll', closeSaleMenu, true);
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeSaleMenu(); });

/** 部分退货：按商品件数 + 运费退 */
function openPartialReturn(id) {
  const sale = store.state.sales.find((s) => s.id === id);
  if (!sale) return;
  const rows = sale.lines.map((line) => {
    const remaining = Math.max(0, Number(line.qty) - Number(line.returnedQty || 0));
    return `<tr class="pr-row" data-line-id="${esc(line.id)}" data-price="${line.price}" data-max="${remaining}">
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
      <div class="table-wrap" style="max-height:320px;overflow:auto"><table class="data-table"><thead><tr><th>商品</th><th class="num">单价</th><th class="num">已退/总数</th><th class="num">本次退货</th><th class="num">小计</th></tr></thead><tbody>${rows}</tbody></table></div>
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

export function openSaleDetail(id) {
  const sale = store.state.sales.find((s) => s.id === id);
  if (!sale) return;
  const pay = paymentStatus(sale.totalAmount, sale.received);
  const linkedPurchases = store.state.purchases.filter((p) => p.salesId === id);
  const nextButtons = (SALE_STATUS[sale.status]?.next || []).map((status) => {
    const label = SALE_STATUS[status].label;
    if (status === 'cancelled') return `<button class="btn danger" data-action="sale-status" data-id="${esc(id)}" data-status="cancelled" type="button">${icon('rotate')} 取消订单</button>`;
    if (status === 'returned') return `<button class="btn danger" data-action="sale-status" data-id="${esc(id)}" data-status="returned" type="button">${icon('rotate')} 退货</button>`;
    if (status === 'shipped' && sale.status === 'returned') return `<button class="btn" data-action="sale-status" data-id="${esc(id)}" data-status="shipped" type="button">${icon('rotate')} 撤销退货</button>`;
    return `<button class="btn ${status === 'shipped' ? 'primary' : ''}" data-action="sale-status" data-id="${esc(id)}" data-status="${status}" type="button">${icon('arrowRight')} 转为${label}</button>`;
  }).join('');
  openModal({
    title: '销售单详情',
    subtitle: `${sale.no} · ${sale.date}`,
    size: 'xl',
    body: `<div class="detail-topline">
      <div class="detail-pill"><span>订单状态</span>${statusBadge('sale', sale.status)}</div>
      ${sale.status === 'shipped' && pay.unpaid <= 0.005 ? `<div class="banner info" style="margin:0">${icon('check')}<div>已收清，可以点下方「转为已完成」把订单归档。</div></div>` : ''}
      <div class="detail-pill"><span>收款</span>${paymentBadge(sale.totalAmount, sale.received)} <strong>${money(sale.received)}</strong> / ${money(sale.totalAmount)}</div>
      <div class="detail-pill"><span>待收</span><strong class="${pay.unpaid ? 'delta-minus' : ''}">${money(pay.unpaid)}</strong></div>
      <div class="detail-pill"><span>运费</span><strong>${money(sale.freight)}</strong>${sale.freightCost ? `<span class="muted"> · 实付 ${money(sale.freightCost)}</span>` : ''}
        <button class="link-btn" data-action="edit-sale-freight" data-id="${esc(id)}" type="button">修改</button></div>
      <div class="detail-pill"><span>制单</span><strong>${esc(sale.createdByName || '—')}</strong></div>
    </div>
    <div class="detail-info-grid">
      <div class="info-row"><span>客户名称</span><strong>${esc(sale.customerName || '—')}</strong></div>
      <div class="info-row"><span>联系人</span><strong>${esc(sale.contact || '—')}</strong></div>
      <div class="info-row"><span>联系电话</span><strong class="mono">${esc(sale.phone || '—')}</strong>${sale.phone ? `<button class="link-btn" data-action="copy-value" data-value="${esc(sale.phone)}" type="button">复制</button>` : ''}</div>
      <div class="info-row"><span>物流公司</span><strong>${esc(sale.shippingCompany || '—')}</strong></div>
      <div class="info-row span-2"><span>收货地址</span><strong class="info-address">${esc(sale.address || '—')}</strong>${sale.address ? `<button class="link-btn" data-action="copy-value" data-value="${esc(sale.address)}" type="button">复制</button>` : ''}</div>
      <div class="info-row"><span>物流单号</span><strong class="mono">${esc(sale.trackingNo || '—')}</strong>${sale.trackingNo ? `<button class="link-btn" data-action="copy-tracking" data-no="${esc(sale.trackingNo)}" type="button">复制</button>` : ''}</div>
    </div>
    ${saleDocumentHTML(sale, store.state.settings, { internal: false })}
    <div class="linked-box">
      <div class="linked-head"><strong>退货信息</strong>${sale.status === 'returned' ? '<span class="badge gray">已退货</span>' : ''}</div>
      <div class="summary-row"><span>货品总额</span><strong>${money(sale.goodsAmount)}</strong></div>
      <div class="summary-row"><span>运费（客户承担）</span><strong>${money(sale.freight)}</strong></div>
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
        const linked = (store.state.returnOrders || []).filter((r) => r.originalSaleId === id);
        if (!linked.length) return '';
        return `<div class="linked-head" style="margin-top:10px"><strong>关联退货单（${linked.length} 张）</strong><span class="badge gray">负数销售单</span></div>`
          + linked.map((r) => `<div class="payment-row"><button class="link-btn code-text" data-action="open-return-order" data-id="${esc(r.id)}" type="button">${esc(r.no)}</button><span class="mono">${esc(r.date)}</span><strong class="delta-minus">${money(r.amount)}</strong><span class="payment-note">${esc((r.items || []).map((i) => `${i.name}×${i.qty}`).join('、') || '')}${r.refundNo ? ` · 退款 ${esc(r.refundNo)}` : ''}</span></div>`).join('');
      })()}
    </div>
    <div class="linked-box">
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
    <div class="linked-box">
      <div class="linked-head"><strong>关联采购单</strong><button class="link-btn" data-action="create-purchase-from-sale" data-id="${esc(id)}" type="button">+ 为此单创建采购</button></div>
      ${linkedPurchases.length ? linkedPurchases.map((p) => `<button class="linked-row" data-action="view-purchase" data-id="${esc(p.id)}" type="button"><span class="code-text">${esc(p.no)}</span><span>${esc(p.supplierName)}</span>${statusBadge('purchase', p.status)}<strong>${money(p.totalAmount)}</strong></button>`).join('') : '<div class="report-note">还没有关联采购单。客户确认后，可以在这里直接创建采购。</div>'}
      ${(() => {
        const po = linkedPurchases.find((p) => p.status !== 'cancelled');
        if (!po) return '';
        const saleQty = (sale.lines || []).reduce((sum, l) => sum + Number(l.qty || 0), 0);
        const poQty = (po.lines || []).reduce((sum, l) => sum + Number(l.qty || 0), 0);
        if (saleQty === poQty) return '';
        return `<div class="banner warn" style="margin-top:8px">${icon('help')}<div>关联采购单 <strong>${esc(po.no)}</strong> 的数量（${poQty}）与销售数量（${saleQty}）不一致，请到采购单调整。</div></div>`;
      })()}
      ${sale.status === 'returned' && linkedPurchases.some((p) => p.status !== 'cancelled') ? `<div class="banner info" style="margin-top:8px">${icon('help')}<div>订单已退货，但关联采购单仍在进行。如果货物要退回供应商，请点开采购单取消；采购单取消后，它的运费和成本不会再计入报表。</div></div>` : ''}
    </div>
    <div class="audit-mini">最近更新：${esc(sale.updatedByName || sale.createdByName || '')} · ${esc(dateTime(sale.updatedAt))}</div>`,
    footer: `<button class="btn" data-action="close-modal" type="button">关闭</button>
      ${['shipped', 'completed'].includes(sale.status) ? `<button class="btn" data-action="sale-partial-return" data-id="${esc(id)}" type="button">部分退货</button><button class="btn danger" data-action="sale-status" data-id="${esc(id)}" data-status="returned" type="button">整单退货</button>` : ''}
      ${['pending', 'processing'].includes(sale.status) ? `<button class="btn" data-action="edit-sale" data-id="${esc(id)}" type="button">${icon('edit')} 编辑</button>` : ''}
      ${pay.unpaid > 0 ? `<button class="btn primary" data-action="sale-payment" data-id="${esc(id)}" type="button">${icon('wallet')} 记收款</button>` : ''}
      <button class="btn" data-action="print-sale" data-id="${esc(id)}" type="button">${icon('printer')} 打印客户联</button>
      <button class="btn ghost" data-action="print-sale-internal" data-id="${esc(id)}" type="button">${icon('printer')} 内部联</button>
      ${nextButtons}`,
  });
}

function openSaleStatus(id, status) {
  const sale = store.state.sales.find((s) => s.id === id);
  if (!sale) return;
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
    balanceBeforeReturn = customerBalance(store.state, sale.customerId);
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

/** 从单号前缀猜快递公司，减少手选 */
function detectCourier(no) {
  const t = String(no || '').trim().toUpperCase();
  if (/^SF/.test(t)) return '顺丰';
  if (/^(JD|JDV|JDX|JDZ)/.test(t)) return '京东';
  if (/^(DB|DPK)/.test(t)) return '德邦';
  if (/^YT/.test(t)) return '圆通';
  if (/^(ZTO|75|76|78|68)/.test(t)) return '中通';
  if (/^(YD|43|46)/.test(t)) return '韵达';
  if (/^(JT|J\s*T)/.test(t)) return '极兔';
  if (/^(STO|77|88)/.test(t)) return '申通';
  if (/^EMS|^E[A-Z]/.test(t)) return '邮政';
  if (/^9/.test(t)) return '顺丰';
  return '';
}

/** 批量填物流：粘贴一串单号，按单分发并自动置为已发货 */
function openSaleBatchLogistics() {
  const list = selectedSales().sort((a, b) => `${a.date}${a.no}`.localeCompare(`${b.date}${b.no}`));
  if (!list.length) { toast('请先勾选要填物流的销售单', 'warn'); return; }
  const rows = list.map((s) => `<tr class="logi-row" data-id="${esc(s.id)}">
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
      <div class="btn-row" style="margin-bottom:8px"><button class="btn sm" type="button" data-action="distribute-logistics">按行填入</button><button class="btn sm ghost" type="button" data-action="clear-logistics">清空</button>
        <label class="check-inline" style="margin-left:auto;font-size:12px;color:var(--ink-soft)"><input type="checkbox" id="logi-mark-shipped" checked /> 保存后同时置为「已发货」</label></div>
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
function openBatchStatus() {
  const selected = selectedSales();
  if (!selected.length) { toast('请先勾选销售单', 'warn'); return; }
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
function deleteSaleConfirm(id) {
  const sale = store.state.sales.find((s) => s.id === id);
  if (!sale) return;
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
function openSaleBatchPayment() {
  const list = selectedSales().sort((a, b) => `${a.date}${a.no}`.localeCompare(`${b.date}${b.no}`));
  if (!list.length) { toast('请先勾选要收款的销售单', 'warn'); return; }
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

function openSalePayment(id) {
  const sale = store.state.sales.find((s) => s.id === id);
  if (!sale) return;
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

function openSaleFreight(id) {
  const sale = store.state.sales.find((s) => s.id === id);
  if (!sale) return;
  openModal({
    title: '修改运费',
    subtitle: `${sale.no} · ${sale.customerName} · 当前订单金额 ${money(sale.totalAmount)}`,
    size: 'sm',
    body: `<form id="sale-freight-form" data-form="sale-freight" data-id="${esc(id)}">
      <div class="banner info">${icon('help')}<div>销售运费由<strong>客户承担</strong>，会计入订单金额和待收；实付运费是我们实际付给物流的成本。后期核对后可以随时修改，不受单据状态限制。</div></div>
      <div class="form-grid cols-2">
        <div class="field"><label>运费（客户承担）</label><input name="freight" type="number" min="0" step="0.01" value="${Number(sale.freight).toFixed(2)}" /></div>
        <div class="field"><label>实付运费（选填）</label><input name="freightCost" type="number" min="0" step="0.01" value="${Number(sale.freightCost || 0).toFixed(2)}" /></div>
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
registerActions({
  'view-sale': (el) => openSaleDetail(el.dataset.id),
  'server-page': (el) => loadServerPage(Number(el.dataset.page) || 1),
  'toggle-server-paging': () => {
    serverMode = !serverMode;
    try { localStorage.setItem('qc-server-paging', serverMode ? '1' : '0'); } catch { /* 忽略 */ }
    toast(serverMode ? '已开启服务端分页（每页 50 张）' : '已切回本地分页', 'success');
    appHooks.refresh();
  },
  'sale-partial-return': (el) => openPartialReturn(el.dataset.id),
  'sale-batch-status': () => openBatchStatus(),
  'open-column-settings': () => openColumnSettings(),
  'move-sale-column': (el) => {
    const { key, dir } = el.dataset;
    const i = saleColumnOrder.indexOf(key);
    const j = dir === 'up' ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= saleColumnOrder.length) return;
    [saleColumnOrder[i], saleColumnOrder[j]] = [saleColumnOrder[j], saleColumnOrder[i]];
    document.querySelector('#col-setting-list').innerHTML = saleColumnOrder.map((k, idx) => {
      const col = SALE_COLUMNS.find((c) => c.key === k);
      return `<div class="col-setting-row"><span>${esc(col?.label || k)}</span><span class="btn-row">
        <button class="icon-btn sm" data-action="move-sale-column" data-key="${k}" data-dir="up" type="button" ${idx === 0 ? 'disabled' : ''}>↑</button>
        <button class="icon-btn sm" data-action="move-sale-column" data-key="${k}" data-dir="down" type="button" ${idx === saleColumnOrder.length - 1 ? 'disabled' : ''}>↓</button>
      </span></div>`;
    }).join('');
  },
  'save-sale-columns': () => {
    try { localStorage.setItem(SALE_COL_KEY, JSON.stringify(saleColumnOrder)); } catch { /* 忽略 */ }
    closeModal();
    applyColumnOrder();
    toast('列顺序已保存', 'success');
  },
  'reset-sale-metrics': () => {
    colWidths = { ...DEFAULT_COL_WIDTHS };
    saleRowHeight = 44;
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
          await store.action('sale.partialReturn.void', { id, returnId });
          toast('已撤销部分退货，客户余额已更新');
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
  'print-selected-internal': () => {
    const ids = [...selectedSaleIds];
    if (!ids.length) { toast('请先勾选销售单', 'warn'); return; }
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
  'sale-batch-delete': () => {
    const ids = [...selectedSaleIds];
    if (!ids.length) { toast('请先勾选销售单', 'warn'); return; }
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
  'open-return-order': (el) => {
    const order = (store.state.returnOrders || []).find((r) => r.id === el.dataset.id);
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
  'distribute-logistics': () => {
    const lines = (document.querySelector('#logi-paste')?.value || '')
      .split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    if (!lines.length) { toast('请先粘贴物流单号', 'warn'); return; }
    const rows = [...document.querySelectorAll('#sale-batch-logistics .logi-row')];
    rows.forEach((row, i) => {
      const tracking = lines[i] || '';
      row.querySelector('.logi-tracking').value = tracking;
      const company = detectCourier(tracking);
      if (company) row.querySelector('.logi-company').value = company;
    });
    if (lines.length > rows.length) toast(`有 ${lines.length - rows.length} 个单号没有对应单据，未填入`, 'warn', 4000);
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
    const list = selectedSales();
    if (!list.length) { toast('请先勾选销售单', 'warn'); return; }
    const ok = await copyText(list.map((s) => s.no).join('\n'));
    toast(ok ? `已复制 ${list.length} 个单号` : '复制失败，请手动选择', ok ? 'success' : 'warn');
  },
  'copy-selected-tracking': async () => {
    const list = selectedSales().filter((s) => s.trackingNo);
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
  if (t.id === 'sale-freight' || t.id === 'sale-freight-cost' || t.id === 'sale-received') recalcSale();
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
  if (s.status && s.status !== 'all' && row.dataset.status !== s.status) return false;
  if (s.payment && s.payment !== 'all' && row.dataset.pay !== s.payment) return false;
  if (!inDateRange(row.dataset.date, s.dateFrom, s.dateTo)) return false;
  if (!inRange(row.dataset.amount, s.amountMin, s.amountMax)) return false;
  if (s.createdBy && s.createdBy !== 'all' && row.dataset.by !== s.createdBy) return false;
  return true;
}

/** 销售列表筛选：搜索 + 状态 + 收款状态 + 日期 + 金额 + 制单人 全部可叠加，并分页 */
export function applySaleFilters(options = {}) {
  const table = document.getElementById('sale-table');
  if (!table) return 0;
  if (serverMode) { scheduleServerLoad(); return 0; }
  const result = applyFilters('sale-table', {
    rowSelector: 'tbody tr.sale-row',
    countEl: '#sale-count',
    emptyEl: '#sale-empty',
    pagerEl: ['#sale-table-pager-top', '#sale-table-pager'],
    noun: '张销售单',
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
  const amount = result.matched.reduce((sum, row) => sum + (Number(row.dataset.amount) || 0), 0);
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
  'sale-batch-print': async (form) => {
    const mode = form.querySelector('[name="mode"]:checked')?.value || 'both';
    const ids = [...selectedSaleIds];
    closeModal();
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
    const target = store.state.sales.find((s) => s.id === form.dataset.id);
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
    const bad = items.find((item) => item.trackingNo && !/^[A-Za-z0-9-]{6,40}$/.test(item.trackingNo));
    if (bad) { setFormError(form, `物流单号「${bad.trackingNo}」格式不正确（6-40 位字母数字）`); return; }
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











