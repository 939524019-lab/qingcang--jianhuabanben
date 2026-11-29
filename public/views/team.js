import { store } from '../store.js';
import {
  appHooks, closeModal, confirmDialog, emptyState, esc, formValues, icon, money,
  openModal, registerActions, registerForms, setFormError, toast, dateTime,
} from '../ui.js';
import { downloadFile, readTextFile, stamp } from '../csv.js';

const AUDIT_LABELS = {
  'auth.setup': '创建管理员',
  'auth.login': '登录',
  'auth.logout': '退出',
  'auth.password': '修改密码',
  'sale.create': '新建销售单',
  'sale.update': '修改销售单',
  'sale.status': '销售单状态',
  'sale.payment': '销售收款',
  'purchase.create': '新建采购单',
  'purchase.update': '修改采购单',
  'purchase.status': '采购单状态',
  'purchase.payment': '采购付款',
  'product.create': '新增商品',
  'product.update': '修改商品',
  'product.toggle': '商品状态',
  'product.delete': '删除商品',
  'supplier.create': '新增供应商',
  'supplier.update': '修改供应商',
  'supplier.toggle': '供应商状态',
  'supplier.delete': '删除供应商',
  'customer.create': '新增客户',
  'customer.update': '修改客户',
  'customer.toggle': '客户状态',
  'customer.delete': '删除客户',
  'user.create': '新增成员',
  'user.update': '修改成员',
  'user.resetPassword': '重置密码',
  'settings.update': '修改店铺信息',
  'data.restore': '恢复备份',
};

const ROLE_LABEL = { admin: '管理员', sales: '业务员', readonly: '只读 + 收款', member: '业务员' };
function roleLabel(role) { return ROLE_LABEL[role] || '业务员'; }

