import { store } from '../store.js';
import { appHooks, emptyState, esc, icon, registerActions, toast } from '../ui.js';

let cache = { revision: -1, data: null };
let filter = 'all';

async function loadNotifications() {
  try {
    const res = await fetch('/api/notifications?all=1', { credentials: 'same-origin' });
    const data = await res.json();
    if (!data.ok) return;
    cache = { revision: store.state?.revision ?? -1, data };
    appHooks.refresh();
  } catch { /* 忽略 */ }
}

export function renderNotifications() {
  if (cache.revision !== (store.state?.revision ?? -1) || !cache.data) {
    loadNotifications();
    return `<div class="section-stack"><section class="card"><div class="card-body report-note">正在加载通知…</div></section></div>`;
  }
  const all = cache.data.notifications || [];
  const unread = all.filter((n) => !n.read);
  const rows = filter === 'unread' ? unread : all;
  return `<div class="section-stack">
    <section class="card">
      <div class="card-head"><div><h3 class="card-title">通知中心</h3><p class="card-sub">采购退货审批结果、待审批提醒和经营提醒；最近 90 天</p></div><span class="badge ${unread.length ? 'amber' : 'green'}">${unread.length} 条未读</span></div>
      <div class="status-tabs" style="margin:10px 0">
        <button class="status-tab ${filter === 'all' ? 'active' : ''}" data-action="notification-filter" data-filter="all" type="button">全部 ${all.length}</button>
        <button class="status-tab ${filter === 'unread' ? 'active' : ''}" data-action="notification-filter" data-filter="unread" type="button">未读 ${unread.length}</button>
      </div>
      ${rows.length ? `<div class="section-stack">${rows.map((n) => `<div class="card"><div class="card-body notification-row">
        <div class="notification-main">
          <div class="notification-title">${esc(n.title)} ${n.read ? '<span class="badge gray">已读</span>' : '<span class="badge amber">未读</span>'}</div>
          <div class="card-sub">${esc(n.detail || '')}</div>
          ${n.at ? `<div class="cell-sub">${esc(String(n.at).replace('T', ' ').slice(0, 19))}</div>` : ''}
        </div>
        <div class="row-actions">
          ${n.hash ? `<button class="btn sm" data-nav="${esc(n.hash)}" type="button">查看</button>` : ''}
          ${!n.read && n.purchaseId && n.returnId ? `<button class="btn sm" data-action="notification-read" data-purchase-id="${esc(n.purchaseId)}" data-return-id="${esc(n.returnId)}" type="button">标为已读</button>` : ''}
        </div>
      </div></div>`).join('')}</div>` : emptyState('alert', '暂无通知', filter === 'unread' ? '当前没有未读通知。' : '审批结果和待办提醒会出现在这里。')}
    </section>
  </div>`;
}

registerActions({
  'notification-filter': (el) => {
    filter = el.dataset.filter === 'unread' ? 'unread' : 'all';
    appHooks.refresh();
  },
  'notification-read': async (el) => {
    try {
      await store.action('notification.read', { purchaseId: el.dataset.purchaseId, returnId: el.dataset.returnId });
      toast('已标为已读', 'success');
      cache.revision = -1;
      appHooks.refresh();
    } catch (error) { toast(error.message, 'error'); }
  },
});
