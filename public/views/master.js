import { PRODUCT_CATEGORIES, customerLedger, supplierLedger } from '../shared/domain.mjs';
import { store } from '../store.js';
import { openCustomerStatement, openSupplierStatement } from './ledger.js';
import { applyFilters, filterBarHTML, getFilterState, inRange, matchKeyword, renderChips, setFilter } from '../filters.js';
import {
  appHooks, confirmDialog, emptyState, esc, formValues, icon, money, pct,
  registerActions, registerForms, setFormError, toast, openModal, closeModal,
} from '../ui.js';

function supplierName(id) {
  return store.state.suppliers.find((s) => s.id === id)?.name || '未设置供应商';
}

function statusOptions() {
  return [{ value: 'active', label: '在售 / 合作中' }, { value: 'inactive', label: '已停用' }];
}
function supplierOptions() {
  return store.state.suppliers.map((s) => ({ value: s.id, label: `${s.code} · ${s.name}` }));
}
function productFilterFields() {
  return [
    { key: 'category', label: '分类', type: 'select', options: PRODUCT_CATEGORIES.map((c) => ({ value: c, label: c })) },
    { key: 'supplier', label: '供应商', type: 'select', options: supplierOptions() },
    { key: 'costMin', label: '成本≥', type: 'number', placeholder: '0' },
    { key: 'costMax', label: '成本≤', type: 'number', placeholder: '不限' },
  ];
}
function supplierFilterFields() {
  return [
    { key: 'payStatus', label: '付款状态', type: 'select', options: [{ value: 'unpaid', label: '有未付' }, { value: 'clear', label: '已付清' }] },
    { key: 'amountMin', label: '采购≥', type: 'number', placeholder: '0' },
    { key: 'amountMax', label: '采购≤', type: 'number', placeholder: '不限' },
    { key: 'countMin', label: '单数≥', type: 'number', placeholder: '0' },
  ];
}
function customerFilterFields() {
  return [
    { key: 'payStatus', label: '收款状态', type: 'select', options: [{ value: 'unpaid', label: '有未收' }, { value: 'clear', label: '已收清' }] },
    { key: 'balanceType', label: '余额', type: 'select', options: [{ value: 'prepaid', label: '预收' }, { value: 'debt', label: '欠款' }, { value: 'zero', label: '清零' }] },
    { key: 'salesMin', label: '销售≥', type: 'number', placeholder: '0' },
    { key: 'salesMax', label: '销售≤', type: 'number', placeholder: '不限' },
  ];
}

/* ---------- 资料页共用：状态页签 + 底部批量栏 ---------- */
function masterTabsHTML(table, labels, counts) {
  const current = getFilterState(table)?.status || '';
  return `<div class="sp-tabs" id="${esc(table)}-tabs">${labels.map(([value, label]) => `<button class="status-tab ${current === value ? 'active' : ''}" data-action="master-tab" data-table="${esc(table)}" data-status="${esc(value)}" type="button">${label}<span>${counts[value] || 0}</span></button>`).join('')}</div>`;
}

function syncMasterTabs(table) {
  const current = getFilterState(table)?.status || '';
  document.querySelectorAll(`[data-action="master-tab"][data-table="${table}"]`).forEach((el) => {
    el.classList.toggle('active', (el.dataset.status || '') === current);
  });
}

function masterBatchBarHTML(kind, table, noun) {
  return `<div class="batch-bar" id="${kind}-batch-bar" hidden>
    <span class="batch-info" id="${kind}-batch-info">已选 <b>0</b> 个${noun}</span>
    <button class="btn sm" data-action="${kind}-batch-toggle" data-active="1" type="button">批量启用</button>
    <button class="btn sm" data-action="${kind}-batch-toggle" data-active="0" type="button">批量停用</button>
    <button class="btn sm danger" data-action="${kind}-batch-delete" type="button">批量删除</button>
    <button class="btn sm ghost" data-action="clear-row-selection" data-table="${table}" type="button">清空选择</button>
  </div>`;
}

export function applyProductFilters() {
  if (!document.querySelector('#product-table')) return;
  const fields = productFilterFields();
  applyFilters('product-table', {
    rowSelector: 'tbody tr[data-search]',
    matcher: (row, s) => matchKeyword(row, s.keyword)
      && (!s.category || row.dataset.category === s.category)
      && (!s.supplier || row.dataset.supplier === s.supplier)
      && (!s.status || row.dataset.active === s.status)
      && inRange(row.dataset.cost, s.costMin, s.costMax),
    countEl: '#product-count',
    emptyEl: '#product-empty',
    noun: '个商品',
  });
  renderChips('product-table', fields);
  updateMasterBatchBar('product');
}

export function applySupplierFilters() {
  if (!document.querySelector('#supplier-table')) return;
  const fields = supplierFilterFields();
  applyFilters('supplier-table', {
    rowSelector: 'tbody tr[data-search]',
    matcher: (row, s) => matchKeyword(row, s.keyword)
      && (!s.status || row.dataset.active === s.status)
      && (!s.payStatus || (s.payStatus === 'unpaid' ? Number(row.dataset.unpaid) > 0.005 : Number(row.dataset.unpaid) <= 0.005))
      && inRange(row.dataset.amount, s.amountMin, s.amountMax)
      && inRange(row.dataset.count, s.countMin, ''),
    countEl: '#supplier-count',
    emptyEl: '#supplier-empty',
    noun: '家供应商',
  });
  renderChips('supplier-table', fields);
  updateMasterBatchBar('supplier');
}

export function applyCustomerFilters() {
  if (!document.querySelector('#customer-table')) return;
  const fields = customerFilterFields();
  applyFilters('customer-table', {
    rowSelector: 'tbody tr[data-search]',
    matcher: (row, s) => matchKeyword(row, s.keyword)
      && (!s.status || row.dataset.active === s.status)
      && (!s.payStatus || (s.payStatus === 'unpaid' ? Number(row.dataset.unpaid) > 0.005 : Number(row.dataset.unpaid) <= 0.005))
      && (!s.balanceType || (s.balanceType === 'prepaid' ? Number(row.dataset.balance) > 0.005
        : s.balanceType === 'debt' ? Number(row.dataset.balance) < -0.005
          : Math.abs(Number(row.dataset.balance)) <= 0.005))
      && inRange(row.dataset.sales, s.salesMin, s.salesMax),
    countEl: '#customer-count',
    emptyEl: '#customer-empty',
    noun: '家客户',
  });
  renderChips('customer-table', fields);
  updateMasterBatchBar('customer');
}

