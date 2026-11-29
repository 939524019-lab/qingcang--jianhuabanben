/** 礼盒协作版状态容器：服务端权威写入、CSRF、轮询协作。 */

const listeners = new Set();
let state = null;
let user = null;
let csrf = '';
let status = 'idle';
let lastError = '';
let lastSync = null;
let pendingState = null;
let pollTimer = null;
let wakeBound = false;
let eventSource = null;
let sseConnected = false;
let polling = false;
let actionBusy = false;
// v2.91（登录瘦身第 3/4 步）：state 平时是精简状态（基础资料 + 首页统计 + 客户余额），
// 单据数组只作按需取回的缓存；访问客户/总账单/对账等重页面时才拉一次整库。
const DOC_KINDS = ['sales', 'purchases', 'receipts', 'packages', 'returnOrders'];
let slimMode = false;
let fullLoaded = false;
const docCache = new Map();

function docKey(kind, id) { return `${kind}:${id}`; }

function isSlimState(value) {
  return Boolean(value) && !Array.isArray(value.sales);
}

function rememberDoc(kind, doc) {
  if (!doc || !doc.id) return;
  docCache.set(docKey(kind, doc.id), doc);
  if (!state) return;
  const list = Array.isArray(state[kind]) ? state[kind] : [];
  const index = list.findIndex((x) => x.id === doc.id);
  if (index >= 0) list[index] = doc;
  else list.push(doc);
  state[kind] = list;
}

function clearDocs() {
  docCache.clear();
  if (!state) return;
  for (const kind of DOC_KINDS) if (Array.isArray(state[kind])) state[kind] = [];
}

function mergeSlimState(next) {
  if (!state) { state = next; return; }
  state = next;
}

async function fetchDoc(kind, id, withRelated = true) {
  const key = docKey(kind, id);
  if (docCache.has(key)) return docCache.get(key);
  const data = await request(`/api/doc?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}${withRelated ? '&with=1' : ''}`);
  rememberDoc(kind, data.doc);
  for (const [relatedKind, list] of Object.entries(data.related || {})) {
    for (const doc of list) rememberDoc(relatedKind, doc);
  }
  return data.doc;
}

async function ensureDoc(kind, id, withRelated = true) {
  if (!id) return null;
  const key = docKey(kind, id);
  if (docCache.has(key)) return docCache.get(key);
  if (fullLoaded) return (state?.[kind] || []).find((x) => x.id === id) || null;
  try {
    return await fetchDoc(kind, id, withRelated);
  } catch (error) {
    if (error.code === 404) return null;
    throw error;
  }
}

async function ensureDocs(kind, ids) {
  const wanted = [...new Set((ids || []).filter(Boolean))];
  const missing = wanted.filter((id) => !docCache.has(docKey(kind, id)));
  if (missing.length && !fullLoaded) {
    const data = await request(`/api/docs?kind=${encodeURIComponent(kind)}&ids=${encodeURIComponent(missing.join(','))}`);
    for (const doc of data.docs || []) rememberDoc(kind, doc);
  }
  return wanted.map((id) => docCache.get(docKey(kind, id)) || (state?.[kind] || []).find((x) => x.id === id)).filter(Boolean);
}

async function loadSlimState() {
  const data = await request('/api/state?slim=1');
  state = data.state;
  slimMode = isSlimState(data.state);
  fullLoaded = !slimMode;
  clearDocs();
  return data;
}

async function loadFullState() {
  const data = await request('/api/state');
  state = data.state;
  fullLoaded = true;
  slimMode = false;
  docCache.clear();
  return data;
}

function emit(type, payload = {}) {
  for (const fn of listeners) {
    try { fn(type, payload); } catch (error) { console.error(error); }
  }
}

function setStatus(next, error = '') {
  status = next;
  lastError = error;
  emit('status', { status, error });
}

async function request(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  if (csrf && !['GET', 'HEAD'].includes((options.method || 'GET').toUpperCase())) {
    headers['X-CSRF-Token'] = csrf;
  }
  const response = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
    headers,
  });
  let data = {};
  try { data = await response.json(); } catch { /* 非 JSON */ }
  if (response.status === 401 && !url.includes('/api/login') && !url.includes('/api/setup')) {
    user = null;
    state = null;
    csrf = '';
    emit('auth-lost');
    throw Object.assign(new Error(data.error || '登录已失效，请重新登录'), { code: 401 });
  }
  if (!response.ok || data.ok === false) {
    throw Object.assign(new Error(data.error || `请求失败（${response.status}）`), {
      code: response.status,
      details: data.details || [],
      payload: data,
    });
  }
  return data;
}

function startPolling() {
  clearInterval(pollTimer);
  const cloud = location.protocol === 'https:' || !['localhost', '127.0.0.1', '192.168.1.35'].includes(location.hostname);
  const delay = sseConnected ? 15000 : (cloud ? 5000 : 2000);
  pollTimer = setInterval(poll, delay);
  if (!wakeBound) {
    wakeBound = true;
    document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
    window.addEventListener('focus', () => poll());
  }
}

