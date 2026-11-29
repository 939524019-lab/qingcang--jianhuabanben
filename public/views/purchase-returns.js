import { store } from '../store.js';
import {
  appHooks, emptyState, esc, icon, money, qty, registerActions, toast,
} from '../ui.js';
import { downloadBusiness } from '../xlsx-ui.js';
import { openPurchaseReturnReview } from './purchases.js';

let currentStatus = 'all';
export function setPurchaseReturnStatus(status) {
  currentStatus = ['all', 'pending', 'approved', 'rejected'].includes(status) ? status : 'all';
}

function allReturns() {
  const rows = [];
  for (const po of store.state.purchases || []) {
    for (const r of po.returns || []) {
      rows.push({
        ...r,
        po,
        status: r.status || 'approved',
        totalQty: (r.items || []).reduce((sum, item) => sum + Number(item.qty || 0), 0),
      });
    }
  }
  return rows.sort((a, b) => String(b.date + (b.at || '')).localeCompare(String(a.date + (a.at || ''))));
}

function filterRows() {
  const keyword = String(document.querySelector('#pret-search')?.value || '').trim().toLowerCase();
  const supplier = String(document.querySelector('#pret-supplier')?.value || '');
  let visible = 0;
  document.querySelectorAll('#pret-table tr[data-return-id]').forEach((row) => {
    const statusOk = currentStatus === 'all' || row.dataset.status === currentStatus;
    const supplierOk = !supplier || row.dataset.supplier === supplier;
    const keywordOk = !keyword || row.dataset.search.includes(keyword);
    const ok = statusOk && supplierOk && keywordOk;
    row.hidden = !ok;
    if (ok) visible += 1;
  });
  const count = document.querySelector('#pret-count');
  if (count) count.textContent = `显示 ${visible} 张`;
}