export function renderTeam() {
  const st = store.state;
  const me = store.user;
  const isAdmin = me?.role === 'admin';
  const audit = [...st.audit].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 60);
  return `<div class="section-stack sp-page">
    <div class="sp-head"><div class="sp-head-text"><h2>设置</h2><p>成员、审计、店铺信息与数据备份</p></div></div>
    <section class="card">
      <div class="card-head"><div><h3 class="card-title">我的账号</h3><p class="card-sub">当前登录：${esc(me?.name || '')} · ${roleLabel(me?.role)}</p></div><button class="btn" data-action="self-password" type="button">${icon('key')} 修改密码</button></div>
      <div class="card-body"><div class="team-grid">
        <div class="team-card"><div class="avatar-big">${esc((me?.name || '?').slice(0, 1))}</div><div><strong>${esc(me?.name || '')}</strong><div class="card-sub">@${esc(me?.username || '')} · ${roleLabel(me?.role)}</div></div></div>
        <div class="summary-row" style="margin:0"><span>最近登录</span><strong>${esc(dateTime(me?.lastLoginAt) || '—')}</strong></div>
        <div class="summary-row" style="margin:0"><span>团队人数</span><strong>${st.users.filter((u) => u.active).length} 人</strong></div>
      </div></div>
    </section>

    <section class="card">
      <div class="card-head"><div><h3 class="card-title">团队成员</h3><p class="card-sub">三个人共用同一套商品、客户和订单数据</p></div>${isAdmin ? `<button class="btn primary" data-action="new-user" type="button">${icon('plus')} 新增成员</button>` : ''}</div>
      <div class="table-wrap"><table class="data-table metric-table table-dense sp-table">
        <thead><tr><th>成员</th><th>用户名</th><th>角色</th><th>状态</th><th>最近登录</th>${isAdmin ? '<th class="row-actions">操作</th>' : ''}</tr></thead>
        <tbody>${st.users.map((u) => `<tr>
          <td><div class="cell-title">${esc(u.name)}</div><div class="cell-sub">${u.id === me?.id ? '当前账号' : ''}</div></td>
          <td class="code-text">@${esc(u.username)}</td>
          <td><span class="badge ${u.role === 'admin' ? 'amber' : u.role === 'readonly' ? 'gray' : 'blue'}">${roleLabel(u.role)}</span></td>
          <td>${u.active ? '<span class="badge green dot">启用</span>' : '<span class="badge gray">停用</span>'}</td>
          <td class="muted">${esc(dateTime(u.lastLoginAt) || '从未登录')}</td>
          ${isAdmin ? `<td class="row-actions"><button class="icon-btn sm" data-action="edit-user" data-id="${esc(u.id)}" title="编辑">${icon('edit', 14)}</button><button class="icon-btn sm" data-action="reset-user-password" data-id="${esc(u.id)}" title="重置密码">${icon('key', 14)}</button>${u.id !== me?.id ? `<button class="icon-btn sm ${u.active ? 'danger' : ''}" data-action="toggle-user" data-id="${esc(u.id)}" title="${u.active ? '停用' : '启用'}">${icon(u.active ? 'minus' : 'check', 14)}</button>` : ''}</td>` : ''}
        </tr>`).join('')}</tbody>
      </table></div>
    </section>

    ${isAdmin ? `<section class="card">
      <div class="card-head"><div><h3 class="card-title">店铺信息</h3><p class="card-sub">打印销售单、采购单时使用</p></div></div>
      <form id="settings-form" data-form="settings"><div class="card-body"><div class="form-grid cols-2">
        <div class="field span-all"><label>店铺 / 公司名称</label><input name="companyName" value="${esc(st.settings.companyName)}" maxlength="60" /></div>
        <div class="field"><label>联系电话</label><input name="phone" value="${esc(st.settings.phone)}" maxlength="40" /></div>
        <div class="field"><label>地址</label><input name="address" value="${esc(st.settings.address)}" maxlength="120" /></div>
        <div class="field span-all"><label>单据底部说明</label><input name="printNote" value="${esc(st.settings.printNote)}" maxlength="200" /></div>
        <div class="field"><label>垫资提醒阈值（0=关闭）</label><input name="advanceLimit" type="number" min="0" step="0.01" value="${st.settings.advanceLimit || 0}" /><span class="hint">销售确认时，客户累计垫资超过该金额会提示管理员</span></div>
        <div class="field"><label>改价审批阈值（0=关闭）</label><input name="approvalAmount" type="number" min="0" step="0.01" value="${st.settings.approvalAmount || 0}" /><span class="hint">单次改价金额变化超过该值，需要管理员操作</span></div>
        <div class="field span-all"><label>企微/微信机器人 webhook（选填）</label><input name="pushWebhook" value="${esc(st.settings.pushWebhook || '')}" placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..." maxlength="300" /><span class="hint">配置后可把采购单推送到采购群；未配置时用复制文本兜底</span></div>
      </div><div class="form-error" hidden></div></div>
      <div class="card-foot btn-row right"><button class="btn primary" type="submit">${icon('check')} 保存店铺信息</button></div></form>
    </section>` : ''}

    <section class="card">
      <div class="card-head"><div><h3 class="card-title">操作审计</h3><p class="card-sub">谁在什么时候改了什么；日志只增不删</p></div>
        <div class="btn-row"><span class="badge blue">最近 ${audit.length} 条</span><button class="btn sm ghost" data-action="audit-more" type="button">查看更多</button></div></div>
      ${audit.length ? `<div class="table-wrap"><table class="data-table audit-table"><thead><tr><th>时间</th><th>成员</th><th>操作</th><th>内容</th></tr></thead><tbody>
        ${audit.map((a) => `<tr><td class="muted mono" style="white-space:nowrap">${esc(dateTime(a.at))}</td><td><strong>${esc(a.userName)}</strong></td><td><span class="badge gray">${esc(AUDIT_LABELS[a.action] || a.action)}</span></td><td>${esc(a.summary)}</td></tr>`).join('')}
      </tbody></table></div>` : emptyState('clipboard', '还没有操作记录', '', '')}
    </section>

    ${isAdmin ? `<section class="card">
      <div class="card-head"><div><h3 class="card-title">季度管理</h3><p class="card-sub">端午 / 中秋 / 春节；封账是记账冻结标记——仍可改单，但每次改动都会留审计</p></div>
        <button class="btn primary" data-action="season-new" type="button">${icon('plus')} 开新季</button></div>
      <div class="card-body">
        ${(st.settings.seasons || []).length ? `<div class="table-wrap"><table class="data-table metric-table table-dense sp-table"><thead><tr><th>季度</th><th>起止</th><th>状态</th><th class="row-actions">操作</th></tr></thead><tbody>
          ${(st.settings.seasons || []).slice().sort((a, b) => String(b.startDate).localeCompare(String(a.startDate))).map((s) => `<tr>
            <td><strong>${esc(s.name)}</strong>${s.id === st.settings.activeSeasonId ? ' <span class="badge blue">当前</span>' : ''}</td>
            <td class="muted mono">${esc(s.startDate)} ~ ${esc(s.endDate)}</td>
            <td>${s.closedAt ? `<span class="badge amber">已封账</span><div class="cell-sub">${esc(dateTime(s.closedAt))} · ${esc(s.closedByName || '')}</div>` : '<span class="badge green">进行中</span>'}</td>
            <td class="row-actions">${s.closedAt
              ? `<button class="btn sm ghost" data-action="season-reopen" data-id="${esc(s.id)}" data-name="${esc(s.name)}" type="button">撤销封账</button>`
              : `<button class="btn sm" data-action="season-close" data-id="${esc(s.id)}" data-name="${esc(s.name)}" type="button">封账</button>`}
              <button class="btn sm ghost" data-action="season-activate" data-id="${esc(s.id)}" type="button">设为当前</button></td>
          </tr>`).join('')}
        </tbody></table></div>` : '<div class="report-note">还没有建季度。建议先把今年三季（端午/中秋/春节）建出来；节后点「封账」标记冻结（改单仍允许，但会留审计），查询、导出、对账都不受影响。</div>'}
      </div>
    </section>` : ''}

    ${isAdmin ? `<section class="card">
      <div class="card-head"><div><h3 class="card-title">数据体检</h3><p class="card-sub">库大小、单据条数、备份占用、磁盘余量</p></div>
        <button class="btn" data-action="data-stats" type="button">${icon('chart')} 查看</button></div>
      <div class="card-body"><div class="report-note">整库是一个 JSON 文件，每次保存整份重写——数据越大越慢。这里能看到增长趋势和剩余空间，超标会标红。</div></div>
    </section>` : ''}

    ${isAdmin ? `<section class="card">
      <div class="card-head"><div><h3 class="card-title">H5 查单</h3><p class="card-sub">客户用销售详情里的「查单链接」查看订单；链接带有效期、可撤销</p></div>
        <button class="btn" data-action="h5-log" type="button">${icon('clipboard')} 查询日志</button></div>
      <div class="card-body"><div class="report-note">查询日志记录单号、IP、时间和结果（最多保留 1000 条）；每 IP 每分钟限 20 次的计数也来自这份日志，重启不会清零。</div></div>
    </section>` : ''}

    ${isAdmin ? `<section class="card">
      <div class="card-head"><div><h3 class="card-title">数据安全</h3><p class="card-sub">服务端每次保存前自动备份，最多保留 60 份</p></div></div>
      <div class="card-body">
        <div class="setting-row"><div><h4>导出全部业务数据</h4><p>生成一个 Excel 文件，包含商品库、供应商、客户、销售单明细、采购单明细，方便对账和交接。</p></div><button class="btn" data-action="export-all-business" type="button">${icon('download')} 导出 Excel</button></div>
        <div class="setting-row"><div><h4>下载完整备份</h4><p>系统级 JSON 备份，包含成员、密码散列和审计记录，用于整库恢复，不用于日常查看。</p></div><button class="btn" data-action="download-backup" type="button">${icon('database')} 下载 JSON</button></div>
        <div class="setting-row"><div><h4>立即在服务器备份</h4><p>备份文件保存在数据目录的 backups 子目录，可在「备份管理」里下载或恢复。</p></div>
          <div class="btn-row"><button class="btn" data-action="backup-manager" type="button">${icon('database')} 备份管理</button><button class="btn primary" data-action="server-backup" type="button">${icon('database')} 立即备份</button></div></div>
        <div class="setting-row"><div><h4>导入备份</h4><p>覆盖当前全部数据。仅管理员可操作，导入前会保留一份当前数据。</p></div><label class="btn" style="margin:0;cursor:pointer">${icon('upload')} 选择备份<input id="restore-file" type="file" accept=".json,application/json" hidden /></label></div>
      </div>
    </section>` : ''}

    <div class="banner info">${icon('help')}<div>管理员拥有全部权限；业务员可做报价、销售、采购、收款等业务动作；只读账号只能查询和登记收款，不能改价/拆单/导出。所有修改都会记录操作人和变更事件。</div></div>
  </div>`;
}

