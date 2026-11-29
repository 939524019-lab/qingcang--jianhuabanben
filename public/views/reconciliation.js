/** Phase 3：供应商×月对账、客户×月/订单组对账。 */
import { store } from '../store.js';
import { esc, icon, money, qty, registerActions, statusBadge, toast } from '../ui.js';
import { supplierReconciliation, customerReconciliation, orderGroupSummaries } from '../shared/domain.mjs';
import { downloadFile } from '../csv.js';

function currentMonth() {
  return new Date().toISOString().slice(0, 7);
}
const state = { month: currentMonth(), supplierId: '', customerId: '', groupNo: '' };

function monthRange(month) {
  const m = /^\d{4}-\d{2}$/.test(month) ? month : currentMonth();
  const [y, mm] = m.split('-').map(Number);
  const last = new Date(y, mm, 0).getDate();
  return { from: `${m}-01`, to: `${m}-${String(last).padStart(2, '0')}` };
}

function supplierBody() {
  const supplierId = state.supplierId || store.state.suppliers[0]?.id || '';
  if (!supplierId) return '<div class="table-empty">还没有供应商</div>';
  const { from, to } = monthRange(state.month);
  const r = supplierReconciliation(store.state, supplierId, from, to);
  return `<div class="sp-money">
    <div class="sp-money-cell"><span class="sp-money-k">锁价成本</span><span class="sp-money-v">${money(r.totalCost)}</span></div>
    <div class="sp-money-cell"><span class="sp-money-k">已付</span><span class="sp-money-v">${money(r.totalPaid)}</span></div>
    <div class="sp-money-cell"><span class="sp-money-k">未付</span><span class="sp-money-v ${Math.max(0, r.totalCost + r.totalFreight - r.totalPaid) ? 'is-due' : 'is-zero'}">${money(Math.max(0, r.totalCost + r.totalFreight - r.totalPaid))}</span></div>
    <div class="sp-money-cell"><span class="sp-money-k">已发数量</span><span class="sp-money-v">${qty(r.totalShipped)} <em>件</em></span></div>
    <div class="sp-money-note">共 ${r.views.length} 笔采购汇总</div>
  </div>
  ${r.views.length ? `<div class="table-wrap master-table-wrap"><table class="data-table metric-table table-dense sp-table">
    <colgroup><col style="width:140px"><col style="width:86px"><col style="width:132px"><col style="width:110px"><col style="width:100px"><col style="width:110px"><col style="width:90px"><col style="width:100px"></colgroup>
    <thead><tr><th class="sp-fix-1">采购汇总</th><th>日期</th><th>销售单</th><th class="num">锁价成本</th><th class="num">运费</th><th class="num">已付</th><th class="num">已发数量</th><th>状态</th></tr></thead><tbody>
    ${r.views.map((v) => `<tr><td class="sp-fix-1 code-text">${esc(v.no)}</td><td class="sp-at mono">${esc(store.state.sales.find((s) => s.id === v.salesOrderId)?.date || '')}</td><td class="code-text">${esc(v.salesOrderNo || '')}</td><td class="num sp-amount">${money(v.totalCost)}</td><td class="num sp-paid">${money(v.freight)}</td><td class="num sp-paid">${money(v.paid)}</td><td class="num">${qty(v.shippedQty)}</td><td><span class="badge ${v.paymentStatus === 'paid' ? 'green' : v.paymentStatus === 'partial' ? 'amber' : 'red'} dot">${v.paymentStatus === 'paid' ? '已付清' : v.paymentStatus === 'partial' ? '部分付款' : '未付款'}</span></td></tr>`).join('')}
  </tbody></table></div>` : '<div class="table-empty">该供应商本月没有采购汇总</div>'}`;
}

function customerBody() {
  const customerId = state.customerId || store.state.customers[0]?.id || '';
  if (!customerId) return '<div class="table-empty">还没有客户</div>';
  const { from, to } = monthRange(state.month);
  const r = customerReconciliation(store.state, customerId, from, to, state.groupNo);
  return `<div class="sp-money">
    <div class="sp-money-cell"><span class="sp-money-k">销售合计</span><span class="sp-money-v">${money(r.totalAmount)}</span></div>
    <div class="sp-money-cell"><span class="sp-money-k">已收</span><span class="sp-money-v">${money(r.totalReceived)}</span></div>
    <div class="sp-money-cell"><span class="sp-money-k">未收</span><span class="sp-money-v ${r.totalUnpaid ? 'is-due' : 'is-zero'}">${money(r.totalUnpaid)}</span></div>
    <div class="sp-money-cell"><span class="sp-money-k">退货 / 退款</span><span class="sp-money-v">${money(r.returnsAmount)} <em>/</em> ${money(r.payoutAmount)}</span></div>
    <div class="sp-money-note">共 ${r.sales.length} 张销售单</div>
  </div>
  ${r.sales.length ? `<div class="table-wrap master-table-wrap"><table class="data-table metric-table table-dense sp-table">
    <colgroup><col style="width:140px"><col style="width:150px"><col style="width:86px"><col style="width:110px"><col style="width:110px"><col style="width:110px"><col style="width:110px"></colgroup>
    <thead><tr><th class="sp-fix-1">销售单</th><th>订单组</th><th>日期</th><th class="num">金额</th><th class="num">已收</th><th class="num">未收</th><th>状态</th></tr></thead><tbody>
    ${r.sales.map((s) => `<tr><td class="sp-fix-1"><span class="code-text">${esc(s.no)}</span></td><td class="code-text">${esc(s.orderGroupNo || '—')}</td><td class="sp-at mono">${esc(s.date)}</td><td class="num sp-amount">${money(s.totalAmount)}</td><td class="num sp-paid">${money(s.received)}</td><td class="num ${Math.max(0, s.totalAmount - s.received) ? 'sp-unpaid-none' : 'sp-paid'}">${money(Math.max(0, s.totalAmount - s.received))}</td><td>${statusBadge('sale', s.status)}</td></tr>`).join('')}
  </tbody></table></div>` : '<div class="table-empty">该客户本月没有销售单</div>'}`;
}

