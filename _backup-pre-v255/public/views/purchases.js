import { PAYMENT_METHODS, PURCHASE_STATUS, purchasePaymentStatus, purchaseDeleteImpact } from '../shared/domain.mjs';
import { store } from '../store.js';
import { openSupplierForm } from './master.js';
import { printPurchase, purchaseDocumentHTML } from '../print.js';
import {
  appHooks, closeModal, confirmDialog, emptyState, esc, formValues, icon, money, openModal,
  paymentBadge, qty, registerActions, registerForms, setFormError, statusBadge, statusLabel, toast, dateTime, today,
} from '../ui.js';
import {
  applyFilters, filterBarHTML, inDateRange, inRange, matchKeyword, renderChips, resetFilters, setFilter,
} from '../filters.js';

function suppliers() {
  return store.state.suppliers.filter((s) => s.active).sort((a, b) => a.code.localeCompare(b.code, 'zh-CN'));
}
function products() {
  return store.state.products.filter((p) => p.active).sort((a, b) => a.code.localeCompare(b.code, 'zh-CN'));
}
function findProductByCode(code) {
  const key = String(code || '').trim().toLowerCase();
  return products().find((p) => p.code.toLowerCase() === key) || null;
}
function findProductByName(name) {
  const key = String(name || '').trim().toLowerCase();
  return products().find((p) => p.name.toLowerCase() === key) || null;
}

/* ============================================================
   采购单列表
   ============================================================ */
const PURCHASE_FILTER_FIELDS = [
  {
    key: 'status', label: '采购状态', type: 'select',
    options: Object.entries(PURCHASE_STATUS).map(([value, meta]) => ({ value, label: meta.label })),
  },
  {
    key: 'payment', label: '付款状态', type: 'select',
    options: [
      { value: 'unpaid', label: '未付款' },
      { value: 'partial', label: '部分付款' },
      { value: 'paid', label: '已付清' },
    ],
  },
  { key: 'dateFrom', label: '开始日期', type: 'date' },
  { key: 'dateTo', label: '结束日期', type: 'date' },
  { key: 'amountMin', label: '金额≥', type: 'number', placeholder: '0' },
  { key: 'amountMax', label: '金额≤', type: 'number', placeholder: '不限' },
  { key: 'createdBy', label: '制单人', type: 'select', options: [] },
];