/* ============================================================
   商品库
   ============================================================ */
export function renderProducts() {
  const products = [...store.state.products].sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return a.code.localeCompare(b.code, 'zh-CN');
  });
  const active = products.filter((p) => p.active).length;
  const inactive = products.length - active;
  const giftCount = products.filter((p) => p.category === '礼盒' && p.active).length;
  const supplierCount = store.state.suppliers.filter((s) => s.active).length;
  const tabs = masterTabsHTML('product-table', [['', '全部'], ['active', '在售'], ['inactive', '已停用']], { '': products.length, active, inactive });
  return `<div class="section-stack sp-page">
    <div class="sp-head">
      <div class="sp-head-text"><h2>商品</h2><p>礼盒、单品、包装的统一编码和价格</p></div>
      <div class="sp-head-actions">
        <button class="btn" data-action="import-products" type="button">${icon('upload')} 导入</button>
        <button class="btn" data-action="export-products" type="button">${icon('download')} 导出</button>
        <button class="btn primary" data-action="new-product" type="button">${icon('plus')} 新增商品</button>
      </div>
    </div>

    <div class="sp-money">
      <div class="sp-money-cell"><span class="sp-money-k">商品总数</span><span class="sp-money-v">${products.length} <em>个</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">在售</span><span class="sp-money-v">${active} <em>个</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">礼盒</span><span class="sp-money-v">${giftCount} <em>个</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">合作供应商</span><span class="sp-money-v">${supplierCount} <em>家</em></span></div>
      <div class="sp-money-note">共 ${products.length} 个商品 · 停用 ${inactive} 个</div>
    </div>

    <div class="sp-workbar">${tabs}</div>

    <div class="sp-filter">${filterBarHTML('product-table', productFilterFields(), { searchPlaceholder: '商品名称 / 编码 / 规格' })}</div>

    <section class="sp-card">
      <div class="sp-card-top">
        <span class="sp-card-meta" id="product-count">共 ${products.length} 个商品</span>
        <span class="sp-card-meta sp-dim">勾选后可在底部批量停用 / 删除</span>
      </div>
      ${products.length ? `<div class="table-wrap master-table-wrap"><table class="data-table metric-table table-dense sp-table" id="product-table">
        <colgroup><col style="width:34px"><col style="width:260px"><col style="width:96px"><col style="width:180px"><col><col style="width:110px"><col style="width:110px"><col style="width:90px"><col style="width:96px"><col style="width:88px"></colgroup>
        <thead><tr><th class="col-check sp-fix-1"><input type="checkbox" id="product-select-all" /></th><th class="sp-fix-2">编码 / 品名</th><th>分类</th><th>供应商</th><th>备注</th><th class="num">采购价</th><th class="num">销售价</th><th class="num">毛利</th><th>状态</th><th class="col-ops sp-fix-end"></th></tr></thead>
        <tbody>${products.map((p) => {
          const margin = p.salePrice > 0 ? (p.salePrice - p.costPrice) / p.salePrice : 0;
          return `<tr data-id="${esc(p.id)}" data-search="${esc(`${p.code} ${p.name} ${p.spec} ${supplierName(p.supplierId)}`.toLowerCase())}" data-category="${esc(p.category)}" data-supplier="${esc(p.supplierId || '')}" data-active="${p.active ? 'active' : 'inactive'}" data-cost="${Number(p.costPrice) || 0}">
            <td class="col-check sp-fix-1"><input type="checkbox" class="product-select" data-id="${esc(p.id)}" /></td>
            <td class="sp-fix-2"><div class="cell-title">${esc(p.name)}</div><div class="cell-sub code-text">${esc(p.code)}${p.spec ? ` · ${esc(p.spec)}` : ''}</div></td>
            <td><span class="badge ${p.category === '礼盒' ? 'amber' : p.category === '包装' ? 'gray' : 'blue'}">${esc(p.category)}</span></td>
            <td class="sp-cust">${esc(supplierName(p.supplierId))}</td>
            <td class="muted" title="${esc(p.note || '')}">${esc(p.note || '—')}</td>
            <td class="num sp-amount">${money(p.costPrice)}</td>
            <td class="num sp-amount">${money(p.salePrice)}</td>
            <td class="num ${margin >= 0 ? 'delta-plus' : 'delta-minus'}">${pct(margin)}</td>
            <td><span class="badge ${p.active ? 'green' : 'gray'} dot">${p.active ? '在售' : '已停用'}</span></td>
            <td class="col-ops sp-fix-end"><div class="sp-ops">
              <button class="sp-op" data-action="product-price-history" data-id="${esc(p.id)}" type="button" title="价格历史">${icon('chart')}</button>
              <button class="sp-op" data-action="edit-product" data-id="${esc(p.id)}" type="button" title="编辑">${icon('edit')}</button>
              <button class="sp-op" data-action="toggle-product" data-id="${esc(p.id)}" type="button" title="${p.active ? '停用' : '启用'}">${icon(p.active ? 'minus' : 'check')}</button>
              <button class="sp-op" data-action="delete-product" data-id="${esc(p.id)}" type="button" title="删除">${icon('trash')}</button>
            </div></td>
          </tr>`;
        }).join('')}
        <tr id="product-empty" hidden><td colspan="10" class="table-empty">没有匹配的商品</td></tr>
        </tbody></table></div>` : emptyState('box', '还没有商品', '先把常卖的食品礼盒、单品和包装建进来，开单时按编码带出价格。', `<button class="btn primary" data-action="new-product" type="button">${icon('plus')} 新增商品</button>`)}
      ${masterBatchBarHTML('product', 'product-table', '商品')}
    </section>
  </div>`;
}