function bodyHTML() {
  return `<div class="section-stack">
    <div class="sp-filter"><div class="filter-bar">
      <div class="field"><label>供应商</label><select id="recon-supplier">${store.state.suppliers.map((s) => `<option value="${esc(s.id)}" ${s.id === state.supplierId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>
      <div class="filter-tail"><button class="btn sm" data-action="export-supplier-recon" type="button">${icon('download')} 导出对账</button></div>
    </div></div>
    <section class="sp-card">
      <div class="sp-card-top">
        <span class="sp-card-meta">供应商对账 · ${esc(state.month)}</span>
        <span class="sp-card-meta sp-dim">锁价成本 ↔ 付款 ↔ 包裹发货数量</span>
      </div>
      <div id="supplier-recon-body">${supplierBody()}</div>
    </section>

    <div class="sp-filter"><div class="filter-bar">
      <div class="field"><label>客户</label><select id="recon-customer">${store.state.customers.map((c) => `<option value="${esc(c.id)}" ${c.id === state.customerId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
      <div class="field"><label>订单组</label><select id="recon-group"><option value="">全部</option>${orderGroupSummaries(store.state).filter((g) => !state.customerId || g.customerId === state.customerId).map((g) => `<option value="${esc(g.orderGroupNo)}" ${g.orderGroupNo === state.groupNo ? 'selected' : ''}>${esc(g.orderGroupNo)}</option>`).join('')}</select></div>
      <div class="filter-tail"><button class="btn sm" data-action="export-customer-recon" type="button">${icon('download')} 导出对账</button></div>
    </div></div>
    <section class="sp-card">
      <div class="sp-card-top">
        <span class="sp-card-meta">客户对账 · ${esc(state.month)}</span>
        <span class="sp-card-meta sp-dim">应收 ↔ 已收 ↔ 退货/退款；可按订单组筛选</span>
      </div>
      <div id="customer-recon-body">${customerBody()}</div>
    </section>
  </div>`;
}

export function renderReconciliation() {
  if (!state.supplierId) state.supplierId = store.state.suppliers[0]?.id || '';
  if (!state.customerId) state.customerId = store.state.customers[0]?.id || '';
  return `<div class="section-stack sp-page">
    <div class="sp-head">
      <div class="sp-head-text"><h2>对账</h2><p>供应商 × 月、客户 × 月对账</p></div>
    </div>
    <div class="sp-filter"><div class="filter-bar">
      <div class="field"><label>对账月份</label><input type="month" id="recon-month" value="${esc(state.month)}" /></div>
      <span class="sp-card-meta" style="margin-left:auto">供应商按锁价/付款/包裹数量；客户按应收/已收/退货退款</span>
    </div></div>
    <div id="recon-body">${bodyHTML()}</div>
  </div>`;
}

function csvDownload(name, headers, rows) {
  const csv = '\ufeff' + [headers, ...rows].map((row) => row.map((v) => `"${String(v ?? '').replaceAll('"', '""')}"`).join(',')).join('\r\n');
  downloadFile(name, csv, 'text/csv;charset=utf-8');
}

registerActions({
  'export-supplier-recon': () => {
    const { from, to } = monthRange(state.month);
    const r = supplierReconciliation(store.state, state.supplierId, from, to);
    csvDownload(`供应商对账-${state.month}.csv`, ['采购汇总', '销售单', '锁价成本', '运费', '已付', '已发数量'],
      r.views.map((v) => [v.no, v.salesOrderNo, v.totalCost, v.freight, v.paid, v.shippedQty]));
    toast('供应商对账单已导出');
  },
  'export-customer-recon': () => {
    const { from, to } = monthRange(state.month);
    const r = customerReconciliation(store.state, state.customerId, from, to, state.groupNo);
    csvDownload(`客户对账-${state.month}.csv`, ['销售单', '订单组', '日期', '金额', '已收', '未收'],
      r.sales.map((s) => [s.no, s.orderGroupNo || '', s.date, s.totalAmount, s.received, Math.max(0, s.totalAmount - s.received)]));
    toast('客户对账单已导出');
  },
});

document.addEventListener('change', (event) => {
  if (event.target.id === 'recon-month') { state.month = event.target.value || currentMonth(); appHooksRefresh(); }
  if (event.target.id === 'recon-supplier') { state.supplierId = event.target.value; appHooksRefresh(); }
  if (event.target.id === 'recon-customer') { state.customerId = event.target.value; state.groupNo = ''; appHooksRefresh(); }
  if (event.target.id === 'recon-group') { state.groupNo = event.target.value; appHooksRefresh(); }
});

function appHooksRefresh() {
  // 只刷新对账内容，保留月份筛选栏
  const body = document.querySelector('#recon-body');
  if (body) body.innerHTML = bodyHTML();
}
