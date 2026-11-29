import { dashboardStats, SALE_STATUS, purchasePaymentStatus, paymentStatus } from '../shared/domain.mjs';
import { store } from '../store.js';
import {
  emptyState, esc, greeting, icon, money, qty, statusBadge, paymentBadge, compactMoney,
  weekdayCN, dateTime, pct,
} from '../ui.js';

export function renderDashboard() {
  const dash = store.state.dashboard;
  const usingSummary = Boolean(dash);
  const stats = usingSummary ? null : dashboardStats(store.state);
  const month = usingSummary ? dash.month : stats.month;
  const bal = usingSummary ? dash.balanceSummary : (stats.balanceSummary || { prepaid: 0, owed: 0, net: 0 });
  const activeSales = usingSummary ? [] : store.state.sales.filter((s) => s.status !== 'cancelled' && s.status !== 'returned');
  const ready = usingSummary ? dash.readyToShip : activeSales.filter((s) => s.status === 'processing');
  const readyCount = usingSummary ? dash.readyToShipCount : ready.length;
  const activeSalesCount = usingSummary ? dash.activeSalesCount : activeSales.length;
  const taskCounts = usingSummary ? {
    audit: dash.auditPendingCount || 0,
    ready: dash.readyToShipCount || 0,
    unpaid: dash.unpaidSalesCount || 0,
    payable: dash.unpaidPurchaseCount || 0,
    purchaseReturns: dash.pendingPurchaseReturnCount || 0,
  } : {
    audit: (store.state.sales || []).filter((s) => s.auditStatus === 'pending').length,
    ready: (store.state.sales || []).filter((s) => s.status === 'processing').length,
    unpaid: (store.state.sales || []).filter((s) => !['cancelled', 'returned'].includes(s.status) && Number(s.netAmount ?? s.totalAmount) - Number(s.received || 0) > 0.005).length,
    payable: (store.state.purchases || []).filter((p) => p.status !== 'cancelled' && Number(p.totalAmount) - Number(p.paid || 0) > 0.005).length,
    purchaseReturns: (store.state.purchases || []).flatMap((p) => (p.returns || []).filter((r) => (r.status || 'approved') === 'pending')).length,
  };
  const statusCount = (key) => (usingSummary ? (dash.saleStatusCounts?.[key] || 0) : activeSales.filter((s) => s.status === key).length);
  const user = store.user;
  const members = store.state.users.filter((u) => u.active);
  const recent = usingSummary ? dash.recentSales : stats.recentSales;
  const maxDay = Math.max(1, ...month.daily.map((d) => d.sales));

  return `<div class="section-stack">
    <section class="hero">
      <div>
        <div class="hero-eyebrow">${weekdayCN()} · ${esc(store.state.settings.companyName)}</div>
        <h2>${greeting()}，${esc(user?.name || '伙伴')}</h2>
        <p>本月销售 ${money(month.salesAmount)} · 毛利 ${money(month.profit)} · 待收款 ${money(month.receivable)}</p>
      </div>
      <div class="hero-actions">
        <button class="btn light" data-nav="#/sales/new" type="button">${icon('plus')} 新订单</button>
        <button class="btn" data-nav="#/receipts" type="button">${icon('wallet')} 收款</button>
      </div>
    </section>

    <section class="task-grid">
      <button class="task-card ${taskCounts.audit ? 'hot' : ''}" data-nav="#/sales?tab=audit" type="button"><span class="task-card-label">待审核</span><strong>${taskCounts.audit}</strong><span class="task-card-foot">负毛利 / 缺资料</span></button>
      <button class="task-card" data-nav="#/sales?tab=processing" type="button"><span class="task-card-label">待发货</span><strong>${taskCounts.ready}</strong><span class="task-card-foot">已确认未发出</span></button>
      <button class="task-card" data-nav="#/sales?tab=unpaid" type="button"><span class="task-card-label">待收款</span><strong>${taskCounts.unpaid}</strong><span class="task-card-foot">客户未收清</span></button>
      <button class="task-card" data-nav="#/purchases?tab=unpaid" type="button"><span class="task-card-label">待付供应商</span><strong>${taskCounts.payable}</strong><span class="task-card-foot">采购未付清</span></button>
      <button class="task-card ${taskCounts.purchaseReturns ? 'hot' : ''}" data-nav="#/purchase-returns?status=pending" type="button"><span class="task-card-label">采购退货待审批</span><strong>${taskCounts.purchaseReturns}</strong><span class="task-card-foot">退回供应商待管理员确认</span></button>
    </section>

    <section class="stat-grid">
      ${statCard('本月销售', money(month.salesAmount), `${month.salesCount} 张订单 · ${qty(month.salesQty)} 件`, 'sale', '', { nav: '#/sales', title: '查看本月订单' })}
      ${statCard('毛利', money(month.profit), `实际成本 ${money(month.actualCost)} · 毛利率 ${pct(month.margin)}`, 'chart', 'blue', { nav: '#/reports', title: '查看经营报表' })}
      ${statCard(bal.net < -0.005 ? '客户待收' : (bal.net > 0.005 ? '客户预收' : '客户余额'), money(Math.abs(bal.net)), `预收 ${money(bal.prepaid)} · 待收 ${money(bal.owed)}`, 'wallet', bal.net < -0.005 ? 'red' : '', { nav: '#/customers', title: '查看客户余额明细' })}
      ${statCard('待发货', `${readyCount} 张`, '已确认未发出', 'truck', readyCount ? 'blue' : '', { nav: '#/packages', title: '去发货' })}
    </section>

    ${store.state.products.length === 0 ? `<section class="onboard">
      <div class="onboard-icon">${icon('gift', 24)}</div>
      <div><h3>先把常卖的礼盒建进商品库</h3><p>商品、客户、供应商是三个人协作的基础；建好后销售单和采购单可以直接引用。</p></div>
      <button class="btn primary" data-nav="#/products" type="button">${icon('plus')} 去建商品</button>
    </section>` : store.state.customers.length === 0 ? `<section class="onboard">
      <div class="onboard-icon">${icon('users', 24)}</div>
      <div><h3>还差客户资料</h3><p>建立客户后，开销售单会自动带出联系人和默认收货地址。</p></div>
      <button class="btn primary" data-nav="#/customers" type="button">${icon('plus')} 去建客户</button>
    </section>` : ''}

    <section class="dashboard-grid">
      <div class="card">
        <div class="card-head"><div><h3 class="card-title">需要推进</h3><p class="card-sub">当前团队最应该先处理的事情</p></div><span class="badge amber">${readyCount} 项</span></div>
        <div class="card-body tight">
          ${readyCount ? `<div class="task-list">
            ${ready.slice(0, 3).map((s) => `<button class="task-row" data-action="view-sale" data-id="${esc(s.id)}" type="button">
              <span class="task-icon green">${icon('truck', 17)}</span>
              <span class="task-main"><strong>${esc(s.customerName)} · ${esc(s.no)}</strong><small>待发货 · ${s.linesCount ?? (s.lines || []).length} 种商品 · ${money(s.totalAmount)}</small></span>
              <span class="task-arrow">${icon('chevronRight', 14)}</span>
            </button>`).join('')}
          </div>` : `<div class="empty-state sm"><div class="empty-icon">${icon('check', 20)}</div><h3>暂无待发货</h3><p>订单已发完；采购在左侧菜单，退货从订单详情做</p></div>`}
        </div>
      </div>

      <div class="card">
        <div class="card-head"><div><h3 class="card-title">订单状态</h3><p class="card-sub">全部订单流转情况</p></div><button class="link-btn" data-nav="#/sales" type="button">查看订单 ${icon('chevronRight', 12)}</button></div>
        <div class="card-body">
          ${Object.entries(SALE_STATUS).filter(([k]) => k !== 'cancelled').map(([key, meta]) => {
            const count = statusCount(key);
            const width = activeSalesCount ? Math.round((count / activeSalesCount) * 100) : 0;
            return `<div class="pipeline-row"><span class="pipeline-label">${meta.label}</span><div class="bar-track"><div class="bar-fill ${key === 'completed' ? '' : key === 'pending' ? 'amber' : ''}" style="width:${Math.max(width, count ? 2 : 0)}%"></div></div><strong>${count}</strong></div>`;
          }).join('')}
          <div class="summary-row" style="margin-top:10px"><span>本月待收款</span><strong style="color:var(--danger)">${money(month.receivable)}</strong></div>
        </div>
      </div>
    </section>

    <section class="dashboard-bottom">
      <div class="card">
        <div class="card-head"><div><h3 class="card-title">最近销售单</h3><p class="card-sub">三个人看到的是同一份实时数据</p></div><button class="link-btn" data-nav="#/sales" type="button">全部 ${icon('chevronRight', 12)}</button></div>
        ${recent.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>单号 / 客户</th><th>日期</th><th class="num">金额</th><th>状态</th><th>收款</th></tr></thead><tbody>
          ${recent.map((s) => `<tr data-action="view-sale" data-id="${esc(s.id)}" style="cursor:pointer"><td><div class="cell-title code-text">${esc(s.no)}</div><div class="cell-sub">${esc(s.customerName)}</div></td><td class="muted">${esc(s.date)}</td><td class="num money strong">${money(s.totalAmount)}</td><td>${statusBadge('sale', s.status)}</td><td>${paymentBadge(s.totalAmount, s.received)}</td></tr>`).join('')}
        </tbody></table></div>` : emptyState('sale', '还没有销售单', '客户确认礼盒需求后，开第一张销售单。', `<button class="btn primary" data-nav="#/sales/new" type="button">${icon('plus')} 新建销售单</button>`)}
      </div>

      <div class="card">
        <div class="card-head"><div><h3 class="card-title">本月销售趋势</h3><p class="card-sub">按销售单金额统计</p></div><span class="badge green">${money(month.salesAmount)}</span></div>
        <div class="card-body">
          ${month.daily.length ? `<div class="mini-chart">${month.daily.slice(0, 7).reverse().map((d) => `<div class="mini-chart-col" title="${d.date} 销售 ${money(d.sales)}"><div class="mini-chart-value">${d.sales ? compactMoney(d.sales) : ''}</div><div class="mini-chart-bar-wrap"><div class="mini-chart-bar ${d.sales ? '' : 'empty'}" style="height:${Math.max(3, Math.round((d.sales / maxDay) * 100))}%"></div></div><div class="mini-chart-label">${d.date.slice(5)}</div></div>`).join('')}</div>` : `<div class="empty-state sm"><div class="empty-icon">${icon('chart', 20)}</div><h3>本月还没有销售</h3><p>开单后这里会出现趋势</p></div>`}
          <div class="team-strip">${members.map((u) => `<span class="avatar-mini" title="${esc(u.name)}">${esc(u.name.slice(0, 1))}</span>`).join('')}<span class="report-note" style="margin-left:6px">${members.length} 位成员可以共同查看和修改</span></div>
        </div>
      </div>
    </section>
  </div>`;
}

function statCard(label, value, foot, iconName, tone, action = null) {
  const attrs = action?.nav
    ? `data-nav="${esc(action.nav)}" title="${esc(action.title || '')}"`
    : '';
  const tag = attrs ? 'button' : 'div';
  return `<${tag} class="stat-card${attrs ? ' interactive' : ''}" ${attrs} type="button">
    <div class="stat-top"><span class="stat-label">${esc(label)}</span><span class="stat-icon ${tone}">${icon(iconName, 17)}</span></div>
    <div class="stat-value">${value}</div>
    <div class="stat-foot">${foot}</div>
  </${tag}>`;
}