export function productFormHTML(product) {
  const isEdit = Boolean(product);
  const suppliers = store.state.suppliers.filter((s) => s.active || s.id === product?.supplierId);
  return `<form id="product-form" data-form="product" data-id="${isEdit ? esc(product.id) : ''}">
    <div class="form-grid cols-2">
      <div class="field"><label>商品编码</label><input name="code" value="${esc(product?.code || '')}" placeholder="留空自动生成，如 SP001" maxlength="60" /><span class="hint">开单时输入编码快速带出商品</span></div>
      <div class="field"><label>商品名称 <span style="color:var(--danger)">*</span></label><input name="name" value="${esc(product?.name || '')}" placeholder="例如：新春坚果礼盒" maxlength="120" required /></div>
      <div class="field"><label>分类</label><select name="category">${PRODUCT_CATEGORIES.map((c) => `<option ${product?.category === c ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
      <div class="field"><label>规格</label><input name="spec" value="${esc(product?.spec || '')}" placeholder="例如：8 件套 / 1.5kg" maxlength="100" /></div>
      <div class="field"><label>单位</label><input name="unit" value="${esc(product?.unit || '盒')}" placeholder="盒 / 箱 / 套" maxlength="20" /></div>
      <div class="field"><label>默认供应商</label><select name="supplierId"><option value="">未设置</option>${suppliers.map((s) => `<option value="${esc(s.id)}" ${product?.supplierId === s.id ? 'selected' : ''}>${esc(s.code)} · ${esc(s.name)}</option>`).join('')}</select></div>
      <div class="field"><label>采购/成本价</label><input name="costPrice" type="number" min="0" step="0.01" value="${Number(product?.costPrice ?? 0).toFixed(2)}" /></div>
      <div class="field"><label>销售价</label><input name="salePrice" type="number" min="0" step="0.01" value="${Number(product?.salePrice ?? 0).toFixed(2)}" /></div>
      <div class="field span-all"><label>备注</label><input name="note" value="${esc(product?.note || '')}" placeholder="口味、包装、起订量等" maxlength="300" /></div>
      ${isEdit ? `<div class="field span-all"><label class="checkbox-line"><input type="checkbox" name="active" ${product.active ? 'checked' : ''} /> 在售（停用后不能开新单）</label></div>` : ''}
    </div>
    <div class="form-error" hidden></div>
  </form>`;
}

export function openProductForm(id = '', onSaved = null) {
  const product = store.state.products.find((p) => p.id === id);
  openModal({
    title: product ? '编辑商品' : '新增商品',
    subtitle: '商品编码用于开单和采购，不需要条码',
    size: 'lg',
    body: productFormHTML(product),
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="product-form">${icon('check')} 保存商品</button>`,
  });
  window.__productOnSaved = onSaved;
}

/* ============================================================
   供应商
   ============================================================ */
export function renderSuppliers() {
  const rows = [...store.state.suppliers].sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return a.code.localeCompare(b.code, 'zh-CN');
  });
  const ledgers = new Map(rows.map((s) => [s.id, supplierLedger(store.state, s.id)]));
  const totalAmount = [...ledgers.values()].reduce((sum, l) => sum + l.purchaseAmount, 0);
  const totalPaid = [...ledgers.values()].reduce((sum, l) => sum + l.paid, 0);
  const totalUnpaid = [...ledgers.values()].reduce((sum, l) => sum + l.unpaid, 0);
  const active = rows.filter((s) => s.active).length;
  const inactive = rows.length - active;
  const tabs = masterTabsHTML('supplier-table', [['', '全部'], ['active', '合作中'], ['inactive', '已停用']], { '': rows.length, active, inactive });
  return `<div class="section-stack sp-page">
    <div class="sp-head">
      <div class="sp-head-text"><h2>供应商</h2><p>礼盒厂家与食品供应商</p></div>
      <div class="sp-head-actions">
        <button class="btn" data-action="import-suppliers" type="button">${icon('upload')} 导入</button>
        <button class="btn" data-action="export-suppliers" type="button">${icon('download')} 导出</button>
        <button class="btn primary" data-action="new-supplier" type="button">${icon('plus')} 新增供应商</button>
      </div>
    </div>

    <div class="sp-money">
      <div class="sp-money-cell"><span class="sp-money-k">合作供应商</span><span class="sp-money-v">${active} <em>家</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">采购合计</span><span class="sp-money-v">${money(totalAmount)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">已付合计</span><span class="sp-money-v">${money(totalPaid)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">未付合计</span><span class="sp-money-v ${totalUnpaid ? 'is-due' : 'is-zero'}">${money(totalUnpaid)}</span></div>
      <div class="sp-money-note">共 ${rows.length} 家供应商</div>
    </div>

    <div class="sp-workbar">${tabs}</div>

    <div class="sp-filter">${filterBarHTML('supplier-table', supplierFilterFields(), { searchPlaceholder: '供应商名称 / 编码 / 联系人 / 电话' })}</div>

    <section class="sp-card">
      <div class="sp-card-top">
        <span class="sp-card-meta" id="supplier-count">共 ${rows.length} 家供应商</span>
        <span class="sp-card-meta sp-dim">勾选后可在底部批量停用 / 删除</span>
      </div>
      ${rows.length ? `<div class="table-wrap master-table-wrap"><table class="data-table metric-table table-dense sp-table" id="supplier-table">
        <colgroup><col style="width:34px"><col style="width:240px"><col><col style="width:120px"><col style="width:80px"><col style="width:110px"><col style="width:110px"><col style="width:110px"><col style="width:90px"><col style="width:90px"><col style="width:88px"></colgroup>
        <thead><tr><th class="col-check sp-fix-1"><input type="checkbox" id="supplier-select-all" /></th><th class="sp-fix-2">编码 / 名称</th><th>联系人</th><th>电话</th><th class="num">采购单</th><th class="num">采购合计</th><th class="num">已付</th><th class="num">未付</th><th class="num">供货商品</th><th>状态</th><th class="col-ops sp-fix-end"></th></tr></thead>
        <tbody>${rows.map((s) => {
          const count = store.state.products.filter((p) => p.supplierId === s.id).length;
          const l = ledgers.get(s.id);
          return `<tr data-id="${esc(s.id)}" data-search="${esc(`${s.code} ${s.name} ${s.contact} ${s.phone}`.toLowerCase())}" data-active="${s.active ? 'active' : 'inactive'}" data-amount="${l.purchaseAmount}" data-paid="${l.paid}" data-unpaid="${l.unpaid}" data-count="${l.purchaseCount}">
            <td class="col-check sp-fix-1"><input type="checkbox" class="supplier-select" data-id="${esc(s.id)}" /></td>
            <td class="sp-fix-2"><button class="link-btn" data-action="view-supplier-statement" data-id="${esc(s.id)}" type="button"><span class="cell-title">${esc(s.name)}</span></button><div class="cell-sub code-text">${esc(s.code)}</div></td>
            <td>${esc(s.contact) || '—'}</td><td class="mono">${esc(s.phone) || '—'}</td>
            <td class="num">${l.purchaseCount}</td>
            <td class="num sp-amount">${money(l.purchaseAmount)}</td>
            <td class="num sp-paid">${money(l.paid)}</td>
            <td class="num ${l.unpaid ? 'sp-unpaid-none' : 'sp-paid'}">${money(l.unpaid)}</td>
            <td class="num">${count}</td><td><span class="badge ${s.active ? 'green' : 'gray'} dot">${s.active ? '合作中' : '已停用'}</span></td>
            <td class="col-ops sp-fix-end"><div class="sp-ops">
              <button class="sp-op" data-action="view-supplier-statement" data-id="${esc(s.id)}" type="button" title="采购记录">${icon('file')}</button>
              <button class="sp-op" data-action="edit-supplier" data-id="${esc(s.id)}" type="button" title="编辑">${icon('edit')}</button>
              <button class="sp-op" data-action="toggle-supplier" data-id="${esc(s.id)}" type="button" title="${s.active ? '停用' : '启用'}">${icon(s.active ? 'minus' : 'check')}</button>
              <button class="sp-op" data-action="delete-supplier" data-id="${esc(s.id)}" type="button" title="删除">${icon('trash')}</button>
            </div></td>
          </tr>`;
        }).join('')}<tr id="supplier-empty" hidden><td colspan="11" class="table-empty">没有匹配的供应商</td></tr></tbody></table></div>` : emptyState('truck', '还没有供应商', '先把供货的礼盒厂家/食品供应商建进来，采购单会用到。', `<button class="btn primary" data-action="new-supplier" type="button">${icon('plus')} 新增供应商</button>`)}
      ${masterBatchBarHTML('supplier', 'supplier-table', '供应商')}
    </section>
  </div>`;
}

