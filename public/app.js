import { store } from './store.js';
import { customerLedger, APP_VERSION } from './shared/domain.mjs';
import {
  appHooks, closeModal, closeTopWindow, dispatchAction, dispatchForm, esc, icon, modalOpen, money, openModal, openWindow, registerActions, toast,
} from './ui.js';
import { renderDashboard } from './views/dashboard.js';
import { applySaleFilters, renderSales, renderSaleForm, renderSaleDetail } from './views/sales.js';
import { renderReturnDetail } from './views/returns.js';
import { renderPurchaseDetail } from './views/purchases.js';
import { renderPurchases, renderPurchaseForm, applyPurchaseFilters } from './views/purchases.js';
import { renderPurchaseReturns, setPurchaseReturnStatus } from './views/purchase-returns.js';
import { renderNotifications } from './views/notifications.js';
import { renderProducts, renderSuppliers, renderCustomers, applyProductFilters, applySupplierFilters, applyCustomerFilters } from './views/master.js';
import { renderReports } from './views/reports.js';
import { renderLedger, applyLedgerCustomerFilters, applyLedgerSupplierFilters } from './views/ledger.js';
import { renderTeam } from './views/team.js';

try {
  const savedTheme = localStorage.getItem('qc-theme');
  if (savedTheme === 'ivory' || savedTheme === 'minimal') document.documentElement.dataset.theme = savedTheme;
} catch { /* 忽略 */ }
import { renderReceipts, applyReceiptFilters, applyRefundFilters } from './views/receipts.js';
import { renderReturns, bindReturnPage, applyReturnFilters } from './views/returns.js';
import { renderPackages, applyPackageFilters, applyAddressGroupFilters } from './views/packages.js';
import { renderReconciliation } from './views/reconciliation.js';
import { bindFilterInputs, bindPager, resetFilters, resetPage, setFilter } from './filters.js';
import './xlsx-ui.js';
import './hover.js';

const app = document.querySelector('#app');

const PAGE_META = {
  dashboard: ['工作台', ''],
  sales: ['订单', '客户下单后，从进货、发货到收款都在这里'],
  packages: ['发货', '待发、已发、签收、异常'],
  reconciliation: ['对账', '供应商×月、客户×月对账'],
  purchases: ['采购', '销售下单后按供应商自动生成；可改价、删除、付款、导出对账'],
  'purchase-returns': ['采购退货', '退回供应商的采购退货申请、审批和成本冲减'],
  notifications: ['通知中心', '审批结果、待审批和经营提醒'],
  products: ['商品', '礼盒、单品、包装的统一编码和价格'],
  suppliers: ['供应商', '礼盒厂家与食品供应商'],
  customers: ['客户', '客户资料与余额总账'],
  ledger: ['往来', '所有客户应收与供应商应付总览'],
  returns: ['退货', '负数销售单，关联原单并计入客户余额'],
  reports: ['报表', '销售、毛利、应收应付、对账'],
  receipts: ['收款', '客户余额、快速收款、退款'],
  team: ['设置', '成员、审计、店铺信息与数据备份'],
};

