import { customerLedger, supplierLedger } from '../shared/domain.mjs';
import { store } from '../store.js';
import {
  esc, icon, money, openModal, qty, registerActions, statusLabel, toast,
} from '../ui.js';
import { applyFilters, filterBarHTML, inRange, matchKeyword, renderChips } from '../filters.js';

function ledgerCustomerFields() {
  return [
    { key: 'status', label: '状态', type: 'select', options: [{ value: 'active', label: '合作中' }, { value: 'inactive', label: '已停用' }] },
    { key: 'payStatus', label: '收款状态', type: 'select', options: [{ value: 'unpaid', label: '有未收' }, { value: 'clear', label: '已收清' }] },
    { key: 'balanceType', label: '余额', type: 'select', options: [{ value: 'prepaid', label: '预收' }, { value: 'debt', label: '欠款' }, { value: 'zero', label: '清零' }] },
    { key: 'salesMin', label: '销售≥', type: 'number', placeholder: '0' },
    { key: 'salesMax', label: '销售≤', type: 'number', placeholder: '不限' },
  ];
}
function ledgerSupplierFields() {
  return [
    { key: 'status', label: '状态', type: 'select', options: [{ value: 'active', label: '合作中' }, { value: 'inactive', label: '已停用' }] },
    { key: 'payStatus', label: '付款状态', type: 'select', options: [{ value: 'unpaid', label: '有未付' }, { value: 'clear', label: '已付清' }] },
    { key: 'amountMin', label: '采购≥', type: 'number', placeholder: '0' },
    { key: 'amountMax', label: '采购≤', type: 'number', placeholder: '不限' },
    { key: 'countMin', label: '单数≥', type: 'number', placeholder: '0' },
  ];
}

export function applyLedgerCustomerFilters() {
  if (!document.querySelector('#ledger-customer-table')) return;
  const fields = ledgerCustomerFields();
  applyFilters('ledger-customer-table', {
    rowSelector: 'tbody tr[data-search]',
    matcher: (row, s) => matchKeyword(row, s.keyword)
      && (!s.status || row.dataset.active === s.status)
      && (!s.payStatus || (s.payStatus === 'unpaid' ? Number(row.dataset.unpaid) > 0.005 : Number(row.dataset.unpaid) <= 0.005))
      && (!s.balanceType || (s.balanceType === 'prepaid' ? Number(row.dataset.balance) > 0.005
        : s.balanceType === 'debt' ? Number(row.dataset.balance) < -0.005
          : Math.abs(Number(row.dataset.balance)) <= 0.005))
      && inRange(row.dataset.sales, s.salesMin, s.salesMax),
    noun: '家客户',
  });
  renderChips('ledger-customer-table', fields);
}

export function applyLedgerSupplierFilters() {
  if (!document.querySelector('#ledger-supplier-table')) return;
  const fields = ledgerSupplierFields();
  applyFilters('ledger-supplier-table', {
    rowSelector: 'tbody tr[data-search]',
    matcher: (row, s) => matchKeyword(row, s.keyword)
      && (!s.status || row.dataset.active === s.status)
      && (!s.payStatus || (s.payStatus === 'unpaid' ? Number(row.dataset.unpaid) > 0.005 : Number(row.dataset.unpaid) <= 0.005))
      && inRange(row.dataset.amount, s.amountMin, s.amountMax)
      && inRange(row.dataset.count, s.countMin, ''),
    noun: '家供应商',
  });
  renderChips('ledger-supplier-table', fields);
}

const sum = (rows, fn) => Math.round(rows.reduce((acc, row) => acc + fn(row), 0) * 100) / 100;
const byCode = (a, b) => {
  if ((a.active !== false) !== (b.active !== false)) return a.active !== false ? -1 : 1;
  return String(a.code || '').localeCompare(String(b.code || ''), 'zh-CN');
};

function customerRows() {
  return [...store.state.customers]
    .map((c) => ({ ...c, ledger: customerLedger(store.state, c.id) }))
    .sort(byCode);
}
function supplierRows() {
  return [...store.state.suppliers]
    .map((s) => ({ ...s, ledger: supplierLedger(store.state, s.id) }))
    .sort(byCode);
}

/* ============================================================
   总账单：所有客户 / 供应商的已付未付
   ============================================================ */
