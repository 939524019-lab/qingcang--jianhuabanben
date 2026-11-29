import { emptyState, esc, money, qty, registerActions, confirmDialog, toast, appHooks, icon, openModal, today } from '../ui.js';
import { store } from '../store.js';
import { returnDeleteImpact } from '../shared/domain.mjs';
import { openSaleDetail } from './sales.js';
import { filterBarHTML, getFilterState, renderChips, setFilter } from '../filters.js';
import { downloadCSV } from '../csv.js';
import { openSavedViews } from '../saved-views.js';
import { docPageHTML, docKVHTML } from '../doc-page.js';

const selectedReturns = new Set();
const selectedReturnAmount = new Map();

/* ============================================================
   v2.90（登录瘦身第 2 步）：退货列表改调 /api/list?kind=returnOrders
   —— 只取当页，类型/客户/日期/金额筛选与合计都在服务端。
   ============================================================ */
const RETURN_PAGE_SIZE = 50;
const returnList = { page: 1, pages: 1, total: 0, stats: null, rows: new Map(), seq: 0 };

function returnHasFilter() {
  const s = getFilterState('return-table') || {};
  return Object.entries(s).some(([key, value]) => key !== 'keyword' && value !== undefined && value !== null && value !== '' && value !== 'all')
    || Boolean(String(s.keyword || '').trim());
}

function returnQueryParams(page = 1) {
  const s = getFilterState('return-table') || {};
  const params = new URLSearchParams({ kind: 'returnOrders', page: String(page), size: String(RETURN_PAGE_SIZE) });
  const map = { keyword: 'q', type: 'type', customer: 'customer', dateFrom: 'from', dateTo: 'to', amountMin: 'min', amountMax: 'max' };
  for (const [key, target] of Object.entries(map)) {
    const value = s[key];
    if (value === undefined || value === null || value === '' || value === 'all') continue;
    params.set(target, String(value));
  }
  return params;
}

function returnFilterFields() {
  // 客户下拉用客户档案（slim 后 returnOrders 不再下发）
  const customers = (store.state.customers || [])
    .filter((c) => c.active !== false)
    .sort((a, b) => a.code.localeCompare(b.code, 'zh-CN'))
    .map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }));
  return [
    { key: 'customer', label: '客户', type: 'select', options: customers },
    { key: 'dateFrom', label: '开始日期', type: 'date' },
    { key: 'dateTo', label: '结束日期', type: 'date' },
    { key: 'amountMin', label: '金额≥', type: 'number', placeholder: '0' },
    { key: 'amountMax', label: '金额≤', type: 'number', placeholder: '不限' },
  ];
}

export function applyReturnFilters(options = {}) {
  if (!document.querySelector('#return-body')) return;
  if (!options.keepPage) returnList.page = 1;
  renderChips('return-table', returnFilterFields());
  return loadReturnPage(returnList.page);
}

function returnStatSnapshot() {
  if (returnList.stats) return returnList.stats;
  const list = store.state.returnOrders || [];
  return {
    count: list.length,
    amount: Math.round(list.reduce((sum, r) => sum + -Number(r.amount || 0), 0) * 100) / 100,
  };
}

function returnPagerHTML(total, page, pages) {
  if (pages <= 1) return `<div class="pager"><span class="pager-info">共 ${total} 张 · 第 1/1 页</span></div>`;
  const btn = (p, label, disabled) => `<button class="btn sm" data-action="return-page" data-page="${p}" type="button" ${disabled ? 'disabled' : ''}>${label}</button>`;
  return `<div class="pager"><span class="pager-info">共 ${total} 张 · 第 ${page}/${pages} 页</span>
    ${btn(1, '首页', page <= 1)}${btn(page - 1, '上一页', page <= 1)}
    ${btn(page + 1, '下一页', page >= pages)}${btn(pages, '末页', page >= pages)}</div>`;
}