export function supplierFormHTML(row) {
  const isEdit = Boolean(row);
  return `<form id="supplier-form" data-form="supplier" data-id="${isEdit ? esc(row.id) : ''}">
    <div class="form-grid cols-2">
      <div class="field"><label>供应商编码</label><input name="code" value="${esc(row?.code || '')}" placeholder="留空自动生成" maxlength="40" /></div>
      <div class="field"><label>供应商名称 <span style="color:var(--danger)">*</span></label><input name="name" value="${esc(row?.name || '')}" placeholder="例如：杭州某某食品厂" maxlength="120" required /></div>
      <div class="field"><label>联系人</label><input name="contact" value="${esc(row?.contact || '')}" maxlength="60" /></div>
      <div class="field"><label>电话</label><input name="phone" value="${esc(row?.phone || '')}" maxlength="40" /></div>
      <div class="field"><label>结算方式</label><select name="settleType"><option value="现结" ${!row || row.settleType === '现结' ? 'selected' : ''}>现结</option><option value="月结" ${row?.settleType === '月结' ? 'selected' : ''}>月结</option><option value="预付" ${row?.settleType === '预付' ? 'selected' : ''}>预付</option></select></div>
      <div class="field"><label>账期天数</label><input name="accountDays" type="number" min="0" step="1" value="${row?.accountDays || 0}" /></div>
      <div class="field"><label>交期</label><input name="leadTime" value="${esc(row?.leadTime || '')}" placeholder="例如 3-5 天" maxlength="60" /></div>
      <div class="field span-all"><label>地址</label><input name="address" value="${esc(row?.address || '')}" maxlength="160" /></div>
      <div class="field span-all"><label>备注</label><input name="note" value="${esc(row?.note || '')}" placeholder="账期、起订量、发货方式等" maxlength="300" /></div>
      ${isEdit ? `<div class="field span-all"><label class="checkbox-line"><input type="checkbox" name="active" ${row.active ? 'checked' : ''} /> 合作中</label></div>` : ''}
    </div><div class="form-error" hidden></div>
  </form>`;
}

