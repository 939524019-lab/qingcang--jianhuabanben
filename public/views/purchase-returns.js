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
  const suppliers = [...new Map(rows.map((r) => [r.po.supplierId, r.po.supplierName])).entries()]
    .filter(([id]) => id).map(([id, name]) => ({ id, name }));
  if (store.slim) {
    store.ensureFull().then(() => appHooks.refresh()).catch(() => {});
    return `<div class="section-stack"><div class="card"><div class="card-body report-note">正在加载采购退货记录…</div></div></div>`;
  }
  const tabs = [
    ['all', '全部', rows.length],
    ['pending', '待审批', counts.pending || 0],
    ['approved', '已通过', counts.approved || 0],
    ['rejected', '已驳回', counts.rejected || 0],
  ];
  return `<div class="section-stack">
    <section class="card">
      <div class="card-head"><div><h3 class="card-title">采购退货记录</h3><p class="card-sub">退回供应商的货；待审批通过后才冲减采购成本和关联销售成本</p></div><span class="badge amber">${counts.pending || 0} 张待审批</span></div>
      <div class="toolbar">
        <div class="toolbar-left">
          <div class="field" style="margin:0"><label>搜索</label><input id="pret-search" placeholder="退货单号 / 采购单号 / 供应商 / 商品" /></div>
          <div class="field" style="margin:0"><label>供应商</label><select id="pret-supplier"><option value="">全部</option>${suppliers.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select></div>
        </div>
        <div class="toolbar-right"><button class="btn" data-action="export-purchase-returns" type="button">${icon('download')} 导出</button><span class="card-sub" id="pret-count">显示 ${rows.length} 张</span></div>
      </div>
      <div class="status-tabs" style="margin:10px 0">${tabs.map(([key, label, count]) => `<button class="status-tab ${currentStatus === key ? 'active' : ''}" data-action="pret-filter" data-status="${key}" type="button">${label} ${count}</button>`).join('')}</div>
      ${rows.length ? `<div class="table-wrap"><table class="data-table" id="pret-table"><thead><tr><th>退货单号</th><th>日期</th><th>采购单号</th><th>供应商</th><th>商品</th><th class="num">数量</th><th class="num">退货金额</th><th>状态</th><th>操作</th></tr></thead><tbody>
        ${rows.map((r) => {
          const tone = r.status === 'pending' ? 'amber' : r.status === 'rejected' ? 'red' : 'green';
          const label = r.status === 'pending' ? '待审批' : r.status === 'rejected' ? '已驳回' : '已通过';
          return `<tr data-return-id="${esc(r.id)}" data-status="${esc(r.status)}" data-supplier="${esc(r.po.supplierId || '')}" data-search="${esc(`${r.no} ${r.po.no} ${r.po.supplierName} ${(r.items || []).map((i) => i.name).join(' ')}`.toLowerCase())}">
            <td class="code-text">${esc(r.no)}</td>
            <td class="muted">${esc(r.date)}</td>
            <td><button class="link-btn code-text" data-action="view-purchase" data-id="${esc(r.po.id)}" type="button">${esc(r.po.no)}</button></td>
            <td>${esc(r.po.supplierName)}</td>
            <td>${(r.items || []).map((i) => `${esc(i.name)}×${qty(i.qty)}`).join('、')}</td>
            <td class="num">${qty(r.totalQty)}</td>
            <td class="num money">${money(r.amount)}</td>
            <td><span class="badge ${tone}">${label}</span>${r.rejectReason ? `<div class="cell-sub">${esc(r.rejectReason)}</div>` : ''}</td>
            <td class="row-actions">
              <button class="icon-btn sm" data-action="view-purchase" data-id="${esc(r.po.id)}" title="查看采购单" type="button">${icon('file', 14)}</button>
              ${r.status === 'pending' && store.user?.role === 'admin' ? `<button class="btn sm" data-action="pret-approve" data-id="${esc(r.po.id)}" data-return-id="${esc(r.id)}" type="button">通过</button><button class="btn sm danger" data-action="pret-reject" data-id="${esc(r.po.id)}" data-return-id="${esc(r.id)}" type="button">驳回</button>` : ''}
            </td>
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