function returnRowHTML(r) {
  const ops = [
    `<button class="sp-op" data-action="view-return-detail" data-id="${esc(r.id)}" type="button" title="查看退货单">${icon('file')}</button>`,
    store.user?.role === 'admin' ? `<button class="sp-op" data-action="delete-return" data-id="${esc(r.id)}" type="button" title="删除退货单（冲回退货入账）">${icon('trash')}</button>` : '',
  ].filter(Boolean).join('');
  return `<tr class="return-row" data-id="${esc(r.id)}" data-date="${esc(r.date)}" data-amount="${Math.abs(Number(r.amount) || 0)}" data-customer="${esc(r.customerId)}" data-type="${r.type}" data-search="${esc(`${r.no} ${r.originalSaleNo} ${r.customerName} ${(r.items || []).map((i) => i.name).join(' ')}`.toLowerCase())}">
    <td class="col-check sp-fix-1"><input type="checkbox" class="return-select" data-id="${esc(r.id)}" ${selectedReturns.has(r.id) ? 'checked' : ''} /></td>
    <td class="sp-fix-2"><button class="link-btn code-text" data-action="view-return-detail" data-id="${esc(r.id)}" type="button">${esc(r.no)}</button></td>
    <td class="sp-at mono">${esc(r.date)}</td>
    <td><button class="link-btn code-text" data-action="open-return-sale" data-sale-id="${esc(r.originalSaleId)}" type="button">${esc(r.originalSaleNo || '—')}</button></td>
    <td class="sp-cust">${esc(r.customerName || '—')}</td>
    <td class="sp-address" title="${esc((r.items || []).map((i) => i.name).join('、'))}">${esc((r.items || []).map((i) => `${i.name}×${i.qty}`).join('、') || '—')}</td>
    <td class="num">${qty((r.items || []).reduce((sum, i) => sum + Number(i.qty || 0), 0))}</td>
    <td class="num sp-unpaid-none">${money(r.amount)}</td>
    <td class="num delta-plus">+${money(-r.amount)}</td>
    <td class="sp-by">${esc(r.by || '—')}</td>
    <td class="col-ops sp-fix-end"><div class="sp-ops">${ops}</div></td>
  </tr>`;
}

function updateReturnHeader() {
  const stats = returnStatSnapshot();
  const countEl = document.querySelector('#return-count');
  if (countEl) countEl.textContent = `共 ${returnList.total} 张`;
  const badge = document.querySelector('#return-amount-badge');
  if (badge) badge.textContent = `退货金额 ${money(stats.amount)}`;
  const setHtml = (selector, html) => { const el = document.querySelector(selector); if (el) el.innerHTML = html; };
  setHtml('#return-stat-amount', money(stats.amount));
  setHtml('#return-stat-count', `${Number(stats.count) || 0} <em>张</em>`);
  setHtml('#return-stat-full', `${Number(stats.full) || 0} <em>张</em>`);
  setHtml('#return-stat-partial', `${Number(stats.partial) || 0} <em>张</em>`);
  const counts = { '': stats.count, full: stats.full || 0, partial: stats.partial || 0, freight: stats.freight || 0 };
  document.querySelectorAll('#return-tabs .status-tab').forEach((el) => {
    const span = el.querySelector('span');
    if (span) span.textContent = String(counts[el.dataset.type || ''] || 0);
  });
}

function applyReturnPage(data) {
  returnList.page = Number(data.page) || 1;
  returnList.pages = Number(data.pages) || 1;
  returnList.total = Number(data.total) || 0;
  if (data.stats) returnList.stats = data.stats;
  returnList.rows = new Map((data.rows || []).map((row) => [row.id, row]));
  const host = document.querySelector('#return-body');
  if (!host) return;
  if (!returnList.total && !returnHasFilter()) {
    host.innerHTML = emptyState('rotate', '还没有退货单', '在销售单上右键选择「整单退货」或「部分退货」，会自动生成负数退货单并计入客户余额。');
  } else {
    const rows = data.rows || [];
    host.innerHTML = `<div class="table-wrap"><table class="data-table metric-table table-dense sp-table" id="return-table">
      <colgroup><col style="width:34px"><col style="width:132px"><col style="width:86px"><col style="width:132px"><col><col style="width:220px"><col style="width:70px"><col style="width:104px"><col style="width:104px"><col style="width:82px"><col style="width:88px"></colgroup>
      <thead><tr><th class="col-check sp-fix-1"><input type="checkbox" id="return-select-all" /></th><th class="sp-fix-2">退货单号</th><th>日期</th><th>原销售单</th><th>客户</th><th>商品</th><th class="num">数量</th><th class="num">金额</th><th class="num">余额影响</th><th>操作人</th><th class="col-ops sp-fix-end"></th></tr></thead>
      <tbody>${rows.map(returnRowHTML).join('')}<tr id="return-empty" ${rows.length ? 'hidden' : ''}><td colspan="11" class="table-empty">没有符合筛选条件的退货单</td></tr></tbody>
    </table></div><div class="sp-foot"><div id="return-table-pager" class="sp-pager">${returnPagerHTML(returnList.total, returnList.page, returnList.pages)}</div></div>`;
  }
  updateReturnHeader();
  updateReturnBar();
}