function parseRoute() {
  const raw = (location.hash || '#/dashboard').replace(/^#/, '');
  const [pathPart, queryPart = ''] = raw.split('?');
  const parts = pathPart.split('/').filter(Boolean);
  return {
    name: parts[0] || 'dashboard',
    sub: parts[1] || '',
    id: parts[2] || '',
    params: new URLSearchParams(queryPart),
  };
}

/* ---------------- 页内查询窗口 ---------------- */
const QUICK_WINDOWS = {
  customers: { title: '客户查询', placeholder: '搜索客户名称 / 编码 / 联系人 / 电话', width: 520, height: 520 },
  suppliers: { title: '供应商查询', placeholder: '搜索供应商名称 / 编码 / 联系人', width: 520, height: 500 },
  products: { title: '商品查询', placeholder: '搜索商品编码 / 名称 / 规格', width: 540, height: 520 },
  returns: { title: '退货单', placeholder: '搜索退货单号 / 原单号 / 客户', width: 560, height: 520 },
};

function quickReturnRows(keyword, rows) {
  const q = String(keyword || '').trim().toLowerCase();
  const hit = (values) => !q || values.some((v) => String(v || '').toLowerCase().includes(q));
  const list = [...(rows || [])]
    .filter((r) => hit([r.no, r.originalSaleNo, r.customerName]))
    .sort((a, b) => `${b.date}${b.at || ''}`.localeCompare(`${a.date}${a.at || ''}`));
  return list.slice(0, 80).map((r) => `<button type="button" class="quick-row" data-action="open-return-order" data-id="${esc(r.id)}">
      <span class="quick-main">${esc(r.no)} <span class="delta-minus">${money(r.amount)}</span></span>
      <span class="quick-sub">${esc(r.date)} · ${esc(r.customerName || '')} · 原单 ${esc(r.originalSaleNo || '—')}</span>
    </button>`).join('') || '<div class="quick-empty">没有匹配的退货单</div>';
}

let quickReturnsCache = null;
async function loadQuickReturns() {
  if (!store.slim || quickReturnsCache) return;
  try {
    const data = await fetch('/api/list?kind=returnOrders&page=1&size=200', { credentials: 'same-origin' }).then((r) => r.json());
    quickReturnsCache = data.rows || [];
  } catch { quickReturnsCache = []; }
  const list = document.querySelector('[data-quick-list="returns"]');
  const input = document.querySelector('.quick-search');
  if (list) list.innerHTML = quickRows('returns', input?.value || '');
}

function quickRows(kind, keyword) {
  const q = String(keyword || '').trim().toLowerCase();
  const hit = (values) => !q || values.some((v) => String(v || '').toLowerCase().includes(q));
  if (kind === 'customers') {
    return store.state.customers.filter((c) => c.active && hit([c.code, c.name, c.contact, c.phone])).slice(0, 60).map((c) => {
      if (store.slim) {
        return `<button type="button" class="quick-row" data-action="edit-customer" data-id="${esc(c.id)}">
        <span class="quick-main">${esc(c.name)}</span>
        <span class="quick-sub">${esc(c.code)} · ${esc(c.contact || '—')} · ${esc(c.phone || '—')}</span>
        <span class="quick-side">余额 ${money(store.balanceOf(c.id) ?? 0)}</span>
      </button>`;
      }
      const ledger = customerLedger(store.state, c.id);
      return `<button type="button" class="quick-row" data-action="edit-customer" data-id="${esc(c.id)}">
        <span class="quick-main">${esc(c.name)}</span>
        <span class="quick-sub">${esc(c.code)} · ${esc(c.contact || '—')} · ${esc(c.phone || '—')}</span>
        <span class="quick-side">待收 ${money(ledger.owed)} · 预收 ${money(ledger.prepaid)}</span>
      </button>`;
    }).join('') || '<div class="quick-empty">没有匹配的客户</div>';
  }
  if (kind === 'suppliers') {
    return store.state.suppliers.filter((s) => s.active && hit([s.code, s.name, s.contact, s.phone])).slice(0, 60).map((s) => `<button type="button" class="quick-row" data-action="edit-supplier" data-id="${esc(s.id)}">
        <span class="quick-main">${esc(s.name)}</span>
        <span class="quick-sub">${esc(s.code)} · ${esc(s.contact || '—')} · ${esc(s.phone || '—')}</span>
      </button>`).join('') || '<div class="quick-empty">没有匹配的供应商</div>';
  }
  if (kind === 'products') {
    return store.state.products.filter((p) => p.active && hit([p.code, p.name, p.spec])).slice(0, 60).map((p) => `<button type="button" class="quick-row" data-action="edit-product" data-id="${esc(p.id)}">
        <span class="quick-main">${esc(p.name)}</span>
        <span class="quick-sub">${esc(p.code)}${p.spec ? ` · ${esc(p.spec)}` : ''}</span>
        <span class="quick-side">售价 ${money(p.salePrice)} · 成本 ${money(p.costPrice)}</span>
      </button>`).join('') || '<div class="quick-empty">没有匹配的商品</div>';
  }
  if (store.slim && !quickReturnsCache) return '<div class="quick-empty">正在加载退货单…</div>';
  return quickReturnRows(keyword, store.slim ? quickReturnsCache : (store.state.returnOrders || []));
}

function openQuickWindow(kind) {
  const config = QUICK_WINDOWS[kind];
  if (!config) return;
  openWindow({
    id: `quick-${kind}`,
    title: config.title,
    width: config.width,
    height: config.height,
    body: `<div class="quick-window">
      <div class="search-box"><input class="quick-search" placeholder="${esc(config.placeholder)}" autocomplete="off" /></div>
      <div class="quick-list" data-quick-list="${kind}">${quickRows(kind, '')}</div>
      <div class="quick-foot">点一行可打开编辑 / 查看；窗口可拖动、可同时开多个。</div>
    </div>`,
    onMount: (el) => {
      const input = el.querySelector('.quick-search');
      const list = el.querySelector('.quick-list');
      input?.addEventListener('input', () => { list.innerHTML = quickRows(kind, input.value); });
      input?.focus();
    },
  });
  if (kind === 'returns') loadQuickReturns();
}

registerActions({
  'toggle-quick-menu': () => {
    const menu = document.querySelector('#quick-menu');
    if (menu) menu.hidden = !menu.hidden;
  },
  'open-quick': (el) => {
    const menu = document.querySelector('#quick-menu');
    if (menu) menu.hidden = true;
    openQuickWindow(el.dataset.kind);
  },
});

document.addEventListener('click', (event) => {
  const menu = document.querySelector('#quick-menu');
  if (menu && !menu.hidden && !event.target.closest('.quick-menu-wrap')) menu.hidden = true;
}, true);

function installHooks() {
  appHooks.setNavigate((hash) => {
    if (location.hash === hash) renderApp();
    else location.hash = hash;
  });
  appHooks.setRefresh(() => refreshApp());
  appHooks.setDraftChecker(() => {
    const form = document.querySelector('#sale-form, #purchase-form');
    return form?.dataset.dirty === '1';
  });
}

/* ---------------- 页内多标签 ---------------- */
const tabs = [];
let activeTabId = null;
let tabSeq = 0;

function routeHash(route) {
  return `#/${route.name}${route.sub ? `/${route.sub}` : ''}${route.id ? `/${route.id}` : ''}`;
}
function tabKeyOf(route) {
  return `${route.name}/${route.sub}/${route.id}`;
}
function tabTitleOf(route) {
  const base = PAGE_META[route.name]?.[0] || route.name;
  if (route.name === 'sales' && route.sub === 'new') return '新建销售单';
  if (route.name === 'sales' && route.sub === 'edit') {
    const sale = store.state.sales.find((s) => s.id === route.id);
    return `编辑 ${sale?.no || '销售单'}`;
  }
  if (route.name === 'sales' && route.sub === 'view') {
    const sale = (store.state.sales || []).find((s) => s.id === route.id);
    return sale?.no || '销售单详情';
  }
  if (route.name === 'purchases' && route.sub === 'new') return '新建采购单';
  if (route.name === 'purchases' && route.sub === 'view') {
    const po = (store.state.purchases || []).find((p) => p.id === route.id);
    return po?.no || '采购单详情';
  }
  if (route.name === 'purchases' && route.sub === 'edit') {
    const po = store.state.purchases.find((p) => p.id === route.id);
    return `编辑 ${po?.no || '采购单'}`;
  }
  return base;
}
function tabDirty(tab) {
  return Boolean(tab?.node?.querySelector('#sale-form[data-dirty="1"], #purchase-form[data-dirty="1"]'));
}
function buildTabNode(tab) {
  const node = document.createElement('div');
  node.className = 'tab-page';
  node.innerHTML = renderView(tab.route);
  tab.node = node;
  tab.stale = false;
  tab.bound = false;
}
function currentTab() {
  return tabs.find((t) => t.id === activeTabId) || null;
}
function openTab(route, { force = false } = {}) {
  const key = tabKeyOf(route);
  if (!force) {
    const existing = tabs.find((t) => t.key === key);
    if (existing) { activeTabId = existing.id; return existing; }
  }
  if (tabs.length >= 8) {
    const index = tabs.findIndex((t) => t.id !== activeTabId && !tabDirty(t));
    if (index >= 0) tabs.splice(index, 1);
    else { toast('最多同时打开 8 个标签，请先关闭一些', 'warn'); return currentTab(); }
  }
  const tab = { id: `tab${++tabSeq}`, key: force ? `${key}@${tabSeq}` : key, route, title: tabTitleOf(route), node: null, stale: false, bound: false };
  buildTabNode(tab);
  tabs.push(tab);
  activeTabId = tab.id;
  return tab;
}
function activateTab(id) {
  const tab = tabs.find((t) => t.id === id);
  if (!tab) return;
  if (tab.stale && !tabDirty(tab)) buildTabNode(tab);
  activeTabId = id;
  history.replaceState(null, '', routeHash(tab.route));
  renderApp();
}
function closeTab(id) {
  const tab = tabs.find((t) => t.id === id);
  if (!tab) return;
  if (tabDirty(tab) && !window.confirm('这个标签里的单据还没保存，关闭后填写内容会丢失，确定关闭吗？')) return;
  const index = tabs.indexOf(tab);
  tabs.splice(index, 1);
  if (activeTabId !== id) { renderApp(); return; }
  const next = tabs[Math.max(0, index - 1)] || tabs[0];
  if (!next) { activeTabId = null; location.hash = '#/dashboard'; return; }
  activeTabId = next.id;
  history.replaceState(null, '', routeHash(next.route));
  renderApp();
}
function tabBarHTML() {
  if (!tabs.length) return '';
  return `<div class="tab-bar">${tabs.map((tab) => `<button type="button" class="tab-item ${tab.id === activeTabId ? 'active' : ''} ${tabDirty(tab) ? 'dirty' : ''}" data-action="switch-tab" data-id="${tab.id}">
      <span class="tab-title">${esc(tab.title)}</span>
      <span class="tab-close" data-action="close-tab" data-id="${tab.id}" title="关闭标签">×</span>
    </button>`).join('')}</div>`;
}
const HEAVY_ROUTES = new Set(['customers', 'ledger', 'reconciliation', 'purchase-returns']);
let loadingPage = false;

function loadingScreen(text) {
  app.className = 'app-shell';
  app.innerHTML = `<div class="boot-screen"><div class="boot-mark" style="background:#eef6f1;color:#2f6b4f">礼</div><h2 style="margin:12px 0 4px;font-size:18px">${esc(text)}</h2><p style="color:#6e7a75;max-width:440px;text-align:center;line-height:1.7">数据量较大时需要几秒，请稍候…</p></div>`;
}

/** 登录瘦身后：客户/总账单/对账需要整库；编辑页需要先取单据 */
function slimRouteGuard(route) {
  if (!store.slim) return false;
  if (HEAVY_ROUTES.has(route.name)) {
    if (loadingPage) return true;
    loadingPage = true;
    loadingScreen('正在加载完整数据…');
    store.ensureFull()
      .then(() => { loadingPage = false; renderApp(); })
      .catch((error) => { loadingPage = false; loadingScreen(`加载失败：${error.message}`); });
    return true;
  }
  if ((route.name === 'sales' || route.name === 'purchases' || route.name === 'returns') && ['edit', 'view'].includes(route.sub) && route.id) {
    const kind = route.name === 'sales' ? 'sales' : route.name === 'returns' ? 'returnOrders' : 'purchases';
    const cached = (store.state?.[kind] || []).some((x) => x.id === route.id);
    if (cached) return false;
    if (loadingPage) return true;
    loadingPage = true;
    loadingScreen('正在加载单据…');
    store.doc(kind, route.id)
      .then((doc) => { loadingPage = false; if (doc) renderApp(); else loadingScreen('单据不存在或已被删除'); })
      .catch((error) => { loadingPage = false; loadingScreen(`加载失败：${error.message}`); });
    return true;
  }
  return false;
}

function afterTabRender(route) {
  if (route.name === 'dashboard' && store.slim && store.state?.dashboard?.revision !== store.state?.revision) {
    store.refreshSummary().then((ok) => { if (ok) refreshApp(); }).catch(() => { /* 忽略 */ });
  }
  if (route.name === 'sales' && route.sub !== 'new' && route.sub !== 'edit') applySaleFilters({ rerender: true });
  if (route.name === 'purchases' && route.sub !== 'new' && route.sub !== 'edit') applyPurchaseFilters({ rerender: true, keepPage: true });
  if (route.name === 'products') applyProductFilters();
  if (route.name === 'suppliers') applySupplierFilters();
  if (route.name === 'customers') applyCustomerFilters();
  if (route.name === 'returns') { bindReturnPage(); applyReturnFilters({ keepPage: true }); }
  if (route.name === 'receipts') { applyReceiptFilters({ keepPage: true }); applyRefundFilters({ keepPage: true }); }
  if (route.name === 'ledger') { applyLedgerCustomerFilters(); applyLedgerSupplierFilters(); }
  if (route.name === 'packages') { applyPackageFilters({ keepPage: true }); applyAddressGroupFilters({ keepPage: true }); }
}

function renderApp() {
  if (!store.user) {
    renderLogin();
    return;
  }
  const route = parseRoute();
  if (slimRouteGuard(route)) return;
  const key = tabKeyOf(route);
  let tab = currentTab();
  if (!tab || tabKeyOf(tab.route) !== key) {
    const existing = tabs.find((t) => t.key === key);
    if (existing) activeTabId = existing.id;
    else openTab(route);
    tab = currentTab();
  }
  // 其他标签标记为过期（切回时若无未保存内容会重新渲染）
  for (const other of tabs) if (other.id !== tab.id) other.stale = true;
  const activeRoute = tab.route;
  // 先应用 URL 上的筛选预设，保证筛选栏渲染时就显示为当前条件
  if (activeRoute.name === 'sales' && activeRoute.sub !== 'new' && activeRoute.sub !== 'edit') {
    const pay = activeRoute.params.get('pay');
    const tab = activeRoute.params.get('tab');
    const q = activeRoute.params.get('q');
    if (pay) { resetFilters('sale-table'); setFilter('sale-table', 'payment', pay); resetPage('sale-table'); }
    if (tab) {
      resetFilters('sale-table');
      if (tab === 'audit') setFilter('sale-table', 'audit', 'pending');
      else if (tab === 'unpaid') setFilter('sale-table', 'payment', 'unpaid');
      else setFilter('sale-table', 'status', tab);
      resetPage('sale-table');
    }
    if (q) { resetFilters('sale-table'); setFilter('sale-table', 'keyword', q); resetPage('sale-table'); }
  }
  if (activeRoute.name === 'purchases' && activeRoute.sub !== 'new' && activeRoute.sub !== 'edit') {
    const pay = activeRoute.params.get('pay');
    const tab = activeRoute.params.get('tab');
    if (pay) { resetFilters('purchase-table'); setFilter('purchase-table', 'payment', pay); resetPage('purchase-table'); }
    if (tab) {
      resetFilters('purchase-table');
      setFilter('purchase-table', tab === 'unpaid' ? 'payment' : 'status', tab === 'unpaid' ? 'unpaid' : tab);
      resetPage('purchase-table');
    }
  }
  const [title, subtitle] = PAGE_META[activeRoute.name] || PAGE_META.dashboard;
  document.title = `${title} · 轻仓礼盒`;
  app.className = 'app-shell';
  app.innerHTML = `<header class="topnav">
    <button class="nav-brand" data-nav="#/dashboard" type="button" title="${esc(store.state.settings.companyName)} · ${store.state.users.filter((u) => u.active).length} 位成员"><span class="brand-mark">礼</span><span class="brand-name">轻仓礼盒</span></button>
    <nav class="nav-main">
      ${navItem('dashboard', '工作台', 'dashboard', activeRoute)}
      ${navItem('sales', '订单', 'sale', activeRoute, pendingSales())}
      ${navItem('purchases', '采购', 'purchase', activeRoute)}
      ${navItem('packages', '物流/包裹', 'box', activeRoute)}
      <span class="nav-sep" aria-hidden="true"></span>
      ${navItem('receipts', '收款', 'wallet', activeRoute)}
      ${navItem('reports', '报表', 'chart', activeRoute)}
    </nav>
    <span class="nav-sep" aria-hidden="true"></span>
    <details class="nav-sub ${['customers', 'suppliers', 'products'].includes(activeRoute.name) ? 'on' : ''}">
      <summary class="nav-item">${icon('users')}<span>资料</span></summary>
      <div class="nav-sub-items">
        ${navItem('customers', '客户', 'users', activeRoute)}
        ${navItem('suppliers', '供应商', 'truck', activeRoute)}
        ${navItem('products', '商品', 'box', activeRoute)}
      </div>
    </details>
    ${navItem('team', '设置', 'settings', activeRoute)}
    <div class="nav-actions">
      <button class="icon-btn" data-action="show-help" type="button" title="使用说明">${icon('help')}</button>
      <div class="quick-menu-wrap">
        <button class="btn ghost" data-action="toggle-quick-menu" type="button">${icon('search')} <span class="nav-actions-label">查询窗口</span></button>
        <div class="quick-menu" id="quick-menu" hidden>
          <button type="button" data-action="open-quick" data-kind="customers">客户查询</button>
          <button type="button" data-action="open-quick" data-kind="suppliers">供应商查询</button>
          <button type="button" data-action="open-quick" data-kind="products">商品查询</button>
          <button type="button" data-action="open-quick" data-kind="returns">退货单</button>
        </div>
      </div>
      <button class="icon-btn" data-action="theme-menu" type="button" title="切换界面主题">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="8.5" cy="10" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="7.8" r="1" fill="currentColor" stroke="none"/><circle cx="15.5" cy="10" r="1" fill="currentColor" stroke="none"/><path d="M12 21c-1.7 0-2.2-1.2-1.2-2.4.9-1.1.4-2.6-1.1-2.6H7"/></svg>
      </button>
      <button class="icon-btn" id="notify-btn" data-action="toggle-notifications" type="button" title="提醒">${icon('alert')}<span id="notify-count" class="nav-badge" hidden></span></button>
      <button class="btn ghost refresh-now" data-action="refresh-now" type="button" title="立即刷新当前页">${icon('refresh')} <span class="nav-actions-label">刷新</span></button>
      <button class="save-status" id="sync-status" data-action="sync-now" type="button"></button>
      <div class="user-chip" title="${esc(store.user.name)}">
        <span class="avatar">${esc(store.user.name.slice(0, 1))}</span>
        <span class="user-chip-name">${esc(store.user.name)}</span>
        <span class="badge ${store.user.role === 'admin' ? 'amber' : store.user.role === 'readonly' ? 'gray' : 'blue'}">${store.user.role === 'admin' ? '管理员' : store.user.role === 'readonly' ? '只读+收款' : '业务员'}</span>
      </div>
      <button class="icon-btn" data-action="logout" type="button" title="退出登录">${icon('logout')}</button>
      ${store.user.role === 'readonly' ? '' : `<button class="btn primary" data-nav="#/sales/new" type="button">${icon('plus')} <span>新销售单</span></button>`}
    </div>
  </header>
  <div class="main">
    <header class="topbar">
      <div class="page-heading"><h1>${esc(title)}</h1>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div>
    </header>
    <main class="view ${(['sales', 'purchases', 'packages', 'receipts', 'ledger', 'reconciliation', 'customers', 'suppliers', 'products'].includes(activeRoute.name) && !activeRoute.sub) ? 'view-wide' : ''}">
      <div id="remote-slot"></div>
      <div class="tab-bar-slot">${tabBarHTML()}</div><div id="view-content"></div>
    </main>
  </div>`;
  renderStatus();
  renderRemoteSlot();
  // 把当前标签的页面节点挂进来（节点常驻内存，切换标签不丢表单内容）
  const viewContent = document.querySelector('#view-content');
  if (viewContent && tab.node) viewContent.appendChild(tab.node);
  tab.bound = true;
  afterTabRender(activeRoute);
  if (activeRoute.name !== 'sales' || activeRoute.sub !== 'edit') window.scrollTo({ top: 0, behavior: 'auto' });
  setTimeout(loadNotifications, 120);
}

let dataRefreshTimer = null;
let refreshAfterModal = false;

/** 任何保存/实时变更后：清缓存、重取当前页和后台页，不需要用户手动刷新。 */
function scheduleDataRefresh() {
  if (dataRefreshTimer) return;
  dataRefreshTimer = setTimeout(() => {
    dataRefreshTimer = null;
    if (appHooks.hasDraft()) return;
    if (modalOpen()) { refreshAfterModal = true; return; }
    notificationCache.revision = -1;
    refreshApp();
    loadNotifications();
  }, 80);
}

function refreshApp(options = {}) {
  const activeOnly = Boolean(options.activeOnly);
  const active = currentTab();
  for (const t of tabs) {
    if (tabDirty(t)) continue;
    if (!activeOnly) buildTabNode(t);
    else if (t.id === active?.id) buildTabNode(t);
    else t.stale = true;
  }
  renderApp();
}

function routeFromHash(hash) {
  const raw = String(hash || '').replace(/^#/, '');
  const [path, query = ''] = raw.split('?');
  const parts = path.split('/').filter(Boolean);
  return { name: parts[0] || 'dashboard', sub: parts[1] || '', id: parts[2] || '', params: new URLSearchParams(query) };
}

registerActions({
  'switch-tab': (el) => activateTab(el.dataset.id),
  'close-tab': (el) => closeTab(el.dataset.id),
});

function navItem(name, label, iconName, route, badge = 0) {
  const active = route.name === name || (name === 'purchases' && route.name === 'purchase-returns');
  const href = name === 'dashboard' ? '#/dashboard' : `#/${name}`;
  return `<button class="nav-item ${active ? 'active' : ''}" data-nav="${href}" type="button">${icon(iconName)}<span>${esc(label)}</span>${badge > 0 ? `<span class="nav-badge">${badge}</span>` : ''}</button>`;
}

function pendingSales() {
  const dash = store.state?.dashboard;
  if (dash) return (dash.saleStatusCounts?.pending || 0) + (dash.saleStatusCounts?.processing || 0) + (dash.saleStatusCounts?.partial || 0);
  return store.state.sales.filter((s) => ['pending', 'processing'].includes(s.status)).length;
}
function pendingPurchases() {
  const dash = store.state?.dashboard;
  if (dash) return dash.pendingPurchaseCount || 0;
  return store.state.purchases.filter((p) => ['pending', 'ordered'].includes(p.status)).length;
}

function renderView(route) {
  switch (route.name) {
    case 'sales':
      if (route.sub === 'view') return renderSaleDetail(route);
      return route.sub === 'new' || route.sub === 'edit' ? renderSaleForm(route) : renderSales();
    case 'packages': return renderPackages();
    case 'reconciliation': return renderReconciliation();
    case 'purchases':
      if (route.sub === 'view') return renderPurchaseDetail(route);
      return route.sub === 'new' || route.sub === 'edit' ? renderPurchaseForm(route) : renderPurchases();
    case 'purchase-returns':
      if (route.params.get('status')) setPurchaseReturnStatus(route.params.get('status'));
      return renderPurchaseReturns();
    case 'notifications': return renderNotifications();
    case 'products': return renderProducts();
    case 'suppliers': return renderSuppliers();
    case 'customers': return renderCustomers();
    case 'ledger': return renderLedger();
    case 'reports': return renderReports();
    case 'receipts': return renderReceipts();
    case 'returns': return route.sub === 'view' ? renderReturnDetail(route) : renderReturns();
    case 'team': return renderTeam();
    default: return renderDashboard();
  }
}

/* ---------------- 登录 / 首次初始化 ---------------- */
function authShell(inner, mode) {
  app.className = 'login-shell';
  app.innerHTML = `<section class="login-brand">
    <div class="login-brand-inner">
      <div class="brand"><div class="brand-mark">礼</div><div class="brand-text"><div class="brand-name">轻仓礼盒</div><div class="brand-sub">团 队 协 作 版</div></div></div>
      <p>不管理自有仓库，只管理客户订单、供应商采购、发货和收款。所有修改实时同步，谁改了什么都有记录。</p>
      <div class="login-points">
        <span>${icon('users')} 多成员协作</span><span>${icon('truck')} 无仓库代发</span><span>${icon('clipboard')} 操作审计</span>
      </div>
    </div>
    <div class="login-foot">轻仓礼盒 v${esc(APP_VERSION)} · 本地/云端部署均可 · <a href="/h5" target="_blank" rel="noopener">只读查单</a></div>
  </section>
  <section class="login-panel">
    <div class="login-card">
      <div class="login-eyebrow">${mode === 'setup' ? '第一次使用' : '团队工作台'}</div>
      <h2>${mode === 'setup' ? '创建管理员账号' : '登录轻仓礼盒'}</h2>
      <p class="login-sub">${mode === 'setup' ? '先创建你的账号，再邀请另外两位伙伴。' : '用团队给你的账号登录。'}</p>
      ${inner}
    </div>
  </section>`;
}

function renderLogin() {
  document.title = '登录 · 轻仓礼盒';
  authShell(`<form id="login-form">
    <div class="field"><label>用户名</label><input name="username" autocomplete="username" placeholder="例如：wang" required /></div>
    <div class="field"><label>密码</label><input name="password" type="password" autocomplete="current-password" placeholder="至少 8 位" required /></div>
    <div class="form-error" hidden></div>
    <button class="btn primary lg block" type="submit">登录</button>
  </form>`, 'login');
  const form = document.querySelector('#login-form');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fd = new FormData(form);
    const errorBox = form.querySelector('.form-error');
    errorBox.hidden = true;
    const button = form.querySelector('button[type=submit]');
    button.disabled = true;
    try {
      await store.login(String(fd.get('username') || ''), String(fd.get('password') || ''));
      toast('登录成功');
      renderApp();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
      button.disabled = false;
    }
  });
}