export function openSupplierForm(id = '', onSaved = null) {
  const row = store.state.suppliers.find((s) => s.id === id);
  openModal({
    title: row ? '编辑供应商' : '新增供应商',
    subtitle: '供应商资料会在采购单和商品资料中复用',
    body: supplierFormHTML(row),
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="supplier-form">${icon('check')} 保存供应商</button>`,
  });
  window.__supplierOnSaved = onSaved;
}

/* ============================================================
   客户
   ============================================================ */
export function renderCustomers() {
  const rows = [...store.state.customers].sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return a.code.localeCompare(b.code, 'zh-CN');
  });
  const ledgers = new Map(rows.map((c) => [c.id, customerLedger(store.state, c.id)]));
  const totalSales = [...ledgers.values()].reduce((sum, l) => sum + l.salesAmount, 0);
  const totalPaid = [...ledgers.values()].reduce((sum, l) => sum + l.receivedAmount, 0);
  const totalUnpaid = [...ledgers.values()].reduce((sum, l) => sum + l.unpaid, 0);
  const active = rows.filter((c) => c.active).length;
  const inactive = rows.length - active;
  const tabs = masterTabsHTML('customer-table', [['', '全部'], ['active', '合作中'], ['inactive', '已停用']], { '': rows.length, active, inactive });
  return `<div class="section-stack sp-page">
    <div class="sp-head">
      <div class="sp-head-text"><h2>客户</h2><p>客户资料与余额总账</p></div>
      <div class="sp-head-actions">
        <button class="btn" data-action="import-customers" type="button">${icon('upload')} 导入</button>
        <button class="btn" data-action="export-customers" type="button">${icon('download')} 导出</button>
        <button class="btn primary" data-action="new-customer" type="button">${icon('plus')} 新增客户</button>
      </div>
    </div>

    <div class="sp-money">
      <div class="sp-money-cell"><span class="sp-money-k">合作客户</span><span class="sp-money-v">${active} <em>家</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">销售合计</span><span class="sp-money-v">${money(totalSales)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">已收合计</span><span class="sp-money-v">${money(totalPaid)}</span></div>
      <div class="sp-money-cell"><span class="sp-money-k">未收合计</span><span class="sp-money-v ${totalUnpaid ? 'is-due' : 'is-zero'}">${money(totalUnpaid)}</span></div>
      <div class="sp-money-note">共 ${rows.length} 家客户</div>
    </div>

    <div class="sp-workbar">${tabs}</div>

    <div class="sp-filter">${filterBarHTML('customer-table', customerFilterFields(), { searchPlaceholder: '客户名称 / 编码 / 联系人 / 电话' })}</div>

    <section class="sp-card">
      <div class="sp-card-top">
        <span class="sp-card-meta" id="customer-count">共 ${rows.length} 家客户</span>
        <span class="sp-card-meta sp-dim">勾选后可在底部批量停用 / 删除</span>
      </div>
      ${rows.length ? `<div class="table-wrap master-table-wrap"><table class="data-table metric-table table-dense sp-table" id="customer-table">
        <colgroup><col style="width:34px"><col style="width:240px"><col><col style="width:120px"><col style="width:80px"><col style="width:110px"><col style="width:110px"><col style="width:110px"><col style="width:100px"><col style="width:110px"><col style="width:90px"><col style="width:88px"></colgroup>
        <thead><tr><th class="col-check sp-fix-1"><input type="checkbox" id="customer-select-all" /></th><th class="sp-fix-2">编码 / 客户</th><th>联系人</th><th>电话</th><th class="num">销售单</th><th class="num">销售合计</th><th class="num">已收</th><th class="num">未收</th><th class="num">退货</th><th class="num">客户余额</th><th>状态</th><th class="col-ops sp-fix-end"></th></tr></thead>
        <tbody>${rows.map((c) => {
          const ledger = ledgers.get(c.id);
          const balance = ledger.balance;
          const tone = balance > 0.005 ? 'delta-plus' : (balance < -0.005 ? 'delta-minus' : 'muted');
          return `<tr data-id="${esc(c.id)}" data-search="${esc(`${c.code} ${c.name} ${c.contact} ${c.phone}`.toLowerCase())}" data-active="${c.active ? 'active' : 'inactive'}" data-sales="${ledger.salesAmount}" data-paid="${ledger.receivedAmount}" data-unpaid="${ledger.unpaid}" data-balance="${balance}" data-returns="${ledger.returnedAmount}" data-count="${ledger.salesCount}">
            <td class="col-check sp-fix-1"><input type="checkbox" class="customer-select" data-id="${esc(c.id)}" /></td>
            <td class="sp-fix-2"><button class="link-btn" data-action="view-customer-statement" data-id="${esc(c.id)}" type="button"><span class="cell-title">${esc(c.name)}</span></button><div class="cell-sub code-text">${esc(c.code)}</div></td>
            <td>${esc(c.contact) || '—'}</td><td class="mono">${esc(c.phone) || '—'}</td>
            <td class="num">${ledger.salesCount}</td>
            <td class="num sp-amount">${money(ledger.salesAmount)}</td>
            <td class="num sp-paid">${money(ledger.receivedAmount)}</td>
            <td class="num ${ledger.unpaid ? 'sp-unpaid-none' : 'sp-paid'}">${money(ledger.unpaid)}</td>
            <td class="num ${ledger.returnedAmount ? 'sp-unpaid-none' : 'sp-paid'}">${ledger.returnedAmount ? money(ledger.returnedAmount) : '—'}</td>
            <td class="num"><button class="link-btn" data-action="view-customer-balance" data-id="${esc(c.id)}" type="button" title="查看余额明细"><span class="strong ${tone}">${money(balance)}</span></button></td>
            <td><span class="badge ${c.active ? 'green' : 'gray'} dot">${c.active ? '合作中' : '已停用'}</span></td>
            <td class="col-ops sp-fix-end"><div class="sp-ops">
              <button class="sp-op" data-action="view-customer-statement" data-id="${esc(c.id)}" type="button" title="客户详情">${icon('file')}</button>
              <button class="sp-op" data-action="view-customer-balance" data-id="${esc(c.id)}" type="button" title="余额明细">${icon('wallet')}</button>
              <button class="sp-op" data-action="edit-customer" data-id="${esc(c.id)}" type="button" title="编辑">${icon('edit')}</button>
              <button class="sp-op" data-action="toggle-customer" data-id="${esc(c.id)}" type="button" title="${c.active ? '停用' : '启用'}">${icon(c.active ? 'minus' : 'check')}</button>
              <button class="sp-op" data-action="delete-customer" data-id="${esc(c.id)}" type="button" title="删除">${icon('trash')}</button>
            </div></td>
          </tr>`;
        }).join('')}<tr id="customer-empty" hidden><td colspan="12" class="table-empty">没有匹配的客户</td></tr></tbody></table></div>` : emptyState('users', '还没有客户', '建立客户资料后，开销售单可以自动带出联系人和收货地址。', `<button class="btn primary" data-action="new-customer" type="button">${icon('plus')} 新增客户</button>`)}
      ${masterBatchBarHTML('customer', 'customer-table', '客户')}
    </section>
  </div>`;
}

export function customerFormHTML(row) {
  const isEdit = Boolean(row);
  return `<form id="customer-form" data-form="customer" data-id="${isEdit ? esc(row.id) : ''}">
    <div class="form-grid cols-2">
      <div class="field"><label>客户编码</label><input name="code" value="${esc(row?.code || '')}" placeholder="留空自动生成" maxlength="40" /></div>
      <div class="field"><label>客户名称 <span style="color:var(--danger)">*</span></label><input name="name" value="${esc(row?.name || '')}" placeholder="公司或个人名称" maxlength="120" required /></div>
      <div class="field"><label>联系人</label><input name="contact" value="${esc(row?.contact || '')}" maxlength="60" /></div>
      <div class="field"><label>电话</label><input name="phone" value="${esc(row?.phone || '')}" maxlength="40" /></div>
      <div class="field"><label>客户类型</label><input name="type" value="${esc(row?.type || '终端客户')}" placeholder="终端客户 / 渠道 / 企业" maxlength="40" /></div>
      <div class="field"><label>结算方式</label><select name="settleType"><option value="现结" ${!row || row.settleType === '现结' ? 'selected' : ''}>现结</option><option value="月结" ${row?.settleType === '月结' ? 'selected' : ''}>月结</option><option value="预付" ${row?.settleType === '预付' ? 'selected' : ''}>预付</option></select></div>
      <div class="field"><label>授信额度</label><input name="creditLimit" type="number" min="0" step="0.01" value="${row?.creditLimit || 0}" /><span class="hint">0=不启用授信提醒</span></div>
      <div class="field"><label>账期天数</label><input name="creditDays" type="number" min="0" step="1" value="${row?.creditDays || 0}" /><span class="hint">用于逾期提醒</span></div>
      <div class="field"><label>协议折扣（%）</label><input name="discount" type="number" min="0" max="100" step="0.1" value="${row?.discount || 0}" /><span class="hint">开单时按商品销售价自动打折，0=不打折</span></div>
      <div class="field span-all"><label>默认收货地址</label><input name="address" value="${esc(row?.address || '')}" placeholder="省市区、街道、门牌号" maxlength="160" /></div>
      <div class="field span-all"><label>备注</label><input name="note" value="${esc(row?.note || '')}" placeholder="开票信息、特殊要求等" maxlength="300" /></div>
      ${isEdit ? `<div class="field span-all"><label class="checkbox-line"><input type="checkbox" name="active" ${row.active ? 'checked' : ''} /> 合作中</label></div>` : ''}
    </div><div class="form-error" hidden></div>
  </form>`;
}

export function openCustomerForm(id = '', onSaved = null) {
  const row = store.state.customers.find((c) => c.id === id);
  openModal({
    title: row ? '编辑客户' : '新增客户',
    subtitle: '客户资料会在销售单中复用',
    body: customerFormHTML(row),
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="customer-form">${icon('check')} 保存客户</button>`,
  });
  window.__customerOnSaved = onSaved;
}