export function renderLedger() {
  const customers = customerRows();
  const suppliers = supplierRows();
  const cSales = sum(customers, (r) => r.ledger.salesAmount);
  const cPaid = sum(customers, (r) => r.ledger.receivedAmount);
  const cUnpaid = sum(customers, (r) => r.ledger.unpaid);
  const cBalance = sum(customers, (r) => r.ledger.balance);
  const sAmount = sum(suppliers, (r) => r.ledger.purchaseAmount);
  const sPaid = sum(suppliers, (r) => r.ledger.paid);
  const sUnpaid = sum(suppliers, (r) => r.ledger.unpaid);

  return `<div class="section-stack sp-page">
    <div class="sp-head">
      <div class="sp-head-text"><h2>往来</h2><p>所有客户应收与供应商应付总览</p></div>
      <div class="sp-head-actions">
        <button class="btn" data-nav="#/customers" type="button">${icon('users')} 客户管理</button>
        <button class="btn" data-nav="#/suppliers" type="button">${icon('truck')} 供应商管理</button>
      </div>
    </div>

    <div class="sp-money">
      <div class="sp-money-cell"><span class="sp-money-k">客户数</span><span class="sp-money-v">${customers.length} <em>家</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">销售合计</span><span class="sp-money-v">${money(cSales)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">已收合计</span><span class="sp-money-v">${money(cPaid)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">未收合计</span><span class="sp-money-v ${cUnpaid ? 'is-due' : 'is-zero'}">${money(cUnpaid)}</span></div>
      <div class="sp-money-note">客户余额合计 ${money(cBalance)} · 合作中 ${customers.filter((c) => c.active !== false).length} 家</div>
    </div>

    <section class="sp-card">
      <div class="sp-card-top">
        <span class="sp-card-meta">客户往来</span>
        <span class="sp-card-meta sp-dim">所有客户的销售、已收、未收；点击客户看消费记录</span>
      </div>
      <div class="sp-filter">${filterBarHTML('ledger-customer-table', ledgerCustomerFields(), { searchPlaceholder: '客户名称 / 编码 / 联系人 / 电话' })}</div>
      ${customers.length ? `<div class="table-wrap master-table-wrap"><table class="data-table metric-table table-dense sp-table" id="ledger-customer-table">
        <colgroup><col style="width:240px"><col><col style="width:80px"><col style="width:110px"><col style="width:110px"><col style="width:110px"><col style="width:110px"><col style="width:90px"><col style="width:88px"></colgroup>
        <thead><tr><th class="sp-fix-1">编码 / 客户</th><th>联系人</th><th class="num">销售单</th><th class="num">销售合计</th><th class="num">已收</th><th class="num">未收</th><th class="num">客户余额</th><th>状态</th><th class="col-ops sp-fix-end"></th></tr></thead>
        <tbody>${customers.map((c) => {
    const l = c.ledger;
    const tone = l.balance > 0.005 ? 'delta-plus' : (l.balance < -0.005 ? 'delta-minus' : 'muted');
    return `<tr class="${c.active === false ? 'muted' : ''}" data-id="${esc(c.id)}" data-search="${esc(`${c.code} ${c.name} ${c.contact || ''} ${c.phone || ''}`.toLowerCase())}" data-active="${c.active === false ? 'inactive' : 'active'}" data-sales="${l.salesAmount}" data-paid="${l.receivedAmount}" data-unpaid="${l.unpaid}" data-balance="${l.balance}">
      <td class="sp-fix-1"><button class="link-btn" data-action="view-customer-statement" data-id="${esc(c.id)}" type="button"><span class="cell-title">${esc(c.name)}</span></button><div class="cell-sub code-text">${esc(c.code)}</div></td>
      <td>${esc(c.contact || '—')}</td>
      <td class="num">${l.salesCount}</td>
      <td class="num sp-amount">${money(l.salesAmount)}</td>
      <td class="num sp-paid">${money(l.receivedAmount)}</td>
      <td class="num ${l.unpaid ? 'sp-unpaid-none' : 'sp-paid'}">${money(l.unpaid)}</td>
      <td class="num"><span class="${tone}">${money(l.balance)}</span></td>
      <td><span class="badge ${c.active === false ? 'gray' : 'green'} dot">${c.active === false ? '已停用' : '合作中'}</span></td>
      <td class="col-ops sp-fix-end"><div class="sp-ops">
        <button class="sp-op" data-action="view-customer-statement" data-id="${esc(c.id)}" type="button" title="客户详情">${icon('file')}</button>
        <button class="sp-op" data-action="view-customer-balance" data-id="${esc(c.id)}" type="button" title="余额明细">${icon('wallet')}</button>
      </div></td>
    </tr>`;
  }).join('')}</tbody>
        <tfoot><tr class="total-row"><td class="sp-fix-1">合计</td><td></td><td class="num">${sum(customers, (r) => r.ledger.salesCount)}</td><td class="num">${money(cSales)}</td><td class="num">${money(cPaid)}</td><td class="num">${money(cUnpaid)}</td><td class="num">${money(cBalance)}</td><td></td><td></td></tr></tfoot>
      </table></div>` : `<div class="table-empty">还没有客户</div>`}
    </section>

    <div class="sp-money">
      <div class="sp-money-cell"><span class="sp-money-k">供应商数</span><span class="sp-money-v">${suppliers.length} <em>家</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">采购合计</span><span class="sp-money-v">${money(sAmount)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">已付合计</span><span class="sp-money-v">${money(sPaid)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">未付合计</span><span class="sp-money-v ${sUnpaid ? 'is-due' : 'is-zero'}">${money(sUnpaid)}</span></div>
      <div class="sp-money-note">应付欠款 · 合作中 ${suppliers.filter((s) => s.active !== false).length} 家</div>
    </div>

    <section class="sp-card">
      <div class="sp-card-top">
        <span class="sp-card-meta">供应商往来</span>
        <span class="sp-card-meta sp-dim">所有供应商的采购、已付、未付；点击供应商看消费记录</span>
      </div>
      <div class="sp-filter">${filterBarHTML('ledger-supplier-table', ledgerSupplierFields(), { searchPlaceholder: '供应商名称 / 编码 / 联系人 / 电话' })}</div>
      ${suppliers.length ? `<div class="table-wrap master-table-wrap"><table class="data-table metric-table table-dense sp-table" id="ledger-supplier-table">
        <colgroup><col style="width:240px"><col><col style="width:80px"><col style="width:110px"><col style="width:110px"><col style="width:110px"><col style="width:90px"><col style="width:88px"></colgroup>
        <thead><tr><th class="sp-fix-1">编码 / 供应商</th><th>联系人</th><th class="num">采购单</th><th class="num">采购合计</th><th class="num">已付</th><th class="num">未付</th><th>状态</th><th class="col-ops sp-fix-end"></th></tr></thead>
        <tbody>${suppliers.map((s) => {
    const l = s.ledger;
    return `<tr class="${s.active === false ? 'muted' : ''}" data-id="${esc(s.id)}" data-search="${esc(`${s.code} ${s.name} ${s.contact || ''} ${s.phone || ''}`.toLowerCase())}" data-active="${s.active === false ? 'inactive' : 'active'}" data-amount="${l.purchaseAmount}" data-paid="${l.paid}" data-unpaid="${l.unpaid}" data-count="${l.purchaseCount}">
      <td class="sp-fix-1"><button class="link-btn" data-action="view-supplier-statement" data-id="${esc(s.id)}" type="button"><span class="cell-title">${esc(s.name)}</span></button><div class="cell-sub code-text">${esc(s.code)}</div></td>
      <td>${esc(s.contact || '—')}</td>
      <td class="num">${l.purchaseCount}</td>
      <td class="num sp-amount">${money(l.purchaseAmount)}</td>
      <td class="num sp-paid">${money(l.paid)}</td>
      <td class="num ${l.unpaid ? 'sp-unpaid-none' : 'sp-paid'}">${money(l.unpaid)}</td>
      <td><span class="badge ${s.active === false ? 'gray' : 'green'} dot">${s.active === false ? '已停用' : '合作中'}</span></td>
      <td class="col-ops sp-fix-end"><div class="sp-ops"><button class="sp-op" data-action="view-supplier-statement" data-id="${esc(s.id)}" type="button" title="采购记录">${icon('file')}</button></div></td>
    </tr>`;
  }).join('')}</tbody>
        <tfoot><tr class="total-row"><td class="sp-fix-1">合计</td><td></td><td class="num">${sum(suppliers, (r) => r.ledger.purchaseCount)}</td><td class="num">${money(sAmount)}</td><td class="num">${money(sPaid)}</td><td class="num">${money(sUnpaid)}</td><td></td><td></td></tr></tfoot>
      </table></div>` : `<div class="table-empty">还没有供应商</div>`}
    </section>
  </div>`;
}