export function renderPurchaseReturns() {
  const rows = allReturns();
  const counts = rows.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc; }, {});
  const totalAmount = rows.reduce((sum, r) => sum + Number(r.amount || 0), 0);
  const suppliers = [...new Map(rows.map((r) => [r.po.supplierId, r.po.supplierName])).entries()]
    .filter(([id]) => id).map(([id, name]) => ({ id, name }));
  if (store.slim) {
    store.ensureFull().then(() => appHooks.refresh()).catch(() => {});
    return `<div class="section-stack sp-page">
      <div class="sp-head"><div class="sp-head-text"><h2>采购退货</h2><p>退回供应商的货；待审批通过后才冲减采购成本和关联销售成本</p></div></div>
      <section class="sp-card"><div class="table-empty">正在加载采购退货记录…</div></section>
    </div>`;
  }
  const tabs = [
    ['all', '全部', rows.length],
    ['pending', '待审批', counts.pending || 0],
    ['approved', '已通过', counts.approved || 0],
    ['rejected', '已驳回', counts.rejected || 0],
  ];
  return `<div class="section-stack sp-page">
    <div class="sp-head">
      <div class="sp-head-text"><h2>采购退货</h2><p>退回供应商的货；待审批通过后才冲减采购成本和关联销售成本</p></div>
      <div class="sp-head-actions">
        <button class="btn" data-action="export-purchase-returns" type="button">${icon('download')} 导出</button>
        <button class="btn" data-action="reload-purchase-returns" type="button">${icon('refresh')} 刷新</button>
      </div>
    </div>

    <div class="sp-money">
      <div class="sp-money-cell"><span class="sp-money-k">待审批</span><span class="sp-money-v ${counts.pending ? 'is-due' : 'is-zero'}">${counts.pending || 0} <em>张</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">已通过</span><span class="sp-money-v">${counts.approved || 0} <em>张</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">已驳回</span><span class="sp-money-v">${counts.rejected || 0} <em>张</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">退货金额</span><span class="sp-money-v">${money(totalAmount)}</span></div>
      <div class="sp-money-note">共 ${rows.length} 张采购退货</div>
    </div>

    <div class="sp-workbar">
      <div class="sp-tabs" id="pret-tabs">${tabs.map(([key, label, count]) => `<button class="status-tab ${currentStatus === key ? 'active' : ''}" data-action="pret-filter" data-status="${key}" type="button">${label}<span>${count}</span></button>`).join('')}</div>
    </div>

    <div class="sp-filter"><div class="filter-bar">
      <div class="search-box">${icon('search')}<input id="pret-search" placeholder="退货单号 / 采购单号 / 供应商 / 商品" autocomplete="off" /></div>
      <div class="field"><label>供应商</label><select id="pret-supplier"><option value="">全部</option>${suppliers.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select></div>
      <button class="btn sm ghost" data-action="pret-clear" type="button">清除条件</button>
      <span class="sp-card-meta" id="pret-count" style="margin-left:auto">显示 ${rows.length} 张</span>
    </div></div>

    <section class="sp-card">
      <div class="sp-card-top">
        <span class="sp-card-meta">采购退货记录</span>
        <span class="badge ${counts.pending ? 'amber' : ''}">${counts.pending || 0} 张待审批</span>
        <span class="sp-card-meta sp-dim">待审批通过后才冲减采购成本和关联销售成本</span>
      </div>
      ${rows.length ? `<div class="table-wrap"><table class="data-table metric-table table-dense sp-table" id="pret-table">
        <colgroup><col style="width:140px"><col style="width:86px"><col style="width:132px"><col style="width:140px"><col><col style="width:70px"><col style="width:104px"><col style="width:110px"><col style="width:120px"></colgroup>
        <thead><tr><th class="sp-fix-1">退货单号</th><th>日期</th><th>采购单号</th><th>供应商</th><th>商品</th><th class="num">数量</th><th class="num">退货金额</th><th>状态</th><th class="col-ops sp-fix-end"></th></tr></thead><tbody>
        ${rows.map((r) => {
          const tone = r.status === 'pending' ? 'amber' : r.status === 'rejected' ? 'red' : 'green';
          const label = r.status === 'pending' ? '待审批' : r.status === 'rejected' ? '已驳回' : '已通过';
          return `<tr data-return-id="${esc(r.id)}" data-status="${esc(r.status)}" data-supplier="${esc(r.po.supplierId || '')}" data-search="${esc(`${r.no} ${r.po.no} ${r.po.supplierName} ${(r.items || []).map((i) => i.name).join(' ')}`.toLowerCase())}">
            <td class="sp-fix-1 code-text">${esc(r.no)}</td>
            <td class="sp-at mono">${esc(r.date)}</td>
            <td><button class="link-btn code-text" data-action="view-purchase" data-id="${esc(r.po.id)}" type="button">${esc(r.po.no)}</button></td>
            <td class="sp-cust">${esc(r.po.supplierName)}</td>
            <td class="sp-address" title="${esc((r.items || []).map((i) => i.name).join('、'))}">${(r.items || []).map((i) => `${esc(i.name)}×${qty(i.qty)}`).join('、')}</td>
            <td class="num">${qty(r.totalQty)}</td>
            <td class="num sp-amount">${money(r.amount)}</td>
            <td><span class="badge ${tone} dot" title="${esc(r.rejectReason || '')}">${label}</span></td>
            <td class="col-ops sp-fix-end"><div class="sp-ops">
              <button class="sp-op" data-action="view-purchase" data-id="${esc(r.po.id)}" title="查看采购单" type="button">${icon('file')}</button>
              ${r.status === 'pending' && store.user?.role === 'admin' ? `<button class="sp-op" data-action="pret-approve" data-id="${esc(r.po.id)}" data-return-id="${esc(r.id)}" title="通过" type="button">${icon('check')}</button><button class="sp-op" data-action="pret-reject" data-id="${esc(r.po.id)}" data-return-id="${esc(r.id)}" title="驳回" type="button">${icon('close')}</button>` : ''}
            </div></td>
          </tr>`;
        }).join('')}</tbody></table></div>` : emptyState('purchase', '还没有采购退货', '采购单到货后，可以在采购单详情里发起采购退货。')}
    </section>
  </div>`;
}

registerActions({
  'pret-filter': (el) => {
    currentStatus = el.dataset.status || 'all';
    try { history.replaceState(null, '', '#/purchase-returns'); } catch { /* 忽略 */ }
    appHooks.refresh();
  },
  'pret-clear': () => {
    const search = document.querySelector('#pret-search');
    const supplier = document.querySelector('#pret-supplier');
    if (search) search.value = '';
    if (supplier) supplier.value = '';
    filterRows();
  },
  'reload-purchase-returns': () => appHooks.refresh(),
  'pret-approve': (el) => openPurchaseReturnReview(el.dataset.id, el.dataset.returnId, 'approve'),
  'pret-reject': (el) => openPurchaseReturnReview(el.dataset.id, el.dataset.returnId, 'reject'),
  'export-purchase-returns': () => downloadBusiness('purchase-returns'),
});

document.addEventListener('input', (event) => {
  if (event.target.id === 'pret-search') filterRows();
});
document.addEventListener('change', (event) => {
  if (event.target.id === 'pret-supplier') filterRows();
});