function renderSetup(boot) {
  document.title = '创建管理员 · 轻仓礼盒';
  authShell(`<form id="setup-form">
    <div class="field"><label>你的姓名</label><input name="name" placeholder="例如：王明" maxlength="60" required /></div>
    <div class="field"><label>登录用户名</label><input name="username" autocomplete="username" placeholder="字母/数字，例如 wangming" maxlength="40" required /><span class="hint">2-40 位字母、数字、下划线、点或横线</span></div>
    <div class="field"><label>设置密码</label><input name="password" type="password" minlength="8" autocomplete="new-password" placeholder="至少 8 位" required /></div>
    <div class="form-error" hidden></div>
    <button class="btn primary lg block" type="submit">创建并进入系统</button>
    <p class="login-tip">创建后，你可以在「团队与设置」中为另外两位伙伴建账号。</p>
  </form>`, 'setup');
  const form = document.querySelector('#setup-form');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fd = new FormData(form);
    const errorBox = form.querySelector('.form-error');
    errorBox.hidden = true;
    const button = form.querySelector('button[type=submit]');
    button.disabled = true;
    try {
      await store.setup({ name: fd.get('name'), username: fd.get('username'), password: fd.get('password') });
      toast('管理员账号已创建');
      renderApp();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
      button.disabled = false;
    }
  });
}