function balanceTone(v) {
  return v > 0.005 ? 'delta-plus' : (v < -0.005 ? 'delta-minus' : 'muted');
}

function customerBalanceModalHTML(c) {
  const ledger = customerLedger(store.state, c.id);
  const d = ledger.balanceDetail;
  const rows = ledger.entries || [];
  return `<div class="customer-balance">
    <div class="kpi-strip">
      <div class="kpi-cell"><div class="kpi-label">收款合计</div><div class="kpi-value">${money(d.receipts)}</div></div>
      <div class="kpi-cell"><div class="kpi-label">退货合计</div><div class="kpi-value">${money(d.returns)}</div></div>
      <div class="kpi-cell"><div class="kpi-label">销售合计</div><div class="kpi-value">${money(d.sales)}</div></div>
      <div class="kpi-cell"><div class="kpi-label">现金退款</div><div class="kpi-value">${money(d.refunds)}</div></div>
    </div>
    <div class="summary-row"><span>当前客户余额</span><strong class="${balanceTone(ledger.balance)}">${money(ledger.balance)}</strong></div>
    ${ledger.openingBalance !== 0 ? `<div class="summary-row"><span>迁移期初余额</span><strong>${money(ledger.openingBalance)}</strong></div>` : ''}
    <div class="table-wrap" style="margin-top:12px"><table class="data-table"><thead><tr><th>日期</th><th>单据</th><th>类型</th><th class="num">金额</th><th class="num">变动后余额</th><th>操作人</th></tr></thead><tbody>
      ${rows.length ? rows.map((e) => `<tr>
        <td class="muted">${esc(e.date)}</td>
        <td class="code-text">${esc(e.no || '')}</td>
        <td>${esc(e.type)}</td>
        <td class="num money ${balanceTone(e.amount)}">${e.amount > 0 ? '+' : ''}${money(e.amount)}</td>
        <td class="num money ${balanceTone(e.balanceAfter)}">${money(e.balanceAfter)}</td>
        <td class="muted">${esc(e.by || '')}</td>
      </tr>`).join('') : '<tr><td colspan="6" class="table-empty">暂无余额流水</td></tr>'}
    </tbody></table></div>
  </div>`;
}

export async function openCustomerBalance(id) {
  if (store.slim) await store.ensureFull();
  const c = store.state.customers.find((x) => x.id === id);
  if (!c) return;
  const ledger = customerLedger(store.state, c.id);
  openModal({
    title: `客户余额 · ${c.name}`,
    subtitle: '余额 = 收款 + 退货 − 销售 − 现金退款（正=预收，负=欠款）',
    size: 'lg',
    body: customerBalanceModalHTML(c),
    footer: `<button class="btn" data-action="close-modal" type="button">关闭</button>${ledger.balance > 0.005 ? `<button class="btn" data-action="cash-refund-customer" data-id="${esc(c.id)}" type="button">${icon('wallet', 14)} 现金退款</button>` : ''}`,
  });
}

/* ============================================================
   注册动作和表单
   ============================================================ */
const MASTER_BATCH = {
  product: { table: 'product-table', cls: 'product-select', toggle: 'product.toggle', del: 'product.delete', list: () => store.state.products, noun: '商品' },
  supplier: { table: 'supplier-table', cls: 'supplier-select', toggle: 'supplier.toggle', del: 'supplier.delete', list: () => store.state.suppliers, noun: '供应商' },
  customer: { table: 'customer-table', cls: 'customer-select', toggle: 'customer.toggle', del: 'customer.delete', list: () => store.state.customers, noun: '客户' },
};

function masterCheckedIds(kind) {
  const cfg = MASTER_BATCH[kind];
  return [...document.querySelectorAll(`#${cfg.table} tbody tr[data-id]:not([hidden]) .${cfg.cls}`)]
    .filter((box) => box.checked).map((box) => box.dataset.id);
}

function updateMasterBatchBar(kind) {
  const cfg = MASTER_BATCH[kind];
  const bar = document.getElementById(`${kind}-batch-bar`);
  if (!bar) return;
  const n = masterCheckedIds(kind).length;
  bar.hidden = n === 0;
  const info = document.getElementById(`${kind}-batch-info`);
  if (info) info.innerHTML = `已选 <b>${n}</b> 个${cfg.noun}`;
}

async function batchToggleMaster(kind, active) {
  const cfg = MASTER_BATCH[kind];
  const ids = masterCheckedIds(kind);
  if (!ids.length) { toast(`请先勾选${cfg.noun}`, 'warn'); return; }
  let done = 0;
  let failed = 0;
  for (const id of ids) {
    const row = cfg.list().find((x) => x.id === id);
    if (!row) { failed += 1; continue; }
    if (Boolean(row.active) === active) continue;
    try {
      await store.action(cfg.toggle, { id });
      done += 1;
    } catch { failed += 1; }
  }
  appHooks.refresh();
  toast(`${active ? '启用' : '停用'} ${done} 个${cfg.noun}${failed ? `，${failed} 个失败` : ''}`, failed ? 'warn' : 'success');
}

