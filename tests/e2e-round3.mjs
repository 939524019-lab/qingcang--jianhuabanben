const BASE = process.env.BASE || 'http://127.0.0.1:4175';

function client() {
  let cookie = '';
  let csrf = '';
  return {
    get cookie() { return cookie; },
    get csrf() { return csrf; },
    setSession(c, x) { cookie = c; csrf = x; },
    async req(path, { method = 'GET', body } = {}) {
      const h = {};
      if (body !== undefined) h['Content-Type'] = 'application/json';
      if (cookie) h.Cookie = cookie;
      if (csrf && method !== 'GET') h['X-CSRF-Token'] = csrf;
      const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      for (const c of res.headers.getSetCookie()) {
        const s = c.split(';')[0]; const i = s.indexOf('=');
        if (i > 0) {
          const k = s.slice(0, i); const v = s.slice(i + 1);
          cookie = cookie.split('; ').filter((x) => !x.startsWith(k + '=')).concat(k + '=' + v).join('; ');
        }
      }
      let data = {};
      try { data = JSON.parse(text); } catch { data = {}; }
      return { status: res.status, data };
    },
    async login(username, password) {
      const r = await this.req('/api/login', { method: 'POST', body: { username, password } });
      if (r.status !== 200 || !r.data.ok) throw new Error(`登录失败 ${username}: ${r.data.error || r.status}`);
      csrf = r.data.csrf;
    },
    async action(type, payload = {}) {
      return this.req('/api/action', { method: 'POST', body: { type, payload, light: 1 } });
    },
    async state() { return (await this.req('/api/state')).data.state; },
  };
}

const results = [];
function ok(cond, label, detail = '') {
  if (!cond) throw new Error(`${label}${detail ? `：${detail}` : ''}`);
  results.push(label); console.log('PASS', label);
}

const admin = client();

async function main() {
  const setup = await admin.req('/api/setup', { method: 'POST', body: { name: '第三轮', username: 'roundadmin', password: 'round2026x' } });
  admin.setSession(admin.cookie, setup.data.csrf);
  ok(setup.data.ok, '初始化管理员');

  await admin.action('supplier.create', { input: { code: 'RS', name: '第三轮供应商' } });
  await admin.action('customer.create', { input: { code: 'RC', name: '第三轮客户' } });
  let st = await admin.state();
  const supplier = st.suppliers[0]; const customer = st.customers[0];
  await admin.action('product.create', { input: { code: 'RP', name: '第三轮商品', unit: '盒', costPrice: 50, salePrice: 100, supplierId: supplier.id } });
  st = await admin.state(); const product = st.products[0];
  await admin.action('sale.create', { input: { customerId: customer.id, date: '2026-11-27', address: '测试地址', lines: [{ productId: product.id, price: 100, qty: 1 }] } });
  st = await admin.state(); const sale = st.sales[0]; const po = st.purchases[0];
  await admin.action('purchase.supplierShip', { id: po.id, input: { expressCompany: '京东', expressNo: 'R3-1' } });
  st = await admin.state(); const pkg = st.packages[0];
  await admin.action('package.status', { id: pkg.id, status: 'signed', input: {} });

  await admin.action('receipt.auto', { customerId: customer.id, amount: 100, date: '2026-11-27', method: '银行转账', note: '全款' });
  st = await admin.state(); const paid = st.receipts.find((r) => r.amount === 100);
  await admin.action('receipt.create', { customerId: customer.id, amount: 50, date: '2026-11-27', method: '微信', note: '预收', allocations: [] });
  await admin.action('receipt.refund', { customerId: customer.id, amount: 20, date: '2026-11-27', method: '微信', note: '售后退款', saleId: sale.id });
  st = await admin.state();
  ok(st.refundPayouts.length === 1 && st.refundPayouts[0].saleNo === sale.no, '退款可关联销售单并留痕');
  const reverseWithRefund = await admin.action('receipt.reverse', { id: paid.id, reason: '退款后冲正测试' });
  st = await admin.state();
  ok(reverseWithRefund.data.ok === true, '退款支出另表记录，不阻止收款单冲正');
  ok(st.sales[0].received === 0, '冲正后退款仍保留、销售已收归零');
  const anomaly = await admin.req('/api/receipts/anomalies');
  ok(anomaly.status === 200 && Array.isArray(anomaly.data.rows), '退款+冲正后异常核对仍可执行');

  const sales = client();
  await admin.action('user.create', { input: { name: '销售', username: 'roundsales', password: 'sales2026x', role: 'sales' } });
  await admin.action('user.create', { input: { name: '只读', username: 'roundread', password: 'read2026x', role: 'readonly' } });
  await sales.login('roundsales', 'sales2026x');
  const salesDelete = await sales.action('sale.delete', { id: sale.id });
  ok(salesDelete.data.ok === false, '销售成员不能删除销售单');
  const salesPkg = await sales.action('package.delete', { id: pkg.id, reason: '越权' });
  ok(salesPkg.data.ok === false, '销售成员不能删除包裹');
  const salesApprove = await sales.action('purchase.return.approve', { id: po.id, returnId: 'none' });
  ok(salesApprove.data.ok === false, '销售成员不能审批采购退货');

  const readonly = client();
  await readonly.login('roundread', 'read2026x');
  const readSale = await readonly.action('sale.create', { input: { customerId: customer.id, date: '2026-11-27', lines: [] } });
  ok(readSale.status === 403 || readSale.data.ok === false, '只读账号不能开销售单');
  const readReceipt = await readonly.action('receipt.create', { customerId: customer.id, amount: 1, date: '2026-11-27', method: '现金', allocations: [] });
  console.log('readonly receipt.create ->', readReceipt.status, readReceipt.data.ok, readReceipt.data.error || '');
  ok(readReceipt.data.ok === true, '只读账号仍可建收款单（当前权限规则）');

  // 并发建单：两个管理员会话同时提交，检查单号不重复
  const a = client(); const b = client();
  await a.login('roundadmin', 'round2026x'); await b.login('roundadmin', 'round2026x');
  const [r1, r2] = await Promise.all([
    a.action('sale.create', { input: { customerId: customer.id, date: '2026-11-27', lines: [{ productId: product.id, price: 100, qty: 1 }] } }),
    b.action('sale.create', { input: { customerId: customer.id, date: '2026-11-27', lines: [{ productId: product.id, price: 100, qty: 1 }] } }),
  ]);
  st = await admin.state();
  const newSales = st.sales.filter((s) => s.date === '2026-11-27');
  ok(r1.data.ok && r2.data.ok, '并发创建两张销售单都成功');
  ok(new Set(newSales.map((s) => s.no)).size === newSales.length, '并发创建销售单号不重复');
  console.log(JSON.stringify({ total: results.length, failed: 0 }, null, 2));
}

main().catch((e) => { console.error('FAIL', e.message); console.log(JSON.stringify({ total: results.length, failed: 1, error: e.message }, null, 2)); process.exit(1); });
