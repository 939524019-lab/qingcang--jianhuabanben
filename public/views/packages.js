/** Phase 2：地址导入 → 包裹 → 物流/签收/异常；地址组；关闭剩余。 */
import { store } from '../store.js';
import {
  appHooks, closeModal, confirmDialog, dateTime, emptyState, esc, formValues, icon, money, openModal,
  registerActions, registerForms, setFormError, toast, qty,
} from '../ui.js';
import { orderGroupSummaries, packageAddressGroups } from '../shared/domain.mjs';
import { filterBarHTML, getFilterState, renderChips, setFilter } from '../filters.js';
import { downloadFile } from '../csv.js';
import { openSavedViews } from '../saved-views.js';
import { assignTrackingToPackages, parseTrackingText } from '../../shared/logistics-match.mjs';

const PACKAGE_STATUS = {
  pending: { label: '待发', tone: 'amber' },
  shipped: { label: '在途', tone: 'blue' },
  signed: { label: '已签', tone: 'green' },
  exception: { label: '异常', tone: 'red' },
  void: { label: '已作废', tone: 'gray' },
};
const PACKAGE_STATUS_TEXT = { all: '全部', pending: '待发', shipped: '在途', signed: '已签', exception: '异常', void: '已作废' };

/* ============================================================
   v2.90（登录瘦身第 2 步）：包裹 / 地址组列表改调 /api/list
   —— 包裹行由服务端 join 销售单与明细，地址组也由服务端聚合。
   ============================================================ */
const PACKAGE_PAGE_SIZE = 50;
const GROUP_PAGE_SIZE = 200;
const packageList = { page: 1, pages: 1, total: 0, stats: null, rows: new Map(), seq: 0 };
const groupList = { page: 1, pages: 1, total: 0, stats: null, rows: new Map(), seq: 0 };

const EXPRESS_FILTER_OPTIONS = [
  ...['顺丰', '京东', '德邦', '圆通', '中通', '韵达', '极兔', '申通', '邮政', '其他'].map((x) => ({ value: x, label: x })),
  { value: 'none', label: '未填' },
];

/** 本地日期（yyyy-mm-dd），用于「今日已发」 */
function localDateText(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function countShippedToday(list) {
  const today = localDateText();
  return (list || []).filter((p) => p.shippedAt && localDateText(p.shippedAt) === today).length;
}

function packageStatSnapshot() {
  if (packageList.stats) return packageList.stats;
  const list = store.state.packages || [];
  const count = (status) => list.filter((p) => p.status === status).length;
  return {
    total: list.length, pending: count('pending'), shipped: count('shipped'),
    signed: count('signed'), exception: count('exception'), void: count('void'),
    shippedToday: countShippedToday(list),
    groups: packageAddressGroups(store.state).length,
  };
}

function packageHasFilter() {
  const s = getFilterState('package-table') || {};
  return Object.entries(s).some(([key, value]) => key !== 'keyword' && value !== undefined && value !== null && value !== '' && value !== 'all')
    || Boolean(String(s.keyword || '').trim());
}

/** 日期快捷区间：今天 / 近 7 天 / 近 30 天 → from/to */
function packageDateWindow(range) {
  if (!range) return { from: '', to: '' };
  const now = new Date();
  const to = localDateText(now);
  if (range === 'today') return { from: to, to };
  const days = range === '7d' ? 6 : range === '30d' ? 29 : 0;
  return { from: localDateText(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days)), to };
}

function packageQueryParams(page = 1) {
  const s = getFilterState('package-table') || {};
  const params = new URLSearchParams({ kind: 'packages', page: String(page), size: String(PACKAGE_PAGE_SIZE) });
  const map = { keyword: 'q', status: 'status', express: 'express', linked: 'linked', issue: 'issue' };
  for (const [key, target] of Object.entries(map)) {
    const value = s[key];
    if (value === undefined || value === null || value === '' || value === 'all') continue;
    params.set(target, String(value));
  }
  const { from, to } = packageDateWindow(s.range);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  return params;
}

function groupQueryParams(page = 1) {
  const s = getFilterState('address-group-table') || {};
  const params = new URLSearchParams({ kind: 'addressGroups', page: String(page), size: String(GROUP_PAGE_SIZE) });
  if (s.keyword) params.set('q', String(s.keyword));
  if (s.status && s.status !== 'all') params.set('status', String(s.status));
  return params;
}

function packageFilterFields() {
  return [
    { key: 'range', label: '日期', type: 'select', placeholder: '全部时间', options: [
      { value: 'today', label: '今天' },
      { value: '7d', label: '近 7 天' },
      { value: '30d', label: '近 30 天' },
    ] },
    { key: 'express', label: '快递', type: 'select', options: EXPRESS_FILTER_OPTIONS },
    { key: 'linked', label: '关联单', type: 'select', options: [
      { value: 'yes', label: '有销售单' },
      { value: 'no', label: '无销售单' },
    ] },
    { key: 'issue', label: '问题', type: 'select', options: [
      { value: 'overdue_pending', label: '超过1天未发货' },
      { value: 'overdue_shipped', label: '超过7天未签收' },
      { value: 'no_tracking', label: '已发但无单号' },
      { value: 'bad_address', label: '地址/电话不完整' },
    ] },
  ];
}
function groupFilterFields() {
  return [
    { key: 'status', label: '状态', type: 'select', options: Object.entries(PACKAGE_STATUS).map(([value, v]) => ({ value, label: v.label })) },
  ];
}

export function applyPackageFilters(options = {}) {
  if (!document.querySelector('#package-body')) return;
  if (!options.keepPage) packageList.page = 1;
  renderChips('package-table', packageFilterFields());
  return loadPackagePage(packageList.page);
}
export function applyAddressGroupFilters(options = {}) {
  if (!document.querySelector('#address-group-body')) return;
  if (!options.keepPage) groupList.page = 1;
  renderChips('address-group-table', groupFilterFields());
  return loadAddressGroups(groupList.page);
}

/** 设计稿「发货清单」的 10 列：勾选 / # / 收件人 / 电话 / 收货地址 / 商品·件数 / 快递 / 运单号 / 状态 / 关联销售单 */
function packageFullAddress(p) {
  const region = String(p?.region || '').trim();
  const address = String(p?.address || '').trim();
  if (!region) return address;
  if (!address) return region;
  return address.startsWith(region) ? address : `${region} ${address}`;
}

function packageRowHTML(p, index) {
  const st = PACKAGE_STATUS[p.status] || PACKAGE_STATUS.pending;
  const seq = (packageList.page - 1) * PACKAGE_PAGE_SIZE + index + 1;
  const address = packageFullAddress(p);
  const salesHint = [p.supplierName ? `供应商 ${p.supplierName}` : '', p.purchaseNo ? `采购 ${p.purchaseNo}` : '', p.fulfillmentNo ? `子单 ${p.fulfillmentNo}` : ''].filter(Boolean).join(' · ');
  const search = `${p.no} ${p.receiver} ${p.phone} ${p.region} ${p.address} ${p.salesNo} ${p.purchaseNo || ''} ${p.fulfillmentNo || ''} ${p.supplierName || ''} ${p.customerName} ${p.itemName}`.toLowerCase();
  return `<tr class="package-row" data-id="${esc(p.id)}" data-status="${esc(p.status)}" data-customer="${esc(p.customerId)}" data-date="${esc(p.date)}" data-search="${esc(search)}">
    <td class="col-check sp-fix-1"><input type="checkbox" class="package-select" data-id="${esc(p.id)}" /></td>
    <td class="sp-fix-2 sp-seq" title="${esc(p.no)}">${seq}</td>
    <td class="sp-receiver" title="${esc(p.receiver || '')}">${esc(p.receiver || '—')}</td>
    <td class="sp-phone-cell"><span class="sp-phone">${esc(p.phone || '—')}</span></td>
    <td class="sp-address" title="${esc(address)}">${esc(address || '—')}</td>
    <td class="sp-items" title="${esc(p.itemName || '')}"><div class="sp-items-inner"><span class="sp-item-name">${esc(p.itemName || '—')}</span><span class="sp-x">×${qty(p.qty)}</span></div></td>
    <td class="sp-courier">${p.expressCompany ? esc(p.expressCompany) : '<span class="sp-dash">待填</span>'}</td>
    <td class="sp-tracking">${p.expressNo ? `<button class="sp-track" data-action="copy-tracking" data-no="${esc(p.expressNo)}" type="button" title="复制运单号">${esc(p.expressNo)}</button>` : '<span class="sp-dash">—</span>'}</td>
    <td class="sp-status"><span class="badge ${st.tone} dot">${st.label}</span></td>
    <td class="sp-sales" title="${esc(salesHint || '查看销售单')}">${p.salesNo ? `<button class="link-btn code-text" data-action="view-sale" data-id="${esc(p.salesOrderId)}" type="button" title="查看销售单">${esc(p.salesNo)}</button>` : '<span class="sp-dash">—</span>'}</td>
    <td class="col-ops sp-fix-end">${packageRowOpsHTML(p)}</td>
  </tr>`;
}