/* ---------------- 同步状态 / 远程更新 ---------------- */
function renderStatus() {
  const el = document.querySelector('#sync-status');
  if (!el) return;
  const status = store.status;
  el.className = `save-status ${status}`;
  if (status === 'saving') el.innerHTML = '<span class="spin"></span><span>同步中…</span>';
  else if (status === 'remote') el.innerHTML = '<span class="dot"></span><span>有新数据 · 点击同步</span>';
  else if (status === 'error' || status === 'offline') el.innerHTML = '<span class="dot"></span><span>连接失败 · 重试</span>';
  else {
    const time = store.lastSync ? `${String(store.lastSync.getHours()).padStart(2, '0')}:${String(store.lastSync.getMinutes()).padStart(2, '0')}` : '';
    el.innerHTML = `<span class="dot"></span><span>已同步${time ? ` ${time}` : ''}</span>`;
  }
  el.title = '所有修改都会保存到团队共享数据';
}

function renderRemoteSlot() {
  const slot = document.querySelector('#remote-slot');
  if (!slot) return;
  if (!store.hasPendingRemote) { slot.innerHTML = ''; return; }
  slot.innerHTML = `<div class="banner info" style="margin-bottom:16px">${icon('refresh')}<div><strong>团队有新数据。</strong>${esc(store.pendingRemoteState?.audit?.at(-1)?.summary || '其他成员刚刚更新了内容')}</div><button class="btn sm" data-action="accept-remote" type="button">同步最新数据</button></div>`;
}