/* ---------------- 成员弹窗 ---------------- */
function openUserForm(id = '') {
  const user = store.state.users.find((u) => u.id === id);
  openModal({
    title: user ? '编辑成员' : '新增成员',
    subtitle: user ? `@${user.username}` : '给另外两位伙伴创建账号',
    size: 'sm',
    body: `<form id="user-form" data-form="user" data-id="${esc(id)}">
      <div class="form-grid cols-2">
        <div class="field"><label>姓名 <span style="color:var(--danger)">*</span></label><input name="name" value="${esc(user?.name || '')}" maxlength="60" required /></div>
        <div class="field"><label>角色</label><select name="role"><option value="sales" ${!user || user.role === 'sales' || user.role === 'member' ? 'selected' : ''}>业务员（业务数据，成本可见）</option><option value="readonly" ${user?.role === 'readonly' ? 'selected' : ''}>只读 + 收款（仅登记/查询收款，成本/手机脱敏，不可导出）</option><option value="admin" ${user?.role === 'admin' ? 'selected' : ''}>管理员（全部权限、成员和备份）</option></select></div>
        ${!user ? `<div class="field"><label>用户名 <span style="color:var(--danger)">*</span></label><input name="username" placeholder="字母/数字，2-40 位" maxlength="40" required /></div><div class="field"><label>初始密码 <span style="color:var(--danger)">*</span></label><input name="password" type="password" placeholder="至少 8 位" minlength="8" required /></div>` : `<div class="field span-all"><label class="checkbox-line"><input type="checkbox" name="active" ${user.active ? 'checked' : ''} /> 启用该账号</label></div>`}
      </div><div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="user-form">${icon('check')} 保存</button>`,
  });
}