function packageRowOpsHTML(p) {
  const id = esc(p.id);
  const ops = [`<button class="sp-op" data-action="package-detail" data-id="${id}" type="button" title="查看详情">${icon('file')}</button>`];
  if (['pending', 'shipped'].includes(p.status)) ops.push(`<button class="sp-op" data-action="package-ship" data-id="${id}" type="button" title="${p.status === 'pending' ? '补录物流' : '修改物流'}">${icon('truck')}</button>`);
  if (p.status === 'shipped') ops.push(`<button class="sp-op" data-action="package-sign" data-id="${id}" type="button" title="签收">${icon('check')}</button>`);
  if (['pending', 'shipped'].includes(p.status)) ops.push(`<button class="sp-op" data-action="package-exception" data-id="${id}" type="button" title="登记异常">${icon('help')}</button>`);
  if (store.user?.role === 'admin' && ['pending', 'exception'].includes(p.status)) ops.push(`<button class="sp-op" data-action="package-void" data-id="${id}" type="button" title="作废包裹">${icon('trash')}</button>`);
  if (store.user?.role === 'admin') ops.push(`<button class="sp-op" data-action="package-delete" data-id="${id}" type="button" title="删除包裹">${icon('trash')}</button>`);
  return `<div class="sp-ops">${ops.join('')}</div>`;
}

function packagePagerHTML(total, page, pages) {
  if (pages <= 1) return `<div class="pager"><span class="pager-info">共 ${total} 件 · 第 1/1 页</span></div>`;
  const btn = (p, label, disabled) => `<button class="btn sm" data-action="package-page" data-page="${p}" type="button" ${disabled ? 'disabled' : ''}>${label}</button>`;
  return `<div class="pager"><span class="pager-info">共 ${total} 件 · 第 ${page}/${pages} 页</span>
    ${btn(1, '首页', page <= 1)}${btn(page - 1, '上一页', page <= 1)}
    ${btn(page + 1, '下一页', page >= pages)}${btn(pages, '末页', page >= pages)}</div>`;
}

function updatePackageStats() {
  const stats = packageStatSnapshot();
  const setText = (selector, text) => { const el = document.querySelector(selector); if (el) el.textContent = text; };
  const setPieces = (selector, n) => { const el = document.querySelector(selector); if (el) el.innerHTML = `${Number(n) || 0} <em>件</em>`; };
  setPieces('#package-stat-pending', stats.pending);
  setPieces('#package-stat-shipped', stats.shipped);
  setPieces('#package-stat-exception', stats.exception);
  setPieces('#package-stat-shipped-today', stats.shippedToday || 0);
  setText('#package-stat-total-foot', `同地址可合并 ${stats.groups} 组`);
  setText('#address-group-count', `${stats.groups} 组`);
  for (const key of ['all', 'pending', 'shipped', 'signed', 'exception', 'void']) {
    const value = key === 'all' ? stats.total : stats[key];
    setText(`#package-tab-count-${key}`, String(value || 0));
  }
}

function applyPackagePage(data) {
  packageList.page = Number(data.page) || 1;
  packageList.pages = Number(data.pages) || 1;
  packageList.total = Number(data.total) || 0;
  if (data.stats) packageList.stats = data.stats;
  packageList.rows = new Map((data.rows || []).map((row) => [row.id, row]));
  const host = document.querySelector('#package-body');
  if (!host) return;
  if (!packageList.total && !packageHasFilter()) {
    host.innerHTML = emptyState('box', '还没有直发包裹', '供应商在采购单里登记直发后，这里会自动生成包裹。', `<button class="btn primary" data-nav="#/purchases" type="button">${icon('purchase')} 去采购单登记直发</button>`);
  } else {
    const rows = data.rows || [];
    host.innerHTML = `<div class="table-wrap"><table class="data-table metric-table table-dense sp-table" id="package-table">
        <colgroup><col style="width:34px"><col style="width:40px"><col style="width:96px"><col style="width:112px"><col><col style="width:170px"><col style="width:76px"><col style="width:132px"><col style="width:92px"><col style="width:132px"><col style="width:88px"></colgroup>
        <thead><tr><th class="col-check sp-fix-1"><input type="checkbox" id="package-select-all" /></th><th class="sp-fix-2">#</th><th>收件人</th><th>电话</th><th>收货地址</th><th>商品 / 件数</th><th>快递</th><th>运单号</th><th>状态</th><th>关联销售单</th><th class="col-ops sp-fix-end"></th></tr></thead>
        <tbody>${rows.map((p, index) => packageRowHTML(p, index)).join('')}
        <tr id="package-empty" ${rows.length ? 'hidden' : ''}><td colspan="11" class="table-empty">没有符合筛选条件的包裹</td></tr>
        </tbody></table></div><div class="sp-foot"><div id="package-table-pager" class="sp-pager">${packagePagerHTML(packageList.total, packageList.page, packageList.pages)}</div></div>`;
  }
  const countEl = document.querySelector('#package-count');
  if (countEl) countEl.textContent = packageCountText();
  updatePackageStats();
}

/** 卡片顶部：当前页签 + 数量，如「待发 5 件」「共 10 个包裹」 */
function packageCountText() {
  const status = getFilterState('package-table')?.status || 'all';
  if (status !== 'all' && PACKAGE_STATUS_TEXT[status]) return `${PACKAGE_STATUS_TEXT[status]} ${packageList.total} 件`;
  return `共 ${packageList.total} 个包裹`;
}

async function loadPackagePage(page = 1) {
  const host = document.querySelector('#package-body');
  if (!host) return;
  packageList.page = page;
  const seq = ++packageList.seq;
  try {
    const response = await fetch(`/api/list?${packageQueryParams(page).toString()}`, { credentials: 'same-origin' });
    if (response.status === 404 || response.status === 405) throw new Error('服务端版本过旧（缺少 /api/list），请重启服务或部署新版本');
    const data = await response.json();
    if (seq !== packageList.seq) return;
    if (!data.ok) throw new Error(data.error || '包裹加载失败');
    applyPackagePage(data);
  } catch (error) {
    if (seq !== packageList.seq) return;
    const target = document.querySelector('#package-body');
    if (target) target.innerHTML = `<div class="table-empty">${esc(error.message || '包裹加载失败')}，<button class="link-btn" data-action="reload-package-page" type="button">重试</button></div>`;
    toast(error.message || '包裹加载失败', 'error');
  }
}

function refreshPackageList() {
  return loadPackagePage(packageList.page);
}

function groupRowHTML(g) {
  return `<tr data-key="${esc(g.key)}" data-status="${esc(g.status)}" data-search="${esc(`${g.receiver} ${g.phone} ${g.region} ${g.address}`.toLowerCase())}">
    <td>${esc(g.receiver)}</td><td class="mono">${esc(g.phone)}</td><td class="muted" style="max-width:260px">${esc([g.region, g.address].filter(Boolean).join(' '))}</td><td class="num">${g.packages}</td><td class="num">${qty(g.qty)}</td><td><span class="badge ${PACKAGE_STATUS[g.status]?.tone || 'gray'}">${PACKAGE_STATUS[g.status]?.label || g.status}</span></td>
  </tr>`;
}

function groupPagerHTML(total, page, pages) {
  if (pages <= 1) return `<div class="pager"><span class="pager-info">共 ${total} 组 · 第 1/1 页</span></div>`;
  const btn = (p, label, disabled) => `<button class="btn sm" data-action="group-page" data-page="${p}" type="button" ${disabled ? 'disabled' : ''}>${label}</button>`;
  return `<div class="pager"><span class="pager-info">共 ${total} 组 · 第 ${page}/${pages} 页</span>
    ${btn(1, '首页', page <= 1)}${btn(page - 1, '上一页', page <= 1)}
    ${btn(page + 1, '下一页', page >= pages)}${btn(pages, '末页', page >= pages)}</div>`;
}