/* ---------------- Ctrl+K 命令面板 ---------------- */
const COMMANDS = [
  { label: '新建订单', hint: '开一张销售单', hash: '#/sales/new' },
  { label: '订单列表', hint: '全部订单', hash: '#/sales' },
  { label: '待审核订单', hint: '异常/负毛利待处理', hash: '#/sales?tab=audit' },
  { label: '待发货订单', hint: '已确认未发出', hash: '#/sales?tab=processing' },
  { label: '待收款订单', hint: '客户未收清', hash: '#/sales?tab=unpaid' },
  { label: '收款', hint: '客户余额 / 快速收款', hash: '#/receipts' },
  { label: '发货', hint: '包裹、物流、签收', hash: '#/packages' },
  { label: '采购单', hint: '采购与供应商付款', hash: '#/purchases' },
  { label: '报表', hint: '销售/毛利/应收应付', hash: '#/reports' },
  { label: '客户', hint: '客户资料与余额', hash: '#/customers' },
  { label: '设置', hint: '成员/审计/备份', hash: '#/team' },
];

function closePalette() {
  document.querySelector('#command-palette')?.remove();
}

function openPalette() {
  if (document.querySelector('#command-palette')) return;
  const el = document.createElement('div');
  el.id = 'command-palette';
  el.className = 'command-backdrop';
  el.innerHTML = `<div class="command-panel"><input id="command-input" placeholder="输入订单号、客户名，或选择操作…" autocomplete="off" /><div id="command-list"></div><div class="command-foot">↑↓ 选择 · Enter 打开 · Esc 关闭</div></div>`;
  document.body.appendChild(el);
  const input = el.querySelector('#command-input');
  const list = el.querySelector('#command-list');
  let active = 0;
  const render = () => {
    const term = input.value.trim().toLowerCase();
    const matched = COMMANDS.filter((c) => !term || `${c.label} ${c.hint}`.toLowerCase().includes(term));
    if (term && !matched.length) {
      list.innerHTML = `<button class="command-item" data-hash="#/sales?q=${encodeURIComponent(input.value.trim())}"><strong>搜索订单：${esc(input.value.trim())}</strong><small>按单号/客户/客户单号搜索</small></button>`;
      return;
    }
    list.innerHTML = matched.map((c, i) => `<button class="command-item ${i === active ? 'active' : ''}" data-hash="${c.hash}"><strong>${esc(c.label)}</strong><small>${esc(c.hint)}</small></button>`).join('');
  };
  const choose = (hash) => { closePalette(); appHooks.navigate(hash); };
  input.addEventListener('input', () => { active = 0; render(); });
  input.addEventListener('keydown', (e) => {
    const items = [...list.querySelectorAll('.command-item')];
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(items.length - 1, active + 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); render(); }
    else if (e.key === 'Enter') { e.preventDefault(); const item = items[active] || items[0]; if (item) choose(item.dataset.hash); }
    else if (e.key === 'Escape') { closePalette(); }
  });
  list.addEventListener('click', (e) => { const item = e.target.closest('.command-item'); if (item) choose(item.dataset.hash); });
  render();
  setTimeout(() => input.focus(), 20);
}

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
  if (e.key === 'Escape') closePalette();
});

let notificationCache = { revision: -1, data: null };

