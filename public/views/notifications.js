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

function notificationRowHTML(n) {
  return `<tr data-id="${esc(n.id || '')}" data-search="${esc(`${n.title} ${n.detail || ''}`.toLowerCase())}">
    <td>${n.read ? '<span class="badge gray dot">已读</span>' : '<span class="badge amber dot">未读</span>'}</td>
    <td class="sp-cust">${esc(n.title)}</td>
    <td class="sp-address" title="${esc(n.detail || '')}">${esc(n.detail || '—')}</td>
    <td class="sp-at mono">${n.at ? esc(String(n.at).replace('T', ' ').slice(0, 16)) : '—'}</td>
    <td class="col-ops sp-fix-end"><div class="sp-ops">
      ${n.hash ? `<button class="sp-op" data-nav="${esc(n.hash)}" type="button" title="查看">${icon('arrowRight')}</button>` : ''}
      ${!n.read && n.purchaseId && n.returnId ? `<button class="sp-op" data-action="notification-read" data-purchase-id="${esc(n.purchaseId)}" data-return-id="${esc(n.returnId)}" type="button" title="标为已读">${icon('check')}</button>` : ''}
    </div></td>
  </tr>`;
}

export function renderNotifications() {
  if (cache.revision !== (store.state?.revision ?? -1) || !cache.data) {
    loadNotifications();
    return `<div class="section-stack sp-page">
      <div class="sp-head"><div class="sp-head-text"><h2>通知中心</h2><p>采购退货审批结果、待审批提醒和经营提醒；最近 90 天</p></div></div>
      <section class="sp-card"><div class="table-empty">正在加载通知…</div></section>
    </div>`;
  }
  const all = cache.data.notifications || [];
  const unread = all.filter((n) => !n.read);
  const rows = filter === 'unread' ? unread : all;
  const tabs = [['all', '全部', all.length], ['unread', '未读', unread.length]];
  return `<div class="section-stack sp-page">
    <div class="sp-head">
      <div class="sp-head-text"><h2>通知中心</h2><p>采购退货审批结果、待审批提醒和经营提醒；最近 90 天</p></div>
      <div class="sp-head-actions">
        <button class="btn" data-action="notification-refresh" type="button">${icon('refresh')} 刷新</button>
      </div>
    </div>

    <div class="sp-money">
      <div class="sp-money-cell"><span class="sp-money-k">通知</span><span class="sp-money-v">${all.length} <em>条</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">未读</span><span class="sp-money-v ${unread.length ? 'is-due' : 'is-zero'}">${unread.length} <em>条</em></span></div>
      <div class="sp-money-cell"><span class="sp-money-k">已读</span><span class="sp-money-v">${all.length - unread.length} <em>条</em></span></div>
      <div class="sp-money-note">最近 90 天</div>
    </div>

    <div class="sp-workbar">
      <div class="sp-tabs" id="notification-tabs">${tabs.map(([key, label, count]) => `<button class="status-tab ${filter === key ? 'active' : ''}" data-action="notification-filter" data-filter="${key}" type="button">${label}<span>${count}</span></button>`).join('')}</div>
    </div>

    <section class="sp-card">
      <div class="sp-card-top">
        <span class="sp-card-meta">${filter === 'unread' ? '未读通知' : '全部通知'}</span>
        <span class="badge ${unread.length ? 'amber' : 'green'} dot">${unread.length} 条未读</span>
        <span class="sp-card-meta sp-dim">审批结果和待办提醒会出现在这里</span>
      </div>
      ${rows.length ? `<div class="table-wrap"><table class="data-table metric-table table-dense sp-table" id="notification-table">
        <colgroup><col style="width:86px"><col style="width:300px"><col><col style="width:140px"><col style="width:88px"></colgroup>
        <thead><tr><th>状态</th><th>标题</th><th>详情</th><th>时间</th><th class="col-ops sp-fix-end"></th></tr></thead>
        <tbody>${rows.map(notificationRowHTML).join('')}</tbody></table></div>`
      : emptyState('alert', '暂无通知', filter === 'unread' ? '当前没有未读通知。' : '审批结果和待办提醒会出现在这里。')}
    </section>
  </div>`;
}

registerActions({
  'notification-filter': (el) => {
    filter = el.dataset.filter === 'unread' ? 'unread' : 'all';
    appHooks.refresh();
  },
  'notification-refresh': () => {
    cache.revision = -1;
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