function applyGroupPage(data) {
  groupList.page = Number(data.page) || 1;
  groupList.pages = Number(data.pages) || 1;
  groupList.total = Number(data.total) || 0;
  if (data.stats) groupList.stats = data.stats;
  groupList.rows = new Map((data.rows || []).map((row) => [row.key, row]));
  const host = document.querySelector('#address-group-body');
  if (!host) return;
  const rows = data.rows || [];
  host.innerHTML = rows.length
    ? `<div class="table-wrap"><table class="data-table" id="address-group-table">
        <thead><tr><th>收件人</th><th>电话</th><th>地址</th><th class="num">包裹</th><th class="num">数量</th><th>状态</th></tr></thead>
        <tbody>${rows.map(groupRowHTML).join('')}</tbody></table></div><div id="address-group-pager">${groupPagerHTML(groupList.total, groupList.page, groupList.pages)}</div>`
    : '<div class="table-empty">没有符合筛选条件的地址组</div>';
}

async function loadAddressGroups(page = 1) {
  const host = document.querySelector('#address-group-body');
  if (!host) return;
  groupList.page = page;
  const seq = ++groupList.seq;
  try {
    const response = await fetch(`/api/list?${groupQueryParams(page).toString()}`, { credentials: 'same-origin' });
    const data = await response.json();
    if (seq !== groupList.seq) return;
    if (!data.ok) throw new Error(data.error || '地址组加载失败');
    applyGroupPage(data);
  } catch (error) {
    if (seq !== groupList.seq) return;
    const target = document.querySelector('#address-group-body');
    if (target) target.innerHTML = `<div class="table-empty">${esc(error.message || '地址组加载失败')}，<button class="link-btn" data-action="reload-group-page" type="button">重试</button></div>`;
  }
}

function packageTabsHTML() {
  const stats = packageStatSnapshot();
  const current = getFilterState('package-table')?.status || 'all';
  const tabs = [
    ['pending', '待发', stats.pending],
    ['shipped', '在途', stats.shipped],
    ['signed', '已签', stats.signed],
    ['exception', '异常', stats.exception],
    ['all', '全部', stats.total],
  ];
  return `<div class="sp-tabs" id="package-status-tabs">${tabs.map(([key, label, count]) => `<button class="status-tab ${current === key ? 'active' : ''}" data-action="package-tab" data-status="${key}" type="button">${label}<span id="package-tab-count-${key}">${count || 0}</span></button>`).join('')}</div>`;
}

export function renderPackages() {
  const stats = packageStatSnapshot();
  return `<div class="section-stack sp-page">
    <div class="sp-head">
      <div class="sp-head-text"><h2>物流 / 包裹</h2><p>按单号批量分配；今天要发哪些、卡在哪，一眼看完</p></div>
      <div class="sp-head-actions">
        <button class="btn" data-action="export-packages" type="button">${icon('download')} 导出</button>
        <button class="btn" data-action="reload-package-page" type="button">${icon('refresh')} 刷新</button>
        <button class="btn" data-action="package-logistics-import" type="button">${icon('upload')} 补录物流</button>
        <button class="btn primary" data-action="package-batch-assign" type="button">${icon('clipboard')} 粘贴单号批量分配</button>
      </div>
    </div>

    <div class="sp-money">
      <div class="sp-money-cell"><span class="sp-money-k">待发</span><span class="sp-money-v ${Number(stats.pending) > 0 ? 'is-due' : 'is-zero'}" id="package-stat-pending">${stats.pending} <em>件</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">在途</span><span class="sp-money-v" id="package-stat-shipped">${stats.shipped} <em>件</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">异常</span><span class="sp-money-v ${Number(stats.exception) > 0 ? 'is-due' : 'is-zero'}" id="package-stat-exception">${stats.exception} <em>件</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">今日已发</span><span class="sp-money-v" id="package-stat-shipped-today">${stats.shippedToday || 0} <em>件</em></span></div>
      <div class="sp-money-note" id="package-stat-total-foot">同地址可合并 ${stats.groups} 组</div>
    </div>

    <div class="sp-workbar">
      ${packageTabsHTML()}
      <div class="sp-workbar-right">
        <button class="sp-tool" data-action="package-saved-views" type="button" title="保存的筛选视图">${icon('search')} 视图</button>
      </div>
    </div>

    <div class="sp-filter">${filterBarHTML('package-table', packageFilterFields(), {
      searchPlaceholder: '收件人 / 电话 / 地址 / 运单号（可粘贴多个）',
      tailHTML: `<button class="btn sm" data-action="package-open-groups" type="button">${icon('box')} 按地址合并</button>`,
    })}</div>

    <section class="sp-card">
      <div class="sp-card-top">
        <span class="sp-card-meta" id="package-count">${packageCountText()}</span>
        <span class="sp-card-meta sp-dim">勾选后可在底部批量填单号 / 打印面单</span>
      </div>
      <div id="package-body"><div class="table-empty">正在加载包裹…</div></div>
      <div class="batch-bar" id="package-batch-bar" hidden>
        <span class="batch-info" id="package-batch-info">已选 <b>0</b> 件</span>
        <button class="btn sm primary" data-action="package-batch-assign" type="button">${icon('clipboard')} 粘贴单号分配</button>
        <button class="btn sm" data-action="package-batch-sign" type="button">${icon('check')} 批量签收</button>
        <button class="btn sm" data-action="package-batch-logistics" type="button">${icon('truck')} 批量填物流</button>
        ${store.user?.role === 'admin' ? `<button class="btn sm danger" data-action="package-batch-void" type="button">批量作废</button><button class="btn sm danger" data-action="package-batch-delete" type="button">批量删除</button>` : ''}
        <button class="btn sm ghost" data-action="package-batch-clear" type="button">清空选择</button>
      </div>
    </section>
    <details class="card sp-collapse" id="address-group-section">
      <summary class="card-head" style="cursor:pointer;list-style:none">
        <div><h3 class="card-title">按地址合并（同收件地址多单，可合并发货）</h3><p class="card-sub">按收件人+电话+地址聚合，点开查看</p></div>
        <span class="badge" id="address-group-count">${stats.groups} 组</span>
      </summary>
      ${filterBarHTML('address-group-table', groupFilterFields())}
      <div id="address-group-body"><div class="table-empty">正在加载地址组…</div></div>
    </details>
  </div>`;
}

/* ---------------- 地址导入 ---------------- */
let importState = { target: '', rows: [], parsed: false };

