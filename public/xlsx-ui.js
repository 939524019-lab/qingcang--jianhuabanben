import { store } from './store.js';
import {
  appHooks, closeModal, esc, formValues, icon, openModal, registerActions, toast,
} from './ui.js';
import { getFilterState } from './filters.js';

/** 列表「列设置」里的列 → 导出列 key（一个列表列可能对应多个导出列，服务端按此顺序重排） */
const SALE_COL_KEY = 'qc-sale-columns';
const SALE_COL_TO_EXPORT = {
  no: ['no', 'customerOrderNo'],
  date: ['date'],
  customer: ['customer', 'contact', 'phone', 'address'],
  contact: ['contact'],
  items: ['items'],
  qty: [],
  price: [],
  logi: ['logi', 'tracking'],
  amount: ['goods', 'total'],
  freight: ['freight', 'freightCost'],
  unpaid: ['unpaid', 'received'],
  status: ['status'],
  pay: ['received'],
  by: ['by'],
};

/** 读取本机保存的列顺序，转成导出用的 key 列表；读不到就返回空数组（服务端用默认顺序） */
function saleExportOrder() {
  let saved = [];
  try { saved = JSON.parse(localStorage.getItem(SALE_COL_KEY) || '[]'); } catch { saved = []; }
  if (!Array.isArray(saved) || !saved.length) return [];
  const order = [];
  for (const col of saved) {
    for (const key of (SALE_COL_TO_EXPORT[col] || [])) {
      if (!order.includes(key)) order.push(key);
    }
  }
  return order;
}

/** 把列表当前筛选条件转成导出参数，导出“筛选后的结果”而不是全部 */
function exportParams(tableId) {
  const s = getFilterState(tableId);
  const params = {};
  if (s.keyword) params.q = s.keyword;
  if (s.status && s.status !== 'all') params.status = s.status;
  if (s.payment && s.payment !== 'all') params.pay = s.payment;
  if (s.dateFrom) params.from = s.dateFrom;
  if (s.dateTo) params.to = s.dateTo;
  if (s.amountMin !== undefined && s.amountMin !== '') params.min = s.amountMin;
  if (s.amountMax !== undefined && s.amountMax !== '') params.max = s.amountMax;
  if (s.createdBy && s.createdBy !== 'all') params.by = s.createdBy;
  if (s.supplier && s.supplier !== 'all') params.supplier = s.supplier;
  if (s.customer && s.customer !== 'all') params.customer = s.customer;
  if (s.salesNo) params.salesNo = s.salesNo;
  // v2.67：销售单导出列顺序跟随「列设置」
  if (tableId === 'sale-table') {
    const order = saleExportOrder();
    if (order.length) params.order = order.join(',');
  }
  return params;
}

const INFO = {
  sales: {
    label: '销售单', action: 'import-sales',
    intro: '一行一个商品；同一个「销售单号」的多行会合并成一张销售单。单号留空由系统自动生成。客户、商品需要先在系统中存在。',
    columns: '销售单号、日期、客户编码、联系人、电话、收货地址、商品编码、单价、数量、运费（客户承担）、实付运费（选填）、已收款、状态、物流公司、物流单号、备注',
  },
  purchases: {
    label: '采购单', action: 'import-purchases',
    intro: '一行一个商品；同一个「采购单号」的多行会合并成一张采购单。单号留空由系统自动生成。供应商、商品需要先在系统中存在。',
    columns: '采购单号、日期、供应商编码、关联销售单号、商品编码、采购价、数量、运费（我方承担）、已付款、状态、预计到货、物流公司、物流单号、备注',
  },
  products: {
    label: '商品库', action: 'import-products',
    intro: '按商品编码新增或更新；编码留空会自动生成。供应商编码需要先存在。',
    columns: '商品编码、商品名称、分类、规格、单位、供应商编码、成本价、销售价、备注、状态',
  },
  suppliers: {
    label: '供应商', action: 'import-suppliers',
    intro: '按供应商编码新增或更新；编码留空会自动生成。结算方式、账期、交期可一起导入。',
    columns: '供应商编码、供应商名称、联系人、电话、地址、结算方式、账期天数、交期、备注、状态',
  },
  customers: {
    label: '客户', action: 'import-customers',
    intro: '按客户编码新增或更新；编码留空会自动生成。结算方式、账期、授信、折扣可一起导入。',
    columns: '客户编码、客户名称、客户类型、联系人、电话、收货地址、结算方式、账期天数、授信额度、协议折扣、备注、状态',
  },
};

let activeType = '';
let activeFile = null;
let activeOnDone = null;

async function fetchBlob(url) {
  const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) {
    let message = `下载失败（${response.status}）`;
    try {
      const data = await response.json();
      message = data.error || message;
    } catch { /* ignore */ }
    throw new Error(message);
  }
  return response.blob();
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function downloadTemplate(type) {
  try {
    const blob = await fetchBlob(`/api/template/${encodeURIComponent(type)}`);
    saveBlob(blob, `${INFO[type]?.label || type}导入模板.xlsx`);
    toast('Excel 模板已下载');
  } catch (error) {
    toast(error.message, 'error');
  }
}