/* ============================================================
   供应商 / 客户消费记录
   ============================================================ */
function customerInfoHTML(customer) {
  const ledger = customerLedger(store.state, customer.id);
  const usedCredit = Math.max(0, -Number(ledger.balance || 0));
  const creditLimit = Number(customer.creditLimit || 0);
  const available = creditLimit > 0 ? Math.max(0, creditLimit - usedCredit) : 0;
  return `<div class="detail-info-grid">
    <div class="info-row"><span>客户编码</span><strong class="mono">${esc(customer.code)}</strong></div>
    <div class="info-row"><span>客户名称</span><strong>${esc(customer.name)}</strong></div>
    <div class="info-row"><span>客户类型</span><strong>${esc(customer.type || '终端客户')}</strong></div>
    <div class="info-row"><span>结算方式</span><strong>${esc(customer.settleType || '现结')}</strong></div>
    <div class="info-row"><span>账期</span><strong>${Number(customer.creditDays || 0)} 天</strong></div>
    <div class="info-row"><span>协议折扣</span><strong>${Number(customer.discount || 0)}%</strong></div>
    <div class="info-row"><span>授信额度</span><strong>${money(creditLimit)}</strong></div>
    <div class="info-row"><span>已用 / 可用</span><strong>${money(usedCredit)} / ${creditLimit > 0 ? money(available) : '不启用'}</strong></div>
    <div class="info-row"><span>联系人</span><strong>${esc(customer.contact || '—')}</strong></div>
    <div class="info-row"><span>电话</span><strong class="mono">${esc(customer.phone || '—')}</strong></div>
    <div class="info-row span-2"><span>地址</span><strong class="hcard-address">${esc(customer.address || '—')}</strong></div>
    <div class="info-row span-2"><span>备注</span><strong>${esc(customer.note || '—')}</strong></div>
  </div>`;
}
function supplierInfoHTML(supplier) {
  return `<div class="detail-info-grid">
    <div class="info-row"><span>供应商编码</span><strong class="mono">${esc(supplier.code)}</strong></div>
    <div class="info-row"><span>供应商名称</span><strong>${esc(supplier.name)}</strong></div>
    <div class="info-row"><span>结算方式</span><strong>${esc(supplier.settleType || '现结')}</strong></div>
    <div class="info-row"><span>账期</span><strong>${Number(supplier.accountDays || 0)} 天</strong></div>
    <div class="info-row"><span>交期</span><strong>${esc(supplier.leadTime || '—')}</strong></div>
    <div class="info-row"><span>联系人</span><strong>${esc(supplier.contact || '—')}</strong></div>
    <div class="info-row"><span>电话</span><strong class="mono">${esc(supplier.phone || '—')}</strong></div>
    <div class="info-row span-2"><span>地址</span><strong class="hcard-address">${esc(supplier.address || '—')}</strong></div>
    <div class="info-row span-2"><span>备注</span><strong>${esc(supplier.note || '—')}</strong></div>
  </div>`;
}
function customerRefunds(customerId) {
  const legacy = (store.state.receipts || []).flatMap((r) => (r.refunds || [])
    .filter((x) => (x.customerId || r.customerId) === customerId)
    .map((x) => ({ ...x, customerId: x.customerId || r.customerId, customerName: x.customerName || r.customerName, receiptNo: r.no, source: '收款单退款' })));
  const payouts = (store.state.refundPayouts || [])
    .filter((x) => x.customerId === customerId)
    .map((x) => ({ ...x, receiptNo: '现金退款', source: '现金退款' }));
  return [...legacy, ...payouts].sort((a, b) => `${b.date}${b.at || ''}`.localeCompare(`${a.date}${a.at || ''}`));
}