function startEvents() {
  if (!user || !('EventSource' in window) || eventSource) return;
  try {
    eventSource = new EventSource('/api/events');
    eventSource.onopen = () => {
      sseConnected = true;
      startPolling();
    };
    eventSource.addEventListener('revision', (event) => {
      try {
        const data = JSON.parse(event.data || '{}');
        if (Number(data.revision) !== Number(state?.revision)) poll();
      } catch { /* 忽略 */ }
    });
    eventSource.onerror = () => {
      sseConnected = false;
      startPolling();
      try { eventSource.close(); } catch { /* 忽略 */ }
      eventSource = null;
      if (user) setTimeout(startEvents, 10000);
    };
  } catch { /* 浏览器不支持就只轮询 */ }
}

function stopEvents() {
  sseConnected = false;
  try { eventSource?.close(); } catch { /* 忽略 */ }
  eventSource = null;
}

/** v2.85：增量合并——只把变化的记录并进 state，不整库替换 */
function applyDelta(delta) {
  if (!delta || delta.full || !state) return false;
  if (delta.settings) state.settings = delta.settings;
  if (delta.revision) state.revision = delta.revision;
  if (delta.updatedAt) state.updatedAt = delta.updatedAt;
  for (const [kind, bucket] of Object.entries(delta.kinds || {})) {
    const existing = Array.isArray(state[kind]) ? state[kind] : [];
    const map = new Map(existing.map((x) => [x.id, x]));
    for (const record of bucket.upsert || []) {
      if (record && record.id) map.set(record.id, record);
    }
    for (const id of bucket.delete || []) map.delete(id);
    state[kind] = [...map.values()];
    if (DOC_KINDS.includes(kind)) {
      for (const record of bucket.upsert || []) if (record?.id) docCache.set(docKey(kind, record.id), record);
      for (const id of bucket.delete || []) docCache.delete(docKey(kind, id));
    }
  }
  return true;
}

async function poll() {
  if (!user || !state || actionBusy || document.hidden || polling) return;
  polling = true;
  try {
    const revision = await request('/api/revision');
    if (revision.revision === state.revision) { setStatus('synced'); return; }
    if (slimMode && !fullLoaded) {
      // 精简模式：别人改了数据，重拉基础资料 + 首页统计 + 客户余额（几 KB），单据缓存作废
      const latest = await request('/api/state?slim=1');
      pendingState = latest.state;
      state = latest.state;
      docCache.clear();
    } else {
      // v2.85：优先取增量（只有变化的几条记录），服务端返回 full 时才退回整库
      let delta = null;
      try { delta = await request('/api/changes?since=' + state.revision); } catch { delta = null; }
      if (!(delta && !delta.full && applyDelta(delta))) {
        const latest = await request('/api/state');
        pendingState = latest.state;
        state = latest.state;
      }
    }
    setStatus('remote');
    emit('remote', { state, lastSummary: revision.lastSummary, lastUserName: revision.lastUserName });
  } catch (error) {
    if (error.code !== 401) setStatus('offline', error.message);
  } finally {
    polling = false;
  }
}