function openResetUserPassword(id) {
  const user = store.state.users.find((u) => u.id === id);
  if (!user) return;
  openModal({
    title: '重置密码', subtitle: `${user.name} · @${user.username}`, size: 'sm',
    body: `<form id="reset-password-form" data-form="reset-password" data-id="${esc(id)}"><div class="field"><label>新密码</label><input name="password" type="password" minlength="8" placeholder="至少 8 位" required /></div><div class="form-error" hidden></div></form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="reset-password-form">重置密码</button>`,
  });
}

function openSelfPassword() {
  openModal({
    title: '修改我的密码', subtitle: '修改后下次登录使用新密码', size: 'sm',
    body: `<form id="self-password-form" data-form="self-password"><div class="field"><label>当前密码</label><input name="oldPassword" type="password" required /></div><div class="field"><label>新密码</label><input name="newPassword" type="password" minlength="8" required /><span class="hint">至少 8 位</span></div><div class="form-error" hidden></div></form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="self-password-form">保存新密码</button>`,
  });
}

/* ---------------- 备份 ---------------- */
async function downloadBackup() {
  try {
    const response = await fetch('/api/export', { credentials: 'same-origin' });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || '下载失败');
    }
    const blob = await response.blob();
    downloadFile(`轻仓礼盒备份-${stamp()}.json`, blob, 'application/json');
    toast('完整备份已下载');
  } catch (error) { toast(error.message, 'error'); }
}