async function loadNotifications() {
  if (!store.user) return;
  const revision = store.state?.revision ?? -1;
  if (notificationCache.revision === revision && notificationCache.data) return;
  try {
    const res = await fetch('/api/notifications', { credentials: 'same-origin' });
    const data = await res.json();
    if (!data.ok) return;
    notificationCache = { revision, data };
    const badge = document.querySelector('#notify-count');
    if (badge) {
      badge.hidden = !Number(data.count);
      badge.textContent = Number(data.count) > 9 ? '9+' : String(data.count || '');
    }
  } catch { /* 忽略 */ }
}

function renderNotificationPanel() {
  document.querySelector('#notify-panel')?.remove();
  const data = notificationCache.data || { notifications: [] };
  const panel = document.createElement('div');
  panel.id = 'notify-panel';
  panel.className = 'notify-panel';
  panel.innerHTML = `<div class="notify-head"><strong>提醒</strong><span style="display:flex;gap:6px;align-items:center"><button class="link-btn" data-nav="#/notifications" type="button">通知中心</button><button class="icon-btn sm" data-action="close-notifications" type="button">×</button></span></div>${
    (data.notifications || []).length
      ? data.notifications.map((n) => `<button class="notify-item ${n.level || ''}" data-nav="${esc(n.hash || '#/dashboard')}" ${n.purchaseId && n.returnId ? `data-notify-purchase="${esc(n.purchaseId)}" data-notify-return="${esc(n.returnId)}"` : ''} type="button"><strong>${esc(n.title)}</strong><small>${esc(n.detail || '')}</small></button>`).join('')
      : '<div class="report-note" style="padding:14px">暂无提醒</div>'}`;
  document.body.appendChild(panel);
}

function openThemeMenu() {
  const current = document.documentElement.dataset.theme || 'forest';
  const themes = [
    { id: 'forest', name: '森林绿', desc: '深绿侧栏 · 清爽工作台', colors: ['#0f3328', '#177a5b', '#f3f7f5'] },
    { id: 'ivory', name: '米金礼盒', desc: '暖白纸感 · 金色点缀', colors: ['#244a3b', '#b58b4c', '#f7f3ea'] },
    { id: 'minimal', name: '极简白', desc: '浅色侧栏 · 干净留白', colors: ['#ffffff', '#2563eb', '#f7f8fa'] },
  ];
  openModal({
    title: '界面主题',
    subtitle: '换一套视觉风格，数据、功能和布局不变',
    size: 'md',
    body: `<div class="theme-grid">${themes.map((t) => `<button class="theme-card ${current === t.id ? 'active' : ''}" data-action="choose-theme" data-theme="${t.id}" type="button" style="--theme-a:${t.colors[0]};--theme-b:${t.colors[1]};--theme-c:${t.colors[2]}">
      <div class="theme-preview"><span></span><span></span><span></span></div>
      <strong>${t.name}<em>${current === t.id ? '使用中' : ''}</em></strong>
      <small>${t.desc}</small>
    </button>`).join('')}</div>`,
    footer: '<button class="btn" data-action="close-modal" type="button">关闭</button>',
  });
}

function applyTheme(name) {
  if (!['forest', 'ivory', 'minimal'].includes(name)) return;
  if (name === 'forest') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = name;
  try { localStorage.setItem('qc-theme', name); } catch { /* 忽略 */ }
  closeModal();
  toast(`已切换到${name === 'forest' ? '森林绿' : name === 'ivory' ? '米金礼盒' : '极简白'}主题`);
}

document.addEventListener('click', (event) => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action === 'theme-menu') { event.preventDefault(); openThemeMenu(); }
  if (action === 'choose-theme') { event.preventDefault(); applyTheme(event.target.closest('[data-theme]')?.dataset.theme); }
});

document.addEventListener('click', (event) => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action === 'toggle-notifications') {
    event.preventDefault();
    if (document.querySelector('#notify-panel')) { document.querySelector('#notify-panel').remove(); return; }
    loadNotifications().then(renderNotificationPanel);
  }
  if (action === 'close-notifications') document.querySelector('#notify-panel')?.remove();
  const notifyItem = event.target.closest('#notify-panel [data-notify-purchase]');
  if (notifyItem) {
    store.action('notification.read', { purchaseId: notifyItem.dataset.notifyPurchase, returnId: notifyItem.dataset.notifyReturn })
      .then(() => { notificationCache.revision = -1; loadNotifications(); })
      .catch(() => {});
  }
  if (event.target.closest('#notify-panel [data-nav]')) document.querySelector('#notify-panel')?.remove();
});

store.subscribe((type, payload) => {
  if (type === 'status') renderStatus();
  if (type === 'remote') {
    renderStatus();
    renderRemoteSlot();
    if (!appHooks.hasDraft() && !modalOpen()) {
      store.acceptRemote();
      toast('团队有新数据，已自动同步', 'success', 2200);
      refreshApp({ activeOnly: true });
    }
  }
  if (type === 'auth-lost' || type === 'logout') {
    closeModal();
    renderLogin();
  }
  if (type === 'change' && payload?.restored) {
    renderApp();
  }
  if (type === 'change' && !payload?.initial && !payload?.refreshed) {
    scheduleDataRefresh();
  }
});

// 关闭弹窗/表单后，如果之前因为弹窗挡住了远程更新，立即补同步
document.addEventListener('app:modal-closed', () => {
  setTimeout(() => {
    if (appHooks.hasDraft() || modalOpen()) return;
    if (store.hasPendingRemote) {
      store.acceptRemote();
      refreshAfterModal = false;
      refreshApp();
      return;
    }
    if (refreshAfterModal) {
      refreshAfterModal = false;
      notificationCache.revision = -1;
      refreshApp();
      loadNotifications();
    }
  }, 0);
});

/* ---------------- 全局交互 ---------------- */
document.addEventListener('click', async (event) => {
  const backdrop = event.target.closest('[data-modal-backdrop]');
  if (backdrop && event.target === backdrop) { closeModal(); return; }
  const nav = event.target.closest('[data-nav]');
  if (nav) {
    event.preventDefault();
    const hash = nav.dataset.nav;
    // 「新建销售单 / 新建采购单」每次点都开一个新标签，方便同时录多张单
    if (hash === '#/sales/new' || hash === '#/purchases/new') {
      openTab(routeFromHash(hash), { force: true });
      history.replaceState(null, '', hash);
      renderApp();
      return;
    }
    appHooks.navigate(hash);
    return;
  }
  const actionEl = event.target.closest('[data-action]');
  if (!actionEl) return;
  const action = actionEl.dataset.action;
  if (action === 'logout') {
    try {
      await store.logout();
      tabs.length = 0;
      activeTabId = null;
      toast('已退出登录');
      renderLogin();
    } catch { /* ignore */ }
    return;
  }
  if (action === 'refresh-now') {
    const label = actionEl.innerHTML;
    actionEl.disabled = true;
    actionEl.textContent = '刷新中…';
    try {
      await store.refresh();
      refreshApp({ activeOnly: true });
      toast('已刷新当前页');
    } catch (error) {
      toast(error.message, 'error', 4000);
    } finally {
      actionEl.disabled = false;
      actionEl.innerHTML = label;
    }
    return;
  }
  if (action === 'sync-now') {
    if (store.hasPendingRemote) {
      if (appHooks.hasDraft() || modalOpen()) { toast('请先保存或关闭当前编辑，再同步', 'warn'); return; }
      store.acceptRemote();
      refreshApp();
      toast('已同步最新数据');
    } else if (store.status === 'error' || store.status === 'offline') {
      try { await store.refresh(); toast('已重新连接'); refreshApp(); } catch (error) { toast(error.message, 'error'); }
    } else {
      toast('当前已是最新数据');
    }
    return;
  }
  if (action === 'accept-remote') {
    if (appHooks.hasDraft() || modalOpen()) { toast('请先保存或关闭当前编辑，再同步', 'warn'); return; }
    store.acceptRemote();
    refreshApp();
    toast('已同步最新数据');
    return;
  }
  if (action === 'show-help') { showHelp(); return; }
  try {
    await dispatchAction(action, actionEl, event);
  } catch (error) {
    console.error(error);
    toast(error.message || '操作失败', 'error');
  }
});