export const store = {
  get state() { return state; },
  get user() { return user; },
  get csrf() { return csrf; },
  get status() { return status; },
  get error() { return lastError; },
  get lastSync() { return lastSync; },
  get hasPendingRemote() { return Boolean(pendingState); },
  get isFull() { return fullLoaded || !slimMode; },
  get pendingRemoteState() { return pendingState; },

  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  async init() {
    const boot = await request('/api/bootstrap');
    if (boot.needsSetup) return { needsSetup: true, companyName: boot.companyName, version: boot.version };
    if (!boot.user) return { needsLogin: true, companyName: boot.companyName, version: boot.version };
    user = boot.user;
    csrf = boot.csrf;
    await loadSlimState();
    lastSync = new Date();
    setStatus('synced');
    startPolling();
    startEvents();
    return { user, state };
  },

  async setup(input) {
    const data = await request('/api/setup', { method: 'POST', body: JSON.stringify(input) });
    user = data.user;
    csrf = data.csrf;
    await loadSlimState();
    lastSync = new Date();
    setStatus('synced');
    startPolling();
    startEvents();
    emit('change', { initial: true });
    return data;
  },

  async login(username, password) {
    const data = await request('/api/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    user = data.user;
    csrf = data.csrf;
    await loadSlimState();
    lastSync = new Date();
    setStatus('synced');
    startPolling();
    startEvents();
    emit('change', { initial: true });
    return data;
  },

  async logout() {
    try { await request('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
    clearInterval(pollTimer);
    stopEvents();
    user = null;
    state = null;
    csrf = '';
    pendingState = null;
    slimMode = false;
    fullLoaded = false;
    docCache.clear();
    emit('logout');
  },

  async action(type, payload = {}) {
    if (!user) throw new Error('请先登录');
    if (actionBusy) throw new Error('上一个操作还在处理中，请稍候');
    actionBusy = true;
    setStatus('saving');
    try {
      const data = await request('/api/action', {
        method: 'POST',
        // v2.69（T21）：带上当前 revision，服务端发现被别人改过会返回 409，避免后写覆盖先写
        // v2.85：light:1 只回增量（变化的几条记录），不再整库下发
        body: JSON.stringify({ type, payload: { ...payload, baseRevision: state?.revision }, light: 1 }),
      });
      if (data.delta) applyDelta(data.delta);
      else if (data.state) state = data.state;
      // 精简模式下顺便刷新首页统计/客户余额，收款、开单后当前页面立刻看到新余额
      if (slimMode && !fullLoaded) {
        try { await this.refreshSummary(); } catch { /* 统计刷新失败不影响本次操作 */ }
      }
      pendingState = null;
      lastSync = new Date();
      setStatus('synced');
      emit('change', { action: type });
      return data;
    } catch (error) {
      setStatus('error', error.message);
      if (error.code === 409 && error.payload?.code === 'STALE_REVISION') {
        try { await this.refresh(); } catch { /* 刷新失败就保持原错误提示 */ }
      }
      throw error;
    } finally {
      actionBusy = false;
    }
  },

  acceptRemote() {
    if (!pendingState) return false;
    state = pendingState;
    pendingState = null;
    if (slimMode && !fullLoaded) docCache.clear();
    lastSync = new Date();
    setStatus('synced');
    emit('change', { remote: true });
    return true;
  },

  async refresh() {
    if (!user) return;
    if (slimMode && !fullLoaded) {
      await loadSlimState();
    } else {
      await loadFullState();
    }
    pendingState = null;
    lastSync = new Date();
    setStatus('synced');
    emit('change', { refreshed: true });
  },

  /** 登录瘦身后按需取单据（详情/编辑/打印用）；已缓存则同步返回 */
  async doc(kind, id) {
    return ensureDoc(kind, id, true);
  },

  async docs(kind, ids) {
    return ensureDocs(kind, ids);
  },

  /** 客户/总账单/对账等仍需要整库的页面，进入时拉一次完整状态 */
  async ensureFull() {
    if (fullLoaded) return state;
    await loadFullState();
    lastSync = new Date();
    setStatus('synced');
    return state;
  },

  /** 刷新首页统计/客户余额（精简模式下几 KB），保留已取回的单据缓存 */
  async refreshSummary() {
    if (!slimMode || fullLoaded || !user) return false;
    const docs = {};
    for (const kind of DOC_KINDS) docs[kind] = state?.[kind] || [];
    const data = await request('/api/state?slim=1');
    state = data.state;
    for (const kind of DOC_KINDS) if (docs[kind].length) state[kind] = docs[kind];
    lastSync = new Date();
    setStatus('synced');
    return true;
  },

  balanceOf(customerId) {
    const map = state?.customerBalances;
    if (map && Object.prototype.hasOwnProperty.call(map, customerId)) return Number(map[customerId]);
    return null;
  },

  get fullLoaded() { return fullLoaded; },
  get slim() { return slimMode && !fullLoaded; },

  async previewImport(type, fileBase64) {
    if (!user) throw new Error('请先登录');
    const data = await request('/api/import', {
      method: 'POST',
      body: JSON.stringify({ type, fileBase64, preview: true }),
    });
    return data;
  },

  async importExcel(type, fileBase64) {
    if (!user) throw new Error('请先登录');
    if (actionBusy) throw new Error('上一个操作还在处理中，请稍候');
    actionBusy = true;
    setStatus('saving');
    try {
      const data = await request('/api/import', {
        method: 'POST',
        body: JSON.stringify({ type, fileBase64 }),
      });
      if (slimMode && !fullLoaded) await loadSlimState();
      else state = data.state;
      pendingState = null;
      lastSync = new Date();
      setStatus('synced');
      emit('change', { imported: type });
      return data;
    } catch (error) {
      setStatus('error', error.message);
      throw error;
    } finally {
      actionBusy = false;
    }
  },

  async changePassword(oldPassword, newPassword) {
    return request('/api/change-password', {
      method: 'POST',
      body: JSON.stringify({ oldPassword, newPassword }),
    });
  },

  async audit(limit = 200) {
    const data = await request(`/api/audit?limit=${limit}`);
    return data.audit;
  },

  async manualBackup() {
    return request('/api/backup', { method: 'POST' });
  },

  async restoreBackup(payload) {
    const data = await request('/api/restore', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (slimMode && !fullLoaded) await loadSlimState();
    else state = data.state;
    pendingState = null;
    lastSync = new Date();
    setStatus('synced');
    emit('change', { restored: true });
    return data;
  },

  startPolling,
  startEvents,
};

window.addEventListener('online', () => { if (user) poll(); });
window.addEventListener('beforeunload', (event) => {
  const form = document.querySelector('#sale-form, #purchase-form');
  if (form?.dataset.dirty === '1') {
    event.preventDefault();
    event.returnValue = '';
  }
});