export async function openSupplierStatement(id) {
  if (store.slim) await store.ensureFull();
  const supplier = store.state.suppliers.find((s) => s.id === id);
  if (!supplier) return;
  const ledger = supplierLedger(store.state, id);
  const purchases = store.state.purchases
    .filter((p) => p.supplierId === id)
    .sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`));
  const payments = purchases.flatMap((p) => (p.payments || []).map((x) => ({ ...x, poNo: p.no })))
    .sort((a, b) => `${b.date}${b.at || ''}`.localeCompare(`${a.date}${a.at || ''}`));
  openModal({
    title: `供应商消费记录 · ${supplier.name}`,
    subtitle: `采购 ${ledger.purchaseCount} 张 · 采购合计 ${money(ledger.purchaseAmount)} · 已付 ${money(ledger.paid)} · 未付 ${money(ledger.unpaid)}`,
    size: 'xl',
    body: `<div class="section-stack">
      ${supplierInfoHTML(supplier)}
      <div class="kpi-strip">
        <div class="kpi-cell"><div class="kpi-label">采购合计</div><div class="kpi-value">${money(ledger.purchaseAmount)}</div><div class="kpi-sub">${ledger.purchaseCount} 张有效采购单</div></div>
        <div class="kpi-cell"><div class="kpi-label">已付</div><div class="kpi-value green">${money(ledger.paid)}</div><div class="kpi-sub">付款流水</div></div>
        <div class="kpi-cell"><div class="kpi-label">未付</div><div class="kpi-value ${ledger.unpaid ? 'red' : ''}">${money(ledger.unpaid)}</div><div class="kpi-sub">应付欠款</div></div>
        <div class="kpi-cell"><div class="kpi-label">应退/预付</div><div class="kpi-value ${ledger.credit ? 'green' : ''}">${money(ledger.credit || 0)}</div><div class="kpi-sub">退货后多付给供应商的部分</div></div>
        <div class="kpi-cell"><div class="kpi-label">已取消</div><div class="kpi-value">${ledger.cancelledCount}</div><div class="kpi-sub">不计入应付</div></div>
      </div>
      <div class="report-note">鼠标悬停行看采购商品和关联退货单；点击单号进入采购单详情。</div>
      <div class="table-wrap" style="max-height:52vh;overflow:auto"><table class="data-table" id="supplier-statement-table">
        <thead><tr><th>日期</th><th>采购单号</th><th>关联销售单</th><th class="num">商品</th><th class="num">运费</th><th class="num">采购金额</th><th class="num">已付</th><th class="num">未付</th><th>状态</th></tr></thead>
        <tbody>${purchases.length ? purchases.map((p) => {
    const unpaid = Math.max(0, Number(p.totalAmount) - Number(p.paid));
    return `<tr data-stmt-kind="purchase" data-stmt-id="${esc(p.id)}" class="${p.status === 'cancelled' ? 'muted' : ''}">
      <td class="muted">${esc(p.date)}</td>
      <td><button class="link-btn code-text" data-action="view-purchase" data-id="${esc(p.id)}" type="button">${esc(p.no)}</button></td>
      <td class="muted code-text">${esc(p.salesNo || '—')}</td>
      <td class="num money">${money(p.goodsAmount)}</td>
      <td class="num money">${money(p.freight)}</td>
      <td class="num money strong">${money(p.totalAmount)}</td>
      <td class="num money">${money(p.paid)}</td>
      <td class="num money ${unpaid ? 'delta-minus' : 'muted'}">${money(unpaid)}</td>
      <td>${statusLabel('purchase', p.status)}</td>
    </tr>`;
  }).join('') : '<tr><td colspan="9" class="table-empty">还没有采购记录</td></tr>'}</tbody>
      </table></div>
      <div class="card-head" style="margin-top:8px"><div><h3 class="card-title">付款记录</h3><p class="card-sub">付给该供应商的所有流水</p></div><span class="badge">${payments.length} 笔 · ${money(ledger.paid)}</span></div>
      ${payments.length ? `<div class="table-wrap" style="max-height:32vh;overflow:auto"><table class="data-table">
        <thead><tr><th>日期</th><th>采购单</th><th class="num">金额</th><th>方式</th><th>备注</th><th>操作人</th></tr></thead>
        <tbody>${payments.map((p) => `<tr><td class="muted">${esc(p.date)}</td><td class="code-text">${esc(p.poNo)}</td><td class="num money">${money(p.amount)}</td><td>${esc(p.method || '—')}</td><td class="muted">${esc(p.note || '—')}</td><td class="muted">${esc(p.by || '—')}</td></tr>`).join('')}</tbody>
      </table></div>` : '<div class="report-note">还没有付款记录</div>'}
    </div>`,
    footer: `<button class="btn" data-action="close-modal" type="button">关闭</button>`,
  });
}

export async function openCustomerStatement(id) {
  if (store.slim) await store.ensureFull();
  const customer = store.state.customers.find((c) => c.id === id);
  if (!customer) return;
  const ledger = customerLedger(store.state, id);
  const sales = store.state.sales
    .filter((s) => s.customerId === id && s.status !== 'cancelled')
    .sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`));
  const returns = store.state.returnOrders || [];
  const refunds = customerRefunds(id);
  openModal({
    title: `客户详情 · ${customer.name}`,
    subtitle: `销售 ${ledger.salesCount} 张 · 销售合计 ${money(ledger.salesAmount)} · 已收 ${money(ledger.receivedAmount)} · 未收 ${money(ledger.unpaid)} · 余额 ${money(ledger.balance)}`,
    size: 'xl',
    body: `<div class="section-stack">
      ${customerInfoHTML(customer)}
      <div class="kpi-strip">
        <div class="kpi-cell"><div class="kpi-label">销售合计</div><div class="kpi-value">${money(ledger.salesAmount)}</div><div class="kpi-sub">${ledger.salesCount} 张销售单（净额）</div></div>
        <div class="kpi-cell"><div class="kpi-label">已收</div><div class="kpi-value green">${money(ledger.receivedAmount)}</div><div class="kpi-sub">收款流水</div></div>
        <div class="kpi-cell"><div class="kpi-label">未收</div><div class="kpi-value ${ledger.unpaid ? 'red' : ''}">${money(ledger.unpaid)}</div><div class="kpi-sub">订单待收</div></div>
        <div class="kpi-cell"><div class="kpi-label">客户余额</div><div class="kpi-value ${ledger.balance > 0.005 ? 'green' : (ledger.balance < -0.005 ? 'red' : '')}">${money(ledger.balance)}</div><div class="kpi-sub">正=预收，负=欠款</div></div>
      </div>
      <div class="report-note">鼠标悬停行看商品和退货单；点击单号进入销售单详情。</div>
      <div class="table-wrap" style="max-height:52vh;overflow:auto"><table class="data-table" id="customer-statement-table">
        <thead><tr><th>日期</th><th>销售单号</th><th class="num">商品</th><th class="num">客户运费</th><th class="num">订单金额</th><th class="num">已收</th><th class="num">未收</th><th class="num">退货</th><th>状态</th></tr></thead>
        <tbody>${sales.length ? sales.map((s) => {
    const total = Number(s.netAmount ?? s.totalAmount);
    const unpaid = Math.max(0, total - Number(s.received));
    const returnCount = returns.filter((r) => r.originalSaleId === s.id).length;
    return `<tr data-stmt-kind="sale" data-stmt-id="${esc(s.id)}" class="${s.status === 'returned' ? 'muted' : ''}">
      <td class="muted">${esc(s.date)}</td>
      <td><button class="link-btn code-text" data-action="view-sale" data-id="${esc(s.id)}" type="button">${esc(s.no)}</button></td>
      <td class="num money">${money(s.goodsAmount)}</td>
      <td class="num money">${money(s.freight)}</td>
      <td class="num money strong">${money(total)}</td>
      <td class="num money">${money(s.received)}</td>
      <td class="num money ${unpaid ? 'delta-minus' : 'muted'}">${money(unpaid)}</td>
      <td class="num">${returnCount || '—'}</td>
      <td>${statusLabel('sale', s.status)}</td>
    </tr>`;
  }).join('') : '<tr><td colspan="9" class="table-empty">还没有销售记录</td></tr>'}</tbody>
      </table></div>
      <div class="card-head" style="margin-top:8px"><div><h3 class="card-title">余额流水</h3><p class="card-sub">收款 / 退货 / 销售 / 现金退款</p></div><span class="badge ${ledger.balance > 0.005 ? 'green' : (ledger.balance < -0.005 ? 'red' : '')}">余额 ${money(ledger.balance)}</span></div>
      <div class="table-wrap" style="max-height:32vh;overflow:auto"><table class="data-table">
        <thead><tr><th>日期</th><th>类型</th><th>单据</th><th class="num">金额</th><th class="num">变动后余额</th><th>操作人</th></tr></thead>
        <tbody>${(ledger.entries || []).length ? ledger.entries.slice().reverse().map((e) => `<tr><td class="muted">${esc(e.date)}</td><td>${esc(e.type)}</td><td class="code-text">${esc(e.no || '')}</td><td class="num money ${e.amount > 0 ? 'delta-plus' : 'delta-minus'}">${e.amount > 0 ? '+' : ''}${money(e.amount)}</td><td class="num money ${e.balanceAfter > 0 ? 'delta-plus' : (e.balanceAfter < 0 ? 'delta-minus' : 'muted')}">${money(e.balanceAfter)}</td><td class="muted">${esc(e.by || '')}</td></tr>`).join('') : '<tr><td colspan="6" class="table-empty">暂无余额流水</td></tr>'}</tbody>
      </table></div>
      <div class="card-head" style="margin-top:8px"><div><h3 class="card-title">退款记录</h3><p class="card-sub">现金退款 / 收款单退款</p></div><span class="badge">${refunds.length} 笔 · ${money(refunds.reduce((sum, x) => sum + Number(x.amount || 0), 0))}</span></div>
      ${refunds.length ? `<div class="table-wrap" style="max-height:28vh;overflow:auto"><table class="data-table">
        <thead><tr><th>退款单号</th><th>日期</th><th class="num">金额</th><th>方式</th><th>来源</th><th>关联销售单</th><th>备注</th></tr></thead>
        <tbody>${refunds.map((x) => `<tr><td class="code-text">${esc(x.no || '—')}</td><td class="muted">${esc(x.date)}</td><td class="num money delta-minus">-${money(x.amount)}</td><td>${esc(x.method || '—')}</td><td>${esc(x.source)}</td><td class="code-text">${esc(x.saleNo || '—')}</td><td class="muted">${esc(x.note || '—')}</td></tr>`).join('')}</tbody>
      </table></div>` : '<div class="report-note">暂无退款记录</div>'}
    </div>`,
    footer: `<button class="btn" data-action="close-modal" type="button">关闭</button><button class="btn" data-action="export-customer-statement" type="button">${icon('download')} 导出 Excel</button>${ledger.balance > 0.005 ? `<button class="btn" data-action="view-customer-balance" data-id="${esc(customer.id)}" type="button">${icon('wallet', 14)} 余额明细</button>` : ''}`,
  });
}

