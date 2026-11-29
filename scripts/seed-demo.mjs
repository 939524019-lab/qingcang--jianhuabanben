/**
 * 生成礼盒协作版演示数据（会清空当前数据后再写入）。
 * 用法：先停服务、删除 data-demo，再启动服务，然后 node scripts/seed-demo.mjs http://127.0.0.1:4178
 */
const base = process.argv.find((arg) => arg.startsWith('http')) || 'http://127.0.0.1:4178';

class Client {
  constructor() { this.cookies = new Map(); this.csrf = ''; }
  cookieHeader() { return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; '); }
  storeCookies(response) {
    const raw = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
    for (const line of raw) {
      const pair = line.split(';')[0];
      const i = pair.indexOf('=');
      if (i > 0) this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  }
  async request(path, { method = 'GET', body, csrf = true } = {}) {
    const headers = {};
    if (this.cookies.size) headers.Cookie = this.cookieHeader();
    if (body !== undefined) headers['Content-Type'] = 'application/json; charset=utf-8';
    if (csrf && this.csrf && method !== 'GET') headers['X-CSRF-Token'] = this.csrf;
    const response = await fetch(`${base}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    this.storeCookies(response);
    let data = {};
    try { data = await response.json(); } catch { /* ignore */ }
    return { status: response.status, data };
  }
  async login(username, password) {
    const r = await this.request('/api/login', { method: 'POST', body: { username, password }, csrf: false });
    if (r.status !== 200) throw new Error(`登录失败：${r.data.error || r.status}`);
    this.csrf = r.data.csrf;
    return r.data.state;
  }
  async action(type, payload) {
    const r = await this.request('/api/action', { method: 'POST', body: { type, payload } });
    if (r.status !== 200) throw new Error(`${type} 失败：${r.data.error || r.status}`);
    return r.data.state;
  }
}

const client = new Client();
const boot = await client.request('/api/bootstrap', { csrf: false });
if (!boot.data.needsSetup) {
  console.error('目标数据库不是空的。请使用新的 DATA_DIR 或先清空数据库，再运行演示数据脚本。');
  process.exit(1);
}
let state = (await client.request('/api/setup', {
  method: 'POST', csrf: false,
  body: { name: '王明', username: 'wangming', password: 'demo2026' },
})).data.state;
client.csrf = boot.data.csrf || client.cookies.get('gfit_csrf');
// setup 已返回新 cookie，从登录接口重新拿一次 csrf 最稳妥
state = await client.login('wangming', 'demo2026');

async function action(type, payload) {
  state = await client.action(type, payload);
  return state;
}

await action('settings.update', { input: { companyName: '青禾礼盒工作室', phone: '0571-8899 6677', address: '杭州市西湖区文三路 128 号', printNote: '感谢信任，期待再次合作！' } });
await action('user.create', { input: { name: '李娜', username: 'lina', password: 'demo2026', role: 'member' } });
await action('user.create', { input: { name: '赵强', username: 'zhaoqiang', password: 'demo2026', role: 'member' } });

async function supplier(input) { return action('supplier.create', { input }); }
async function customer(input) { return action('customer.create', { input }); }
async function product(input) { return action('product.create', { input }); }

await supplier({ name: '杭州锦礼食品有限公司', contact: '陈经理', phone: '13800001111', address: '杭州市余杭区食品产业园 8 号', note: '账期 15 天，支持直发' });
await supplier({ name: '苏州山海茶点厂', contact: '周厂长', phone: '13900002222', address: '苏州市吴中区木渎镇', note: '茶点礼盒，起订 20 箱' });

await customer({ name: '杭州云启科技有限公司', contact: '周女士', phone: '13900003333', address: '杭州市滨江区江南大道 588 号 12 楼', note: '企业年货，需要开票' });
await customer({ name: '星澜集团', contact: '刘经理', phone: '13700004444', address: '上海市静安区南京西路 1266 号', note: '员工福利，分批发货' });
await customer({ name: '湖畔银行', contact: '陈主管', phone: '13600005555', address: '杭州市上城区湖滨路 18 号', note: '高客礼盒，需定制卡' });

await product({ code: 'GIFT-001', name: '新春坚果礼盒', category: '礼盒', spec: '8 件套 / 1.2kg', unit: '盒', supplierId: state.suppliers[0].id, costPrice: 128, salePrice: 198, note: '红色烫金手提箱' });
await product({ code: 'GIFT-002', name: '山海茶点礼盒', category: '礼盒', spec: '12 件套 / 1.5kg', unit: '盒', supplierId: state.suppliers[1].id, costPrice: 168, salePrice: 268, note: '含龙井茶酥、桂花糕' });
await product({ code: 'GIFT-003', name: '企业定制礼盒', category: '礼盒', spec: '10 件套 + logo', unit: '盒', supplierId: state.suppliers[0].id, costPrice: 220, salePrice: 328, note: '起订 30 盒，7 天工期' });
await product({ code: 'ITEM-001', name: '手工曲奇', category: '单品', spec: '400g / 罐', unit: '罐', supplierId: state.suppliers[1].id, costPrice: 28, salePrice: 45 });
await product({ code: 'ITEM-002', name: '精品挂耳咖啡', category: '单品', spec: '10 包 / 盒', unit: '盒', supplierId: state.suppliers[0].id, costPrice: 32, salePrice: 52 });
await product({ code: 'PKG-001', name: '烫金手提袋', category: '包装', spec: '大号', unit: '个', supplierId: state.suppliers[0].id, costPrice: 3.5, salePrice: 0 });

const p = (code) => state.products.find((x) => x.code === code);
const c = (name) => state.customers.find((x) => x.name === name);
const s = (name) => state.suppliers.find((x) => x.name.includes(name));

async function createSale(input) {
  state = await action('sale.create', { input });
  return state.sales[state.sales.length - 1];
}
async function createPurchase(input) {
  state = await action('purchase.create', { input });
  return state.purchases[state.purchases.length - 1];
}

// 销售单 1：云启科技，已发货，部分收款
let sale1 = await createSale({
  customerId: c('杭州云启科技有限公司').id,
  date: '2026-11-12',
  address: '杭州市滨江区江南大道 588 号 12 楼',
  received: 3000,
  note: '企业年货，送给核心客户，需随货附贺卡',
  lines: [
    { productId: p('GIFT-001').id, qty: 30, price: 198 },
    { productId: p('ITEM-001').id, qty: 20, price: 45 },
  ],
});
state = await action('sale.status', { id: sale1.id, status: 'processing' });
state = await action('sale.status', { id: sale1.id, status: 'shipped', extra: { shippingCompany: '顺丰', trackingNo: 'SF1234567890' } });

// 销售单 2：星澜集团，采购中
let sale2 = await createSale({
  customerId: c('星澜集团').id,
  date: '2026-11-15',
  contact: '刘经理',
  phone: '13700004444',
  address: '上海市静安区南京西路 1266 号',
  received: 0,
  note: '先寄 20 盒到上海办公室，其余等通知',
  lines: [
    { productId: p('GIFT-002').id, qty: 40, price: 268 },
    { productId: p('ITEM-002').id, qty: 40, price: 52 },
  ],
});
state = await action('sale.status', { id: sale2.id, status: 'processing' });

// 销售单 3：湖畔银行，待发货
let sale3 = await createSale({
  customerId: c('湖畔银行').id,
  date: '2026-11-16',
  received: 8000,
  note: '高客礼盒，卡片印“湖畔银行私人银行”',
  lines: [
    { productId: p('GIFT-003').id, qty: 30, price: 328 },
    { productId: p('PKG-001').id, qty: 30, price: 0 },
  ],
});
state = await action('sale.status', { id: sale3.id, status: 'processing' });

// 销售单 4：新客户待确认
await createSale({
  customerId: c('杭州云启科技有限公司').id,
  date: '2026-11-17',
  received: 0,
  note: '补充 5 盒给新入职员工',
  lines: [{ productId: p('GIFT-001').id, qty: 5, price: 198 }],
});

// 采购单 1：对应销售 1，已到货付清
let po1 = await createPurchase({
  supplierId: s('锦礼').id,
  salesId: sale1.id,
  date: '2026-11-12',
  expectedDate: '2026-11-15',
  paid: 0,
  note: '直发客户，贺卡随货',
  lines: [
    { productId: p('GIFT-001').id, qty: 30, cost: 128 },
    { productId: p('ITEM-001').id, qty: 20, cost: 28 },
  ],
});
state = await action('purchase.status', { id: po1.id, status: 'ordered' });
state = await action('purchase.status', { id: po1.id, status: 'shipped', extra: { shippingCompany: '顺丰', trackingNo: 'SF9876543210' } });
state = await action('purchase.status', { id: po1.id, status: 'received', extra: { paid: 4400 } });

// 采购单 2：对应销售 3，供应商已发货，部分付款
let po2 = await createPurchase({
  supplierId: s('山海').id,
  salesId: sale3.id,
  date: '2026-11-16',
  expectedDate: '2026-11-20',
  paid: 5000,
  note: '定制卡片随盒',
  lines: [
    { productId: p('GIFT-003').id, qty: 30, cost: 220 },
    { productId: p('PKG-001').id, qty: 30, cost: 3.5 },
  ],
});
state = await action('purchase.status', { id: po2.id, status: 'ordered' });
state = await action('purchase.status', { id: po2.id, status: 'shipped', extra: { shippingCompany: '德邦', trackingNo: 'DB20261116001' } });

// 采购单 3：对应销售 2，待下单
await createPurchase({
  supplierId: s('山海').id,
  salesId: sale2.id,
  date: '2026-11-16',
  expectedDate: '2026-11-22',
  paid: 0,
  note: '茶点礼盒 40 盒，等客户确认地址',
  lines: [
    { productId: p('GIFT-002').id, qty: 40, cost: 168 },
    { productId: p('ITEM-002').id, qty: 40, cost: 32 },
  ],
});

console.log(`演示数据完成：${state.users.length} 位成员，${state.products.length} 个商品，${state.sales.length} 张销售单，${state.purchases.length} 张采购单。`);
console.log('管理员 wangming / demo2026，成员 lina / demo2026，zhaoqiang / demo2026');

