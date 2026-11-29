import { periodStats, SALE_STATUS } from '../shared/domain.mjs';
import { store } from '../store.js';
import { downloadBusiness } from '../xlsx-ui.js';
import {
  compactMoney, emptyState, esc, icon, money, monthStart, pct, qty, registerActions,
  registerForms, setFormError, today, toast, dateISO, statusBadge, statusLabel,
} from '../ui.js';

let range = { from: monthStart(), to: today() };

function stats() {
  return periodStats(store.state, range.from, range.to);
}

export function renderReports() {
  if (range.from > range.to) [range.from, range.to] = [range.to, range.from];
  const s = stats();
  const maxDaily = Math.max(1, ...s.daily.map((d) => d.sales));
  const maxTop = Math.max(1, ...s.topProducts.map((p) => p.amount));
  return `<div class="section-stack">
    <section class="card">
      <form id="report-filter" data-form="report" class="report-hero">
        <div><div class="report-period">统计区间 <strong>${esc(range.from)} 至 ${esc(range.to)}</strong></div><div class="card-sub">利润按销售单保存时的预计成本计算，不包含仓库库存</div></div>
        <div class="filter-bar">
          <div class="field"><label>开始</label><input type="date" name="from" value="${esc(range.from)}" /></div>
          <div class="field"><label>结束</label><input type="date" name="to" value="${esc(range.to)}" /></div>
          <button class="btn primary" type="submit">生成报表</button>
          <div class="segmented"><button type="button" data-report-range="today">今日</button><button type="button" data-report-range="week">近7天</button><button type="button" data-report-range="month">本月</button><button type="button" data-report-range="lastmonth">上月</button></div>
          <button class="btn" data-action="export-report" type="button">${icon('download')} 导出</button>
        </div>
      </form>
    </section>

    <section class="card"><div class="kpi-strip">
      <div class="kpi-cell"><div class="kpi-label">销售收入</div><div class="kpi-value">${money(s.salesAmount)}</div><div class="kpi-sub">${s.salesCount} 张销售单 · ${qty(s.salesQty)} 件</div></div>
      <div class="kpi-cell"><div class="kpi-label">预计毛利</div><div class="kpi-value green">${money(s.profit)}</div><div class="kpi-sub">已扣采购运费 ${money(s.purchaseFreight)} · 毛利率 ${pct(s.margin)}</div></div>
      <div class="kpi-cell"><div class="kpi-label">采购金额</div><div class="kpi-value">${money(s.purchaseAmount)}</div><div class="kpi-sub">${s.purchaseCount} 张采购单 · 其中运费 ${money(s.purchaseFreight)}</div></div>
      <div class="kpi-cell"><div class="kpi-label">待收款</div><div class="kpi-value ${s.receivable ? 'red' : ''}">${money(s.receivable)}</div><div class="kpi-sub">客户未付 / 部分付款</div></div>
    </div></section>

    <section class="report-grid">
      <div class="card">
        <div class="card-head"><div><h3 class="card-title">每日经营</h3><p class="card-sub">销售、采购与毛利（毛利已扣采购运费）</p></div><span class="badge blue">${s.daily.length} 天有单据</span></div>
        ${s.daily.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>日期</th><th class="num">销售</th><th class="num">采购</th><th class="num">毛利</th><th>销售趋势</th></tr></thead><tbody>
          ${s.daily.map((d) => `<tr><td>${esc(d.date)}</td><td class="num money strong">${money(d.sales)}</td><td class="num money muted">${money(d.purchase)}</td><td class="num money" style="color:var(--brand)">${money(d.profit)}</td><td><div class="report-row-bar"><div class="bar-track"><div class="bar-fill" style="width:${Math.max(d.sales ? 3 : 0, Math.round((d.sales / maxDaily) * 100))}%"></div></div><span class="mono" style="font-size:10px;color:var(--muted-2)">${compactMoney(d.sales)}</span></div></td></tr>`).join('')}
        </tbody></table></div>` : emptyState('chart', '区间内没有单据', '调整日期范围，或先创建销售单。', '')}
      </div>
      <div class="card">
        <div class="card-head"><div><h3 class="card-title">销售状态</h3><p class="card-sub">当前全部销售单</p></div></div>
        <div class="card-body">
          ${Object.entries(SALE_STATUS).map(([key, meta]) => {
            const count = store.state.sales.filter((x) => x.status === key).length;
            return `<div class="summary-row"><span>${esc(meta.label)}</span><strong>${count} 张</strong></div>`;
          }).join('')}
          <div style="height:1px;background:var(--line);margin:10px 0"></div>
          <div class="summary-row"><span>待收款（区间）</span><strong style="color:var(--danger)">${money(s.receivable)}</strong></div>
          <div class="summary-row"><span>待付款（区间）</span><strong>${money(s.payable)}</strong></div>
        </div>
      </div>
    </section>

    <section class="report-grid">
      <div class="card">
        <div class="card-head"><div><h3 class="card-title">商品销售排行</h3><p class="card-sub">按销售额排序</p></div></div>
        ${s.topProducts.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>排名</th><th>商品</th><th class="num">数量</th><th class="num">销售额</th><th class="num">毛利（不含运费）</th><th>占比</th></tr></thead><tbody>
          ${s.topProducts.slice(0, 15).map((p, i) => `<tr><td class="mono muted">${i + 1}</td><td><div class="cell-title">${esc(p.name)}</div><div class="cell-sub code-text">${esc(p.code)}</div></td><td class="num">${qty(p.qty)} ${esc(p.unit)}</td><td class="num money strong">${money(p.amount)}</td><td class="num money" style="color:var(--brand)">${money(p.profit)}</td><td><div class="report-row-bar"><div class="bar-track"><div class="bar-fill amber" style="width:${Math.max(2, Math.round((p.amount / maxTop) * 100))}%"></div></div><span class="mono" style="font-size:10px;color:var(--muted-2)">${s.salesAmount ? pct(p.amount / s.salesAmount) : '0%'}</span></div></td></tr>`).join('')}
        </tbody></table></div>` : emptyState('chart', '还没有销售数据', '', '')}
      </div>
      <div class="card">
        <div class="card-head"><div><h3 class="card-title">客户贡献</h3><p class="card-sub">按销售金额排序</p></div></div>
        ${s.topCustomers.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>客户</th><th class="num">订单</th><th class="num">金额</th><th>占比</th></tr></thead><tbody>
          ${s.topCustomers.slice(0, 10).map((c) => `<tr><td><div class="cell-title">${esc(c.name)}</div></td><td class="num">${c.orders}</td><td class="num money strong">${money(c.amount)}</td><td><div class="report-row-bar"><div class="bar-track"><div class="bar-fill" style="width:${s.salesAmount ? Math.max(2, Math.round((c.amount / s.salesAmount) * 100)) : 0}%"></div></div><span class="mono" style="font-size:10px;color:var(--muted-2)">${s.salesAmount ? pct(c.amount / s.salesAmount) : '0%'}</span></div></td></tr>`).join('')}
        </tbody></table></div>` : emptyState('users', '还没有客户销售', '', '')}
      </div>
    </section>
  </div>`;
}

function setRange(from, to) {
  range = { from, to };
  appRefresh();
}
function appRefresh() {
  import('../ui.js').then(({ appHooks }) => appHooks.refresh());
}

registerActions({
  'export-report': () => downloadBusiness('report', { from: range.from, to: range.to }),
});

document.addEventListener('click', (event) => {
  const btn = event.target.closest('[data-report-range]');
  if (!btn) return;
  const t = today();
  const kind = btn.dataset.reportRange;
  if (kind === 'today') setRange(t, t);
  else if (kind === 'week') setRange(dateISO(new Date(Date.now() - 6 * 86400000)), t);
  else if (kind === 'month') setRange(monthStart(), t);
  else if (kind === 'lastmonth') {
    const d = new Date();
    const first = new Date(d.getFullYear(), d.getMonth() - 1, 1);
    const last = new Date(d.getFullYear(), d.getMonth(), 0);
    setRange(dateISO(first), dateISO(last));
  }
});

registerForms({
  report: async (form) => {
    const fd = new FormData(form);
    const from = String(fd.get('from') || '');
    const to = String(fd.get('to') || '');
    if (!from || !to) { setFormError(form, '请选择完整的统计日期'); return; }
    setRange(from, to);
  },
});