/* ============================================================
   悬停速览：采购单 / 销售单 + 退货单
   ============================================================ */
const returnOrdersOfSale = (saleId) => (store.state.returnOrders || []).filter((r) => r.originalSaleId === saleId);
const lineRows = (lines, priceKey) => (lines || []).map((l) => `<tr><td>${esc(l.name)}</td><td class="num">${money(l[priceKey])}</td><td class="num">${qty(l.qty)}</td><td class="num">${money(l.amount ?? (l.qty * l[priceKey]))}</td></tr>`).join('');

function returnsSection(saleId, label = '关联退货单') {
  const rows = returnOrdersOfSale(saleId);
  return `<div class="hcard-section"><div class="hcard-title">${esc(label)}</div>
    ${rows.length ? rows.map((r) => `<div class="hcard-line"><span>${esc(r.no)}</span><strong>${money(Math.abs(Number(r.amount) || 0))} · ${esc(r.date)}${r.refundNo ? ` · 退款 ${esc(r.refundNo)}` : ''}</strong></div>
      <div class="hcard-line"><span>明细</span><strong class="hcard-address">${esc((r.items || []).map((i) => `${i.name}×${i.qty}`).join('、') || '仅退运费')}</strong></div>`).join('') : '<div class="muted">无关联退货单</div>'}
  </div>`;
}