function batchDeleteMaster(kind) {
  const cfg = MASTER_BATCH[kind];
  const ids = masterCheckedIds(kind);
  if (!ids.length) { toast(`请先勾选${cfg.noun}`, 'warn'); return; }
  confirmDialog({
    title: `批量删除${cfg.noun}`,
    danger: true,
    confirmText: '删除',
    message: `确定删除选中的 <strong>${ids.length}</strong> 个${cfg.noun}吗？有历史单据的会删除失败，建议改用停用。`,
    onConfirm: async () => {
      let done = 0;
      let failed = 0;
      for (const id of ids) {
        try {
          await store.action(cfg.del, { id });
          done += 1;
        } catch { failed += 1; }
      }
      appHooks.refresh();
      toast(`已删除 ${done} 个${cfg.noun}${failed ? `，${failed} 个有历史单据或权限不足，未删除` : ''}`, failed ? 'warn' : 'success');
    },
  });
}

function syncMasterSelectAll(tableId, all, checkClass) {
  const table = document.getElementById(tableId);
  if (!table) return;
  const boxes = [...table.querySelectorAll(`tbody tr[data-id]:not([hidden]) .${checkClass}`)];
  if (all) {
    all.checked = boxes.length > 0 && boxes.every((box) => box.checked);
    all.indeterminate = boxes.some((box) => box.checked) && !all.checked;
  }
}

document.addEventListener('change', (event) => {
  const target = event.target;
  if (target.id === 'product-select-all' || target.id === 'supplier-select-all' || target.id === 'customer-select-all') {
    const map = {
      'product-select-all': ['product-table', 'product-select'],
      'supplier-select-all': ['supplier-table', 'supplier-select'],
      'customer-select-all': ['customer-table', 'customer-select'],
    };
    const [tableId, cls] = map[target.id];
    const table = document.getElementById(tableId);
    if (!table) return;
    table.querySelectorAll(`tbody tr[data-id]:not([hidden]) .${cls}`).forEach((box) => { box.checked = target.checked; });
    target.indeterminate = false;
    updateMasterBatchBar(tableId.replace('-table', ''));
    return;
  }
  if (target.matches('.product-select, .supplier-select, .customer-select')) {
    const map = { 'product-select': ['product-table', 'product-select'], 'supplier-select': ['supplier-table', 'supplier-select'], 'customer-select': ['customer-table', 'customer-select'] };
    const [tableId, cls] = map[target.className.trim().split(/\s+/).find((x) => map[x])] || [];
    if (tableId) syncMasterSelectAll(tableId, document.querySelector(`#${tableId} thead input[type=checkbox]`), cls);
    updateMasterBatchBar(tableId?.replace('-table', '') || '');
  }
});

document.addEventListener('click', (event) => {
  if (event.target.closest('[data-action="clear-row-selection"]')) {
    setTimeout(() => ['product', 'supplier', 'customer'].forEach(updateMasterBatchBar), 0);
  }
});

function openProductPriceHistory(id) {
  const product = (store.state.products || []).find((p) => p.id === id);
  if (!product) return;
  const list = [...(product.priceHistory || [])].reverse();
  openModal({
    title: `价格历史 · ${product.name}`,
    subtitle: `当前采购价 ${money(product.costPrice)} · 销售价 ${money(product.salePrice)}`,
    size: 'lg',
    body: `<div class="table-wrap" style="max-height:60vh;overflow:auto"><table class="data-table"><thead><tr><th>时间</th><th>操作人</th><th class="num">采购价</th><th class="num">销售价</th></tr></thead><tbody>
      ${list.length ? list.map((h) => `<tr><td class="muted">${esc(new Date(h.at).toLocaleString('zh-CN'))}</td><td>${esc(h.by || '')}</td><td class="num money">${money(h.before?.costPrice)} → <strong>${money(h.after?.costPrice)}</strong></td><td class="num money">${money(h.before?.salePrice)} → <strong>${money(h.after?.salePrice)}</strong></td></tr>`).join('') : '<tr><td colspan="4" class="table-empty">还没有价格变更记录</td></tr>'}
    </tbody></table></div>`,
    footer: '<button class="btn" data-action="close-modal" type="button">关闭</button>',
  });
}