async function restoreFile(file) {
  if (!file) return;
  try {
    const text = await readTextFile(file);
    const payload = JSON.parse(text);
    const state = payload.state || payload;
    const counts = {
      products: state.products?.length || 0,
      sales: state.sales?.length || 0,
      purchases: state.purchases?.length || 0,
      users: state.users?.length || 0,
    };
    confirmDialog({
      title: '确认导入备份',
      message: `备份包含 <strong>${counts.products}</strong> 个商品、<strong>${counts.sales}</strong> 张销售单、<strong>${counts.purchases}</strong> 张采购单、<strong>${counts.users}</strong> 个成员。<br/><br/>导入会覆盖当前全部数据，系统会先自动备份当前数据。`,
      confirmText: '覆盖并导入', danger: true,
      onConfirm: async () => {
        try {
          const result = await store.restoreBackup(payload);
          toast('备份已导入');
          if (result.relogin) {
            toast('当前账号不在备份中，请重新登录', 'warn', 5000);
            setTimeout(() => location.reload(), 800);
          } else {
            appHooks.refresh();
          }
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  } catch (error) {
    toast(error instanceof SyntaxError ? '不是有效的 JSON 备份文件' : error.message, 'error');
  }
}

/* ---------------- 审计查看更多（v2.70 / T20） ---------------- */
function auditRowHTML(a) {
  return `<tr><td class="muted mono" style="white-space:nowrap">${esc(dateTime(a.at))}</td><td><strong>${esc(a.userName || '')}</strong></td><td><span class="badge gray">${esc(AUDIT_LABELS[a.action] || a.action)}</span></td><td>${esc(a.summary || '')}</td></tr>`;
}

async function openAuditAll() {
  openModal({
    title: '操作审计',
    subtitle: '日志只增不删；这里查最近的 500 条，可按成员/内容过滤',
    size: 'xl',
    body: `<div class="toolbar" style="margin-bottom:8px"><div class="field" style="margin:0;flex:1"><label>过滤（成员 / 操作 / 内容）</label><input id="audit-filter" placeholder="例如 王明、退货、登录" autocomplete="off" /></div>
      <div class="btn-row" style="align-items:flex-end"><button class="btn" data-action="export-audit" type="button">${icon('download')} 导出 CSV</button></div></div>
      <div id="audit-all-body"><div class="report-note">加载中…</div></div>`,
    footer: `<button class="btn" data-action="close-modal" type="button">关闭</button>`,
  });
  try {
    const list = await store.audit(500);
    const rows = [...list].sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const render = (keyword = '') => {
      const kw = String(keyword || '').trim().toLowerCase();
      const hit = kw
        ? rows.filter((a) => `${a.userName} ${a.action} ${AUDIT_LABELS[a.action] || ''} ${a.summary}`.toLowerCase().includes(kw))
        : rows;
      const box = document.querySelector('#audit-all-body');
      if (!box) return;
      box.innerHTML = hit.length
        ? `<div class="report-note">共 ${hit.length} 条（最多 500）</div><div class="table-wrap" style="max-height:52vh;overflow:auto"><table class="data-table audit-table"><thead><tr><th>时间</th><th>成员</th><th>操作</th><th>内容</th></tr></thead><tbody>${hit.map(auditRowHTML).join('')}</tbody></table></div>`
        : '<div class="table-empty">没有匹配的记录</div>';
    };
    render();
    document.querySelector('#audit-filter')?.addEventListener('input', (event) => render(event.target.value));
  } catch (error) {
    const box = document.querySelector('#audit-all-body');
    if (box) box.innerHTML = `<div class="form-error">${esc(error.message)}</div>`;
  }
}

function exportAuditCsv(list) {
  const header = ['时间', '成员', '操作', '内容'];
  const lines = [header, ...list.map((a) => [dateTime(a.at), a.userName || '', AUDIT_LABELS[a.action] || a.action, a.summary || ''])];
  const csv = lines.map((cols) => cols.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  downloadFile(`操作审计-${stamp()}.csv`, new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' }), 'text/csv');
}

/* ---------------- 季度管理（v2.79 / T31） ---------------- */
function openSeasonForm() {
  const today = new Date();
  const iso = (d) => d.toISOString().slice(0, 10);
  openModal({
    title: '开新季',
    subtitle: '建一个季度（端午 / 中秋 / 春节……），日期区间决定哪些单据受封账保护',
    size: 'md',
    body: `<form id="season-form" data-form="season">
      <div class="field"><label>季度名称 <span style="color:var(--danger)">*</span></label><input name="name" placeholder="例如 2027 春节" maxlength="40" required /></div>
      <div class="form-grid cols-2">
        <div class="field"><label>开始日期 <span style="color:var(--danger)">*</span></label><input name="startDate" type="date" value="${iso(today)}" required /></div>
        <div class="field"><label>结束日期 <span style="color:var(--danger)">*</span></label><input name="endDate" type="date" value="${iso(today)}" required /></div>
      </div>
      <div class="banner info">${icon('help')}<div>季度只是给单据打个日期范围标签：封账后这个区间里的销售单/采购单不能再改内容或删除，但<strong>查询、导出、对账、收款、发货都不受影响</strong>。随时可以撤销封账。</div></div>
      <div class="form-error" hidden></div>
    </form>`,
    footer: `<button class="btn" data-action="close-modal" type="button">取消</button><button class="btn primary" type="submit" form="season-form">创建</button>`,
  });
}

/* ---------------- 数据体检（v2.77 / T29） ---------------- */
function fmtBytes(bytes) {
  const n = Number(bytes || 0);
  if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

async function openDataStats() {
  openModal({
    title: '数据体检',
    subtitle: '看库有多大、增长多快、还剩多少空间',
    size: 'lg',
    body: '<div id="stats-body"><div class="report-note">加载中…</div></div>',
    footer: `<button class="btn" data-action="close-modal" type="button">关闭</button>`,
  });
  try {
    const res = await fetch('/api/stats', { credentials: 'same-origin' });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || '读取失败');
    const t = data.thresholds || {};
    const dbTone = data.dbBytes >= t.dbDanger ? 'red' : data.dbBytes >= t.dbWarn ? 'amber' : 'green';
    const dbText = data.dbBytes >= t.dbDanger ? '偏大，建议尽快归档' : data.dbBytes >= t.dbWarn ? '开始变大，注意归档' : '健康';
    const backupTone = data.backups.bytes >= t.backupWarn ? 'amber' : 'green';
    const diskTone = (data.disk && data.disk.free < t.diskDanger) ? 'red' : 'green';
    const box = document.querySelector('#stats-body');
    if (!box) return;
    box.innerHTML = `
      <div class="table-wrap"><table class="data-table metric-table table-dense sp-table"><thead><tr><th>指标</th><th>当前</th><th>建议</th></tr></thead><tbody>
        <tr><td>数据库文件</td><td><strong>${fmtBytes(data.dbBytes)}</strong><div class="cell-sub code-text">${esc(data.dbPath || '')}</div></td>
          <td><span class="badge ${dbTone}">${dbText}</span><div class="cell-sub">&lt; 10MB 流畅；10–25MB 变慢；&gt; 25MB 需归档</div></td></tr>
        <tr><td>自动备份</td><td><strong>${data.backups.count} 份 · ${fmtBytes(data.backups.bytes)}</strong></td>
          <td><span class="badge ${backupTone}">${data.backups.bytes >= t.backupWarn ? '占用偏多' : '正常'}</span><div class="cell-sub">保留 60 份；备份体积 ≈ 库大小 × 60</div></td></tr>
        <tr><td>磁盘剩余</td><td><strong>${data.disk ? fmtBytes(data.disk.free) + ' / ' + fmtBytes(data.disk.total) : '未知'}</strong></td>
          <td><span class="badge ${diskTone}">${data.disk && data.disk.free < t.diskDanger ? '空间紧张' : '充足'}</span></td></tr>
        <tr><td>销售单</td><td><strong>${data.counts.sales}</strong> 张</td><td>按每张约 2.5KB 估算，当前还能放约 <strong>${data.estimatedSalesCapacity}</strong> 张</td></tr>
        <tr><td>采购单 / 收款单 / 包裹</td><td>${data.counts.purchases} / ${data.counts.receipts} / ${data.counts.packages}</td><td></td></tr>
        <tr><td>退货单 / 客户 / 供应商 / 商品</td><td>${data.counts.returnOrders} / ${data.counts.customers} / ${data.counts.suppliers} / ${data.counts.products}</td><td></td></tr>
        <tr><td>操作审计 / 变更事件</td><td>${data.auditCount} / ${data.changeEventCount} 条</td><td>审计上限 5000 条、变更事件 20000 条，超了自动截掉最老的</td></tr>
      </tbody></table></div>
      <div class="report-note" style="margin-top:8px">整库是一个 JSON 文件，每次保存会整份重写：数据越大，保存越慢、备份越占盘。到“偏大”就开始考虑归档老单据。</div>`;
  } catch (error) {
    const box = document.querySelector('#stats-body');
    if (box) box.innerHTML = `<div class="form-error">${esc(error.message)}</div>`;
  }
}

/* ---------------- H5 查询日志（v2.71 / T07） ---------------- */
async function openH5Log() {
  openModal({
    title: 'H5 查询日志',
    subtitle: '最近 300 条；单号、IP、时间、结果',
    size: 'lg',
    body: '<div id="h5-log-body"><div class="report-note">加载中…</div></div>',
    footer: `<button class="btn" data-action="close-modal" type="button">关闭</button>`,
  });
  try {
    const res = await fetch('/api/h5-queries?limit=300', { credentials: 'same-origin' });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || '读取失败');
    const rows = data.queries || [];
    const box = document.querySelector('#h5-log-body');
    if (!box) return;
    box.innerHTML = rows.length
      ? `<div class="table-wrap" style="max-height:56vh;overflow:auto"><table class="data-table metric-table table-dense sp-table"><thead><tr><th>时间</th><th>单号 / 类型</th><th>IP</th><th>来源</th><th>结果</th></tr></thead><tbody>
          ${rows.map((q) => `<tr>
            <td class="muted mono" style="white-space:nowrap">${esc(dateTime(q.at))}</td>
            <td class="code-text">${esc(q.no || '')}</td>
            <td class="mono">${esc(q.ip || '')}</td>
            <td>${q.via === 'token' ? '<span class="badge blue">分享链接</span>' : '<span class="badge gray">单号+后四位</span>'}</td>
            <td>${q.ok ? '<span class="badge green">成功</span>' : `<span class="badge red">失败</span> <span class="muted">${esc(q.reason || '')}</span>`}</td>
          </tr>`).join('')}
        </tbody></table></div>`
      : '<div class="table-empty">还没有查询记录</div>';
  } catch (error) {
    const box = document.querySelector('#h5-log-body');
    if (box) box.innerHTML = `<div class="form-error">${esc(error.message)}</div>`;
  }
}

/* ---------------- 备份管理（v2.72 / T22） ---------------- */
function formatSize(bytes) {
  const n = Number(bytes || 0);
  if (n > 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n > 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

async function openBackupManager() {
  openModal({
    title: '备份管理',
    subtitle: '服务端每次保存前自动备份，最多保留 60 份；恢复前会自动再存一份当前数据',
    size: 'xl',
    body: `<div class="toolbar" style="margin-bottom:8px"><div class="report-note">备份在数据目录的 backups 子目录；恢复会覆盖当前数据，只在确认数据损坏时使用。</div>
      <button class="btn" data-action="backup-now" type="button">${icon('database')} 立即备份</button></div>
      <div id="backup-list-body"><div class="report-note">加载中…</div></div>`,
    footer: `<button class="btn" data-action="close-modal" type="button">关闭</button>`,
  });
  await renderBackupList();
}

async function renderBackupList() {
  const box = document.querySelector('#backup-list-body');
  if (!box) return;
  try {
    const res = await fetch('/api/backups', { credentials: 'same-origin' });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || '读取备份失败');
    const list = data.backups || [];
    box.innerHTML = list.length
      ? `<div class="report-note">共 ${list.length} 份 · 数据目录 ${esc(data.dataDir || '')}</div>
        <div class="table-wrap" style="max-height:50vh;overflow:auto"><table class="data-table metric-table table-dense sp-table"><thead><tr><th>时间</th><th>revision</th><th class="num">大小</th><th>文件</th><th class="row-actions">操作</th></tr></thead><tbody>
        ${list.map((b) => `<tr>
          <td class="mono" style="white-space:nowrap">${esc(dateTime(b.mtime))}</td>
          <td>r${b.revision}</td>
          <td class="num">${formatSize(b.size)}</td>
          <td class="code-text" style="font-size:11px">${esc(b.name)}</td>
          <td class="row-actions"><button class="btn sm ghost" data-action="backup-download" data-name="${esc(b.name)}" type="button">下载</button>
            <button class="btn sm" data-action="backup-restore" data-name="${esc(b.name)}" data-rev="${b.revision}" type="button">恢复</button></td>
        </tr>`).join('')}
        </tbody></table></div>`
      : '<div class="table-empty">还没有备份</div>';
  } catch (error) {
    box.innerHTML = `<div class="form-error">${esc(error.message)}</div>`;
  }
}

/* ---------------- 注册 ---------------- */
registerActions({
  'season-new': () => openSeasonForm(),
  'season-close': (el) => {
    confirmDialog({
      title: `封账「${el.dataset.name}」`,
      message: `<div style="line-height:1.9;text-align:left">封账后，这个季度标记为「已冻结」，用于对账口径提醒。<br/>
        <strong>仍然可以改单、删单</strong>（节后对账差异要能修正），但每次改动都会写一条审计留痕；随时可以撤销封账。</div>`,
      confirmText: '确认封账',
      danger: true,
      onConfirm: async () => {
        try {
          await store.action('season.close', { id: el.dataset.id });
          toast('已封账，该季单据改为只读', 'success', 4000);
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  },
  'season-reopen': (el) => {
    confirmDialog({
      title: `撤销封账「${el.dataset.name}」`,
      message: '撤销后这个季度的单据恢复可编辑。操作会写审计日志。',
      confirmText: '确认撤销',
      danger: true,
      onConfirm: async () => {
        try {
          await store.action('season.reopen', { id: el.dataset.id });
          toast('已撤销封账，该季单据可以编辑了', 'success', 4000);
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error', 5000); }
      },
    });
  },
  'season-activate': async (el) => {
    try {
      await store.action('season.activate', { id: el.dataset.id });
      toast('已切换当前季度');
      appHooks.refresh();
    } catch (error) { toast(error.message, 'error', 4000); }
  },
  'data-stats': () => openDataStats(),
  'backup-manager': () => openBackupManager(),
  'backup-now': async () => {
    try {
      const res = await fetch('/api/backups', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': store.csrf },
        body: JSON.stringify({ action: 'create' }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '备份失败');
      toast(`已备份：${data.name}`, 'success', 4000);
      await renderBackupList();
    } catch (error) { toast(error.message, 'error'); }
  },
  'backup-download': (el) => {
    window.location.href = `/api/backups/download?name=${encodeURIComponent(el.dataset.name)}`;
  },
  'backup-restore': (el) => {
    const name = el.dataset.name;
    const rev = el.dataset.rev;
    confirmDialog({
      title: '恢复数据',
      message: `<div style="line-height:1.9;text-align:left">将用备份 <strong>${esc(name)}</strong>（r${esc(rev)}）覆盖当前数据。<br/>
        恢复前会自动把当前数据另存一份，但仍请确认：当前没有别人正在录单。</div>`,
      confirmText: '继续',
      danger: true,
      onConfirm: () => {
        confirmDialog({
          title: '再次确认恢复',
          message: `恢复后当前 revision 的数据会被覆盖，操作写入审计。确定恢复 <strong>${esc(name)}</strong>？`,
          confirmText: '确认恢复',
          danger: true,
          onConfirm: async () => {
            try {
              const res = await fetch('/api/backups', {
                method: 'POST', credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': store.csrf },
                body: JSON.stringify({ action: 'restore', name }),
              });
              const data = await res.json();
              if (!res.ok || !data.ok) throw new Error(data.error || '恢复失败');
              closeModal();
              toast(`已从备份恢复，当前 revision ${data.revision}`, 'success', 5000);
              appHooks.refresh();
            } catch (error) { toast(error.message, 'error', 5000); }
          },
        });
      },
    });
  },
  'h5-log': () => openH5Log(),
  'audit-more': () => openAuditAll(),
  'export-audit': async () => {
    try {
      const list = await store.audit(500);
      exportAuditCsv([...list].sort((a, b) => String(b.at).localeCompare(String(a.at))));
      toast('审计已导出');
    } catch (error) { toast(error.message, 'error'); }
  },
  'new-user': () => openUserForm(),
  'edit-user': (el) => openUserForm(el.dataset.id),
  'reset-user-password': (el) => openResetUserPassword(el.dataset.id),
  'toggle-user': (el) => {
    const user = store.state.users.find((u) => u.id === el.dataset.id);
    if (!user) return;
    confirmDialog({
      title: user.active ? '停用成员' : '启用成员',
      message: user.active ? `停用后「${esc(user.name)}」将无法登录，但历史操作记录保留。` : `确认重新启用「${esc(user.name)}」？`,
      confirmText: user.active ? '停用' : '启用', danger: user.active,
      onConfirm: async () => {
        try {
          await store.action('user.update', { id: user.id, input: { active: !user.active } });
          toast(user.active ? '成员已停用' : '成员已启用');
          appHooks.refresh();
        } catch (error) { toast(error.message, 'error'); }
      },
    });
  },
  'self-password': () => openSelfPassword(),
  'download-backup': () => downloadBackup(),
  'server-backup': async () => {
    try {
      const data = await store.manualBackup();
      toast(`备份成功：${data.file}`, 'success', 4200);
    } catch (error) { toast(error.message, 'error'); }
  },
  'refresh-audit': () => appHooks.refresh(),
});

document.addEventListener('change', (event) => {
  if (event.target.id === 'restore-file' && event.target.files?.[0]) {
    restoreFile(event.target.files[0]);
    event.target.value = '';
  }
});

registerForms({
  season: async (form) => {
    const values = formValues(form);
    try {
      await store.action('season.create', { input: { name: values.name, startDate: values.startDate, endDate: values.endDate } });
      closeModal();
      toast(`季度「${values.name}」已创建，并设为当前季`, 'success', 4000);
      appHooks.refresh();
    } catch (error) { setFormError(form, error.message); }
  },
  settings: async (form) => {
    const values = formValues(form);
    try {
      await store.action('settings.update', { input: { ...values } });
      toast('店铺信息已保存'); appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  user: async (form) => {
    const values = formValues(form);
    const id = form.dataset.id;
    try {
      if (id) {
        await store.action('user.update', { id, input: { name: values.name, role: values.role, active: values.active } });
        toast('成员资料已更新');
      } else {
        await store.action('user.create', { input: { name: values.name, username: values.username, password: values.password, role: values.role } });
        toast('成员已创建，可以把用户名和初始密码发给对方');
      }
      closeModal(); appHooks.refresh();
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'reset-password': async (form) => {
    const values = formValues(form);
    try {
      await store.action('user.resetPassword', { id: form.dataset.id, password: values.password });
      closeModal(); toast('密码已重置，请把新密码告知对方');
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
  'self-password': async (form) => {
    const values = formValues(form);
    try {
      await store.changePassword(values.oldPassword, values.newPassword);
      closeModal(); toast('密码已修改');
    } catch (error) { setFormError(form, error.message); toast(error.message, 'error'); }
  },
});

