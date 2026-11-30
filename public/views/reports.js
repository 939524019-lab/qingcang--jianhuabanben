import { periodStats, SALE_STATUS } from '../shared/domain.mjs';
import { store } from '../store.js';
import { downloadBusiness } from '../xlsx-ui.js';
import { renderLedger, applyLedgerCustomerFilters, applyLedgerSupplierFilters } from './ledger.js';
import { renderReconciliation } from './reconciliation.js';
import {
  compactMoney, emptyState, esc, icon, money, monthStart, pct, qty, registerActions,
  registerForms, setFormError, today, toast, dateISO, statusBadge, statusLabel,
} from '../ui.js';

let reportTab = (() => { try { return localStorage.getItem('qc-report-tab') || 'stats'; } catch { return 'stats'; } })();

function reportTabsHTML() {
  const tabs = [
    ['stats', '经营报表'], ['ledger', '客户/供应商往来'], ['reconciliation', '对账'],
  ];
  return `<div class="sp-tabs" id="report-tabs">${tabs.map(([key, label]) => `<button class="status-tab ${reportTab === key ? 'active' : ''}" data-action="report-tab" data-tab="${key}" type="button">${label}</button>`).join('')}</div>`;
}

let range = { from: monthStart(), to: today() };
// v2.87：报表数据改由服务端算（/api/report），前端只拿聚合结果，不再需要整库
let reportCache = null;
let reportLoading = false;
// 数据一变就作废报表缓存；即使页面没重绘，下次进入也会重新算
store.subscribe((type) => { if (type === 'change' || type === 'remote') reportCache = null; });

function reportKey() {
  // 报表缓存必须跟数据版本走，否则开完单再回报表会一直看到旧数字
  return `${range.from}|${range.to}|${store.state?.revision ?? 0}`;
}

function loadReport() {
  const key = reportKey();
  if (reportLoading || (reportCache && reportCache.key === key)) return;
  reportLoading = true;
  fetch(`/api/report?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`, { credentials: 'same-origin' })
    .then(async (res) => ({ ok: res.ok, data: await res.json().catch(() => ({})) }))
    .then(({ ok, data }) => {
      if (!ok || !data.ok) throw new Error(data.error || '报表加载失败');
      reportCache = {
        key,
        stats: data.stats,
        statusCounts: data.statusCounts || {},
        creditOverrides: data.creditOverrides || [],
      };
      appRefresh();
    })
    .catch((error) => toast(error.message, 'error', 5000))
    .finally(() => { reportLoading = false; });
}

function stats() {
  return reportCache ? reportCache.stats : null;
}

function reportSkeleton() {
  return `<div class="section-stack sp-page">
    <section class="sp-card"><div class="card-body"><div class="report-note">正在计算 ${esc(range.from)} 至 ${esc(range.to)} 的报表…</div></div></section>
  </div>`;
}

let agingCache = null;
let agingRevision = -1;

