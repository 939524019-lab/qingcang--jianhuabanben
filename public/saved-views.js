/**
 * 通用查询视图：把当前列表筛选条件保存到本机，可一键恢复。
 * 用于采购/包裹/收款/退货等没有独立视图模块的列表。
 */
import { appHooks, esc, icon, openModal, closeModal, toast } from './ui.js';
import { getFilterState, resetFilters, setFilter } from './filters.js';

const KEY_PREFIX = 'qc-list-views:';

function loadViews(tableId) {
  try {
    const list = JSON.parse(localStorage.getItem(KEY_PREFIX + tableId) || '[]');
    return Array.isArray(list) ? list.filter((v) => v && v.name && v.filters) : [];
  } catch { return []; }
}
function saveViews(tableId, list) {
  try { localStorage.setItem(KEY_PREFIX + tableId, JSON.stringify(list)); } catch { /* 忽略 */ }
}

export function openSavedViews({ tableId, title = '查询视图', onApplied }) {
  const views = loadViews(tableId);
  openModal({
    title,
    subtitle: '保存当前筛选条件，下次一键恢复',
    size: 'md',
    body: `<form id="saved-view-form" data-view-table="${esc(tableId)}">
      <div class="field"><label>视图名称</label><div style="display:flex;gap:8px"><input name="name" maxlength="30" placeholder="例如：待直发 / 超时未签 / 有预收" /><button class="btn primary" type="submit">保存当前筛选</button></div></div>
      <div class="form-error" hidden></div>
    </form>
    <div class="linked-box" style="margin-top:12px"><div class="linked-head"><strong>已保存视图（${views.length}）</strong></div>
      ${views.length ? views.map((v, i) => `<div class="linked-row"><span>${esc(v.name)}</span><span style="margin-left:auto;display:flex;gap:6px"><button class="btn sm" data-view-apply="${i}" type="button">应用</button><button class="icon-btn sm danger" data-view-delete="${i}" title="删除" type="button">${icon('trash', 13)}</button></span></div>`).join('') : '<div class="report-note">还没有保存的视图</div>'}
    </div>`,
    footer: '<button class="btn" data-action="close-modal" type="button">关闭</button>',
  });
  setTimeout(() => {
    const form = document.querySelector('#saved-view-form');
    form?.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = String(new FormData(form).get('name') || '').trim();
      if (!name) { toast('请填写视图名称', 'warn'); return; }
      const filters = { ...(getFilterState(tableId) || {}) };
      const list = loadViews(tableId).filter((v) => v.name !== name);
      list.unshift({ name, filters, at: new Date().toISOString() });
      saveViews(tableId, list.slice(0, 30));
      closeModal();
      toast(`已保存视图：${name}`, 'success');
    });
    document.querySelectorAll('[data-view-apply]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = loadViews(tableId)[Number(btn.dataset.viewApply)];
        if (!view) return;
        resetFilters(tableId);
        for (const [key, value] of Object.entries(view.filters || {})) {
          if (value !== undefined && value !== null && value !== '') setFilter(tableId, key, value);
        }
        closeModal();
        toast(`已应用视图：${view.name}`);
        if (typeof onApplied === 'function') onApplied(view);
        else appHooks.refresh();
      });
    });
    document.querySelectorAll('[data-view-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const list = loadViews(tableId);
        list.splice(Number(btn.dataset.viewDelete), 1);
        saveViews(tableId, list);
        closeModal();
        openSavedViews({ tableId, title, onApplied });
      });
    });
  }, 0);
}