export function renderPurchases() {
  const rows = [...store.state.purchases].sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`));
  const active = rows.filter((p) => p.status !== 'cancelled');
  const total = active.reduce((sum, p) => sum + p.totalAmount, 0);
  const unpaid = active.reduce((sum, p) => sum + Math.max(0, p.totalAmount - p.paid), 0);
  const pending = active.filter((p) => ['pending', 'ordered'].includes(p.status)).length;
  const shipping = active.filter((p) => p.status === 'shipped').length;
  const creators = [...new Set(rows.map((p) => p.createdByName).filter(Boolean))]
    .map((name) => ({ value: name, label: name }));
  const fields = PURCHASE_FILTER_FIELDS.map((f) => (f.key === 'createdBy' ? { ...f, options: creators } : f));
  return `<div class="section-stack">
    <section class="stat-grid">
      ${statCard('采购金额', money(total), `${active.length} 张有效采购单`, 'purchase', 'amber', { nav: '#/purchases' })}
      ${statCard('待付款', money(unpaid), '未付 + 部分付款', 'wallet', '', { preset: 'unpaid' })}
      ${statCard('待下单/进行中', `${pending} <span class="unit">张</span>`, '需要跟供应商推进', 'clipboard', pending ? 'blue' : '', { preset: 'pending' })}
      ${statCard('运输中', `${shipping} <span class="unit">张</span>`, '供应商已发出，等待到货', 'truck', shipping ? 'red' : '', { preset: 'shipped' })}
    </section>

    <section class="card">
      <div class="toolbar">
        <div class="toolbar-left">
          <span class="card-sub" id="purchase-count">共 ${rows.length} 张采购单</span>
          <span class="card-sub" id="purchase-sum"></span>
        </div>
        <div class="toolbar-right">
          <button class="btn" data-action="purchase-filter-paid" type="button">${icon('wallet')} 已付款订单</button>
          <button class="btn" data-action="import-purchases" type="button">${icon('upload')} 导入</button>
          <button class="btn" data-action="export-purchases" type="button">${icon('download')} 导出</button>
          <button class="btn primary" data-nav="#/purchases/new" type="button">${icon('plus')} 新建采购单</button>
        </div>
      </div>
      ${filterBarHTML('purchase-table', fields)}
      <div id="purchase-table-pager-top" class="pager-top"></div>
      <div class="batch-bar" id="purchase-batch-bar" hidden>
        <span class="batch-info" id="purchase-batch-info"></span>
        <button class="btn sm danger" data-action="purchase-batch-delete" type="button">${icon('trash')} 批量删除</button>
        <button class="btn sm ghost" data-action="clear-purchase-selection" type="button">清空选择</button>
      </div>
      ${rows.length ? `<div class="table-wrap"><table class="data-table" id="purchase-table"><thead><tr><th class="col-check"><input type="checkbox" id="purchase-select-all" /></th><th>单号</th><th>日期</th><th>供应商</th><th>关联销售单</th><th class="num">金额</th><th class="num">待付</th><th>状态</th><th>付款</th><th>制单</th><th class="row-actions">操作</th></tr></thead><tbody>
        ${rows.map((p) => {
          const pay = purchasePaymentStatus(p.totalAmount, p.paid);
          return `<tr class="purchase-row" data-id="${esc(p.id)}" data-status="${p.status}" data-pay="${pay.key}" data-date="${p.date}" data-amount="${p.totalAmount}" data-unpaid="${pay.unpaid}" data-by="${esc(p.createdByName || '')}" data-search="${esc(`${p.no} ${p.supplierName} ${p.salesNo} ${p.lines.map((l) => `${l.code} ${l.name}`).join(' ')}`.toLowerCase())}">
            <td class="col-check"><input type="checkbox" class="purchase-select" data-id="${esc(p.id)}" /></td><td><button class="link-btn code-text" data-action="view-purchase" data-id="${esc(p.id)}" type="button">${esc(p.no)}</button><div class="cell-sub">${p.lines.length} 种商品</div></td>
            <td class="muted">${esc(p.date)}</td><td>${esc(p.supplierName)}</td><td class="muted code-text">${esc(p.salesNo || '—')}</td>
            <td class="num money strong">${money(p.totalAmount)}</td><td class="num money ${pay.unpaid ? 'delta-minus' : 'muted'}">${money(pay.unpaid)}</td>
            <td>${statusBadge('purchase', p.status)}</td><td>${paymentBadge(p.totalAmount, p.paid, true)}</td>
            <td class="muted" style="white-space:nowrap">${esc(p.createdByName || '—')}</td>
            <td class="row-actions">
              <button class="icon-btn sm" data-action="view-purchase" data-id="${esc(p.id)}" title="查看">${icon('file', 14)}</button>
              ${pay.unpaid > 0 ? `<button class="icon-btn sm" data-action="purchase-payment" data-id="${esc(p.id)}" title="记付款">${icon('wallet', 14)}</button>` : ''}
              <button class="icon-btn sm" data-action="print-purchase" data-id="${esc(p.id)}" title="打印">${icon('printer', 14)}</button>
              ${store.user?.role === 'admin' || p.createdBy === store.user?.id ? `<button class="icon-btn sm danger" data-action="delete-purchase" data-id="${esc(p.id)}" title="删除采购单">${icon('trash', 14)}</button>` : ''}
            </td>
          </tr>`;
        }).join('')}<tr id="purchase-empty" hidden><td colspan="11" class="table-empty">没有符合筛选条件的采购单</td></tr></tbody></table></div><div id="purchase-table-pager"></div>` : emptyState('purchase', '还没有采购单', '客户订单确认后，向供应商下采购单，记录成本、物流和付款。', `<button class="btn primary" data-nav="#/purchases/new" type="button">${icon('plus')} 新建采购单</button>`)}
    </section>
  </div>`;
}
function statCard(label, value, foot, iconName, tone, action = null) {
  const attrs = action?.preset
    ? `data-action="preset-purchase-filter" data-preset="${esc(action.preset)}"`
    : action?.nav ? `data-nav="${esc(action.nav)}"` : '';
  const tag = attrs ? 'button' : 'div';
  return `<${tag} class="stat-card interactive" ${attrs} type="button">
    <div class="stat-top"><span class="stat-label">${esc(label)}</span><span class="stat-icon ${tone}">${icon(iconName, 17)}</span></div>
    <div class="stat-value">${value}</div>
    <div class="stat-foot">${foot}</div>
  </${tag}>`;
}

/* ============================================================
   采购单表单
   ============================================================ */
export function renderPurchaseForm(route) {
  const po = route.id ? store.state.purchases.find((p) => p.id === route.id) : null;
  if (route.id && !po) return `<div class="section-stack"><div class="card">${emptyState('alert', '采购单不存在', '', '<button class="btn" data-nav="#/purchases" type="button">返回列表</button>')}</div></div>`;
  if (po && !['pending', 'ordered'].includes(po.status)) return `<div class="section-stack"><div class="card">${emptyState('alert', '该采购单当前不能编辑', `状态为「${statusLabel('purchase', po.status) || po.status}」，只有「待下单 / 已下单」可以编辑；运费可在详情里单独修改。`, '<button class="btn" data-nav="#/purchases" type="button">返回列表</button>')}</div></div>`;
  const isEdit = Boolean(po);
  const list = suppliers().filter((s) => s.active || s.id === po?.supplierId);
  const linkedSales = store.state.sales.filter((s) => s.status !== 'cancelled').sort((a, b) => b.date.localeCompare(a.date));
  const linkedSaleId = po?.salesId || route.params?.get('sale') || '';
  const initialLines = po?.lines?.length ? po.lines : [{}];
  const initialGoods = po?.goodsAmount ?? initialLines.reduce((sum, l) => sum + (Number(l.amount) || 0), 0);
  const initialFreight = po?.freight || 0;
  const initialAmount = po?.totalAmount || (initialGoods + initialFreight);
  const initialQty = po?.totalQty || 0;
  const initialPaid = Math.min(initialAmount, po?.paid || 0);
  const initialKinds = po?.lines?.length || 0;
  return `<form id="purchase-form" data-form="purchase" data-id="${po?.id || ''}" data-expected-at="${po?.updatedAt || ''}" class="order-layout" autocomplete="off">
    ${po && po.createdBy && store.user?.id && po.createdBy !== store.user.id ? `<div class="banner warn" style="margin-bottom:10px">${icon('help')}<div>该采购单由 <strong>${esc(po.createdByName || '其他成员')}</strong> 创建，你正在修改他人单据，保存后会记录本次修改人。</div></div>` : ''}
    <div class="order-main">
      <section class="card">
        <div class="card-head"><div><h3 class="card-title">${isEdit ? '编辑采购单' : '新建采购单'}</h3><p class="card-sub">向供应商下单，记录采购成本和物流，不进入自有仓库</p></div><span class="badge ${po ? PURCHASE_STATUS[po.status]?.tone : 'amber'}">${po ? statusLabel('purchase', po.status) : '待下单'}</span></div>
        <div class="card-body"><div class="doc-meta">
          <div class="field"><label>采购单号</label><input value="${esc(po?.no || '保存后自动生成')}" readonly /></div>
          <div class="field"><label>下单日期</label><input type="date" id="purchase-date" value="${esc(po?.date || today())}" /></div>
          <div class="field"><label>供应商 <span style="color:var(--danger)">*</span></label><div style="display:flex;gap:6px"><select id="purchase-supplier">${list.length ? `<option value="">请选择供应商</option>${list.map((s) => `<option value="${esc(s.id)}" ${po?.supplierId === s.id ? 'selected' : ''}>${esc(s.code)} · ${esc(s.name)}</option>`).join('')}` : '<option value="">请先新增供应商</option>'}</select><button class="icon-btn" data-action="quick-add-supplier" type="button" title="新增供应商">${icon('plus', 15)}</button></div></div>
          <div class="field"><label>预计到货</label><input type="date" id="purchase-expected" value="${esc(po?.expectedDate || '')}" /></div>
        </div></div>
      </section>

      <section class="card">
        <div class="card-head"><div><h3 class="card-title">关联与备注</h3><p class="card-sub">可以关联到具体销售单，方便追溯这单采购是给哪个客户</p></div></div>
        <div class="card-body"><div class="form-grid cols-2">
          <div class="field"><label>关联销售单</label><div style="display:flex;gap:6px"><select id="purchase-sales"><option value="">不关联</option>${linkedSales.map((s) => `<option value="${esc(s.id)}" ${linkedSaleId === s.id ? 'selected' : ''}>${esc(s.no)} · ${esc(s.customerName)} · ${money(s.totalAmount)}</option>`).join('')}</select><button class="btn sm" data-action="fill-purchase-from-sale" type="button" title="把销售单商品带入">重新带入</button></div><span class="hint">选择销售单后会自动带入商品和数量</span></div>
          <div class="field"><label>备注</label><input id="purchase-note" value="${esc(po?.note || '')}" placeholder="定制要求、发票、发货方式" maxlength="500" /></div>
        </div></div>
      </section>

      <section class="card lines-card">
        <div class="card-head"><div><h3 class="card-title">采购明细</h3><p class="card-sub">输入编码或名称带出默认采购价</p></div><div class="btn-row"><button class="btn sm" data-action="copy-last-purchase" type="button">${icon('clipboard')} 复制上一张</button><button class="btn sm" data-action="open-purchase-picker" type="button">${icon('search')} 选择商品</button><button class="btn sm" data-action="add-purchase-line" type="button">${icon('plus')} 添加行</button></div></div>
        <div class="table-wrap"><table class="line-table"><thead><tr><th class="col-idx">#</th><th class="col-code">商品编码</th><th class="col-name">品名 / 规格</th><th class="col-price">采购价</th><th class="col-qty">数量</th><th class="col-amount">金额</th><th class="col-action"></th></tr></thead><tbody id="purchase-lines">${initialLines.map((l, i) => purchaseLineHTML(l, i + 1)).join('')}</tbody></table></div>
        <div class="line-actions"><button class="btn sm ghost" data-action="add-purchase-line" type="button">${icon('plus')} 添加一行</button></div>
        <datalist id="purchase-product-codes">${products().map((p) => `<option value="${esc(p.code)}">${esc(p.name)}</option>`).join('')}</datalist>
        <datalist id="purchase-product-names">${products().map((p) => `<option value="${esc(p.name)}">${esc(p.code)}</option>`).join('')}</datalist>
      </section>
    </div>
    <aside class="order-summary">
      <section class="card summary-card">
        <div class="summary-head"><h3>本单汇总</h3><p>采购成本与付款</p></div>
        <div class="summary-body">
          <div class="total-qty-line"><span>数量合计</span><strong id="purchase-sum-qty">${qty(initialQty)}</strong></div>
          <div class="summary-row"><span>商品种类</span><strong id="purchase-sum-kinds">${initialKinds} 种</strong></div>
          <div class="summary-row"><span>商品金额</span><strong id="purchase-sum-goods">${money(initialGoods)}</strong></div>
          <div class="field" style="margin-top:6px"><label>运费（我方承担）</label><input id="purchase-freight" type="number" min="0" step="0.01" value="${Number(initialFreight).toFixed(2)}" /><span class="hint">计入采购成本；后期可随时改</span></div>
          <div class="summary-total"><span>采购金额</span><strong id="purchase-sum-amount">${money(initialAmount)}</strong></div>
          ${isEdit
    ? `<div class="summary-row"><span>已付款</span><strong>${money(po.paid)}</strong></div>
          <div class="summary-row"><span>待付款</span><strong id="purchase-sum-unpaid">${money(initialAmount - initialPaid)}</strong></div>
          <div class="summary-note muted" style="font-size:11px">付款改为按流水记录，请在详情里「记付款」；编辑页不再直接改付款。</div>`
    : `<div class="field" style="margin-top:6px"><label>首期付款（选填）</label><input id="purchase-paid" type="number" min="0" step="0.01" value="${Number(initialPaid).toFixed(2)}" /><span class="hint">下单时已付的订金，可留空</span></div>
          <div class="summary-row"><span>待付款</span><strong id="purchase-sum-unpaid">${money(initialAmount - initialPaid)}</strong></div>`}
          <div class="summary-note">保存后自动进入「待下单」。下单、供应商发货、到货都可以在详情里更新。</div>
        </div>
        <div class="summary-foot"><button class="btn primary lg block" data-action="save-purchase" type="button">${icon('check')} ${isEdit ? '保存修改' : '保存采购单'}</button><button class="btn block" data-action="save-purchase-print" type="button">${icon('printer')} 保存并打印</button><button class="btn ghost block" data-nav="#/purchases" type="button">取消</button></div>
      </section>
    </aside>
  </form>`;
}

function purchaseLineHTML(line, index) {
  const p = line.productId ? store.state.products.find((x) => x.id === line.productId) : null;
  const cost = line.cost ?? p?.costPrice ?? '';
  return `<tr data-product-id="${p ? esc(p.id) : ''}">
    <td class="col-idx row-index">${index}</td>
    <td class="col-code"><input class="purchase-line-code" list="purchase-product-codes" value="${esc(line.code || p?.code || '')}" placeholder="输入编码" maxlength="60" /><div class="line-hint" hidden></div></td>
    <td class="col-name"><input class="purchase-line-name" list="purchase-product-names" value="${esc(line.name || p?.name || '')}" placeholder="品名" maxlength="120" /></td>
    <td class="col-price"><input class="purchase-line-price input-money" type="number" min="0" step="0.01" value="${cost === '' ? '' : Number(cost).toFixed(2)}" /></td>
    <td class="col-qty"><input class="purchase-line-qty input-qty" type="number" min="0.001" step="0.001" value="${line.qty ?? 1}" /></td>
    <td class="col-amount purchase-line-amount">${money(line.amount || 0)}</td>
    <td class="col-action"><button class="icon-btn sm danger" data-action="remove-purchase-line" type="button" title="删除">${icon('trash', 14)}</button></td>
  </tr>`;
}

function purchaseForm() { return document.querySelector('#purchase-form'); }
function purchaseRows() { return [...(purchaseForm()?.querySelectorAll('#purchase-lines tr') || [])]; }

function applyProductToPurchaseRow(row, product, source = 'code') {
  const previous = row.dataset.productId;
  row.dataset.productId = product.id;
  if (source === 'code') row.querySelector('.purchase-line-code').value = product.code;
  if (source === 'name' || !row.querySelector('.purchase-line-name').value.trim()) row.querySelector('.purchase-line-name').value = product.name;
  if (previous !== product.id || !row.querySelector('.purchase-line-price').value) {
    row.querySelector('.purchase-line-price').value = Number(product.costPrice).toFixed(2);
  }
  recalcPurchase();
}
function handlePurchaseCode(input) {
  const row = input.closest('tr');
  const code = input.value.trim();
  const product = findProductByCode(code);
  if (product) { applyProductToPurchaseRow(row, product, 'code'); row.querySelector('.line-hint').hidden = true; return; }
  row.dataset.productId = '';
  const hint = row.querySelector('.line-hint');
  hint.textContent = code ? '未找到该编码' : '';
  hint.hidden = !code;
  recalcPurchase();
}
function handlePurchaseName(input) {
  const row = input.closest('tr');
  if (row.dataset.productId) return;
  const product = findProductByName(input.value);
  if (product) { applyProductToPurchaseRow(row, product, 'name'); row.querySelector('.line-hint').hidden = true; }
}
function recalcPurchase() {
  const form = purchaseForm();
  if (!form) return;
  let qtySum = 0, amount = 0;
  const ids = new Set();
  for (const row of purchaseRows()) {
    const q = Number(row.querySelector('.purchase-line-qty').value) || 0;
    const cost = Number(row.querySelector('.purchase-line-price').value) || 0;
    qtySum += q;
    amount += Math.round(q * cost * 100) / 100;
    if (row.dataset.productId) ids.add(row.dataset.productId);
    row.querySelector('.purchase-line-amount').textContent = money(q * cost);
  }
  const freight = Math.max(0, Number(form.querySelector('#purchase-freight')?.value) || 0);
  const total = amount + freight;
  const paidEl = form.querySelector('#purchase-paid');
  const editPo = form.dataset.id ? store.state.purchases.find((p) => p.id === form.dataset.id) : null;
  const paid = paidEl ? Math.min(total, Math.max(0, Number(paidEl.value) || 0)) : (editPo?.paid || 0);
  document.querySelector('#purchase-sum-qty').textContent = qty(qtySum);
  document.querySelector('#purchase-sum-kinds').textContent = `${ids.size} 种`;
  document.querySelector('#purchase-sum-goods').textContent = money(amount);
  document.querySelector('#purchase-sum-amount').textContent = money(total);
  document.querySelector('#purchase-sum-unpaid').textContent = money(Math.max(0, total - paid));
}
function addPurchaseLine(focus = true) {
  const body = purchaseForm()?.querySelector('#purchase-lines');
  if (!body) return;
  body.insertAdjacentHTML('beforeend', purchaseLineHTML({}, body.querySelectorAll('tr').length + 1));
  renumberPurchase();
  recalcPurchase();
  if (focus) body.lastElementChild.querySelector('.purchase-line-code').focus();
}
function renumberPurchase() { purchaseRows().forEach((row, i) => { row.querySelector('.row-index').textContent = i + 1; }); }
function removePurchaseLine(row) {
  const body = purchaseForm()?.querySelector('#purchase-lines');
  if (!body) return;
  if (body.querySelectorAll('tr').length <= 1) {
    row.querySelector('.purchase-line-code').value = '';
    row.querySelector('.purchase-line-name').value = '';
    row.querySelector('.purchase-line-price').value = '';
    row.querySelector('.purchase-line-qty').value = '1';
    row.dataset.productId = '';
    row.querySelector('.purchase-line-amount').textContent = money(0);
    recalcPurchase();
    return;
  }
  row.remove(); renumberPurchase(); recalcPurchase();
}
function collectPurchase() {
  const form = purchaseForm();
  if (!form) return null;
  const lines = [];
  for (const row of purchaseRows()) {
    const code = row.querySelector('.purchase-line-code').value.trim();
    const name = row.querySelector('.purchase-line-name').value.trim();
    let productId = row.dataset.productId;
    if (!productId && (code || name)) {
      const p = findProductByCode(code) || findProductByName(name);
      productId = p?.id || '';
    }
    if (!productId && !code && !name) continue;
    lines.push({ productId, code, name, cost: Number(row.querySelector('.purchase-line-price').value) || 0, qty: Number(row.querySelector('.purchase-line-qty').value) || 0 });
  }
  return {
    supplierId: form.querySelector('#purchase-supplier').value,
    date: form.querySelector('#purchase-date').value,
    expectedDate: form.querySelector('#purchase-expected').value,
    salesId: form.querySelector('#purchase-sales').value,
    note: form.querySelector('#purchase-note').value,
    freight: Number(form.querySelector('#purchase-freight')?.value) || 0,
    paid: Number(form.querySelector('#purchase-paid')?.value) || 0,
    expectedUpdatedAt: form.dataset.expectedAt || '',
    lines,
  };
}
function validatePurchase(input) {
  if (!input.supplierId) return '请选择供应商';
  if (!input.lines.length) return '请至少添加一个商品';
  for (let i = 0; i < input.lines.length; i += 1) {
    if (!input.lines[i].productId) return `第 ${i + 1} 行商品没有匹配`;
    if (!(input.lines[i].qty > 0)) return `第 ${i + 1} 行数量必须大于 0`;
    if (input.lines[i].cost < 0) return `第 ${i + 1} 行采购价不能为负数`;
  }
  return '';
}
async function savePurchase(print) {
  const form = purchaseForm();
  if (!form) return;
  const input = collectPurchase();
  const error = validatePurchase(input);
  if (error) { toast(error, 'error', 4500); return; }
  const id = form.dataset.id;
  const before = new Set(store.state.purchases.map((p) => p.id));
  const buttons = [...form.querySelectorAll('[data-action="save-purchase"], [data-action="save-purchase-print"]')];
  buttons.forEach((b) => { b.disabled = true; });
  try {
    await store.action(id ? 'purchase.update' : 'purchase.create', id ? { id, input } : { input });
    const saved = id ? store.state.purchases.find((p) => p.id === id) : [...store.state.purchases].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).find((p) => !before.has(p.id));
    toast(id ? '采购单已更新' : '采购单已创建');
    appHooks.navigate('#/purchases', true);
    if (print && saved) setTimeout(() => printPurchase(saved.id), 350);
  } catch (err) { setFormError(form, err.message); toast(err.message, 'error', 5000); }
  finally { buttons.forEach((b) => { b.disabled = false; }); }
}

/* ============================================================
   商品选择 / 供应商快捷新增
   ============================================================ */
function fillPurchaseFromSale() {
  const saleId = document.querySelector('#purchase-sales')?.value;
  if (!saleId) { toast('请先选择关联销售单', 'warn'); return; }
  const sale = store.state.sales.find((s) => s.id === saleId);
  if (!sale) return;
  const existing = new Set(purchaseRows().map((r) => r.dataset.productId).filter(Boolean));
  let added = 0;
  for (const line of sale.lines) {
    if (existing.has(line.productId)) continue;
    const product = store.state.products.find((p) => p.id === line.productId);
    if (!product) continue;
    let row = purchaseRows().find((r) => !r.dataset.productId && !r.querySelector('.purchase-line-code').value.trim() && !r.querySelector('.purchase-line-name').value.trim());
    if (!row) { addPurchaseLine(false); row = purchaseRows().at(-1); }
    applyProductToPurchaseRow(row, product, 'code');
    row.querySelector('.purchase-line-qty').value = String(line.qty);
    added += 1;
  }
  const supplierSelect = document.querySelector('#purchase-supplier');
  if (!supplierSelect.value) {
    const supplierIds = [...new Set(sale.lines.map((l) => store.state.products.find((p) => p.id === l.productId)?.supplierId).filter(Boolean))];
    if (supplierIds.length === 1) supplierSelect.value = supplierIds[0];
  }
  recalcPurchase();
  const suppliersInSale = new Set(sale.lines.map((l) => store.state.products.find((p) => p.id === l.productId)?.supplierId).filter(Boolean));
  toast(added ? `已带入 ${added} 个商品${suppliersInSale.size > 1 ? '，涉及多个供应商，请核对' : ''}` : '销售单商品已全部在采购单中', added ? 'success' : 'warn');
}

/** 复制上一张采购单的商品明细，常用的固定组合不用每次重录 */
function copyLastPurchase() {
  const form = purchaseForm();
  if (!form) return;
  const currentId = form.dataset.id;
  const last = [...store.state.purchases]
    .filter((p) => p.id !== currentId && p.status !== 'cancelled')
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  if (!last) { toast('还没有可复制的历史采购单', 'warn'); return; }
  const supplierSelect = document.querySelector('#purchase-supplier');
  if (!supplierSelect.value) {
    supplierSelect.value = last.supplierId;
    supplierSelect.dispatchEvent(new Event('change', { bubbles: true }));
  }
  let added = 0;
  for (const line of last.lines) {
    const product = store.state.products.find((p) => p.id === line.productId);
    if (!product) continue;
    let row = purchaseRows().find((r) => !r.dataset.productId && !r.querySelector('.purchase-line-code').value.trim() && !r.querySelector('.purchase-line-name').value.trim());
    if (!row) { addPurchaseLine(false); row = purchaseRows().at(-1); }
    applyProductToPurchaseRow(row, product, 'code');
    row.querySelector('.purchase-line-qty').value = String(line.qty);
    row.querySelector('.purchase-line-price').value = Number(line.cost).toFixed(2);
    added += 1;
  }
  recalcPurchase();
  toast(added ? `已复制上一张采购单 ${last.no} 的 ${added} 个商品` : '上一张采购单没有可用商品', added ? 'success' : 'warn');
}

function openPurchaseProductPicker() {
  const list = products();
  if (!list.length) { toast('还没有商品，请先在商品库新增', 'warn'); return; }
  openModal({
    title: '选择商品', subtitle: '勾选后加入采购单', size: 'lg',
    body: `<div class="picker-search">${icon('search')}<input id="purchase-picker-search" placeholder="搜索编码或品名…" /></div><div class="picker-list" id="purchase-picker-list">${list.map((p) => `<button class="picker-item" data-purchase-picker-id="${esc(p.id)}" data-picker-search="${esc(`${p.code} ${p.name} ${p.spec}`.toLowerCase())}" type="button"><span class="picker-check">${icon('check', 12)}</span><span class="picker-main"><span class="picker-name">${esc(p.name)}</span><span class="picker-meta">${esc(p.code)}${p.spec ? ` · ${esc(p.spec)}` : ''}</span></span><span class="picker-nums"><strong>${money(p.costPrice)}</strong>采购价</span></button>`).join('')}</div>`,
    footer: `<span class="left card-sub" id="purchase-picker-count">已选 0 个</span><button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" data-action="confirm-purchase-picker" type="button" id="purchase-picker-confirm" disabled>加入单据</button>`,
  });
}
function togglePurchasePicker(button) {
  button.classList.toggle('selected');
  const count = document.querySelectorAll('#purchase-picker-list .picker-item.selected').length;
  const label = document.querySelector('#purchase-picker-count');
  const confirm = document.querySelector('#purchase-picker-confirm');
  if (label) label.textContent = `已选 ${count} 个`;
  if (confirm) confirm.disabled = count === 0;
}
function confirmPurchasePicker() {
  const selected = [...document.querySelectorAll('#purchase-picker-list .picker-item.selected')].map((el) => el.dataset.purchasePickerId);
  const form = purchaseForm();
  if (!form) { closeModal(); return; }
  const existing = new Set(purchaseRows().map((r) => r.dataset.productId).filter(Boolean));
  let added = 0;
  for (const id of selected) {
    if (existing.has(id)) continue;
    const product = store.state.products.find((p) => p.id === id);
    if (!product) continue;
    let row = purchaseRows().find((r) => !r.dataset.productId && !r.querySelector('.purchase-line-code').value.trim() && !r.querySelector('.purchase-line-name').value.trim());
    if (!row) { addPurchaseLine(false); row = purchaseRows().at(-1); }
    applyProductToPurchaseRow(row, product, 'code');
    row.querySelector('.purchase-line-qty').value = '1';
    added += 1;
  }
  closeModal();
  recalcPurchase();
  toast(added ? `已加入 ${added} 个商品` : '所选商品已在单据中', added ? 'success' : 'warn');
}
function quickAddSupplier() {
  openSupplierForm('', (supplier) => {
    if (!supplier) return;
    const select = document.querySelector('#purchase-supplier');
    if (!select) return;
    const option = document.createElement('option');
    option.value = supplier.id;
    option.textContent = `${supplier.code} · ${supplier.name}`;
    select.appendChild(option);
    select.value = supplier.id;
    toast('供应商已新增并选中');
  });
}