/* 输入法（中文/日文）组合输入期间，Esc 取消候选、Enter 选词都会被误当成「关闭弹窗 / 提交表单」，
   这是弹窗输入时“闪退”的主因。这里统一识别组合输入并屏蔽这两类误触。 */
let imeComposing = false;
let lastCompositionAt = 0;
document.addEventListener('compositionstart', () => { imeComposing = true; }, true);
document.addEventListener('compositionend', () => {
  imeComposing = false;
  lastCompositionAt = Date.now();
}, true);
function imeActive(event) {
  return imeComposing || Boolean(event?.isComposing) || event?.keyCode === 229 || (Date.now() - lastCompositionAt < 120);
}

document.addEventListener('submit', async (event) => {
  const form = event.target;
  const name = form.dataset.form;
  if (!name) return;
  // 选词回车触发的提交不执行，避免输入到一半弹窗被提交关闭
  if (imeActive(event)) { event.preventDefault(); return; }
  event.preventDefault();
  window.__dshFormSubmitting = true;
  try {
    await dispatchForm(name, form, event);
  } catch (error) {
    console.error(error);
    toast(error.message || '操作失败', 'error');
  } finally {
    window.__dshFormSubmitting = false;
  }
});

document.addEventListener('input', (event) => {
  const form = event.target.closest('form');
  if (form) form.dataset.dirty = '1';
  const t = event.target;
  if (t.matches('[data-filter-table]') && t.dataset.filterKey === undefined) {
    const tableId = t.dataset.filterTable;
    if (['sale-table', 'purchase-table'].includes(tableId)) return;
    applyTableFilter(tableId, t.value, t.id.replace('-search', '-count'));
  }
});
document.addEventListener('change', (event) => {
  const form = event.target.closest('form');
  if (form) form.dataset.dirty = '1';
});

document.addEventListener('keydown', (event) => {
  // 组合输入时的 Esc / Enter 交给输入法处理，不关弹窗、不提交
  if (imeActive(event)) {
    if (event.key === 'Escape' || event.key === 'Enter') event.stopPropagation();
    return;
  }
  // v2.67：弹窗表单里按 Enter 不再隐式提交（避免填到一半就提交）
  // 要提交请点「保存」，或用 Ctrl/⌘ + Enter 显式提交
  if (event.key === 'Enter') {
    const form = event.target.closest?.('form[data-form]');
    if (form) {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        form.requestSubmit?.();
        return;
      }
      const tag = event.target.tagName;
      if (tag === 'INPUT' && !['checkbox', 'radio', 'button', 'submit'].includes(event.target.type)) {
        event.preventDefault();
        return;
      }
    }
  }
  if (event.key === 'Escape') {
    const menu = document.querySelector('#quick-menu');
    if (menu && !menu.hidden) { menu.hidden = true; return; }
    if (modalOpen()) { closeModal(); return; }
    closeTopWindow();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    const form = document.querySelector('#sale-form, #purchase-form');
    if (form) {
      event.preventDefault();
      form.querySelector('[data-action="save-sale"], [data-action="save-purchase"]')?.click();
    }
  }
});

window.addEventListener('hashchange', () => {
  if (modalOpen()) closeModal();
  if (store.user) renderApp();
});

// 统一筛选引擎：销售单、采购单共用
bindFilterInputs((tableId, options = {}) => {
  if (options.resetPage) resetPage(tableId);
  const pageTables = new Set(['product-table', 'supplier-table', 'customer-table', 'return-table', 'receipt-table', 'refund-table', 'ledger-customer-table', 'ledger-supplier-table', 'package-table', 'address-group-table']);
  if (options.rerender && pageTables.has(tableId)) { appHooks.refresh(); return; }
  if (tableId === 'sale-table') applySaleFilters({ rerender: true });
  if (tableId === 'purchase-table') applyPurchaseFilters({ rerender: true });
  if (tableId === 'product-table') applyProductFilters();
  if (tableId === 'supplier-table') applySupplierFilters();
  if (tableId === 'customer-table') applyCustomerFilters();
  if (tableId === 'return-table') applyReturnFilters();
  if (tableId === 'receipt-table') applyReceiptFilters();
  if (tableId === 'refund-table') applyRefundFilters();
  if (tableId === 'ledger-customer-table') applyLedgerCustomerFilters();
  if (tableId === 'ledger-supplier-table') applyLedgerSupplierFilters();
  if (tableId === 'package-table') applyPackageFilters();
  if (tableId === 'address-group-table') applyAddressGroupFilters();
});
bindPager((tableId) => {
  if (tableId === 'sale-table') applySaleFilters();
  if (tableId === 'purchase-table') applyPurchaseFilters();
});

function applyTableFilter(tableId, query, countId) {
  const table = document.getElementById(tableId);
  if (!table) return;
  const q = String(query || '').trim().toLowerCase();
  let visible = 0;
  table.querySelectorAll('tbody tr[data-search]').forEach((row) => {
    const match = !q || row.dataset.search.includes(q);
    row.hidden = !match;
    if (match) visible += 1;
  });
  const emptyId = tableId.replace('-table', '-empty');
  const empty = document.querySelector(`#${emptyId}`);
  if (empty) empty.hidden = visible > 0;
  const count = document.querySelector(`#${countId}`);
  if (count) {
    const noun = tableId === 'product-table' ? '个商品' : tableId === 'supplier-table' ? '家供应商' : '家客户';
    count.textContent = `共 ${visible} ${noun}`;
  }
}

function showHelp() {
  openModal({
    title: '轻仓礼盒 · 协作说明',
    subtitle: '没有仓库，也能把礼盒生意管清楚',
    size: 'lg',
    body: `<div class="about-box" style="margin-bottom:14px">
      <strong>这套系统怎么运转</strong><br/>
      客户订单 → 向供应商采购 → 供应商直发/到货后发客户 → 收款。<br/>
      系统不要求自有仓库库存，只记录订单、成本、物流和收款，适合轻资产礼盒生意。<br/><br/>
      <strong>三个人怎么协作</strong><br/>
      管理员在「团队与设置」里创建另外两位成员。三个人都可以查看和修改商品、客户、销售单、采购单。<br/>
      每次修改都会自动记录操作人、时间和内容。其他人几秒内会看到最新数据。<br/><br/>
      <strong>推荐流程</strong><br/>
      1. 商品库：建礼盒/单品/包装，设置成本价和销售价<br/>
      2. 供应商、客户：建资料<br/>
      3. 销售单：记录客户需求和收货信息<br/>
      4. 采购单：向供应商下单，可关联销售单<br/>
      5. 销售详情：更新采购中、待发货、已发货、已完成、收款<br/>
      6. 经营报表：看销售、毛利、应收应付<br/><br/>
      <strong>数据安全</strong><br/>
      所有数据保存在服务器 data/db.json，每次保存前自动备份到 data/backups（保留 60 份）。管理员可下载/恢复完整备份。
    </div>
    <div class="banner info">${icon('help')}<div>部署到云端或 Tailscale 后，三个人在不同城市也能使用同一个地址登录。</div></div>`,
    footer: `<button class="btn primary" data-action="close-modal" type="button">知道了</button>`,
  });
}