async function loadReturnPage(page = 1) {
  const host = document.querySelector('#return-body');
  if (!host) return;
  returnList.page = page;
  const seq = ++returnList.seq;
  try {
    const response = await fetch(`/api/list?${returnQueryParams(page).toString()}`, { credentials: 'same-origin' });
    if (response.status === 404 || response.status === 405) throw new Error('服务端版本过旧（缺少 /api/list），请重启服务或部署新版本');
    const data = await response.json();
    if (seq !== returnList.seq) return;
    if (!data.ok) throw new Error(data.error || '退货单加载失败');
    applyReturnPage(data);
  } catch (error) {
    if (seq !== returnList.seq) return;
    const target = document.querySelector('#return-body');
    if (target) target.innerHTML = `<div class="table-empty">${esc(error.message || '退货单加载失败')}，<button class="link-btn" data-action="reload-return-page" type="button">重试</button></div>`;
    toast(error.message || '退货单加载失败', 'error');
  }
}

export function renderReturns() {
  const stats = returnStatSnapshot();
  const current = getFilterState('return-table')?.type || '';
  const tabs = [['', '全部', stats.count], ['full', '整单退货', stats.full || 0], ['partial', '部分退货', stats.partial || 0], ['freight', '仅退运费', stats.freight || 0]];
  return `<div class="section-stack sp-page">
    <div class="sp-head">
      <div class="sp-head-text"><h2>退货</h2><p>负数销售单，关联原单并计入客户余额</p></div>
      <div class="sp-head-actions">
        <button class="btn" data-action="reload-return-page" type="button">${icon('refresh')} 刷新</button>
      </div>
    </div>

    <div class="sp-money">
      <div class="sp-money-cell"><span class="sp-money-k">退货金额</span><span class="sp-money-v ${stats.amount ? 'is-due' : 'is-zero'}" id="return-stat-amount">${money(stats.amount)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">退货单</span><span class="sp-money-v" id="return-stat-count">${stats.count} <em>张</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">整单退货</span><span class="sp-money-v" id="return-stat-full">${stats.full || 0} <em>张</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">部分退货</span><span class="sp-money-v" id="return-stat-partial">${stats.partial || 0} <em>张</em></span></div>
      <div class="sp-money-note">退货金额计入客户余额，不自动退款</div>
    </div>

    <div class="sp-workbar">
      <div class="sp-tabs" id="return-tabs">${tabs.map(([value, label, count]) => `<button class="status-tab ${current === value ? 'active' : ''}" data-action="return-type-tab" data-type="${value}" type="button">${label}<span>${count || 0}</span></button>`).join('')}</div>
      <div class="sp-workbar-right">
        <button class="sp-tool" data-action="return-saved-views" type="button" title="保存的筛选视图">${icon('search')} 视图</button>
      </div>
    </div>

    <div class="sp-filter">${filterBarHTML('return-table', returnFilterFields(), { searchPlaceholder: '退货单号 / 原销售单 / 客户 / 商品' })}</div>

    <section class="sp-card">
      <div class="sp-card-top">
        <span class="sp-card-meta" id="return-count">共 ${returnList.total} 张</span>
        <span class="badge amber" id="return-amount-badge">退货金额 ${money(stats.amount)}</span>
        <span class="sp-card-meta sp-dim">勾选后可在底部批量导出 / 退款 / 删除</span>
      </div>
      <div id="return-body"><div class="table-empty">正在加载退货单…</div></div>
      <div class="batch-bar" id="return-batch-bar" hidden>
        <span class="batch-info" id="return-batch-info"></span>
        <button class="btn sm" data-action="return-batch-export" type="button">${icon('download')} 导出选中</button>
        <button class="btn sm" data-action="return-batch-refund" type="button">${icon('wallet')} 批量退款</button>
        ${store.user?.role === 'admin' ? `<button class="btn sm danger" data-action="return-batch-delete" type="button">批量删除</button>` : ''}
        <button class="btn sm ghost" data-action="clear-return-selection" type="button">清空选择</button>
      </div>
    </section>
  </div>`;
}