/* ============================================================
   采购单详情
   ============================================================ */
export function openPurchaseDetail(id) {
  const po = store.state.purchases.find((p) => p.id === id);
  if (!po) return;
  const pay = purchasePaymentStatus(po.totalAmount, po.paid);
  const nextButtons = (PURCHASE_STATUS[po.status]?.next || []).map((status) => {
    if (status === 'cancelled') return `<button class="btn danger" data-action="purchase-status" data-id="${esc(id)}" data-status="cancelled" type="button">${icon('rotate')} 取消</button>`;
    return `<button class="btn ${status === 'received' ? 'primary' : ''}" data-action="purchase-status" data-id="${esc(id)}" data-status="${status}" type="button">${icon('arrowRight')} 转为${PURCHASE_STATUS[status].label}</button>`;
  }).join('');
  openModal({
    title: '采购单详情', subtitle: `${po.no} · ${po.date}`, size: 'xl',
    body: `<div class="detail-topline">
      <div class="detail-pill"><span>采购状态</span>${statusBadge('purchase', po.status)}</div>
      <div class="detail-pill"><span>付款</span>${paymentBadge(po.totalAmount, po.paid, true)} <strong>${money(po.paid)}</strong> / ${money(po.totalAmount)}</div>
      <div class="detail-pill"><span>待付</span><strong class="${pay.unpaid ? 'delta-minus' : ''}">${money(pay.unpaid)}</strong></div>
      <div class="detail-pill"><span>运费</span><strong>${money(po.freight)}</strong>
        <button class="link-btn" data-action="edit-purchase-freight" data-id="${esc(id)}" type="button">修改</button></div>
      <div class="detail-pill"><span>制单</span><strong>${esc(po.createdByName || '—')}</strong></div>
    </div>
    ${purchaseDocumentHTML(po, store.state.settings, { internal: true })}
    <div class="linked-box">
      <div class="linked-head"><strong>付款记录（${(po.payments || []).length} 笔）</strong>
        ${pay.unpaid > 0 ? `<button class="link-btn" data-action="purchase-payment" data-id="${esc(id)}" type="button">+ 记一笔付款</button>` : '<span class="badge green">已付清</span>'}
      </div>
      ${(po.payments || []).length ? [...po.payments].sort((a, b) => String(b.date + b.at).localeCompare(String(a.date + a.at))).map((p) => `<div class="payment-row">
        <span class="mono">${esc(p.date)}</span>
        <span class="badge gray">${esc(p.method)}</span>
        <strong>${money(p.amount)}</strong>
        <span class="payment-note">${esc(p.note || '')}${p.by ? ` · ${esc(p.by)}` : ''}</span>
        <button class="icon-btn sm danger" type="button" data-action="remove-purchase-payment" data-id="${esc(id)}" data-payment-id="${esc(p.id)}" data-amount="${esc(p.amount.toFixed(2))}" data-date="${esc(p.date)}" title="删除这笔">${icon('trash', 13)}</button>
      </div>`).join('') : '<div class="report-note">还没有付款记录。付给供应商后在这里记一笔，累计金额会自动汇总。</div>'}
    </div>
    <div class="audit-mini">最近更新：${esc(po.updatedByName || po.createdByName || '')} · ${esc(dateTime(po.updatedAt))}</div>`,
    footer: `<button class="btn" data-action="close-modal" type="button">关闭</button>
      ${['pending', 'ordered'].includes(po.status) ? `<button class="btn" data-action="edit-purchase" data-id="${esc(id)}" type="button">${icon('edit')} 编辑</button>` : ''}
      ${pay.unpaid > 0 ? `<button class="btn primary" data-action="purchase-payment" data-id="${esc(id)}" type="button">${icon('wallet')} 记付款</button>` : ''}
      <button class="btn" data-action="print-purchase" data-id="${esc(id)}" type="button">${icon('printer')} 打印</button>
      ${nextButtons}`,
  });
}
function openPurchaseFreight(id) {
  const po = store.state.purchases.find((p) => p.id === id);
  if (!po) return;
  openModal({
    title: '修改运费',
    subtitle: `${po.no} · ${po.supplierName} · 当前采购金额 ${money(po.totalAmount)}`,
    size: 'sm',
    body: `<form id="purchase-freight-form" data-form="purchase-freight" data-id="${esc(id)}">
      <div class="banner info">${icon('help')}<div>采购运费由<strong>我方承担</strong>，会计入采购总成本。后期核对后可以随时修改，不受单据状态限制。</div></div>
      <div class="field"><label>运费（我方承担）</label><input name="freight" type="number" min="0" step="0.01" value="${Number(po.freight).toFixed(2)}" /></div>
      <div class="report-note" style="margin-top:6px">商品金额 ${money(po.goodsAmount)} · 已付款 ${money(po.paid)}</div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="purchase-freight-form">保存运费</button>`,
    onOpen: () => {
      const input = document.querySelector('#purchase-freight-form [name="freight"]');
      if (input) { input.focus(); input.select(); }
    },
  });
}