registerActions({
  'product-price-history': (el) => openProductPriceHistory(el.dataset.id),
  'new-product': () => openProductForm(),
  'edit-product': (el) => openProductForm(el.dataset.id),
  'toggle-product': async (el) => {
    try {
      await store.action('product.toggle', { id: el.dataset.id });
      toast('商品状态已更新');
      appHooks.refresh();
    } catch (error) { toast(error.message, 'error'); }
  },
  'delete-product': (el) => {
    const p = store.state.products.find((x) => x.id === el.dataset.id);
    if (!p) return;
    confirmDialog({
      title: '删除商品', danger: true, confirmText: '删除',
      message: `确定删除「<strong>${esc(p.name)}</strong>」吗？已有销售或采购记录的商品不能删除，只能停用。`,
      onConfirm: async () => {
        try {
          await store.action('product.delete', { id: p.id });
          toast('商品已删除'); appHooks.refresh();
        } catch (error) { toast(error.message, 'error'); }
      },
    });
  },
  'new-supplier': () => openSupplierForm(),
  'view-supplier-statement': (el) => openSupplierStatement(el.dataset.id),
  'edit-supplier': (el) => openSupplierForm(el.dataset.id),
  'toggle-supplier': async (el) => {
    try { await store.action('supplier.toggle', { id: el.dataset.id }); toast('供应商状态已更新'); appHooks.refresh(); }
    catch (error) { toast(error.message, 'error'); }
  },
  'delete-supplier': (el) => {
    const row = store.state.suppliers.find((x) => x.id === el.dataset.id);
    if (!row) return;
    confirmDialog({
      title: '删除供应商', danger: true, confirmText: '删除',
      message: `确定删除「<strong>${esc(row.name)}</strong>」吗？有关联商品或采购单时不能删除。`,
      onConfirm: async () => {
        try { await store.action('supplier.delete', { id: row.id }); toast('供应商已删除'); appHooks.refresh(); }
        catch (error) { toast(error.message, 'error'); }
      },
    });
  },
  'new-customer': () => openCustomerForm(),
  'view-customer-statement': (el) => openCustomerStatement(el.dataset.id),
  'view-customer-balance': (el) => openCustomerBalance(el.dataset.id),
  'cash-refund-customer': (el) => {
    const c = store.state.customers.find((x) => x.id === el.dataset.id);
    if (!c) return;
    const bal = customerLedger(store.state, c.id).balance;
    openModal({
      title: `现金退款 · ${c.name}`,
      subtitle: `当前客户余额 ${money(bal)}`,
      size: 'sm',
      body: `<form id="customer-refund-form" data-form="customer-refund" data-id="${esc(c.id)}">
        <div class="field"><label>退款金额</label><input name="amount" type="number" min="0.01" step="0.01" max="${Math.max(0, bal).toFixed(2)}" value="${Math.max(0, bal).toFixed(2)}" required /></div>
        <div class="field"><label>退款日期</label><input name="date" type="date" value="${new Date().toISOString().slice(0, 10)}" /></div>
        <div class="field"><label>退款方式</label><input name="method" value="微信" maxlength="20" /></div>
        <div class="field"><label>备注</label><input name="note" value="客户余额现金退款" maxlength="200" /></div>
        <div class="form-error" hidden></div>
      </form>`,
      footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="customer-refund-form">确认退款</button>`,
    });
  },
  'edit-customer': (el) => openCustomerForm(el.dataset.id),
  'toggle-customer': async (el) => {
    try { await store.action('customer.toggle', { id: el.dataset.id }); toast('客户状态已更新'); appHooks.refresh(); }
    catch (error) { toast(error.message, 'error'); }
  },
  'delete-customer': (el) => {
    const row = store.state.customers.find((x) => x.id === el.dataset.id);
    if (!row) return;
    confirmDialog({
      title: '删除客户', danger: true, confirmText: '删除',
      message: `确定删除「<strong>${esc(row.name)}</strong>」吗？有销售单、收款/退货/退款记录或余额的客户不能删除，建议停用。`,
      onConfirm: async () => {
        try { await store.action('customer.delete', { id: row.id }); toast('客户已删除'); appHooks.refresh(); }
        catch (error) { toast(error.message, 'error'); }
      },
    });
  },
  'master-tab': (el) => {
    const table = el.dataset.table || '';
    setFilter(table, 'status', el.dataset.status || '');
    if (table === 'product-table') applyProductFilters();
    else if (table === 'supplier-table') applySupplierFilters();
    else if (table === 'customer-table') applyCustomerFilters();
    syncMasterTabs(table);
  },
  'product-batch-toggle': (el) => batchToggleMaster('product', el.dataset.active === '1'),
  'product-batch-delete': () => batchDeleteMaster('product'),
  'supplier-batch-toggle': (el) => batchToggleMaster('supplier', el.dataset.active === '1'),
  'supplier-batch-delete': () => batchDeleteMaster('supplier'),
  'customer-batch-toggle': (el) => batchToggleMaster('customer', el.dataset.active === '1'),
  'customer-batch-delete': () => batchDeleteMaster('customer'),
});

function latestNew(beforeIds, list) {
  return [...list].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).find((x) => !beforeIds.has(x.id));
}

registerForms({
  'customer-refund': async (form) => {
    const values = formValues(form);
    const id = form.dataset.id;
    try {
      await store.action('receipt.refund', { customerId: id, amount: values.amount, date: values.date, method: values.method, note: values.note });
      closeModal();
      toast('现金退款已记账');
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  product: async (form) => {
    const values = formValues(form);
    const id = form.dataset.id;
    const before = new Set(store.state.products.map((p) => p.id));
    const payload = {
      code: values.code, name: values.name, category: values.category, spec: values.spec,
      unit: values.unit, supplierId: values.supplierId, costPrice: values.costPrice,
      salePrice: values.salePrice, note: values.note, active: values.active,
    };
    try {
      await store.action(id ? 'product.update' : 'product.create', id ? { id, input: payload } : { input: payload });
      const saved = id ? store.state.products.find((p) => p.id === id) : latestNew(before, store.state.products);
      closeModal();
      toast(id ? '商品已更新' : '商品已新增');
      const cb = window.__productOnSaved;
      window.__productOnSaved = null;
      if (cb) cb(saved);
      else appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  supplier: async (form) => {
    const values = formValues(form);
    const id = form.dataset.id;
    const before = new Set(store.state.suppliers.map((s) => s.id));
    const payload = {
      code: values.code, name: values.name, contact: values.contact, phone: values.phone,
      address: values.address, note: values.note, active: values.active,
      settleType: values.settleType, accountDays: Number(values.accountDays || 0), leadTime: values.leadTime,
    };
    try {
      await store.action(id ? 'supplier.update' : 'supplier.create', id ? { id, input: payload } : { input: payload });
      const saved = id ? store.state.suppliers.find((s) => s.id === id) : latestNew(before, store.state.suppliers);
      closeModal(); toast(id ? '供应商已更新' : '供应商已新增');
      const cb = window.__supplierOnSaved;
      window.__supplierOnSaved = null;
      if (cb) cb(saved);
      else appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  customer: async (form) => {
    const values = formValues(form);
    const id = form.dataset.id;
    const before = new Set(store.state.customers.map((c) => c.id));
    const payload = {
      code: values.code, name: values.name, contact: values.contact, phone: values.phone,
      address: values.address, note: values.note, active: values.active,
      type: values.type, settleType: values.settleType,
      creditLimit: Number(values.creditLimit || 0), creditDays: Number(values.creditDays || 0),
      discount: Number(values.discount || 0),
    };
    try {
      await store.action(id ? 'customer.update' : 'customer.create', id ? { id, input: payload } : { input: payload });
      const saved = id ? store.state.customers.find((c) => c.id === id) : latestNew(before, store.state.customers);
      closeModal(); toast(id ? '客户已更新' : '客户已新增');
      const cb = window.__customerOnSaved;
      window.__customerOnSaved = null;
      if (cb) cb(saved);
      else appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
});

document.addEventListener('dblclick', (event) => {
  if (event.target.closest('button, a, input, select')) return;
  const productRow = event.target.closest('#product-table tbody tr[data-id]');
  if (productRow) { openProductForm(productRow.dataset.id); return; }
  const supplierRow = event.target.closest('#supplier-table tbody tr[data-id]');
  if (supplierRow) { openSupplierStatement(supplierRow.dataset.id); return; }
  const customerRow = event.target.closest('#customer-table tbody tr[data-id]');
  if (customerRow) openCustomerStatement(customerRow.dataset.id);
});