function hoverHTML(kind, id) {
  if (kind === 'purchase') {
    const po = store.state.purchases.find((p) => p.id === id);
    if (!po) return '';
    return `<div class="hcard-head"><strong>${esc(po.no)}</strong><span class="badge ${po.status === 'cancelled' ? 'gray' : 'amber'}">${statusLabel('purchase', po.status)}</span></div>
      <div class="hcard-section"><div class="hcard-title">采购明细</div>
        <table class="hcard-table"><thead><tr><th>品名</th><th class="num">采购价</th><th class="num">数量</th><th class="num">金额</th></tr></thead><tbody>${lineRows(po.lines, 'cost') || '<tr><td colspan="4" class="muted">无商品</td></tr>'}</tbody></table>
        <div class="hcard-total"><span>商品 ${money(po.goodsAmount)}</span><span>运费 ${money(po.freight)}</span><span>合计 <strong>${money(po.totalAmount)}</strong></span></div>
        <div class="hcard-total"><span>已付 ${money(po.paid)}</span><span>未付 ${money(Math.max(0, po.totalAmount - po.paid))}</span></div>
      </div>
      ${returnsSection(po.salesId, '关联退货单（客户退货）')}
      <div class="hcard-foot"><span>供应商 ${esc(po.supplierName || '—')}</span><span>下单 ${esc(po.date)}</span>${po.salesNo ? `<span>关联 ${esc(po.salesNo)}</span>` : ''}</div>`;
  }
  const sale = store.state.sales.find((s) => s.id === id);
  if (!sale) return '';
  return `<div class="hcard-head"><strong>${esc(sale.no)}</strong><span class="badge blue">${statusLabel('sale', sale.status)}</span></div>
    <div class="hcard-section"><div class="hcard-title">销售明细</div>
      <table class="hcard-table"><thead><tr><th>品名</th><th class="num">单价</th><th class="num">数量</th><th class="num">金额</th></tr></thead><tbody>${lineRows(sale.lines, 'price') || '<tr><td colspan="4" class="muted">无商品</td></tr>'}</tbody></table>
      <div class="hcard-total"><span>商品 ${money(sale.goodsAmount)}</span><span>运费 ${money(sale.freight)}</span><span>合计 <strong>${money(sale.totalAmount)}</strong></span></div>
      <div class="hcard-total"><span>已收 ${money(sale.received)}</span><span>未收 ${money(Math.max(0, sale.totalAmount - sale.received))}</span></div>
    </div>
    ${returnsSection(sale.id)}
    <div class="hcard-foot"><span>客户 ${esc(sale.customerName || '—')}</span><span>下单 ${esc(sale.date)}</span></div>`;
}