function openPurchaseStatus(id, status) {
  const po = store.state.purchases.find((p) => p.id === id);
  if (!po) return;
  const meta = PURCHASE_STATUS[status];
  openModal({
    title: `转为「${meta.label}」`, subtitle: `${po.no} · ${po.supplierName}`, size: 'sm',
    body: `<form id="purchase-status-form" data-form="purchase-status" data-id="${esc(id)}" data-status="${esc(status)}">
      ${status === 'shipped' ? `<div class="form-grid cols-2"><div class="field"><label>物流公司</label><input name="shippingCompany" placeholder="选填" maxlength="60" /></div><div class="field"><label>物流单号</label><input name="trackingNo" placeholder="选填" maxlength="80" /></div></div>` : ''}
      ${status === 'cancelled' ? `<div class="field"><label>取消原因</label><input name="reason" placeholder="选填" maxlength="200" /></div>` : ''}
      ${status === 'received' ? `<div class="field"><label>本次付款金额</label><input name="paid" type="number" min="0" step="0.01" value="0" max="${Math.max(0, po.totalAmount - po.paid)}" /><span class="hint">本次到货时再付多少；不付就留 0</span></div>` : ''}
      ${!['shipped', 'cancelled', 'received'].includes(status) ? `<div class="banner info">${icon('help')}<div>确认将采购单更新为「${meta.label}」？</div></div>` : ''}
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn ${status === 'cancelled' ? 'danger' : 'primary'}" type="submit" form="purchase-status-form">确认</button>`,
  });
}
function openPurchasePayment(id) {
  const po = store.state.purchases.find((p) => p.id === id);
  if (!po) return;
  const unpaid = Math.max(0, Math.round((po.totalAmount - po.paid) * 100) / 100);
  if (unpaid <= 0) {
    toast('这张采购单已经付清，无需再记付款', 'warn');
    return;
  }
  const payments = [...(po.payments || [])].sort((a, b) => String(b.date + b.at).localeCompare(String(a.date + a.at)));
  openModal({
    title: '记一笔付款',
    subtitle: `${po.no} · ${po.supplierName} · 采购金额 ${money(po.totalAmount)} · 待付 ${money(unpaid)}`,
    body: `<form id="purchase-payment-form" data-form="purchase-payment" data-id="${esc(id)}" data-unpaid="${unpaid}">
      <div class="form-grid cols-2">
        <div class="field"><label>本次付款金额 <span style="color:var(--danger)">*</span></label>
          <input name="amount" type="number" min="0.01" max="${unpaid}" step="0.01" value="${unpaid.toFixed(2)}" required />
          <div class="btn-row" style="margin-top:4px"><button class="btn sm ghost" type="button" data-action="fill-payment" data-ratio="1" data-form="purchase-payment-form">付全部 ${money(unpaid)}</button><button class="btn sm ghost" type="button" data-action="fill-payment" data-ratio="0.5" data-form="purchase-payment-form">付一半 ${money(unpaid / 2)}</button></div>
        </div>
        <div class="field"><label>付款日期</label><input name="date" type="date" value="${today()}" /></div>
        <div class="field"><label>付款方式</label><select name="method">${PAYMENT_METHODS.map((m) => `<option value="${m}">${m}</option>`).join('')}</select></div>
        <div class="field"><label>备注</label><input name="note" placeholder="选填，例如订金 / 尾款" maxlength="200" /></div>
      </div>
      <div class="form-error" hidden></div>
      <div class="payment-history">
        <div class="payment-history-title">付款记录（${payments.length} 笔，累计 ${money(po.paid)}）</div>
        ${payments.length ? payments.map((p) => `<div class="payment-row">
          <span class="mono">${esc(p.date)}</span>
          <span class="badge gray">${esc(p.method)}</span>
          <strong>${money(p.amount)}</strong>
          <span class="payment-note">${esc(p.note || '')}${p.by ? ` · ${esc(p.by)}` : ''}</span>
          <button class="icon-btn sm danger" type="button" data-action="remove-purchase-payment" data-id="${esc(id)}" data-payment-id="${esc(p.id)}" data-amount="${esc(p.amount.toFixed(2))}" data-date="${esc(p.date)}" title="删除这笔">${icon('trash', 13)}</button>
        </div>`).join('') : '<div class="report-note">还没有付款记录</div>'}
      </div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="purchase-payment-form">${icon('check')} 确认付款</button>`,
    onOpen: () => {
      const input = document.querySelector('#purchase-payment-form [name="amount"]');
      if (input) { input.focus(); input.select(); }
    },
  });
}