function updateReturnBar() {
  const bar = document.querySelector('#return-batch-bar');
  const info = document.querySelector('#return-batch-info');
  if (!bar || !info) return;
  if (!selectedReturns.size) { bar.hidden = true; info.textContent = ''; return; }
  bar.hidden = false;
  const amount = [...selectedReturnAmount.values()].reduce((sum, value) => sum + Number(value || 0), 0);
  info.textContent = `已选 ${selectedReturns.size} 张退货单 · 金额 ${money(amount)}`;
  document.querySelectorAll('#return-table .return-select').forEach((box) => { box.checked = selectedReturns.has(box.dataset.id); });
}

/** 行是异步渲染的，选择事件用文档级委托（保留导出名兼容 app.js 调用） */
export function bindReturnPage() {}

document.addEventListener('change', (event) => {
  const t = event.target;
  if (t.id === 'return-select-all') {
    document.querySelectorAll('#return-table .return-select').forEach((box) => {
      box.checked = t.checked;
      const row = returnList.rows.get(box.dataset.id);
      if (t.checked) {
        selectedReturns.add(box.dataset.id);
        selectedReturnAmount.set(box.dataset.id, row ? -Number(row.amount || 0) : 0);
      } else {
        selectedReturns.delete(box.dataset.id);
        selectedReturnAmount.delete(box.dataset.id);
      }
    });
    updateReturnBar();
    return;
  }
  if (t.classList.contains('return-select')) {
    const row = returnList.rows.get(t.dataset.id);
    if (t.checked) {
      selectedReturns.add(t.dataset.id);
      selectedReturnAmount.set(t.dataset.id, row ? -Number(row.amount || 0) : 0);
    } else {
      selectedReturns.delete(t.dataset.id);
      selectedReturnAmount.delete(t.dataset.id);
    }
    updateReturnBar();
  }
});

async function deleteReturnConfirm(id) {
  if (store.user?.role !== 'admin') { toast('只有管理员可以删除退货单', 'warn'); return; }
  // v2.91（登录瘦身）：先按 id 取回退货单（doc 同时并入关联销售单），impact 才有数据可算
  const ro = await store.doc('returnOrders', id);
  if (!ro) { toast('退货单不存在或已被删除', 'warn'); return; }
  const impact = returnDeleteImpact(store.state, id);
  if (!impact.ok) { toast('请刷新后重试', 'warn'); return; }
  confirmDialog({
    title: '删除退货单 · 影响预览',
    message: `<div style="line-height:1.9;text-align:left">
      退货单：<strong>${esc(impact.no)}</strong> · 原单 ${esc(impact.saleNo || '—')} · 客户 ${esc(impact.customerName || '—')}<br/>
      退货金额：<strong>${money(impact.amount)}</strong><br/>
      删除后客户余额将回落 <strong>${money(Math.abs(impact.balanceChange || -Math.abs(impact.amount)))}</strong> 元<br/>
      ${impact.refundCount ? `历史退款记录 <strong>${impact.refundCount}</strong> 笔（${money(impact.refundAmount)}）会保留在退款列表，不会自动撤销<br/>` : ''}
      原销售单已退数量会恢复，单据删除后不可恢复。</div>`,
    confirmText: '确认删除',
    danger: true,
    onConfirm: async () => {
      try {
        await store.action('return.delete', { id });
        selectedReturns.delete(id);
        selectedReturnAmount.delete(id);
        toast('退货单已删除，客户余额已回落');
        appHooks.refresh();
      } catch (error) { toast(error.message, 'error', 5000); }
    },
  });
}

async function openReturnDetail(id) {
  const r = await store.doc('returnOrders', id);
  if (!r) { toast('退货单不存在或已被删除', 'warn'); return; }
  appHooks.navigate(`#/returns/view/${r.id}`, true);
}