export async function downloadBusiness(type, params = {}) {
  const query = new URLSearchParams({ type, ...params });
  try {
    const blob = await fetchBlob(`/api/export/xlsx?${query.toString()}`);
    const date = new Date();
    const stamp = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
    const labels = { products: '商品库', suppliers: '供应商', customers: '客户', sales: '销售单明细', purchases: '采购单明细', all: '全部业务数据', report: '经营报表' };
    saveBlob(blob, `${labels[type] || type}-${stamp}.xlsx`);
    toast('Excel 已导出');
  } catch (error) {
    toast(error.message, 'error');
  }
}

function openImport(type, onDone = null) {
  const info = INFO[type];
  if (!info) return;
  activeType = type;
  activeFile = null;
  activeOnDone = onDone;
  openModal({
    title: `从 Excel 导入${info.label}`,
    subtitle: '支持 .xlsx 文件；建议先下载模板，按表头填写',
    size: 'lg',
    body: `<div class="banner info" style="margin-bottom:14px">${icon('help')}<div>${esc(info.intro)}</div></div>
      <div class="field" style="margin-bottom:12px"><label>模板列</label><div class="import-columns">${esc(info.columns)}</div></div>
      <div class="import-drop" id="import-drop">
        <div class="import-drop-icon">${icon('upload', 24)}</div>
        <strong>选择 Excel 文件</strong>
        <p>只支持 .xlsx，文件大小不超过 10MB</p>
        <button class="btn primary" data-action="choose-import-file" type="button">${icon('upload')} 选择文件</button>
        <div class="import-file-name" id="import-file-name">尚未选择文件</div>
        <input id="excel-file" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden />
      </div>
      <div class="btn-row" style="margin-top:12px"><button class="btn sm" data-action="download-import-template" type="button">${icon('download')} 下载${esc(info.label)}模板</button><span class="hint">商品、客户、供应商需要先存在；编码留空会自动生成</span></div>
      <div class="form-error" hidden></div>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" data-action="run-excel-import" id="run-excel-import" type="button" disabled>${icon('upload')} 开始导入</button>`,
  });
}

function pickFile() {
  document.querySelector('#excel-file')?.click();
}

function setSelectedFile(file) {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.xlsx')) {
    toast('请选择 .xlsx 格式的 Excel 文件', 'error');
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    toast('文件超过 10MB，请拆分后再导入', 'error');
    return;
  }
  activeFile = file;
  const nameEl = document.querySelector('#import-file-name');
  if (nameEl) nameEl.textContent = `${file.name} · ${(file.size / 1024).toFixed(1)} KB`;
  const run = document.querySelector('#run-excel-import');
  if (run) run.disabled = false;
}