/* ============================================================
   筛选/导出/注册
   ============================================================ */
/** 采购列表筛选：与销售单一致的组合筛选 + 分页 */
export function applyPurchaseFilters(options = {}) {
  const table = document.getElementById('purchase-table');
  if (!table) return 0;
  const result = applyFilters('purchase-table', {
    rowSelector: 'tbody tr.purchase-row',
    countEl: '#purchase-count',
    emptyEl: '#purchase-empty',
    pagerEl: ['#purchase-table-pager-top', '#purchase-table-pager'],
    noun: '张采购单',
    matcher: (row, s) => {
      if (!matchKeyword(row, s.keyword)) return false;
      if (s.status && s.status !== 'all' && row.dataset.status !== s.status) return false;
      if (s.payment && s.payment !== 'all' && row.dataset.pay !== s.payment) return false;
      if (!inDateRange(row.dataset.date, s.dateFrom, s.dateTo)) return false;
      if (!inRange(row.dataset.amount, s.amountMin, s.amountMax)) return false;
      if (s.createdBy && s.createdBy !== 'all' && row.dataset.by !== s.createdBy) return false;
      return true;
    },
  });
  if (options.rerender) renderChips('purchase-table', PURCHASE_FILTER_FIELDS);
  const sumEl = document.querySelector('#purchase-sum');
  if (sumEl) {
    if (!result.total) sumEl.textContent = '';
    else {
      const amount = result.matched.reduce((sum, row) => sum + (Number(row.dataset.amount) || 0), 0);
      const unpaid = result.matched.reduce((sum, row) => sum + (Number(row.dataset.unpaid) || 0), 0);
      sumEl.textContent = `筛选合计 ${money(amount)} · 待付 ${money(unpaid)}`;
    }
  }
  return result.total;
}