/** 退货单详情整页（单据页模板，和销售单详情同一套骨架） */
export function renderReturnDetail(route) {
  const id = String(route.id || '');
  const r = (store.state.returnOrders || []).find((x) => x.id === id);
  if (!r) {
    return `<div class="section-stack sp-page"><div class="card"><div class="card-body">退货单不存在或已被删除。</div></div></div>`;
  }
  const originalSale = (store.state.sales || []).find((s) => s.id === r.originalSaleId) || null;
  const originalSaleNo = originalSale?.no || r.originalSaleNo || '';
  const items = r.items || [];
  const typeLabel = (r.type ? r.type === 'full' : r.saleStatus === 'returned') ? '整单退货' : '部分退货';
  const tone = typeLabel === '整单退货' ? 'gray' : 'amber';
  const rows = items.length
    ? items.map((i) => `<tr><td>${esc(i.name)}<div class="cell-sub code-text">${esc(i.code || '')}</div></td><td class="num">${money(i.unitPrice)}</td><td class="num">${qty(i.qty)}</td><td class="num">${money(i.amount)}</td></tr>`).join('')
    : '<tr><td colspan="4" class="table-empty">仅退运费</td></tr>';
  return docPageHTML({
    title: esc(r.no),
    badge: `<span class="badge ${tone}">${esc(typeLabel)}</span>`,
    subtitle: `${esc(r.customerName || '—')} · ${esc(r.date)} · 原销售单 ${esc(originalSaleNo || '—')}`,
    backHref: '#/returns',
    body: `${docKVHTML([
      { label: '退货单号', value: `<strong class="mono">${esc(r.no)}</strong>` },
      { label: '退货日期', value: esc(r.date) },
      { label: '客户', value: esc(r.customerName || '—'), span: 2 },
      { label: '原销售单', value: `<span class="mono">${esc(originalSaleNo || '—')}</span>` },
      { label: '操作人', value: esc(r.by || '—') },
      { label: '退款单号', value: r.refundNo ? `<span class="mono">${esc(r.refundNo)}</span>` : '—' },
      { label: '退款差额', value: money(r.refundShortfall || 0) },
      { label: '退货原因', value: esc(r.reason || '—'), span: 4 },
    ])}
    <div class="doc-grid-title">退货商品</div>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>商品</th><th class="num">单价</th><th class="num">数量</th><th class="num">金额</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="doc-grid-title">金额</div>
    ${docKVHTML([
      { label: '退货入账', value: `<strong class="delta-plus">+${money(-r.amount)}</strong>` },
      { label: '退货运费', value: money(r.freight || 0) },
      { label: '退款差额', value: money(r.refundShortfall || 0) },
      { label: '处理方式', value: '计入客户余额，不自动退款' },
    ])}
    <div class="report-note">退货金额计入客户余额；如需退款，请到「客户余额」做现金退款。</div>`,
    footer: `${r.originalSaleId ? `<button class="btn" data-action="open-return-sale" data-sale-id="${esc(r.originalSaleId)}" type="button">查看原销售单</button>` : ''}<button class="btn ghost" data-nav="#/returns" type="button">返回列表</button>`,
  });
}

