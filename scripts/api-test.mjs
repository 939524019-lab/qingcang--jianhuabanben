/** 礼盒协作版接口与权限测试。需先启动服务。用法：node scripts/api-test.mjs [base] */
const base = process.argv[2] || 'http://127.0.0.1:4176';

function assert(condition, message) {
  if (!condition) throw new Error(`断言失败：${message}`);
}

class Client {
  constructor() { this.cookies = new Map(); this.csrf = ''; }
  cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  storeCookies(response) {
    const raw = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
    for (const line of raw) {
      const [pair] = line.split(';');
      const index = pair.indexOf('=');
      if (index > 0) this.cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
    }
  }
  async request(path, { method = 'GET', body, csrf = true } = {}) {
    const headers = {};
    if (this.cookies.size) headers.Cookie = this.cookieHeader();
    if (body !== undefined) headers['Content-Type'] = 'application/json; charset=utf-8';
    if (csrf && this.csrf && method !== 'GET') headers['X-CSRF-Token'] = this.csrf;
    const response = await fetch(`${base}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual',
    });
    this.storeCookies(response);
    let data = {};
    try { data = await response.json(); } catch { /* ignore */ }
    return { status: response.status, data, headers: response.headers };
  }
  async login(username, password) {
    const response = await this.request('/api/login', { method: 'POST', body: { username, password }, csrf: false });
    if (response.status === 200) this.csrf = response.data.csrf;
    return response;
  }
}

const admin = new Client();
const member = new Client();

const boot = await admin.request('/api/bootstrap', { csrf: false });
assert(boot.data.needsSetup === false, '系统应已完成初始化');
assert(boot.data.user === null, '未登录时 bootstrap 不应返回用户');

const unauth = await admin.request('/api/state', { csrf: false });
assert(unauth.status === 401, '未登录访问数据应 401');

const wrong = await admin.login('wangming', 'wrong-password');
assert(wrong.status === 401, '错误密码应 401');

const loginAdmin = await admin.login('wangming', 'demo2026');
assert(loginAdmin.status === 200 && loginAdmin.data.user.role === 'admin', '管理员登录应成功');
assert(loginAdmin.data.state.users.every((u) => !('passwordHash' in u) && !('passwordSalt' in u)), '返回给前端的数据不能含密码散列');

const stateResponse = await admin.request('/api/state');
assert(stateResponse.status === 200, '登录后读取状态应成功');
const state = stateResponse.data.state;
assert(state.products.length > 0 && state.customers.length > 0, '测试数据应包含商品和客户');

const noCsrf = await admin.request('/api/action', {
  method: 'POST', csrf: false,
  body: { type: 'customer.create', payload: { input: { name: '无令牌' } } },
});
assert(noCsrf.status === 403, '缺少 CSRF 令牌应 403');

const loginMember = await member.login('lina', 'demo2026');
assert(loginMember.status === 200 && loginMember.data.user.role === 'member', '成员登录应成功');

const memberSettings = await member.request('/api/action', {
  method: 'POST', body: { type: 'settings.update', input: { companyName: '越权' } },
});
assert(memberSettings.status === 403, '成员修改店铺设置应 403');

const memberUser = await member.request('/api/action', {
  method: 'POST', body: { type: 'user.create', input: { name: '越权', username: 'hacker', password: '12345678' } },
});
assert(memberUser.status === 403, '成员新增账号应 403');

const memberExport = await member.request('/api/export');
assert(memberExport.status === 403, '成员导出完整备份应 403');

const adminExport = await admin.request('/api/export');
assert(adminExport.status === 200, '管理员导出完整备份应成功');
assert(adminExport.data.state.users.some((u) => u.passwordHash), '完整备份应包含密码散列供恢复');

const customerResult = await member.request('/api/action', {
  method: 'POST', body: { type: 'customer.create', payload: { input: { name: '接口测试客户', contact: '测试', phone: '13600000000' } } },
});
assert(customerResult.status === 200, '成员应可以新增客户');
const customer = customerResult.data.state.customers.find((c) => c.name === '接口测试客户');
assert(customer, '新增客户应存在');

const productResult = await admin.request('/api/action', {
  method: 'POST', body: { type: 'product.create', payload: { input: { name: '接口测试礼盒', costPrice: 50, salePrice: 88, supplierId: state.suppliers[0].id } } },
});
assert(productResult.status === 200, '新增商品应成功');
const product = productResult.data.state.products.find((p) => p.name === '接口测试礼盒');
assert(product, '新增商品应存在');
assert(product.code, '应自动生成商品编码');

const dup = await admin.request('/api/action', {
  method: 'POST', body: { type: 'product.create', payload: { input: { code: product.code, name: '重复编码', costPrice: 1 } } },
});
assert(dup.status === 422, '重复商品编码应 422');

const saleResult = await member.request('/api/action', {
  method: 'POST', body: {
    type: 'sale.create', payload: {
      input: { customerId: customer.id, date: '2026-11-17', received: 100, lines: [{ productId: product.id, qty: 5, price: 88 }] },
    },
  },
});
assert(saleResult.status === 200, `销售单应创建成功：${saleResult.data.error || ''}`);
const createdSale = saleResult.data.state.sales.find((s) => s.customerId === customer.id);
assert(createdSale, '销售单应存在');
assert(createdSale.totalAmount === 440 && createdSale.totalCost === 250 && createdSale.profit === 190, '销售金额/成本/毛利应正确');
assert(createdSale.received === 100, '收款应保存');

const settingsResult = await admin.request('/api/action', {
  method: 'POST', body: { type: 'settings.update', payload: { input: { companyName: '我的礼盒工作室' } } },
});
assert(settingsResult.status === 200, '管理员修改设置应成功');

const manualBackup = await admin.request('/api/backup', { method: 'POST' });
assert(manualBackup.status === 200 && manualBackup.data.file, '管理员手动备份应成功');

const audit = await member.request('/api/audit?limit=50');
assert(audit.status === 200, '审计接口应可用');
assert(audit.data.audit.some((a) => a.action === 'sale.create' && a.userName === '李娜'), '审计应记录成员开单');

const currentExport = await admin.request('/api/export');
const restore = await admin.request('/api/restore', {
  method: 'POST',
  body: { state: currentExport.data.state },
});
assert(restore.status === 200, `管理员恢复备份应成功：${restore.data.error || ''}`);
assert(restore.data.state.sales.some((s) => s.id === createdSale.id), '恢复后销售单应存在');

const setupAgain = await admin.request('/api/setup', { method: 'POST', csrf: false, body: { name: 'x', username: 'x', password: '12345678' } });
assert(setupAgain.status === 409, '已初始化后 setup 应 409');

const traversal = await fetch(`${base}/..%2Fserver.js`);
assert(!(await traversal.text()).includes('handleAction'), '路径穿越不应泄露服务端代码');

console.log('接口与权限测试通过：登录、会话、CSRF、成员权限、无库存开单、自动编码、审计、备份权限、路径安全');

