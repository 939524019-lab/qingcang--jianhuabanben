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

  return `<div class="section-stack sp-page">
    <div class="sp-head">
      <div class="sp-head-text"><h2>工作台</h2><p>${weekdayCN()} · ${esc(store.state.settings.companyName)} · ${greeting()}，${esc(user?.name || '伙伴')}</p></div>
      <div class="sp-head-actions">
        <button class="btn primary" data-nav="#/sales/new" type="button">${icon('plus')} 新订单</button>
        <button class="btn" data-nav="#/receipts" type="button">${icon('wallet')} 收款</button>
      </div>
    </div>

    <div class="sp-money">
      <div class="sp-money-cell"><span class="sp-money-k">本月销售</span><span class="sp-money-v">${money(month.salesAmount)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">毛利</span><span class="sp-money-v">${money(month.profit)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">待收款</span><span class="sp-money-v ${month.receivable ? 'is-due' : 'is-zero'}">${money(month.receivable)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">待发货</span><span class="sp-money-v ${readyCount ? 'is-due' : 'is-zero'}">${readyCount} <em>张</em></span></div>
      <div class="sp-money-note">${month.salesCount} 张订单 · ${qty(month.salesQty)} 件 · 毛利率 ${pct(month.margin || 0)}</div>
    </div>

    <div class="sp-money sp-tasks">
      <button class="sp-money-cell sp-task" data-nav="#/sales?tab=audit" type="button" title="负毛利 / 缺资料"><span class="sp-money-k">待审核</span><span class="sp-money-v ${taskCounts.audit ? 'is-due' : 'is-zero'}">${taskCounts.audit}</span></button>
      <button class="sp-money-cell sp-task" data-nav="#/sales?tab=processing" type="button" title="已确认未发出"><span class="sp-money-k">待发货</span><span class="sp-money-v ${taskCounts.ready ? 'is-due' : 'is-zero'}">${taskCounts.ready}</span></button>
      <button class="sp-money-cell sp-task" data-nav="#/sales?tab=unpaid" type="button" title="客户未收清"><span class="sp-money-k">待收款</span><span class="sp-money-v ${taskCounts.unpaid ? 'is-due' : 'is-zero'}">${taskCounts.unpaid}</span></button>
      <button class="sp-money-cell sp-task" data-nav="#/purchases?tab=unpaid" type="button" title="采购未付清"><span class="sp-money-k">待付供应商</span><span class="sp-money-v ${taskCounts.payable ? 'is-due' : 'is-zero'}">${taskCounts.payable}</span></button>
      <button class="sp-money-cell sp-task" data-nav="#/purchase-returns?status=pending" type="button" title="退回供应商待管理员确认"><span class="sp-money-k">采购退货待审批</span><span class="sp-money-v ${taskCounts.purchaseReturns ? 'is-due' : 'is-zero'}">${taskCounts.purchaseReturns}</span></button>
      <div class="sp-money-note">待办 · 点击进入对应列表</div>
    </div>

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
      <div class="sp-card">
        <div class="sp-card-top"><span class="sp-card-meta">需要推进</span><span class="sp-card-meta sp-dim">当前团队最应该先处理的事情</span><span class="badge amber">${readyCount} 项</span></div>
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

      <div class="sp-card">
        <div class="sp-card-top"><span class="sp-card-meta">订单状态</span><span class="sp-card-meta sp-dim">全部订单流转情况</span><button class="link-btn" data-nav="#/sales" type="button">查看订单 ${icon('chevronRight', 12)}</button></div>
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
      <div class="sp-card">
        <div class="sp-card-top"><span class="sp-card-meta">最近销售单</span><span class="sp-card-meta sp-dim">三个人看到的是同一份实时数据</span><button class="link-btn" data-nav="#/sales" type="button">全部 ${icon('chevronRight', 12)}</button></div>
        ${recent.length ? `<div class="table-wrap"><table class="data-table metric-table table-dense sp-table"><thead><tr><th>单号 / 客户</th><th>日期</th><th class="num">金额</th><th>状态</th><th>收款</th></tr></thead><tbody>
          ${recent.map((s) => `<tr data-action="view-sale" data-id="${esc(s.id)}" style="cursor:pointer"><td><div class="cell-title code-text">${esc(s.no)}</div><div class="cell-sub">${esc(s.customerName)}</div></td><td class="muted">${esc(s.date)}</td><td class="num money strong">${money(s.totalAmount)}</td><td>${statusBadge('sale', s.status)}</td><td>${paymentBadge(s.totalAmount, s.received)}</td></tr>`).join('')}
        </tbody></table></div>` : emptyState('sale', '还没有销售单', '客户确认礼盒需求后，开第一张销售单。', `<button class="btn primary" data-nav="#/sales/new" type="button">${icon('plus')} 新建销售单</button>`)}
      </div>

      <div class="sp-card">
        <div class="sp-card-top"><span class="sp-card-meta">本月销售趋势</span><span class="sp-card-meta sp-dim">按销售单金额统计</span><span class="badge green">${money(month.salesAmount)}</span></div>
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