registerActions({
  'return-saved-views': () => openSavedViews({ tableId: 'return-table', title: '退货查询视图' }),
  'return-type-tab': (el) => { setFilter('return-table', 'type', el.dataset.type || ''); appHooks.refresh(); },
  'return-page': (el) => loadReturnPage(Number(el.dataset.page) || 1),
  'reload-return-page': () => loadReturnPage(returnList.page),
  'open-return-sale': (el) => {
    const saleId = el.dataset.saleId;
    if (saleId) openSaleDetail(saleId);
  },
  'view-return-detail': (el) => openReturnDetail(el.dataset.id),
  'delete-return': (el) => deleteReturnConfirm(el.dataset.id),
  'clear-return-selection': () => {
    selectedReturns.clear();
    selectedReturnAmount.clear();
    document.querySelectorAll('#return-table .return-select').forEach((box) => { box.checked = false; });
    updateReturnBar();
  },
  'return-batch-export': () => {
    const ids = [...selectedReturns];
    if (!ids.length) { toast('请先勾选退货单', 'warn'); return; }
    const rows = ids.map((id) => returnList.rows.get(id)).filter(Boolean).map((r) => [r.no, r.date, r.originalSaleNo, r.customerName, (r.items || []).map((i) => `${i.name}×${i.qty}`).join('、'), Math.abs(Number(r.amount) || 0), r.by || '']);
    downloadCSV(`退货单-${today()}.csv`, ['退货单号', '日期', '原销售单', '客户', '商品', '退货金额', '操作人'], rows);
  },
  'return-batch-refund': async () => {
    const ids = [...selectedReturns];
    if (!ids.length) { toast('请先勾选退货单', 'warn'); return; }
    let docs;
    try { docs = await store.docs('returnOrders', ids); } catch (error) { toast(error.message || '退货单加载失败', 'error'); return; }
    const refundable = docs.filter((r) => !r.refundNo && Math.abs(Number(r.amount) || 0) > 0);
    if (!refundable.length) { toast('选中的退货单没有可退款金额，或已经退过款', 'warn'); return; }
    const total = refundable.reduce((sum, r) => sum + Math.abs(Number(r.amount) || 0), 0);
    confirmDialog({
      title: `批量退款 ${refundable.length} 张`,
      message: `退款合计 <strong>${money(total)}</strong>，将按每张退货单的金额退回客户余额。<br/>客户余额不足的退货单会失败，失败项不会重复退款。`,
      confirmText: '确认退款',
      onConfirm: async () => {
        let ok = 0; const failed = [];
        for (const r of refundable) {
          try {
            await store.action('receipt.refund', { customerId: r.customerId, amount: Math.abs(Number(r.amount) || 0), date: today(), method: '银行转账', note: `退货批量退款 ${r.no}`, saleId: r.originalSaleId });
            ok += 1;
          } catch (error) { failed.push(`${r.no}：${error.message}`); }
        }
        selectedReturns.clear(); selectedReturnAmount.clear();
        if (failed.length) toast(`已退款 ${ok} 张；失败 ${failed.length} 张：${failed[0]}`, 'warn', 8000);
        else toast(`已批量退款 ${ok} 张，合计 ${money(total)}`, 'success');
        appHooks.refresh();
      },
    });
  },
  'return-batch-delete': async () => {
    if (store.user?.role !== 'admin') { toast('只有管理员可以删除退货单', 'warn'); return; }
    const ids = [...selectedReturns];
    if (!ids.length) { toast('请先勾选退货单', 'warn'); return; }
    // v2.91（登录瘦身）：先按 id 取回退货单（并入关联销售单），impact 才有数据可算
    let docs;
    try { docs = await store.docs('returnOrders', ids); } catch (error) { toast(error.message || '退货单加载失败', 'error', 5000); return; }
    if (docs.length !== ids.length) { toast('部分退货单已不存在，请刷新后重试', 'warn', 5000); return; }
    const impacts = ids.map((id) => returnDeleteImpact(store.state, id)).filter((x) => x.ok);
    const balanceChange = impacts.reduce((sum, x) => sum + (x.balanceChange || 0), 0);
    const amount = impacts.reduce((sum, x) => sum + Math.abs(x.amount), 0);
    confirmDialog({
      title: `批量删除 ${ids.length} 张退货单`,
      message: `<div style="line-height:1.9;text-align:left">
        退货金额合计 <strong>${money(-amount)}</strong><br/>
        删除后客户余额合计回落 <strong>${money(Math.abs(balanceChange))}</strong><br/>
        原销售单已退数量会恢复，删除后不可恢复。</div>`,
      confirmText: '确认删除',
      danger: true,
      onConfirm: async () => {
        try {
          await store.action('return.batchDelete', { ids });
          selectedReturns.clear();
          selectedReturnAmount.clear();
          toast(`已删除 ${ids.length} 张退货单，客户余额已回落`, 'success', 3000);
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  },
});

document.addEventListener('dblclick', (event) => {
  const saleReturnRow = event.target.closest('#sale-table tbody tr.return-row');
  if (saleReturnRow && !event.target.closest('button, a, input, select')) {
    openReturnDetail(saleReturnRow.dataset.returnId);
    return;
  }
  const row = event.target.closest('#return-table tbody tr.return-row');
  if (!row || event.target.closest('button, a, input, select')) return;
  openReturnDetail(row.dataset.id);
});