function base64File(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').replace(/^data:[^;]+;base64,/, ''));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function targetSales() {
  return store.state.sales.filter((s) => !['cancelled', 'returned'].includes(s.status) && (s.lines || []).some((l) => Number(l.remainingQty || 0) > 0));
}
function groupTargets() {
  return orderGroupSummaries(store.state);
}
function targetOptions(selected) {
  const groups = groupTargets().map((g) => `<option value="group:${esc(g.orderGroupNo)}" ${selected === `group:${g.orderGroupNo}` ? 'selected' : ''}>订单组 ${esc(g.orderGroupNo)} · ${esc(g.customerName)} · ${g.salesCount} 单</option>`).join('');
  const sales = targetSales().map((s) => `<option value="sale:${esc(s.id)}" ${selected === `sale:${s.id}` ? 'selected' : ''}>${esc(s.no)} · ${esc(s.customerName)} · 剩余 ${(s.lines || []).reduce((sum, l) => sum + Number(l.remainingQty || 0), 0)} 件</option>`).join('');
  return `<option value="">选择目标销售单/订单组</option>${groups ? `<optgroup label="按订单组导入">${groups}</optgroup>` : ''}<optgroup label="按销售单导入">${sales}</optgroup>`;
}
function targetSaleLines(target) {
  if (!target) return [];
  if (target.startsWith('sale:')) {
    const sale = store.state.sales.find((s) => s.id === target.slice(5));
    return (sale?.lines || []).filter((l) => Number(l.remainingQty || 0) > 0).map((l) => ({ saleId: sale.id, saleNo: sale.no, line: l }));
  }
  const groupNo = target.slice(6);
  return orderGroupSummaries(store.state).find((g) => g.orderGroupNo === groupNo)?.sales.flatMap((s) => (s.lines || []).filter((l) => Number(l.remainingQty || 0) > 0).map((l) => ({ saleId: s.id, saleNo: s.no, line: l }))) || [];
}
function lineOptions(target, selectedLine = '') {
  return targetSaleLines(target).map((x) => `<option value="${esc(x.line.id)}" data-sale-id="${esc(x.saleId)}" data-sale-no="${esc(x.saleNo)}" data-code="${esc(x.line.code || '')}" data-name="${esc(x.line.name || '')}" ${selectedLine === x.line.id ? 'selected' : ''}>${esc(x.saleNo)} · ${esc(x.line.name)}（剩 ${qty(x.line.remainingQty)}）</option>`).join('');
}
function renderImportPreview() {
  const box = document.querySelector('#address-preview');
  if (!box) return;
  const target = document.querySelector('#address-target')?.value || '';
  importState.target = target;
  if (!target || !importState.rows.length) { box.innerHTML = '<div class="report-note">先选择目标销售单/订单组，再选择地址 Excel；预览里可逐行修改商品和数量。</div>'; return; }
  const options = lineOptions(target);
  box.innerHTML = `<div class="table-wrap" style="max-height:42vh;overflow:auto"><table class="data-table"><thead><tr><th>行</th><th>收件人</th><th>电话</th><th>地址</th><th>商品明细</th><th class="num">包裹数量</th></tr></thead><tbody>
    ${importState.rows.map((r, i) => `<tr>
      <td class="muted">${r.rowNumber || i + 1}</td>
      <td>${esc(r.receiver)}<div class="cell-sub ${r.error ? 'delta-minus' : ''}">${esc(r.error || '')}</div></td>
      <td class="mono">${esc(r.phone)}</td>
      <td class="muted">${esc([r.region, r.address].filter(Boolean).join(' '))}</td>
      <td><select class="addr-line" data-index="${i}"><option value="">选择销售单行</option>${options}</select></td>
      <td class="num"><input class="addr-qty" data-index="${i}" type="number" min="0.001" step="0.001" value="1" style="width:82px" /></td>
    </tr>`).join('')}
  </tbody></table></div>`;
  // 默认选中第一个可拆行，减少逐行点选
  box.querySelectorAll('.addr-line').forEach((select) => {
    if (!select.value && select.options[1]) select.value = select.options[1].value;
  });
  // v2.74（T10）：Excel 里带「商品编码/商品名称/数量」时，自动建议销售单行和包裹数量
  let autoMatched = 0;
  importState.rows.forEach((r, i) => {
    const code = String(r.productCode || '').trim().toLowerCase();
    const name = String(r.productName || '').trim().toLowerCase();
    if (!code && !name) return;
    const select = box.querySelector(`.addr-line[data-index="${i}"]`);
    if (!select) return;
    const hit = [...select.options].find((opt) => {
      const oc = String(opt.dataset.code || '').trim().toLowerCase();
      const on = String(opt.dataset.name || '').trim().toLowerCase();
      if (code) return oc === code;
      return Boolean(name) && on.includes(name);
    });
    if (!hit) return;
    select.value = hit.value;
    if (Number(r.qty) > 0) {
      const qtyInput = box.querySelector(`.addr-qty[data-index="${i}"]`);
      if (qtyInput) qtyInput.value = String(Number(r.qty));
    }
    autoMatched += 1;
  });
  if (autoMatched) {
    const note = document.createElement('div');
    note.className = 'report-note';
    note.style.marginTop = '6px';
    note.textContent = `已按商品自动匹配 ${autoMatched} 行（带「商品编码/数量」列才会自动建议，可手动改）`;
    box.appendChild(note);
  }
}
async function openAddressImport(options = {}) {
  // v2.91（登录瘦身）：挑目标销售单/订单组需要整库 sales，这里的低频弹窗才拉一次完整状态
  if (store.slim) {
    toast('正在加载销售单…');
    try {
      await store.ensureFull();
    } catch (error) {
      toast(error.message || '销售单加载失败，请稍后重试', 'error', 5000);
      return;
    }
  }
  importState = { target: options.salesOrderId ? `sale:${options.salesOrderId}` : options.orderGroupNo ? `group:${options.orderGroupNo}` : '', rows: [], parsed: false };
  openModal({
    title: '导入地址 · 生成包裹',
    subtitle: '6 列模板：收件人｜电话｜省市区｜详细地址｜物流｜物流单号；前 4 列有效',
    size: 'xl',
    body: `<div class="form-grid cols-2">
      <div class="field span-all"><label>目标销售单 / 订单组</label><select id="address-target">${targetOptions(importState.target)}</select></div>
      <div class="field span-all"><label>地址 Excel（.xlsx）</label><input id="address-file" type="file" accept=".xlsx" /></div>
    </div>
    <div style="margin:8px 0"><button class="btn sm ghost" data-action="download-address-template" type="button">${icon('download', 14)} 下载 6 列地址模板（CSV）</button></div>
    <div id="address-preview" style="margin-top:10px"></div>
    <div class="report-note">数量校验按母单行 remaining_qty；本次包裹合计超过剩余会拒绝。物流/物流单号列在生成包裹时忽略，后期回填。</div>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" data-action="run-address-import" id="run-address-import" type="button" disabled>${icon('check')} 生成包裹</button>`,
  });
  renderImportPreview();
  const target = document.querySelector('#address-target');
  target?.addEventListener('change', () => { importState.target = target.value; renderImportPreview(); updateAddressRun(); });
  const file = document.querySelector('#address-file');
  file?.addEventListener('change', async () => {
    const f = file.files?.[0];
    if (!f) return;
    try {
      const fileBase64 = await base64File(f);
      const res = await fetch('/api/addresses/preview', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': store.csrf },
        body: JSON.stringify({ fileBase64 }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '地址解析失败');
      importState.rows = data.rows;
      importState.parsed = true;
      renderImportPreview();
      updateAddressRun();
      toast(`已解析 ${data.rows.length} 行地址`, 'success', 2500);
    } catch (error) { toast(error.message, 'error', 5000); }
  });
  document.querySelector('#address-preview')?.addEventListener('change', (event) => {
    if (event.target.closest('.addr-line')) {
      // 手动选择商品行后，保持数量不变
    }
  });
}
function updateAddressRun() {
  const btn = document.querySelector('#run-address-import');
  if (!btn) return;
  btn.disabled = !(importState.parsed && importState.target && importState.rows.length);
}

function packageCheckedIds() {
  return [...document.querySelectorAll('#package-table tbody tr[data-id]:not([hidden]) .package-select')]
    .filter((box) => box.checked).map((box) => box.dataset.id);
}

function syncPackageSelectAll() {
  const table = document.getElementById('package-table');
  if (!table) return;
  const all = table.querySelector('thead input[type=checkbox]');
  const boxes = [...table.querySelectorAll('tbody tr[data-id]:not([hidden]) .package-select')];
  if (all) {
    all.checked = boxes.length > 0 && boxes.every((box) => box.checked);
    all.indeterminate = boxes.some((box) => box.checked) && !all.checked;
  }
  const checked = boxes.filter((box) => box.checked).length;
  const bar = document.getElementById('package-batch-bar');
  const info = document.getElementById('package-batch-info');
  if (bar) bar.hidden = checked === 0;
  if (info) {
    const rows = boxes.filter((box) => box.checked).map((box) => packageList.rows.get(box.dataset.id)).filter(Boolean);
    const noTracking = rows.filter((p) => !p.expressNo).length;
    info.innerHTML = `已选 <b>${checked}</b> 件${noTracking ? ` · 待填单号 <b>${noTracking}</b> 个` : ''}`;
  }
}

document.addEventListener('change', (event) => {
  if (event.target.id === 'package-select-all') {
    const table = document.getElementById('package-table');
    if (!table) return;
    table.querySelectorAll('tbody tr[data-id]:not([hidden]) .package-select').forEach((box) => { box.checked = event.target.checked; });
    event.target.indeterminate = false;
    syncPackageSelectAll();
    return;
  }
  if (event.target.matches('.package-select')) syncPackageSelectAll();
});

function openBatchPackageLogistics() {
  const ids = packageCheckedIds();
  if (!ids.length) { toast('请先勾选包裹', 'warn'); return; }
  const rows = ids.map((id) => packageList.rows.get(id)).filter(Boolean);
  const editable = rows.filter((p) => ['pending', 'shipped'].includes(p.status));
  if (!editable.length) { toast('选中的包裹都不是待发/在途状态', 'warn'); return; }
  openModal({
    title: '批量填物流',
    subtitle: `已选 ${rows.length} 个，可填 ${editable.length} 个；已签/已作废的不会出现在这里`,
    size: 'xl',
    body: `<form id="package-batch-logistics-form" data-form="package-batch-logistics">
      <div class="banner info">${icon('help')}<div>只填需要更新的行；快递公司可留空，系统会按单号前缀识别，识别不出的再手动选。</div></div>
      <div class="table-wrap" style="max-height:48vh;overflow:auto"><table class="data-table"><thead><tr><th>包裹号</th><th>客户 / 收件人</th><th>当前物流</th><th>快递公司</th><th>物流单号</th></tr></thead><tbody>
        ${editable.map((p) => `<tr data-package-id="${esc(p.id)}">
          <td class="code-text">${esc(p.no)}<div class="cell-sub">${esc(p.salesNo || '')}</div></td>
          <td>${esc(p.customerName || '—')}<div class="cell-sub">${esc(p.receiver || '')} · ${esc(p.phone || '')}</div></td>
          <td class="muted">${esc([p.expressCompany, p.expressNo].filter(Boolean).join(' ') || '未填')}</td>
          <td><input class="batch-logi-company" list="batch-carrier-options" value="${esc(p.expressCompany || '')}" placeholder="快递公司" style="width:110px" /></td>
          <td><input class="batch-logi-no" value="${esc(p.expressNo || '')}" placeholder="物流单号" style="width:190px" /></td>
        </tr>`).join('')}
      </tbody></table></div>
      <datalist id="batch-carrier-options">${CARRIER_OPTIONS.map((c) => `<option value="${esc(c)}"></option>`).join('')}</datalist>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="package-batch-logistics-form">保存物流</button>`,
  });
}

/* ---------------- 粘贴单号批量分配（设计稿「分配物流单号」弹窗） ---------------- */
let assignState = { pool: [], rows: [], paste: '', scopeText: '' };

/** 分配范围：优先用勾选的包裹；没勾选时用当前页所有待发包裹 */
function assignPackagesPool() {
  const selected = packageCheckedIds().map((id) => packageList.rows.get(id)).filter(Boolean);
  const editable = (list) => list.filter((p) => ['pending', 'shipped'].includes(p.status));
  if (selected.length) return editable(selected);
  return [...packageList.rows.values()].filter((p) => p.status === 'pending');
}

function assignPoolLabel(p) {
  return [p.receiver, p.phone, packageFullAddress(p)].filter(Boolean).join(' · ');
}

function assignToHTML(row, index) {
  if (row.packageId && !row.editing) {
    const pkg = assignState.pool.find((p) => p.id === row.packageId);
    const address = packageFullAddress(pkg);
    return `<div class="assign-to"><span class="assign-to-name">${esc(pkg?.receiver || '—')}</span>${address ? `<small>${esc(address)}</small>` : ''}</div><button class="link-btn assign-change" data-index="${index}" type="button">改</button>`;
  }
  const used = new Set(assignState.rows.filter((r, i) => i !== index && r.packageId).map((r) => r.packageId));
  const free = assignState.pool.filter((p) => !used.has(p.id));
  if (!free.length) return '<span class="assign-none">没有可选包裹，先勾选更多包裹或去掉这一行</span>';
  const options = free.map((p) => `<option value="${esc(p.id)}" ${row.packageId === p.id ? 'selected' : ''}>${esc(assignPoolLabel(p))}</option>`).join('');
  return `<select class="assign-pick ${row.packageId ? '' : 'is-empty'}" data-index="${index}"><option value="">请选择包裹</option>${options}</select>`;
}

function assignStatusHTML(row) {
  return row.packageId
    ? '<span class="badge green dot">已匹配</span>'
    : '<span class="badge amber dot">待指定</span>';
}

function setAssignCounts() {
  const total = assignState.rows.length;
  const matched = assignState.rows.filter((r) => r.packageId).length;
  const waiting = total - matched;
  const sub = document.querySelector('#package-assign-sub');
  if (sub) {
    sub.textContent = total
      ? `粘贴 ${total} 个单号 · ${assignState.scopeText} · 自动匹配 ${matched} 个${waiting ? `，${waiting} 个待指定` : '，已全部指定'}`
      : `${assignState.scopeText} · 粘贴单号后按「姓名 / 手机尾号」自动配对`;
  }
  const hint = document.querySelector('#package-assign-hint');
  if (hint) hint.textContent = total ? (waiting ? `还有 ${waiting} 个单号没指定包裹` : '全部单号都已指定包裹，可以提交了') : '粘贴单号后自动匹配';
  const btn = document.querySelector('#package-assign-confirm');
  if (btn) {
    btn.disabled = !total || waiting > 0;
    btn.textContent = waiting ? `确认分配（${waiting} 个待指定）` : `确认分配${total ? `（${total} 个）` : ''}`;
  }
}

function renderAssignTable() {
  const body = document.querySelector('#package-assign-rows');
  if (!body) return;
  if (!assignState.rows.length) {
    body.innerHTML = `<tr><td colspan="4" class="table-empty">${assignState.paste ? '没从粘贴内容里识别出运单号（至少 6 位字母数字，或 10 位以上纯数字）' : '先在上方粘贴物流单号，系统会自动配对'}</td></tr>`;
  } else {
    body.innerHTML = assignState.rows.map((row, index) => `<tr data-index="${index}">
      <td class="assign-no">${esc(row.no)}<small>来自粘贴第 ${row.lineNo || index + 1} 行</small></td>
      <td>${row.courier ? esc(row.courier) : `<select class="assign-courier" data-index="${index}"><option value="">识别不出，请手选</option>${CARRIER_OPTIONS.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select>`}</td>
      <td class="assign-to-cell">${assignToHTML(row, index)}</td>
      <td>${assignStatusHTML(row)}</td>
    </tr>`).join('');
  }
  setAssignCounts();
}

function parseAssignPaste() {
  const text = document.querySelector('#package-assign-paste')?.value || '';
  assignState.paste = text.trim();
  const candidates = parseTrackingText(text);
  if (!candidates.length) {
    assignState.rows = [];
    renderAssignTable();
    return;
  }
  const result = assignTrackingToPackages(candidates, assignState.pool);
  assignState.rows = result.rows.map((row) => ({
    no: row.no, courier: row.courier, lineNo: row.lineNo || 0,
    packageId: row.packageId || '', editing: false,
  }));
  renderAssignTable();
}

function openBatchAssignLogistics() {
  const checked = packageCheckedIds();
  const pool = assignPackagesPool();
  if (!pool.length) {
    toast(checked.length ? '选中的包裹都不是待发 / 在途状态' : '当前列表没有待发包裹；先勾选包裹或切到「待发」再分配', 'warn', 5000);
    return;
  }
  assignState = {
    pool, rows: [], paste: '',
    scopeText: checked.length ? `勾选 ${pool.length} 件包裹` : `当前页 ${pool.length} 件待发包裹`,
  };
  openModal({
    title: '分配物流单号',
    subtitle: `${assignState.scopeText} · 粘贴单号后按「姓名 / 手机尾号」自动配对`,
    size: 'assign-modal',
    body: `<div class="field"><label>粘贴物流单号（每行一个，可带姓名 / 手机号）</label>
        <textarea id="package-assign-paste" rows="4" placeholder="SF15174254 西西 15958030597&#10;JD8541258741 刘峰 15607001258"></textarea>
      </div>
      <div class="banner info" id="package-assign-banner">${icon('help')}<div>系统按「姓名 / 手机尾号」自动配对；配不上的留空，不会瞎猜。全部指定后才能提交。</div></div>
      <div class="table-wrap assign-wrap"><table class="data-table assign-table" id="package-assign-table">
        <thead><tr><th>粘贴的运单号</th><th>识别快递</th><th>分配给</th><th>状态</th></tr></thead>
        <tbody id="package-assign-rows"></tbody></table></div>`,
    footer: `<span class="left assign-hint" id="package-assign-hint">粘贴单号后自动匹配</span>
      <button class="btn" data-action="close-modal" type="button">取消</button>
      <button class="btn primary" id="package-assign-confirm" data-action="package-assign-submit" type="button" disabled>确认分配</button>`,
  });
  const sub = document.querySelector('.modal-head p');
  if (sub) sub.id = 'package-assign-sub';
  renderAssignTable();
  setTimeout(() => document.querySelector('#package-assign-paste')?.focus(), 80);
}

async function submitBatchAssignLogistics() {
  const rows = assignState.rows;
  if (!rows.length) { toast('请先粘贴物流单号', 'warn'); return; }
  if (rows.some((r) => !r.packageId)) { toast('还有单号没指定包裹', 'warn'); return; }
  const payload = rows.map((r) => {
    const pkg = assignState.pool.find((p) => p.id === r.packageId) || {};
    return {
      packageNo: pkg.no || '', packageId: pkg.id || r.packageId,
      phone: pkg.phone || '', receiver: pkg.receiver || '',
      expressCompany: r.courier || '', expressNo: r.no,
    };
  });
  const btn = document.querySelector('#package-assign-confirm');
  if (btn) btn.disabled = true;
  try {
    const res = await store.action('package.logistics.batch', { rows: payload });
    const failed = res?.result?.failed || [];
    closeModal(true);
    if (failed.length) {
      toast(`已分配 ${payload.length - failed.length} 个包裹；${failed.length} 个失败：${failed[0].error || '请检查单号'}`, 'warn', 7000);
    } else {
      toast(`已分配 ${payload.length} 个物流单号并标记发货`, 'success');
    }
    appHooks.refresh();
  } catch (error) {
    if (btn) btn.disabled = false;
    toast(error.message, 'error', 6000);
  }
}

document.addEventListener('input', (event) => {
  if (event.target.id === 'package-assign-paste') parseAssignPaste();
});
document.addEventListener('change', (event) => {
  const pick = event.target.closest('#package-assign-rows .assign-pick');
  if (pick) {
    const row = assignState.rows[Number(pick.dataset.index)];
    if (!row) return;
    row.packageId = pick.value || '';
    row.editing = false;
    renderAssignTable();
    return;
  }
  const courier = event.target.closest('#package-assign-rows .assign-courier');
  if (courier) {
    const row = assignState.rows[Number(courier.dataset.index)];
    if (!row) return;
    row.courier = courier.value || '';
    renderAssignTable();
  }
});
document.addEventListener('click', (event) => {
  const change = event.target.closest('#package-assign-rows .assign-change');
  if (!change) return;
  const row = assignState.rows[Number(change.dataset.index)];
  if (!row) return;
  row.editing = true;
  renderAssignTable();
});

function batchPackageStatus(status) {
  const ids = packageCheckedIds();
  if (!ids.length) { toast('请先勾选包裹', 'warn'); return; }
  const label = status === 'signed' ? '签收' : '作废';
  confirmDialog({
    title: `批量${label}包裹`,
    danger: status === 'void',
    confirmText: label,
    message: `确定对选中的 <strong>${ids.length}</strong> 个包裹执行「${label}」吗？状态不满足的会跳过。`,
    onConfirm: async () => {
      let done = 0;
      let failed = 0;
      for (const id of ids) {
        try {
          await store.action('package.status', { id, status, input: {} });
          done += 1;
        } catch { failed += 1; }
      }
      appHooks.refresh();
      toast(`已${label} ${done} 个包裹${failed ? `，${failed} 个状态不满足或权限不足` : ''}`, failed ? 'warn' : 'success');
    },
  });
}

registerActions({
  'package-saved-views': () => openSavedViews({ tableId: 'package-table', title: '包裹查询视图' }),
  'package-open-groups': () => {
    const section = document.getElementById('address-group-section');
    if (!section) return;
    section.open = true;
    section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    loadAddressGroups(1);
  },
  'package-tab': (el) => {
    closeModal(true);
    setFilter('package-table', 'status', el.dataset.status || 'all');
    appHooks.refresh();
  },
  'package-batch-clear': () => {
    document.querySelectorAll('#package-table .package-select').forEach((box) => { box.checked = false; });
    syncPackageSelectAll();
  },
  'package-batch-delete': () => {
    const ids = packageCheckedIds();
    if (!ids.length) { toast('请先勾选包裹', 'warn'); return; }
    confirmDialog({
      title: '批量删除包裹',
      message: `确定删除选中的 <strong>${ids.length}</strong> 个包裹吗？删除后数量会回补到销售单，物流和签收记录会消失。`,
      confirmText: '全部删除',
      danger: true,
      onConfirm: async () => {
        try {
          const res = await store.action('package.delete.batch', { ids, reason: '管理员批量删除' });
          toast(`已删除 ${res.result?.deleted?.length || ids.length} 个包裹`, 'success');
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error'); }
      },
    });
  },
  'package-batch-sign': () => batchPackageStatus('signed'),
  'package-batch-logistics': () => openBatchPackageLogistics(),
  'package-batch-assign': () => openBatchAssignLogistics(),
  'package-assign-submit': () => submitBatchAssignLogistics(),
  'package-batch-void': () => batchPackageStatus('void'),
  'package-page': (el) => loadPackagePage(Number(el.dataset.page) || 1),
  'group-page': (el) => loadAddressGroups(Number(el.dataset.page) || 1),
  'reload-package-page': () => loadPackagePage(packageList.page),
  'reload-group-page': () => loadAddressGroups(groupList.page),
  'import-addresses': () => openAddressImport(),
  'download-address-template': async () => {
    try {
      const res = await fetch('/api/template/addresses', { credentials: 'same-origin' });
      if (!res.ok) throw new Error('模板下载失败');
      downloadFile('地址清单模板.xlsx', await res.blob(), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    } catch (error) { toast(error.message, 'error'); }
  },
  'open-address-import': (el) => openAddressImport({ salesOrderId: el.dataset.saleId, orderGroupNo: el.dataset.groupNo }),
  'run-address-import': async () => {
    const target = importState.target;
    const rows = [...document.querySelectorAll('#address-preview tbody tr')].map((tr, index) => {
      const select = tr.querySelector('.addr-line');
      const opt = select?.selectedOptions?.[0];
      const source = importState.rows[index] || {};
      return {
        rowNumber: source.rowNumber || index + 1,
        receiver: source.receiver, phone: source.phone, region: source.region, address: source.address,
        salesOrderId: opt?.dataset.saleId || '',
        lineId: select?.value || '',
        qty: Number(tr.querySelector('.addr-qty')?.value || 0),
      };
    });
    if (rows.some((r) => !r.lineId)) { toast('请为每一行选择商品明细', 'warn'); return; }
    try {
      const result = await store.action('package.import', {
        salesOrderId: target.startsWith('sale:') ? target.slice(5) : '',
        rows,
      });
      closeModal();
      toast(`已提交 ${rows.length} 个包裹的地址，数量已按母单行校验`, 'success', 3000);
      appHooks.refresh();
    } catch (error) { toast(error.message, 'error', 6000); }
  },
  // v2.91（登录瘦身）：单据按 id 取回（doc 会并入关联销售单），不再依赖整库 packages
  'package-delete': (el) => confirmDialog({
    title: '删除包裹',
    message: '删除后包裹记录会消失，数量会回补到销售单剩余，并重新计算销售状态。已签包裹删除后物流和签收凭证也会丢失，确认删除？',
    confirmText: '删除',
    danger: true,
    onConfirm: async () => {
      try {
        await store.action('package.delete', { id: el.dataset.id, reason: '管理员手动删除' });
        toast('包裹已删除');
        appHooks.refresh();
      } catch (error) { toast(error.message, 'error'); }
    },
  }),
  'package-ship': async (el) => {
    const pkg = await store.doc('packages', el.dataset.id);
    if (!pkg) { toast('包裹不存在或已被删除', 'warn'); return; }
    openModal({
      title: `${pkg.status === 'shipped' ? '修改物流' : '补录物流'} · ${pkg.no}`, subtitle: `${pkg.receiver} · ${pkg.phone}`, size: 'sm',
      body: `<form id="package-ship-form" data-form="package-ship" data-id="${esc(pkg.id)}"><div class="field"><label>快递公司</label><input name="expressCompany" value="${esc(pkg.expressCompany || '')}" required /></div><div class="field"><label>物流单号</label><input name="expressNo" value="${esc(pkg.expressNo || '')}" required /></div><div class="field"><label>运费</label><input name="freight" type="number" min="0" step="0.01" value="${pkg.freight || 0}" /></div><div class="form-error" hidden></div></form>`,
      footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="package-ship-form">保存物流</button>`,
    });
  },
  'package-sign': async (el) => {
    const pkg = await store.doc('packages', el.dataset.id);
    if (!pkg) { toast('包裹不存在或已被删除', 'warn'); return; }
    confirmDialog({ title: '确认签收', message: `包裹 ${esc(pkg.no)} · ${esc(pkg.receiver)} 已签收？`, confirmText: '确认签收', onConfirm: async () => { try { await store.action('package.status', { id: pkg.id, status: 'signed', input: {} }); toast('已签收'); appHooks.refresh(); } catch (error) { toast(error.message, 'error'); } } });
  },
  'package-exception': async (el) => {
    const pkg = await store.doc('packages', el.dataset.id);
    if (!pkg) { toast('包裹不存在或已被删除', 'warn'); return; }
    openModal({ title: `登记异常 · ${pkg.no}`, size: 'sm', body: `<form id="package-exception-form" data-form="package-exception" data-id="${esc(pkg.id)}"><div class="field"><label>异常原因</label><input name="reason" value="${esc(pkg.exceptionReason || '')}" required /></div><div class="form-error" hidden></div></form>`, footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn danger" type="submit" form="package-exception-form">登记异常</button>` });
  },
  'package-void': async (el) => {
    const pkg = await store.doc('packages', el.dataset.id);
    if (!pkg) { toast('包裹不存在或已被删除', 'warn'); return; }
    confirmDialog({ title: '作废包裹', message: `作废 ${esc(pkg.no)} 后，数量会回补到销售单剩余。确定？`, confirmText: '作废', danger: true, onConfirm: async () => { try { await store.action('package.status', { id: pkg.id, status: 'void', input: { reason: '管理员作废' } }); toast('包裹已作废，数量已回补'); appHooks.refresh(); } catch (error) { toast(error.message, 'error'); } } });
  },
  'package-detail': (el) => openPackageDetail(el.dataset.id),
  'package-logistics-import': () => openLogisticsImport(),
  'download-logistics-template': async () => {
    try {
      const res = await fetch('/api/template/logistics', { credentials: 'same-origin' });
      if (!res.ok) throw new Error('模板下载失败');
      downloadFile('物流回填模板.xlsx', await res.blob(), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    } catch (error) { toast(error.message, 'error'); }
  },
  'open-close-remaining': (el) => openCloseRemaining(el.dataset.saleId),
});

async function openPackageDetail(id) {
  const pkg = await store.doc('packages', id);
  if (!pkg) { toast('包裹不存在或已被删除', 'warn'); return; }
  const meta = packageList.rows.get(id) || {};
  const sale = (store.state.sales || []).find((s) => s.id === pkg.salesOrderId);
  const line = sale?.lines?.find((l) => l.id === pkg.orderItemId);
  const st = PACKAGE_STATUS[pkg.status] || PACKAGE_STATUS.pending;
  openModal({
    drawer: true,
    title: `包裹 · ${pkg.no}`, subtitle: `${pkg.receiver} · ${pkg.phone}`, size: 'md',
    body: `<div class="detail-topline">
      <div class="detail-pill"><span>状态</span><span class="badge ${st.tone}">${st.label}</span></div>
      <div class="detail-pill"><span>商品</span><strong>${esc(line?.name || '—')}</strong></div>
      <div class="detail-pill"><span>数量</span><strong>${qty(pkg.qty)}</strong></div>
      <div class="detail-pill"><span>物流</span><strong>${esc(pkg.expressCompany || '—')}</strong><span class="muted mono">${esc(pkg.expressNo || '')}</span></div>
    </div>
    <div class="linked-box">
      <div class="linked-head"><strong>关联单据</strong></div>
      <div class="detail-info-grid">
        <div class="info-row"><span>销售单</span>${sale ? `<button class="link-btn code-text" data-action="view-sale" data-id="${esc(sale.id)}" type="button">${esc(sale.no)}</button>` : '<strong>—</strong>'}</div>
        <div class="info-row"><span>订单组</span><strong class="mono">${esc(sale?.orderGroupNo || '—')}</strong></div>
        <div class="info-row"><span>供应商</span><strong>${esc(meta.supplierName || pkg.supplierName || '—')}</strong></div>
        <div class="info-row"><span>采购单</span><strong class="mono">${esc(meta.purchaseNo || pkg.purchaseNo || '—')}</strong></div>
        <div class="info-row"><span>履约子单</span><strong class="mono">${esc(meta.fulfillmentNo || pkg.fulfillmentNo || '—')}</strong></div>
        <div class="info-row"><span>发货时间</span><strong>${esc(pkg.shippedAt ? dateTime(pkg.shippedAt) : '—')}</strong></div>
      </div>
    </div>
    <div class="linked-box">
      <div class="linked-head"><strong>收件信息</strong></div>
      <div class="detail-info-grid">
        <div class="info-row span-2"><span>地址</span><strong>${esc([pkg.region, pkg.address].filter(Boolean).join(' '))}</strong></div>
        <div class="info-row span-2"><span>异常原因</span><strong>${esc(pkg.exceptionReason || '—')}</strong></div>
      </div>
    </div>`,
    footer: `${['pending', 'shipped'].includes(pkg.status) ? `<button class="btn" data-action="package-ship" data-id="${esc(pkg.id)}" type="button">${icon('truck')} ${pkg.status === 'pending' ? '补录物流' : '修改物流'}</button>` : ''}${pkg.status === 'shipped' ? `<button class="btn primary" data-action="package-sign" data-id="${esc(pkg.id)}" type="button">${icon('check')} 签收</button>` : ''}${['pending', 'shipped'].includes(pkg.status) ? `<button class="btn" data-action="package-exception" data-id="${esc(pkg.id)}" type="button">登记异常</button>` : ''}<button class="btn" data-action="close-modal" type="button">关闭</button>`,
  });
}

/* ---------------- 物流回填（v2.68：支持 Excel 上传 + 预览匹配结果） ---------------- */
const CARRIER_OPTIONS = ['顺丰', '京东', '德邦', '圆通', '中通', '韵达', '极兔', '申通', '邮政', '其他'];
let logisticsImport = { rows: [], parsed: false };

function renderLogisticsPreview() {
  const box = document.querySelector('#logistics-preview');
  if (!box) return;
  if (!logisticsImport.rows.length) {
    box.innerHTML = '<div class="report-note">上传 Excel 后在这里显示匹配结果；确认无误再点下方「开始回填」。也可以直接粘贴。</div>';
    return;
  }
  const matched = logisticsImport.rows.filter((r) => !r.error).length;
  const total = logisticsImport.rows.length;
  box.innerHTML = `<div class="report-note">共 ${total} 行：<strong>可回填 ${matched}</strong>，有问题 ${total - matched} 行（有问题的行不会写入，可改好再回填）</div>
  <div class="table-wrap" style="max-height:38vh;overflow:auto"><table class="data-table"><thead><tr>
    <th>行</th><th>电话</th><th>收件人</th><th>匹配包裹</th><th>识别方式</th><th>快递公司</th><th>物流单号</th><th class="num">运费</th><th>状态</th>
  </tr></thead><tbody>
  ${logisticsImport.rows.map((r, i) => `<tr>
    <td class="muted">${r.rowNumber || i + 1}</td>
    <td class="mono">${esc(r.phone || '')}</td>
    <td>${esc(r.receiver || '—')}</td>
    <td class="code-text">${esc(r.packageNo || '—')}</td>
    <td class="muted">${esc(r.matchedBy || '—')}</td>
    <td><input class="logi-x-company" data-index="${i}" list="carrier-options" value="${esc(r.expressCompany || '')}" placeholder="手选" style="width:92px" /></td>
    <td><input class="logi-x-no" data-index="${i}" value="${esc(r.expressNo || '')}" style="width:148px" /></td>
    <td class="num"><input class="logi-x-freight" data-index="${i}" type="number" min="0" step="0.01" value="${Number(r.freight || 0)}" style="width:74px" /></td>
    <td>${r.error ? `<span class="badge red">${esc(r.error)}</span>` : '<span class="badge green">可回填</span>'}</td>
  </tr>`).join('')}
  </tbody></table></div>
  <datalist id="carrier-options">${CARRIER_OPTIONS.map((c) => `<option value="${esc(c)}"></option>`).join('')}</datalist>`;
}

function openLogisticsImport() {
  logisticsImport = { rows: [], parsed: false };
  openModal({
    title: '补录/修改物流',
    subtitle: '上传 Excel 或粘贴；优先按包裹号，其次销售单号/采购单号/履约子单号+商品编码+数量匹配',
    size: 'xl',
    body: `<form id="package-logistics-form" data-form="package-logistics">
      <div class="banner info">${icon('help')}<div>快递公司留空时按单号前缀自动识别（SF 顺丰、JD 京东、YT 圆通、ZTO 中通…）；识别不出的行（比如纯数字短单号）在预览里手选即可。</div></div>
      <div class="field"><label>物流 Excel（.xlsx）</label><input id="logistics-file" type="file" accept=".xlsx" /></div>
      <div class="btn-row" style="margin-bottom:8px"><button class="btn sm ghost" data-action="download-logistics-template" type="button">${icon('download', 14)} 下载物流模板</button></div>
      <div id="logistics-preview" style="margin-top:6px"></div>
      <details style="margin-top:10px"><summary style="cursor:pointer;font-size:12px;color:var(--ink-soft)">没有 Excel？直接粘贴 4 列文本</summary>
        <div class="field" style="margin-top:8px"><label>每行：包裹号,销售单号,采购单号,履约子单号,供应商,商品编码,数量,收件人,电话,快递公司,物流单号</label><textarea name="lines" rows="6" placeholder="13800001111,张三,顺丰,SF123456&#10;13900002222,李四,中通,ZT987654"></textarea></div>
      </details>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="package-logistics-form">保存物流</button>`,
  });
  renderLogisticsPreview();
  const file = document.querySelector('#logistics-file');
  file?.addEventListener('change', async () => {
    const f = file.files?.[0];
    if (!f) return;
    try {
      const fileBase64 = await base64File(f);
      const res = await fetch('/api/logistics/preview', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': store.csrf },
        body: JSON.stringify({ fileBase64 }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '物流 Excel 解析失败');
      logisticsImport = { rows: data.rows, parsed: true };
      renderLogisticsPreview();
      toast(`已解析 ${data.rows.length} 行：可回填 ${data.matched}，有问题 ${data.failed}`, data.failed ? 'warn' : 'success', 5000);
    } catch (error) { toast(error.message, 'error', 6000); }
  });
}

function openCloseRemaining(saleId) {
  const sale = (store.state.sales || []).find((s) => s.id === saleId);
  if (!sale) return;
  const lines = (sale.lines || []).filter((l) => Number(l.remainingQty || 0) > 0);
  if (!lines.length) { toast('这张销售单没有剩余可关闭数量', 'warn'); return; }
  openModal({
    title: `关闭剩余 · ${sale.no}`, subtitle: '关闭后不再发货，数量从剩余中扣除，并记录变更', size: 'md',
    body: `<form id="close-remaining-form" data-form="close-remaining" data-id="${esc(saleId)}">
      <div class="field"><label>商品明细</label><select name="lineId">${lines.map((l) => `<option value="${esc(l.id)}">${esc(l.name)}（剩 ${qty(l.remainingQty)}）</option>`).join('')}</select></div>
      <div class="field"><label>关闭数量</label><input name="qty" type="number" min="0.001" step="0.001" value="0" required /></div>
      <div class="field"><label>原因</label><input name="reason" placeholder="客户不再需要 / 供应商缺货 / 其他" /></div>
      <div class="field"><label>后续处理</label><select name="refundOrReturn"><option value="none">暂不处理</option><option value="refund">退款给客户</option><option value="return">供应商协商退货</option></select></div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn danger" type="submit" form="close-remaining-form">确认关闭</button>`,
  });
}

registerForms({
  'package-ship': async (form) => {
    const id = form.dataset.id;
    const values = formValues(form);
    try {
      await store.action('package.status', { id, status: 'shipped', input: { expressCompany: values.expressCompany, expressNo: values.expressNo, freight: Number(values.freight || 0) } });
      closeModal(); toast('已补录物流并标记发货'); appHooks.refresh();
    } catch (error) { setFormError(form, error.message); }
  },
  'package-exception': async (form) => {
    try {
      await store.action('package.status', { id: form.dataset.id, status: 'exception', input: { reason: new FormData(form).get('reason') } });
      closeModal(); toast('已登记异常'); appHooks.refresh();
    } catch (error) { setFormError(form, error.message); }
  },
  'package-batch-logistics': async (form) => {
    const rows = [...form.querySelectorAll('tr[data-package-id]')].map((tr) => {
      const p = packageList.rows.get(tr.dataset.packageId) || {};
      return {
        packageNo: p.no || '',
        phone: p.phone || '',
        receiver: p.receiver || '',
        expressCompany: tr.querySelector('.batch-logi-company')?.value.trim() || '',
        expressNo: tr.querySelector('.batch-logi-no')?.value.trim() || '',
      };
    }).filter((r) => r.expressNo);
    if (!rows.length) { setFormError(form, '请至少填写一个物流单号'); return; }
    try {
      const res = await store.action('package.logistics.batch', { rows });
      const failed = res?.result?.failed || [];
      closeModal();
      if (failed.length) toast(`已回填 ${rows.length - failed.length} 行；${failed.length} 行失败：${failed[0].error || '请检查单号'}`, 'warn', 7000);
      else toast(`已回填 ${rows.length} 个包裹物流`, 'success');
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); }
  },
  'package-logistics': async (form) => {
    let rows;
    if (logisticsImport.rows.length) {
      // Excel 路径：用预览里的（可能手选过快递公司/改过单号）行
      rows = logisticsImport.rows.map((r, i) => ({
        rowNumber: r.rowNumber || i + 1,
        phone: r.phone,
        receiver: r.receiver,
        expressCompany: document.querySelector(`.logi-x-company[data-index="${i}"]`)?.value.trim() || r.expressCompany || '',
        expressNo: document.querySelector(`.logi-x-no[data-index="${i}"]`)?.value.trim() || r.expressNo || '',
        freight: Number(document.querySelector(`.logi-x-freight[data-index="${i}"]`)?.value || r.freight || 0),
      })).filter((r) => r.phone || r.expressNo);
    } else {
      // 粘贴路径（一直保留）
      const text = String(new FormData(form).get('lines') || '');
      rows = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line, index) => {
        const parts = line.split(/[,\t，]/).map((x) => x.trim());
        return { rowNumber: index + 1, phone: parts[0] || '', receiver: parts[1] || '', expressCompany: parts[2] || '', expressNo: parts[3] || '', freight: Number(parts[4] || 0) };
      });
      if (!rows.length) { setFormError(form, '请上传 Excel 或粘贴至少一行物流'); return; }
    }
    try {
      const res = await store.action('package.logistics.batch', { rows });
      const failed = res?.result?.failed || [];
      closeModal();
      if (failed.length) {
        toast(`已回填 ${rows.length - failed.length} 行；${failed.length} 行失败（第 ${failed.map((f) => f.rowNumber).join('、')} 行：${failed[0].error}）`, 'warn', 8000);
      } else {
        toast(`物流回填完成：${rows.length} 行已发`, 'success', 4000);
      }
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); }
  },
  'close-remaining': async (form) => {
    const data = new FormData(form);
    try {
      await store.action('sale.closeRemaining', {
        saleId: form.dataset.id, lineId: data.get('lineId'), qty: Number(data.get('qty') || 0),
        reason: data.get('reason') || '', refundOrReturn: data.get('refundOrReturn') || 'none',
      });
      closeModal(); toast('已关闭剩余数量'); appHooks.refresh();
    } catch (error) { setFormError(form, error.message); }
  },
});

document.addEventListener('dblclick', (event) => {
  if (event.target.closest('button, a, input, select')) return;
  const row = event.target.closest('#package-table tbody tr[data-id]');
  if (row) openPackageDetail(row.dataset.id);
});