export function applyPurchasePreset(preset) {
  resetFilters('purchase-table');
  if (preset === 'unpaid') setFilter('purchase-table', 'payment', 'unpaid');
  if (preset === 'pending') setFilter('purchase-table', 'status', 'pending');
  if (preset === 'shipped') setFilter('purchase-table', 'status', 'shipped');
  appHooks.refresh();
}

/* 批量选择与删除 */
const purchaseSelected = new Set();
function updatePurchaseBar() {
  const bar = document.querySelector('#purchase-batch-bar');
  const info = document.querySelector('#purchase-batch-info');
  if (!bar || !info) return;
  const list = store.state.purchases.filter((p) => purchaseSelected.has(p.id));
  if (!list.length) { bar.hidden = true; info.textContent = ''; return; }
  bar.hidden = false;
  info.textContent = `已选 ${list.length} 张采购单 · 合计 ${money(list.reduce((sum, p) => sum + p.totalAmount, 0))}`;
}
document.addEventListener('change', (event) => {
  const t = event.target;
  if (t.id === 'purchase-select-all') {
    document.querySelectorAll('#purchase-table .purchase-select').forEach((box) => {
      box.checked = t.checked;
      if (t.checked) purchaseSelected.add(box.dataset.id);
      else purchaseSelected.delete(box.dataset.id);
    });
    updatePurchaseBar();
    return;
  }
  if (t.classList.contains('purchase-select')) {
    if (t.checked) purchaseSelected.add(t.dataset.id);
    else purchaseSelected.delete(t.dataset.id);
    updatePurchaseBar();
  }
});