async function loadAging() {
  const host = document.querySelector('#aging-panel');
  if (!host) return;
  try {
    const revision = store.state?.revision ?? 0;
    if (!agingCache || agingRevision !== revision) {
      const res = await fetch('/api/aging', { credentials: 'same-origin' });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || '账龄加载失败');
      agingCache = data;
      agingRevision = revision;
    }
    const block = (title, data, tone) => `<div class="sp-card" style="flex:1;min-width:320px"><div class="sp-card-top"><div><h3 class="card-title">${title}</h3><p class="card-sub">合计 ${money(data.total)}</p></div></div>
      <div class="card-body"><div class="sp-money">
        ${Object.entries(data.buckets || {}).map(([k, v]) => `<div class="sp-money-cell"><span class="sp-money-k">${k} 天</span><span class="sp-money-v" style="color:${v ? tone : 'var(--sp-muted)'}">${money(v)}</span></div>`).join('')}
      </div>
      <div class="table-wrap" style="max-height:240px;overflow:auto;margin-top:8px"><table class="data-table metric-table table-dense sp-table"><thead><tr><th>单号</th><th>对象</th><th>日期</th><th class="num">金额</th><th class="num">天数</th></tr></thead><tbody>
        ${(data.rows || []).length ? data.rows.map((r) => `<tr><td class="code-text">${esc(r.no)}</td><td>${esc(r.party)}</td><td class="muted">${esc(r.date)}</td><td class="num money">${money(r.amount)}</td><td class="num ${r.days > 60 ? 'delta-minus' : ''}">${r.days}</td></tr>`).join('') : '<tr><td colspan="5" class="table-empty">没有未结清款项</td></tr>'}
      </tbody></table></div></div></div>`;
    host.outerHTML = `<div id="aging-panel" class="aging-grid" style="display:flex;gap:12px;flex-wrap:wrap;align-items:stretch">${block('应收账龄（客户欠我们）', agingCache.receivable, 'var(--danger)')}${block('应付账龄（我们欠供应商）', agingCache.payable, 'var(--warning, #b45309)')}</div>`;
  } catch (error) {
    host.outerHTML = `<div id="aging-panel" class="card"><div class="card-body report-note">账龄加载失败：${esc(error.message)}</div></div>`;
  }
}