let hoverTimer = null;
let hideTimer = null;
let hoverKey = '';

function closeStmtHover() {
  clearTimeout(hoverTimer);
  clearTimeout(hideTimer);
  hoverTimer = null;
  hideTimer = null;
  hoverKey = '';
  document.querySelector('#stmt-hover-card')?.remove();
}

function showStmtHover(row) {
  const kind = row.dataset.stmtKind;
  const id = row.dataset.stmtId;
  const html = hoverHTML(kind, id);
  if (!html) return;
  closeStmtHover();
  const card = document.createElement('div');
  card.id = 'stmt-hover-card';
  card.className = 'sale-hover-card';
  card.innerHTML = html;
  document.body.appendChild(card);
  card.addEventListener('mouseenter', () => { clearTimeout(hideTimer); hideTimer = null; });
  card.addEventListener('mouseleave', () => { clearTimeout(hideTimer); hideTimer = setTimeout(closeStmtHover, 2400); });
  const rect = row.getBoundingClientRect();
  const width = card.offsetWidth;
  const height = card.offsetHeight;
  let left = rect.right + 12;
  if (left + width > window.innerWidth - 8) left = Math.max(8, rect.left - width - 12);
  let top = Math.min(rect.top, window.innerHeight - height - 12);
  top = Math.max(8, top);
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
}