registerActions({
  'purchase-filter-paid': () => {
    resetFilters('purchase-table');
    setFilter('purchase-table', 'payment', 'paid');
    applyPurchaseFilters({ rerender: true });
    toast('已筛选：已付清采购单');
  },
  'clear-purchase-selection': () => {
    purchaseSelected.clear();
    document.querySelectorAll('#purchase-table .purchase-select').forEach((box) => { box.checked = false; });
    updatePurchaseBar();
  },
  'purchase-batch-delete': () => {
    const ids = [...purchaseSelected];
    if (!ids.length) { toast('请先勾选采购单', 'warn'); return; }
    const impacts = ids.map((id) => purchaseDeleteImpact(store.state, id));
    const paidTotal = impacts.reduce((sum, x) => sum + x.paid, 0);
    confirmDialog({
      title: `批量删除 ${ids.length} 张采购单`,
      message: `<div style="line-height:1.9;text-align:left">
        已付款合计 <strong>${money(paidTotal)}</strong>，删除后付款记录一并删除、供应商应付同步减少<br/>
        采购成本会从报表移除，与销售单的关联会解除，操作写入审计日志。</div>`,
      confirmText: '确认删除',
      danger: true,
      onConfirm: async () => {
        try {
          await store.action('purchase.batchDelete', { ids });
          purchaseSelected.clear();
          toast(`已删除 ${ids.length} 张采购单`, 'success', 3000);
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  },
});

registerActions({
  'view-purchase': (el) => openPurchaseDetail(el.dataset.id),
  'purchase-status': (el) => openPurchaseStatus(el.dataset.id, el.dataset.status),
  'delete-purchase': (el) => {
    const po = store.state.purchases.find((p) => p.id === el.dataset.id);
    if (!po) return;
    const impact = purchaseDeleteImpact(store.state, po.id);
    confirmDialog({
      title: '删除采购单 · 影响预览',
      message: `<div style="line-height:1.9;text-align:left">
        供应商：<strong>${esc(po.supplierName)}</strong> · 金额 <strong>${money(po.totalAmount)}</strong><br/>
        已付款：<strong>${money(po.paid)}</strong>（${impact.paymentCount} 笔）${po.paid > 0 ? '，删除后付款记录一并删除、供应商应付同步减少' : ''}<br/>
        ${po.salesNo ? `解除与销售单 <strong>${esc(po.salesNo)}</strong> 的关联<br/>` : ''}
        采购成本会从报表移除，删除后不可恢复。</div>`,
      confirmText: '确认删除',
      danger: true,
      onConfirm: async () => {
        try {
          await store.action('purchase.delete', { id: po.id });
          toast('采购单已删除');
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  },
  'edit-purchase': (el) => { closeModal(); appHooks.navigate(`#/purchases/edit/${el.dataset.id}`, true); },
  'print-purchase': (el) => printPurchase(el.dataset.id),
  'purchase-payment': (el) => openPurchasePayment(el.dataset.id),
  'edit-purchase-freight': (el) => openPurchaseFreight(el.dataset.id),
  'preset-purchase-filter': (el) => applyPurchasePreset(el.dataset.preset),
  'fill-payment': (el) => {
    const form = document.getElementById(el.dataset.form);
    const input = form?.querySelector('[name="amount"]');
    const unpaid = Number(form?.dataset.unpaid || 0);
    if (input) input.value = (unpaid * Number(el.dataset.ratio || 1)).toFixed(2);
  },
  'remove-purchase-payment': (el) => {
    const { id, paymentId, amount, date } = el.dataset;
    confirmDialog({
      title: '删除付款记录',
      message: `确定删除这笔付款吗？<br/><br/>金额 <strong>${esc(amount)}</strong> 元 · 日期 ${esc(date)}<br/>删除后采购单待付金额会自动增加。`,
      confirmText: '删除', danger: true,
      onConfirm: async () => {
        try {
          await store.action('purchase.payment.remove', { id, paymentId });
          toast('付款记录已删除');
          openPurchaseDetail(id);
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error'); }
      },
    });
  },
});

document.addEventListener('click', (event) => {
  const picker = event.target.closest('[data-purchase-picker-id]');
  if (picker) togglePurchasePicker(picker);
});
document.addEventListener('input', (event) => {
  const t = event.target;
  if (t.id === 'purchase-picker-search') {
    const q = t.value.trim().toLowerCase();
    document.querySelectorAll('#purchase-picker-list [data-picker-search]').forEach((item) => {
      item.hidden = Boolean(q) && !item.dataset.pickerSearch.includes(q);
    });
  }
  if (t.classList.contains('purchase-line-code')) handlePurchaseCode(t);
  if (t.classList.contains('purchase-line-price')) recalcPurchase();
  if (t.classList.contains('purchase-line-qty')) recalcPurchase();
  if (t.id === 'purchase-freight' || t.id === 'purchase-paid') recalcPurchase();
});
document.addEventListener('change', (event) => {
  const t = event.target;
  if (t.classList.contains('purchase-line-name')) handlePurchaseName(t);
  if (t.classList.contains('purchase-line-code')) handlePurchaseCode(t);
  // 选了关联销售单：自动带入商品明细，减少重复录入
  if (t.id === 'purchase-sales' && t.value) {
    const hasLines = purchaseRows().some((row) => row.dataset.productId);
    if (!hasLines) {
      fillPurchaseFromSale();
    } else {
      toast('已选择关联销售单，点「重新带入」可覆盖当前明细', 'warn', 3000);
    }
  }
});

/** 采购到货后，提示把关联销售单置为已发货 */
function promptLinkedSaleShipped(purchaseId) {
  const po = store.state.purchases.find((p) => p.id === purchaseId);
  const sale = po?.salesId ? store.state.sales.find((s) => s.id === po.salesId) : null;
  if (!sale || sale.status !== 'processing') return;
  confirmDialog({
    title: '采购已到货',
    message: `关联的销售单 <strong>${esc(sale.no)}</strong>（${esc(sale.customerName)}）还在「处理中」，是否现在置为「已发货」？`,
    confirmText: '置为已发货',
    onConfirm: async () => {
      try {
        await store.action('sale.status', { id: sale.id, status: 'shipped', extra: {} });
        toast('销售单已置为已发货');
        appHooks.refresh();
      } catch (error) { toast(error.message, 'error'); }
    },
  });
}

registerForms({
  purchase: async () => { await savePurchase(false); },
  'purchase-status': async (form) => {
    const values = formValues(form);
    const targetStatus = form.dataset.status;
    try {
      await store.action('purchase.status', { id: form.dataset.id, status: targetStatus, extra: { shippingCompany: values.shippingCompany, trackingNo: values.trackingNo, reason: values.reason, paid: values.paid } });
      closeModal(); toast('采购单状态已更新'); appHooks.refresh();
      if (targetStatus === 'received') promptLinkedSaleShipped(form.dataset.id);
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'purchase-payment': async (form) => {
    const values = formValues(form);
    try {
      await store.action('purchase.payment', {
        id: form.dataset.id,
        amount: values.amount,
        date: values.date,
        method: values.method,
        note: values.note,
      });
      closeModal(); toast('付款已记录'); appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'purchase-freight': async (form) => {
    const values = formValues(form);
    try {
      await store.action('purchase.freight', { id: form.dataset.id, input: { freight: values.freight } });
      closeModal();
      toast('运费已更新');
      appHooks.refresh();
      openPurchaseDetail(form.dataset.id);
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
});

