import { SALE_STATUS, PURCHASE_STATUS, paymentStatus, purchasePaymentStatus } from '../shared/domain.mjs';

export const I = {
  dashboard: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
  sale: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3h14l1.5 18h-17L5 3Z"/><path d="M9 7.5h6"/><path d="M8 12h8"/><path d="M8 16.5h5"/></svg>',
  file: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M8 13h8"/><path d="M8 17h5"/></svg>',
  purchase: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h11v10H3z"/><path d="M14 10h4l3 3v4h-7"/><circle cx="7" cy="19" r="1.5"/><circle cx="17.5" cy="19" r="1.5"/></svg>',
  box: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m21 8-9-5-9 5 9 5 9-5Z"/><path d="m3 8v8l9 5 9-5V8"/><path d="M12 13v8"/></svg>',
  truck: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h11v10H3z"/><path d="M14 10h4l3 3v4h-7"/><circle cx="7" cy="19" r="1.4"/><circle cx="17.5" cy="19" r="1.4"/></svg>',
  users: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  chart: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20V10"/><path d="M10 20V4"/><path d="M16 20v-7"/><path d="M22 20H2"/></svg>',
  settings: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21h-4v-.09A1.7 1.7 0 0 0 8.6 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3v-4h.09A1.7 1.7 0 0 0 4.6 8.6a1.7 1.7 0 0 0-.34-1.87l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3h4v.09A1.7 1.7 0 0 0 15.4 4.6a1.7 1.7 0 0 0 1.87-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9c.16.38.4.73.74 1 .3.25.68.4 1.08.4H21v4h-.09A1.7 1.7 0 0 0 19.4 15Z"/></svg>',
  plus: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  minus: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14"/></svg>',
  search: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/></svg>',
  close: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>',
  edit: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  trash: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="m19 6-1 15H6L5 6"/><path d="M10 11v6M14 11v6"/></svg>',
  rotate: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
  printer: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9V3h12v6"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8" rx="1"/></svg>',
  download: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 21h16"/></svg>',
  upload: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 21h16"/></svg>',
  alert: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.8 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.8a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
  check: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4.5 4.5L19 6.5"/></svg>',
  arrowRight: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>',
  chevronRight: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m9 18 6-6-6-6"/></svg>',
  help: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.7 2.7 0 1 1 4.4 2.2c-.8.6-1.4 1.1-1.4 2.3"/><path d="M12 17h.01"/></svg>',
  wallet: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h14v4"/><path d="M3 7v10a2 2 0 0 0 2 2h16V9H5a2 2 0 0 1-2-2Z"/><path d="M16 14h2"/></svg>',
  clipboard: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2h6v2"/><path d="M9 10h6M9 14h6"/></svg>',
  refresh: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/></svg>',
  database: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/></svg>',
  logout: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>',
  key: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="4.5"/><path d="m11 12 9-9"/><path d="m16 7 2 2"/><path d="m19 4 2 2"/></svg>',
  gift: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="8" width="18" height="13" rx="2"/><path d="M12 8v13"/><path d="M3 12h18"/><path d="M12 8C9 8 6 6.5 6 4.5 6 3 8.5 2.5 10 4c1 1 2 4 2 4Z"/><path d="M12 8c3 0 6-1.5 6-3.5C18 3 15.5 2.5 14 4c-1 1-2 4-2 4Z"/></svg>',
};

export function icon(name, size) {
  const svg = I[name] || '';
  if (!size) return svg;
  return svg.replace(/width="\d+" height="\d+"/, `width="${size}" height="${size}"`);
}

const nfMoney = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nfQty = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });
const nfInt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });

export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
export function money(value, symbol = true) {
  return `${symbol ? '¥' : ''}${nfMoney.format(Number(value) || 0)}`;
}
export function qty(value) {
  return nfQty.format(Number(value) || 0);
}
export function pct(value) {
  return `${((Number(value) || 0) * 100).toFixed(1)}%`;
}
export function compactMoney(value) {
  const n = Math.abs(Number(value) || 0);
  if (n >= 10000) return `¥${(n / 10000).toFixed(1)}万`;
  if (n >= 1000) return `¥${(n / 1000).toFixed(1)}k`;
  return `¥${nfInt.format(n)}`;
}
export function dateISO(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function today() { return dateISO(new Date()); }
export function monthStart() { return `${today().slice(0, 7)}-01`; }
export function shiftDate(date, days) {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + days);
  return dateISO(d);
}
export function shortDate(value) {
  if (!value) return '';
  const [, m, d] = String(value).split('-');
  return `${Number(m)}月${Number(d)}日`;
}
export function dateTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${dateISO(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
export function weekdayCN() {
  return ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][new Date().getDay()];
}
export function greeting() {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 11) return '早上好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}
export function initials(name) {
  return esc(String(name || '?').trim().slice(0, 2));
}
export function safeId(value) {
  return String(value || '').replace(/[^a-zA-Z0-9_-]/g, '');
}

export function statusBadge(kind, status) {
  const meta = kind === 'purchase' ? PURCHASE_STATUS[status] : SALE_STATUS[status];
  if (!meta) return `<span class="badge gray">${esc(status)}</span>`;
  return `<span class="badge ${meta.tone} dot">${esc(meta.label)}</span>`;
}
export function paymentBadge(total, received, purchase = false) {
  const meta = purchase ? purchasePaymentStatus(total, received) : paymentStatus(total, received);
  return `<span class="badge ${meta.tone}">${esc(meta.label)}</span>`;
}
export function statusLabel(kind, status) {
  const meta = kind === 'purchase' ? PURCHASE_STATUS[status] : SALE_STATUS[status];
  return meta?.label || status;
}

export function emptyState(iconName, title, desc, action = '') {
  return `<div class="empty-state">
    <div class="empty-icon">${icon(iconName, 22)}</div>
    <h3>${esc(title)}</h3>
    <p>${esc(desc)}</p>
    ${action}
  </div>`;
}

/* ---------------- 弹窗 ---------------- */
/* ---------------- 页内多窗口（可拖动、可同时开多个） ---------------- */
const appWindows = new Map();
let windowZ = 2500;
let windowSeq = 0;

export function openWindow({ id = `w${++windowSeq}`, title, body, width = 420, height = 480, onMount }) {
  if (appWindows.has(id)) { bringWindowToFront(id); return appWindows.get(id); }
  const count = appWindows.size;
  const maxLeft = Math.max(8, window.innerWidth - width - 24);
  const maxTop = Math.max(60, window.innerHeight - height - 24);
  const left = Math.min(maxLeft, Math.max(8, window.innerWidth - width - 28 - (count % 4) * 26));
  const top = Math.min(maxTop, 84 + (count % 4) * 28);
  const el = document.createElement('section');
  el.className = 'app-window';
  el.id = `app-window-${id}`;
  el.dataset.windowId = id;
  el.style.cssText = `width:${width}px;height:${height}px;left:${left}px;top:${top}px;z-index:${++windowZ};`;
  el.innerHTML = `<header class="app-window-head">
      <strong>${esc(title)}</strong>
      <button class="icon-btn sm" data-action="close-app-window" data-id="${esc(id)}" type="button" title="关闭">${icon('close', 14)}</button>
    </header>
    <div class="app-window-body">${body}</div>`;
  document.body.appendChild(el);
  appWindows.set(id, el);
  // 拖动：按住标题栏移动
  const head = el.querySelector('.app-window-head');
  head.addEventListener('pointerdown', (event) => {
    if (event.target.closest('button')) return;
    bringWindowToFront(id);
    const startX = event.clientX;
    const startY = event.clientY;
    const originLeft = el.offsetLeft;
    const originTop = el.offsetTop;
    head.setPointerCapture(event.pointerId);
    const move = (e) => {
      el.style.left = `${Math.max(0, Math.min(window.innerWidth - 80, originLeft + e.clientX - startX))}px`;
      el.style.top = `${Math.max(0, Math.min(window.innerHeight - 40, originTop + e.clientY - startY))}px`;
    };
    const up = () => {
      head.removeEventListener('pointermove', move);
      head.removeEventListener('pointerup', up);
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', up);
  });
  el.addEventListener('pointerdown', () => bringWindowToFront(id));
  if (typeof onMount === 'function') setTimeout(() => onMount(el), 20);
  return el;
}

export function closeWindow(id) {
  const el = appWindows.get(id);
  if (!el) return;
  el.remove();
  appWindows.delete(id);
}

export function closeTopWindow() {
  let topId = '';
  let topZ = -1;
  for (const [id, el] of appWindows) {
    const z = Number(el.style.zIndex) || 0;
    if (z > topZ) { topZ = z; topId = id; }
  }
  if (topId) closeWindow(topId);
  return Boolean(topId);
}

export function windowCount() { return appWindows.size; }

export function bringWindowToFront(id) {
  const el = appWindows.get(id);
  if (!el) return;
  el.style.zIndex = String(++windowZ);
}

const modalRoot = document.querySelector('#modal-root');
const toastRoot = document.querySelector('#toast-root');
let confirmAction = null;

let modalDirty = false;
modalRoot.addEventListener('input', (event) => {
  if (event.target.closest('form[data-form]')) modalDirty = true;
}, true);
modalRoot.addEventListener('change', (event) => {
  if (event.target.closest('form[data-form]')) modalDirty = true;
}, true);

export function openModal({ title, subtitle = '', body = '', footer = '', size = '', drawer = false, onOpen }) {
  modalDirty = false;
  modalRoot.innerHTML = `<div class="modal-backdrop ${drawer ? 'drawer-backdrop' : ''}" data-modal-backdrop="1">
    <section class="modal ${size} ${drawer ? 'drawer' : ''}" role="dialog" aria-modal="${drawer ? 'false' : 'true'}" aria-label="${esc(title)}">
      <header class="modal-head">
        <div><h2>${esc(title)}</h2>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div>
        <button class="icon-btn modal-close" data-action="close-modal" type="button" aria-label="关闭">${icon('close')}</button>
      </header>
      <div class="modal-body">${body}</div>
      ${footer ? `<footer class="modal-foot">${footer}</footer>` : ''}
    </section>
  </div>`;
  document.body.classList.toggle('modal-open', !drawer);
  document.body.classList.toggle('drawer-open', drawer);
  if (typeof onOpen === 'function') setTimeout(onOpen, 30);
  setTimeout(() => {
    const bodyEl = modalRoot.querySelector('.modal-body');
    const focusable = bodyEl?.querySelector('input:not([type=hidden]):not([readonly]), textarea, select')
      || modalRoot.querySelector('.modal-foot .btn.primary')
      || modalRoot.querySelector('.modal-close');
    focusable?.focus();
  }, 60);
}
export function closeModal(force = false) {
  // 填过内容又直接关闭时先确认；表单正在提交并成功后关闭时不打扰
  if (!force && modalDirty && !window.__dshFormSubmitting) {
    const ok = window.confirm('填写的内容还没保存，关闭后会丢失。确定关闭吗？');
    if (!ok) return false;
  }
  modalDirty = false;
  modalRoot.innerHTML = '';
  document.body.classList.remove('modal-open');
  document.body.classList.remove('drawer-open');
  confirmAction = null;
  // 关掉弹窗后立刻补一次同步，不用等下一次轮询
  document.dispatchEvent(new CustomEvent('app:modal-closed'));
  return true;
}
export function modalOpen() { return Boolean(modalRoot.innerHTML); }
export function confirmDialog({ title, message, confirmText = '确定', danger = false, onConfirm }) {
  confirmAction = onConfirm;
  openModal({
    title,
    size: 'sm',
    body: `<div style="color:var(--ink-soft);font-size:13px;line-height:1.75">${message}</div>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button>
      <button class="btn ${danger ? 'danger' : 'primary'}" data-action="run-confirm" type="button">${esc(confirmText)}</button>`,
  });
}
export function runConfirm() {
  const fn = confirmAction;
  closeModal();
  if (fn) fn();
}

export function toast(message, type = 'success', duration = 3200) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const iconName = type === 'error' ? 'alert' : type === 'warn' ? 'alert' : 'check';
  el.innerHTML = `<span class="toast-icon">${icon(iconName, 16)}</span><span>${esc(message)}</span><button class="toast-close" data-action="close-toast" type="button">×</button>`;
  toastRoot.appendChild(el);
  while (toastRoot.children.length > 4) toastRoot.firstElementChild.remove();
  setTimeout(() => el.remove(), duration);
}

export function showUndoBar(message, onUndo, duration = 12000) {
  document.querySelector('#undo-bar')?.remove();
  const el = document.createElement('div');
  el.id = 'undo-bar';
  el.className = 'undo-bar';
  el.innerHTML = `<span>${esc(message)}</span><button type="button">撤销</button>`;
  el.querySelector('button').addEventListener('click', async () => {
    el.remove();
    try { await onUndo(); } catch (error) { toast(error.message || '撤销失败', 'error', 5000); }
  });
  document.body.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

export function setFormError(form, message) {
  const box = form.querySelector('.form-error');
  if (!box) return;
  box.textContent = message;
  box.hidden = false;
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
export function clearFormError(form) {
  const box = form?.querySelector('.form-error');
  if (box) {
    box.hidden = true;
    box.textContent = '';
  }
}
export function formValues(form) {
  const data = {};
  for (const [key, value] of new FormData(form).entries()) data[key] = value;
  for (const input of form.querySelectorAll('input[type="checkbox"]')) data[input.name] = input.checked;
  return data;
}

/* ---------------- 动作/表单注册 ---------------- */
const actionHandlers = new Map();
const formHandlers = new Map();
let navigateImpl = null;
let draftChecker = null;
let refreshImpl = null;
export const appHooks = {
  setNavigate(fn) { navigateImpl = fn; },
  setRefresh(fn) { refreshImpl = fn; },
  refresh() { if (refreshImpl) refreshImpl(); },
  setDraftChecker(fn) { draftChecker = fn; },
  hasDraft() { return typeof draftChecker === 'function' ? Boolean(draftChecker()) : false; },
  navigate(hash, force = false) {
    if (!force && appHooks.hasDraft()) {
      confirmDialog({
        title: '离开当前编辑？',
        message: '当前填写的内容还没有保存，离开后会丢失。',
        confirmText: '离开',
        danger: true,
        onConfirm: () => { if (navigateImpl) navigateImpl(hash); },
      });
      return;
    }
    if (navigateImpl) navigateImpl(hash);
  },
};
export function registerActions(map) {
  for (const [key, fn] of Object.entries(map)) actionHandlers.set(key, fn);
}
export function registerForms(map) {
  for (const [key, fn] of Object.entries(map)) formHandlers.set(key, fn);
}
export async function dispatchAction(action, el, event) {
  const fn = actionHandlers.get(action);
  if (!fn) return false;
  await fn(el, event);
  return true;
}
export async function dispatchForm(name, form, event) {
  const fn = formHandlers.get(name);
  if (!fn) return false;
  await fn(form, event);
  return true;
}

/* 全局基础动作 */
registerActions({
  'close-modal': () => closeModal(),
  'close-app-window': (el) => closeWindow(el.dataset.id),
  'close-toast': (el) => el.closest('.toast')?.remove(),
  'run-confirm': () => runConfirm(),
});

export { modalRoot, toastRoot };