/* ---------------- 启动 ---------------- */
/* ---------------- 通用行右键菜单（所有列表） ---------------- */
const ROW_MENU_ACTION_LABELS = {
  'package-ship': '回填物流',
  'package-sign': '签收',
  'package-exception': '登记异常',
  'package-void': '作废包裹',
  'package-detail': '查看详情',
  'open-return-sale': '查看原销售单',
  'view-customer-statement': '消费记录',
  'view-supplier-statement': '采购记录',
  'view-customer-balance': '余额明细',
  'view-receipt': '查看明细',
  'view-sale': '查看单据',
  'view-purchase': '查看单据',
};

function rowActionLabel(button) {
  const title = (button.getAttribute('title') || button.getAttribute('aria-label') || '').trim();
  if (title) return title;
  const action = button.dataset.action || '';
  if (ROW_MENU_ACTION_LABELS[action]) return ROW_MENU_ACTION_LABELS[action];
  if (action.startsWith('view-')) return '查看';
  if (action.startsWith('edit-')) return '编辑';
  if (action.startsWith('delete-')) return '删除';
  if (action.startsWith('toggle-')) return '停用/启用';
  return '操作';
}

function closeRowMenu() {
  document.querySelector('#row-context-menu')?.remove();
}

function openRowMenu(event, items) {
  closeRowMenu();
  if (!items.length) return;
  const menu = document.createElement('div');
  menu.id = 'row-context-menu';
  menu.className = 'context-menu';
  for (const item of items) {
    const button = document.createElement('button');
    button.type = 'button';
    if (item.danger) button.className = 'danger';
    Object.assign(button.dataset, item.dataset || {});
    if (item.action) button.dataset.action = item.action;
    button.textContent = item.label;
    menu.appendChild(button);
  }
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(event.clientX, window.innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(event.clientY, window.innerHeight - rect.height - 8))}px`;
}

function rowMenuActions(row) {
  const seen = new Map();
  const items = [];
  for (const button of row.querySelectorAll('button[data-action]')) {
    const action = button.dataset.action;
    const key = `${action}|${button.dataset.id || ''}|${button.dataset.saleId || ''}|${button.dataset.refundId || ''}`;
    const label = rowActionLabel(button);
    if (seen.has(key)) {
      const item = seen.get(key);
      if ((item.label === '查看' || item.label === '操作') && label !== '查看' && label !== '操作') item.label = label;
      continue;
    }
    const item = {
      action,
      label,
      danger: button.classList.contains('danger'),
      dataset: { ...button.dataset },
    };
    seen.set(key, item);
    items.push(item);
  }
  return items;
}

function batchRowMenuActions(table, row) {
  const checked = [...table.querySelectorAll('input[type="checkbox"][data-id]')]
    .filter((x) => x.checked && !x.closest('tr[hidden]'));
  if (checked.length < 2) return null;
  const count = checked.length;
  if (table.id === 'receipt-table') {
    return [
      { action: 'receipt-batch-delete', label: `删除选中 ${count} 张收款单`, danger: true },
      { action: 'clear-receipt-selection', label: '清空选择' },
    ];
  }
  if (table.id === 'return-table') {
    return [
      { action: 'return-batch-delete', label: `删除选中 ${count} 张退货单`, danger: true },
      { action: 'clear-return-selection', label: '清空选择' },
    ];
  }
  const master = { 'product-table': 'product', 'supplier-table': 'supplier', 'customer-table': 'customer' }[table.id];
  if (master) {
    const noun = { product: '商品', supplier: '供应商', customer: '客户' }[master];
    return [
      { action: `${master}-batch-toggle`, label: `批量停用（${count} 个${noun}）`, dataset: { active: '0' } },
      { action: `${master}-batch-toggle`, label: `批量启用（${count} 个${noun}）`, dataset: { active: '1' } },
      { action: `${master}-batch-delete`, label: `批量删除（${count} 个${noun}）`, danger: true },
      { action: 'clear-row-selection', label: '清空选择', dataset: { table: table.id } },
    ];
  }
  if (table.id === 'package-table') {
    const items = [
      { action: 'package-batch-sign', label: `批量签收（${count} 个包裹）` },
      { action: 'package-batch-void', label: `批量作废（${count} 个包裹）`, danger: true },
    ];
    if (store.user?.role === 'admin') items.push({ action: 'package-batch-delete', label: `删除选中 ${count} 个包裹`, danger: true });
    items.push({ action: 'clear-row-selection', label: '清空选择', dataset: { table: table.id } });
    return items;
  }
  return null;
}

document.addEventListener('contextmenu', (event) => {
  const row = event.target.closest('table tbody tr[data-id]');
  if (!row) return;
  // 销售单 / 采购单有各自更完整的右键菜单
  if (row.closest('#sale-table') || row.closest('#purchase-table')) return;
  const table = row.closest('table');
  const items = batchRowMenuActions(table, row) || rowMenuActions(row);
  if (!items.length) return;
  event.preventDefault();
  openRowMenu(event, items);
});

document.addEventListener('click', (event) => {
  const menu = document.querySelector('#row-context-menu');
  if (!menu) return;
  if (!event.target.closest('#row-context-menu')) {
    menu.remove();
    return;
  }
  setTimeout(() => menu.remove(), 0);
}, true);
document.addEventListener('scroll', () => closeRowMenu(), true);
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeRowMenu(); });

registerActions({
  'clear-row-selection': (el) => {
    const table = document.getElementById(el.dataset.table || '');
    if (!table) return;
    table.querySelectorAll('input[type=checkbox][data-id]').forEach((box) => { box.checked = false; });
    const all = table.querySelector('thead input[type=checkbox]');
    if (all) { all.checked = false; all.indeterminate = false; }
  },
});

async function boot() {
  installHooks();
  try {
    const result = await store.init();
    if (result?.needsSetup) renderSetup(result);
    else if (result?.needsLogin) renderLogin();
    else renderApp();
  } catch (error) {
    app.className = 'app-shell';
    app.innerHTML = `<div class="boot-screen"><div class="boot-mark" style="background:#fbeceb;color:#a33">!</div><h2 style="margin:12px 0 4px;font-size:18px">无法连接团队数据</h2><p style="color:#6e7a75;max-width:440px;text-align:center;line-height:1.7">${esc(error.message)}<br/>请确认服务已启动，然后重试。</p><button class="btn primary" style="margin-top:14px" onclick="location.reload()">重新连接</button></div>`;
  }
}

boot();



/* v3: PWA shell cache (network-first) */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => { /* ignore */ });
  });
}