export function renderReports() {
  if (range.from > range.to) [range.from, range.to] = [range.to, range.from];
  if (reportTab !== 'stats') {
    if (!store.isFull) {
      store.ensureFull().then(() => appRefresh()).catch(() => {});
      return `<div class="section-stack sp-page"><div class="sp-workbar">${reportTabsHTML()}</div><section class="sp-card"><div class="table-empty">正在加载客户/供应商完整数据…</div></section></div>`;
    }
    const content = reportTab === 'ledger' ? renderLedger() : renderReconciliation();
    setTimeout(() => {
      if (reportTab === 'ledger') {
        applyLedgerCustomerFilters();
        applyLedgerSupplierFilters();
      }
    }, 0);
    return `<div class="section-stack sp-page"><div class="sp-workbar">${reportTabsHTML()}</div>${content}</div>`;
  }
  // v2.91：报表必须等 /api/report 返回后再渲染（之前 loadReport 从未被调用，会直接读 null 报错）
  if (!reportCache || reportCache.key !== reportKey()) {
    loadReport();
    return reportSkeleton();
  }
  const s = reportCache.stats;
  const maxDaily = Math.max(1, ...s.daily.map((d) => d.sales));
  const maxTop = Math.max(1, ...s.topProducts.map((p) => p.amount));
  // v2.87：授信/垫资授权记录也由服务端返回（不再遍历本地销售数组）
  const creditOverrides = reportCache.creditOverrides || [];
  setTimeout(loadAging, 0);
  return `<div class="section-stack sp-page">
    <div class="sp-head"><div class="sp-head-text"><h2>报表</h2><p>销售、毛利、应收应付与对账</p></div></div>
    <div class="sp-workbar">${reportTabsHTML()}</div>
    <div id="aging-panel" class="card"><div class="card-body"><div class="report-note">正在加载应收/应付账龄…</div></div></div>
    <section class="sp-card">
      <form id="report-filter" data-form="report" class="report-hero">
        <div><div class="report-period">统计区间 <strong>${esc(range.from)} 至 ${esc(range.to)}</strong></div><div class="card-sub">毛利 = 销售总额 − 实际成本（关联采购单：商品实际成本 + 实际采购运费）</div></div>
        <div class="filter-bar">
          <div class="field"><label>开始</label><input type="date" name="from" value="${esc(range.from)}" /></div>
          <div class="field"><label>结束</label><input type="date" name="to" value="${esc(range.to)}" /></div>
          <button class="btn primary" type="submit">生成报表</button>
          <div class="segmented"><button type="button" data-report-range="today">今日</button><button type="button" data-report-range="week">近7天</button><button type="button" data-report-range="month">本月</button><button type="button" data-report-range="lastmonth">上月</button></div>
          <button class="btn" data-action="refresh-report" type="button">${icon('refresh')} 刷新数据</button>
          <button class="btn" data-action="export-report" type="button">${icon('download')} 导出</button>
        </div>
      </form>
    </section>

    ${s.unlinkedPurchaseCount ? `<section class="sp-card"><div class="banner warn">${icon('help')}<div>有 <strong>${s.unlinkedPurchaseCount}</strong> 张采购单未关联销售单，金额 <strong>${money(s.unlinkedPurchaseAmount)}</strong> 元（其中运费 ${money(s.unlinkedPurchaseFreight)} 元）<strong>未计入毛利</strong>。请到采购单关联销售单，或确认是否属于库存/其他采购。</div></div></section>` : ''}

    <div class="sp-money">
      <div class="sp-money-cell"><span class="sp-money-k">销售收入</span><span class="sp-money-v">${money(s.salesAmount)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">毛利</span><span class="sp-money-v">${money(s.profit)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">采购金额</span><span class="sp-money-v">${money(s.purchaseAmount)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">待收款</span><span class="sp-money-v ${s.receivable ? 'is-due' : 'is-zero'}">${money(s.receivable)}</span></div>
      <div class="sp-money-note">${s.salesCount} 张销售单 · ${qty(s.salesQty)} 件 · 毛利率 ${pct(s.margin)}</div>
    </div>

    <section class="report-grid">
      <div class="sp-card">
        <div class="sp-card-top"><div><h3 class="card-title">每日经营</h3><p class="card-sub">销售、采购与毛利（毛利 = 销售总额 − 实际成本）</p></div><span class="badge blue">${s.daily.length} 天有单据</span></div>
        ${s.daily.length ? `<div class="table-wrap"><table class="data-table metric-table table-dense sp-table"><thead><tr><th>日期</th><th class="num">销售</th><th class="num">采购</th><th class="num">毛利</th><th>销售趋势</th></tr></thead><tbody>
          ${s.daily.map((d) => `<tr><td>${esc(d.date)}</td><td class="num money strong">${money(d.sales)}</td><td class="num money muted">${money(d.purchase)}</td><td class="num money" style="color:var(--brand)">${money(d.profit)}</td><td><div class="report-row-bar"><div class="bar-track"><div class="bar-fill" style="width:${Math.max(d.sales ? 3 : 0, Math.round((d.sales / maxDaily) * 100))}%"></div></div><span class="mono" style="font-size:10px;color:var(--muted-2)">${compactMoney(d.sales)}</span></div></td></tr>`).join('')}
        </tbody></table></div>` : emptyState('chart', '区间内没有单据', '调整日期范围，或先创建销售单。', '')}
      </div>
      <div class="sp-card">
        <div class="sp-card-top"><div><h3 class="card-title">销售状态</h3><p class="card-sub">当前全部销售单</p></div></div>
        <div class="card-body">
          ${Object.entries(SALE_STATUS).map(([key, meta]) => {
            const count = (reportCache.statusCounts || {})[key] || 0;
            return `<div class="summary-row"><span>${esc(meta.label)}</span><strong>${count} 张</strong></div>`;
          }).join('')}
          <div style="height:1px;background:var(--line);margin:10px 0"></div>
          <div class="summary-row"><span>待收款（区间）</span><strong style="color:var(--danger)">${money(s.receivable)}</strong></div>
          <div class="summary-row"><span>待付款（区间）</span><strong>${money(s.payable)}</strong></div>
        </div>
      </div>
    </section>

    <section class="report-grid">
      <div class="sp-card">
        <div class="sp-card-top"><div><h3 class="card-title">商品销售排行</h3><p class="card-sub">按销售额排序</p></div></div>
        ${s.topProducts.length ? `<div class="table-wrap"><table class="data-table metric-table table-dense sp-table"><thead><tr><th>排名</th><th>商品</th><th class="num">数量</th><th class="num">销售额</th><th class="num">毛利（不含运费）</th><th>占比</th></tr></thead><tbody>
          ${s.topProducts.slice(0, 15).map((p, i) => `<tr><td class="mono muted">${i + 1}</td><td><div class="cell-title">${esc(p.name)}</div><div class="cell-sub code-text">${esc(p.code)}</div></td><td class="num">${qty(p.qty)} ${esc(p.unit)}</td><td class="num money strong">${money(p.amount)}</td><td class="num money" style="color:var(--brand)">${money(p.profit)}</td><td><div class="report-row-bar"><div class="bar-track"><div class="bar-fill amber" style="width:${Math.max(2, Math.round((p.amount / maxTop) * 100))}%"></div></div><span class="mono" style="font-size:10px;color:var(--muted-2)">${s.salesAmount ? pct(p.amount / s.salesAmount) : '0%'}</span></div></td></tr>`).join('')}
        </tbody></table></div>` : emptyState('chart', '还没有销售数据', '', '')}
      </div>
      <div class="sp-card">
        <div class="sp-card-top"><div><h3 class="card-title">客户贡献</h3><p class="card-sub">按销售金额排序</p></div></div>
        ${s.topCustomers.length ? `<div class="table-wrap"><table class="data-table metric-table table-dense sp-table"><thead><tr><th>客户</th><th class="num">订单</th><th class="num">金额</th><th>占比</th></tr></thead><tbody>
          ${s.topCustomers.slice(0, 10).map((c) => `<tr><td><div class="cell-title">${esc(c.name)}</div></td><td class="num">${c.orders}</td><td class="num money strong">${money(c.amount)}</td><td><div class="report-row-bar"><div class="bar-track"><div class="bar-fill" style="width:${s.salesAmount ? Math.max(2, Math.round((c.amount / s.salesAmount) * 100)) : 0}%"></div></div><span class="mono" style="font-size:10px;color:var(--muted-2)">${s.salesAmount ? pct(c.amount / s.salesAmount) : '0%'}</span></div></td></tr>`).join('')}
        </tbody></table></div>` : emptyState('users', '还没有客户销售', '', '')}
      </div>
    </section>

    ${creditOverrides.length ? `<section class="sp-card">
      <div class="sp-card-top"><div><h3 class="card-title">授信 / 垫资授权记录</h3><p class="card-sub">管理员在销售保存时放行的超额单据，最近 20 条</p></div><span class="badge amber">${creditOverrides.length} 条</span></div>
      <div class="table-wrap"><table class="data-table metric-table table-dense sp-table"><thead><tr><th>授权时间</th><th>销售单</th><th>客户</th><th>超限原因</th><th>授权人</th><th>授权说明</th></tr></thead><tbody>
        ${creditOverrides.slice(0, 20).map((row) => `<tr>
          <td class="muted mono" style="white-space:nowrap">${esc(dateTime(row.override.at))}</td>
          <td><button class="link-btn code-text" data-action="view-sale" data-id="${esc(row.saleId)}" type="button">${esc(row.saleNo)}</button></td>
          <td>${esc(row.sale.customerName || '')}</td>
          <td class="muted">${esc(row.override.blocked || '')}</td>
          <td>${esc(row.override.byName || '')}</td>
          <td class="muted">${esc(row.override.reason || '—')}</td>
        </tr>`).join('')}
      </tbody></table></div>
    </section>` : ''}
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
  'refresh-report': () => { reportCache = null; agingCache = null; agingRevision = -1; appRefresh(); },
  'report-tab': (el) => {
    const tab = el.dataset.tab || 'stats';
    reportTab = tab;
    try { localStorage.setItem('qc-report-tab', tab); } catch { /* 忽略 */ }
    appRefresh();
  },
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