document.addEventListener('mouseover', (event) => {
  const row = event.target.closest('tr[data-stmt-kind]');
  if (!row) return;
  const key = `${row.dataset.stmtKind}-${row.dataset.stmtId}`;
  if (key === hoverKey) { clearTimeout(hideTimer); hideTimer = null; return; }
  // 卡片已显示时，斜着经过别的行不要立刻关
  if (document.querySelector('#stmt-hover-card')) {
    clearTimeout(hoverTimer);
    clearTimeout(hideTimer);
    hideTimer = setTimeout(closeStmtHover, 2400);
    return;
  }
  closeStmtHover();
  hoverKey = key;
  const target = row;
  hoverTimer = setTimeout(() => showStmtHover(target), 450);
});

document.addEventListener('mouseout', (event) => {
  const row = event.target.closest('tr[data-stmt-kind]');
  if (!row) return;
  const next = event.relatedTarget?.closest?.('tr[data-stmt-kind]');
  if (next === row) return;
  clearTimeout(hoverTimer);
  if (!document.querySelector('#stmt-hover-card')) { hoverKey = ''; return; }
  clearTimeout(hideTimer);
  hideTimer = setTimeout(closeStmtHover, 2400);
});

document.addEventListener('scroll', closeStmtHover, true);
document.addEventListener('click', (event) => {
  if (!event.target.closest('#stmt-hover-card')) closeStmtHover();
}, true);

function exportCustomerStatementExcel() {
  const modal = document.querySelector('.modal');
  if (!modal) return;
  const title = modal.querySelector('.modal-head h2')?.innerText || '客户对账单';
  const tables = [...modal.querySelectorAll('table')];
  if (!tables.length) { toast('没有可导出的数据', 'warn'); return; }
  const html = `<html><head><meta charset="utf-8"><style>table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 6px;font-size:12px}th{background:#eef7f2}</style></head><body><h2>${title}</h2>${tables.map((t) => t.outerHTML).join('<br/>')}</body></html>`;
  const blob = new Blob(['\ufeff', html], { type: 'application/vnd.ms-excel' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${title.replace(/[\\/:*?"<>|]/g, '_')}.xls`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

registerActions({
  'export-customer-statement': () => exportCustomerStatementExcel(),
  'view-supplier-statement': (el) => openSupplierStatement(el.dataset.id),
  'view-customer-statement': (el) => openCustomerStatement(el.dataset.id),
});

document.addEventListener('dblclick', (event) => {
  if (event.target.closest('button, a, input, select')) return;
  const customerRow = event.target.closest('#ledger-customer-table tbody tr[data-id]');
  if (customerRow) { openCustomerStatement(customerRow.dataset.id); return; }
  const supplierRow = event.target.closest('#ledger-supplier-table tbody tr[data-id]');
  if (supplierRow) { openSupplierStatement(supplierRow.dataset.id); return; }
  const purchaseRow = event.target.closest('#supplier-statement-table tbody tr[data-stmt-kind]');
  if (purchaseRow) {
    purchaseRow.querySelector('[data-action="view-purchase"]')?.click();
    return;
  }
  const saleRow = event.target.closest('#customer-statement-table tbody tr[data-stmt-kind]');
  if (saleRow) saleRow.querySelector('[data-action="view-sale"]')?.click();
});