async function fileToBase64(file) {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function runImport() {
  if (!activeFile) { toast('请先选择 Excel 文件', 'warn'); return; }
  const button = document.querySelector('#run-excel-import');
  if (button) { button.disabled = true; button.textContent = '正在检查…'; }
  try {
    const base64 = await fileToBase64(activeFile);
    const data = await store.previewImport(activeType, base64);
    showImportPreview(data);
  } catch (error) {
    const form = document.querySelector('.modal-body');
    const box = form?.querySelector('.form-error');
    if (box) { box.textContent = error.message; box.hidden = false; }
    toast(error.message, 'error', 4500);
    if (button) { button.disabled = false; button.textContent = '预览并导入'; }
  }
}

function showImportPreview(data) {
  const info = INFO[activeType];
  const result = data.result || {};
  const errors = Array.isArray(result.errors) ? result.errors : [];
  const duplicates = Array.isArray(data.duplicates) ? data.duplicates : [];
  const created = Number(result.created || 0);
  const updated = Number(result.updated || 0);
  const failed = Number(result.failed || 0);
  openModal({
    title: `导入预览 · ${info.label}`,
    subtitle: `共 ${data.rows || 0} 行，确认后才会写入系统`,
    size: 'lg',
    body: `<div class="import-result-grid">
        <div class="import-result-cell"><span>将新增</span><strong>${created}</strong></div>
        <div class="import-result-cell"><span>将更新</span><strong>${updated}</strong></div>
        <div class="import-result-cell"><span>失败</span><strong style="color:${failed ? 'var(--danger)' : 'var(--brand)'}">${failed}</strong></div>
      </div>
      ${duplicates.length ? `<div class="banner warn" style="margin-top:12px"><div><strong>查重提醒（${duplicates.length}）：</strong><br/>${duplicates.slice(0, 20).map((d) => `第 ${d.row} 行：${esc(d.message)}`).join('<br/>')}${duplicates.length > 20 ? '<br/>…' : ''}</div></div>` : ''}
      ${errors.length ? `<div class="about-box" style="max-height:280px;overflow:auto;margin-top:12px;color:var(--danger)">${errors.slice(0, 100).map((e) => `第 ${e.row} 行：${esc(e.message)}`).join('<br/>')}${errors.length > 100 ? '<br/>…' : ''}</div>` : ''}
      ${!duplicates.length && !errors.length ? `<div class="banner info" style="margin-top:12px">${icon('check')}<div>没有发现重复或错误，可以确认导入。</div></div>` : ''}`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" data-action="confirm-excel-import" id="confirm-excel-import" type="button">确认导入</button>`,
  });
}

async function executeImport() {
  if (!activeFile) return;
  const button = document.querySelector('#confirm-excel-import');
  if (button) { button.disabled = true; button.textContent = '正在导入…'; }
  try {
    const base64 = await fileToBase64(activeFile);
    const data = await store.importExcel(activeType, base64);
    const result = data.result || {};
    closeModal();
    showImportResult(activeType, result, null);
    if (activeOnDone) activeOnDone(data);
    else appHooks.refresh();
  } catch (error) {
    const result = error.payload?.result;
    if (result) {
      closeModal();
      showImportResult(activeType, result, error.message);
    } else {
      toast(error.message, 'error', 4500);
      if (button) { button.disabled = false; button.textContent = '确认导入'; }
    }
  }
}

function showImportResult(type, result, error) {
  const info = INFO[type];
  const created = Number(result?.created || 0);
  const updated = Number(result?.updated || 0);
  const failed = Number(result?.failed || 0);
  const errors = Array.isArray(result?.errors) ? result.errors : [];
  if (error && !created && !updated) {
    openModal({
      title: `导入${info.label}失败`,
      subtitle: error,
      size: 'lg',
      body: errors.length
        ? `<div class="about-box" style="max-height:360px;overflow:auto;color:var(--danger)">${errors.map((e) => `第 ${e.row} 行：${esc(e.message)}`).join('<br/>')}</div>`
        : `<div class="banner error">${icon('alert')}<div>${esc(error)}</div></div>`,
      footer: `<button class="btn primary" data-action="close-modal" type="button">知道了</button>`,
    });
    return;
  }
  openModal({
    title: `导入${info.label}完成`,
    subtitle: failed ? '部分行未导入，请按下面提示修改后重新导入' : '全部导入成功',
    size: 'lg',
    body: `<div class="import-result-grid">
        <div class="import-result-cell"><span>新增/导入</span><strong>${created}</strong></div>
        <div class="import-result-cell"><span>更新</span><strong>${updated}</strong></div>
        <div class="import-result-cell"><span>失败</span><strong style="color:${failed ? 'var(--danger)' : 'var(--brand)'}">${failed}</strong></div>
      </div>
      ${errors.length ? `<div class="about-box" style="max-height:330px;overflow:auto;margin-top:14px;color:var(--danger)">${errors.map((e) => `第 ${e.row} 行：${esc(e.message)}`).join('<br/>')}${failed > errors.length ? '<br/>…' : ''}</div>` : `<div class="banner info" style="margin-top:14px">${icon('check')}<div>数据已经写入系统，页面会自动刷新。</div></div>`}`,
    footer: `<button class="btn primary" data-action="close-modal" type="button">知道了</button>`,
  });
}

/* 文件选择 */
document.addEventListener('change', (event) => {
  if (event.target.id === 'excel-file' && event.target.files?.[0]) {
    setSelectedFile(event.target.files[0]);
    event.target.value = '';
  }
});

/* 拖拽 */
document.addEventListener('dragover', (event) => {
  const drop = event.target.closest?.('#import-drop');
  if (!drop) return;
  event.preventDefault();
  drop.classList.add('dragover');
});
document.addEventListener('dragleave', (event) => {
  const drop = event.target.closest?.('#import-drop');
  if (drop) drop.classList.remove('dragover');
});
document.addEventListener('drop', (event) => {
  const drop = event.target.closest?.('#import-drop');
  if (!drop) return;
  event.preventDefault();
  drop.classList.remove('dragover');
  const file = event.dataTransfer?.files?.[0];
  if (file) setSelectedFile(file);
});

registerActions({
  'import-sales': () => openImport('sales'),
  'import-purchases': () => openImport('purchases'),
  'import-products': () => openImport('products'),
  'import-suppliers': () => openImport('suppliers'),
  'import-customers': () => openImport('customers'),
  'download-import-template': () => downloadTemplate(activeType),
  'choose-import-file': () => pickFile(),
  'confirm-excel-import': () => executeImport(),
  'run-excel-import': () => runImport(),
  'export-products': () => downloadBusiness('products'),
  'export-suppliers': () => downloadBusiness('suppliers'),
  'export-customers': () => downloadBusiness('customers'),
  'export-sales': () => downloadBusiness('sales', exportParams('sale-table')),
  'export-selected-sales': () => {
    const ids = [...document.querySelectorAll('#sale-table .sale-select:checked')].map((b) => b.dataset.id);
    if (!ids.length) { toast('请先勾选要导出的销售单', 'warn'); return; }
    downloadBusiness('sales', { ...exportParams('sale-table'), ids: ids.join(',') });
  },
  'export-purchases': () => downloadBusiness('purchases', exportParams('purchase-table')),
  'export-packages': () => downloadBusiness('packages', exportParams('package-table')),
  'export-all-business': () => downloadBusiness('all'),
});
