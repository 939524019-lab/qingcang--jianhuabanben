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
      try { data = JSON.parse(text); } catch { data = { raw: text }; }
      return { status: res.status, data };
    },
    async login(username, password) {
      const r = await this.req('/api/login', { method: 'POST', body: { username, password } });
      if (r.status !== 200 || !r.data.ok) throw new Error(`登录失败 ${username}: ${r.data.error || r.status}`);
      csrf = r.data.csrf;
    },
    async action(type, payload = {}) {
      const r = await this.req('/api/action', { method: 'POST', body: { type, payload, light: 1 } });
      return r;
    },
    async state() {
      const r = await this.req('/api/state');
      if (!r.data.ok) throw new Error('state 失败');
      return r.data.state;
    },
  };
}

const results = [];
function ok(cond, label, detail = '') {
  if (!cond) throw new Error(`${label}${detail ? `：${detail}` : ''}`);
  results.push(label);
  console.log('PASS', label);
}

const admin = client();

async function main() {
  const setup = await admin.req('/api/setup', { method: 'POST', body: { name: '边界测试', username: 'edgeadmin', password: 'edge2026x' } });
  ok(setup.status === 200 && setup.data.ok, '初始化管理员');
  admin.setSession(admin.cookie, setup.data.csrf);

  await admin.action('supplier.create', { input: { code: 'ES', name: '边界供应商' } });
  await admin.action('customer.create', { input: { code: 'EC', name: '边界客户' } });
  let st = await admin.state();
  const supplier = st.suppliers[0];
  const customer = st.customers[0];
  await admin.action('product.create', { input: { code: 'EP', name: '边界商品', unit: '盒', costPrice: 50, salePrice: 100, supplierId: supplier.id } });
  st = await admin.state();
  const product = st.products[0];
  await admin.action('sale.create', { input: { customerId: customer.id, date: '2026-11-27', address: '测试地址', lines: [{ productId: product.id, price: 100, qty: 2 }] } });
  st = await admin.state();
  const sale = st.sales[0];
  const po = st.purchases[0];
  ok(sale && po, '创建销售单和采购单');

  await admin.action('purchase.supplierShip', { id: po.id, input: { expressCompany: '京东', expressNo: 'EDGE-SHIP-1' } });
  st = await admin.state();
  const pkg = st.packages.find((p) => p.salesOrderId === sale.id);
  ok(Boolean(pkg), '直发生成包裹');
  await admin.action('package.status', { id: pkg.id, status: 'signed', input: {} });
  st = await admin.state();
  ok(st.sales[0].status === 'completed', '签收后完成');

  await admin.action('receipt.auto', { customerId: customer.id, amount: 200, date: '2026-11-27', method: '银行转账', note: '自动核销' });
  st = await admin.state();
  ok(st.sales[0].received === 200, '自动核销 200 到销售单', String(st.sales[0].received));
  const autoReceipt = st.receipts.find((r) => r.amount === 200 && r.allocations?.length);

  await admin.action('receipt.create', { customerId: customer.id, amount: 100, date: '2026-11-27', method: '微信', note: '预收', allocations: [] });
  st = await admin.state();
  await admin.action('receipt.refund', { customerId: customer.id, amount: 50, date: '2026-11-27', method: '微信', note: '退预收' });
  st = await admin.state();
  ok(st.refundPayouts.length === 1 && st.refundPayouts[0].amount === 50, '现金退款 50 成功');
  const payoutId = st.refundPayouts[0].id;
  await admin.action('customer.payout.void', { payoutId });
  st = await admin.state();
  ok(st.refundPayouts.length === 0, '退款撤销成功');

  await admin.action('receipt.reverse', { id: autoReceipt.id, reason: '测试冲正' });
  st = await admin.state();
  ok(st.sales[0].received === 0, '冲正后销售单已收归零');
  ok(st.receipts.find((r) => r.id === autoReceipt.id).cancelledAt, '收款单标记为已冲正');

  await admin.action('receipt.create', { customerId: customer.id, amount: 10, date: '2026-11-27', method: '现金', note: '待删', allocations: [] });
  st = await admin.state();
  const beforeNo = st.receipts.find((r) => r.amount === 10).no;
  const beforeId = st.receipts.find((r) => r.amount === 10).id;
  await admin.action('receipt.delete', { id: beforeId });
  await admin.action('receipt.create', { customerId: customer.id, amount: 11, date: '2026-11-27', method: '现金', note: '新单', allocations: [] });
  st = await admin.state();
  const afterNo = st.receipts.find((r) => r.amount === 11).no;
  ok(beforeNo !== afterNo, '删除收款单后单号不复用', `${beforeNo} → ${afterNo}`);

  await admin.action('package.delete', { id: pkg.id, reason: '测试删包裹' });
  st = await admin.state();
  ok(st.sales[0].status === 'processing', '删除唯一包裹后回到进行中');
  ok((st.packages || []).length === 0, '包裹删除成功');

  const userCreate = await admin.action('user.create', { input: { name: '销售成员', username: 'edgesales', password: 'sales2026x', role: 'sales' } });
  ok(userCreate.status === 200 && userCreate.data.ok, '创建销售成员');
  await admin.action('purchase.status', { id: po.id, status: 'received' });
  await admin.action('purchase.return', { id: po.id, input: { date: '2026-11-27', items: [{ productId: product.id, qty: 1 }], reason: '待审批测试' } });
  st = await admin.state();
  const pendingReturn = st.purchases[0].returns.find((r) => r.status === 'pending');
  ok(Boolean(pendingReturn), '生成待审批采购退货');

  const adminCookie = admin.cookie;
  const adminCsrf = admin.csrf;
  const sales = client();
  await sales.login('edgesales', 'sales2026x');
  const forbiddenApprove = await sales.action('purchase.return.approve', { id: po.id, returnId: pendingReturn.id, note: '越权' });
  ok(forbiddenApprove.data.ok === false, '销售成员不能审批采购退货');
  const forbiddenDelete = await sales.action('package.delete', { id: pkg.id, reason: '越权' });
  ok(forbiddenDelete.data.ok === false, '销售成员不能删除包裹');
  admin.setSession(adminCookie, adminCsrf);
  const approve = await admin.action('purchase.return.approve', { id: po.id, returnId: pendingReturn.id, note: '管理员同意' });
  ok(approve.data.ok === true, '管理员可以审批采购退货');

  console.log(JSON.stringify({ total: results.length, failed: 0 }, null, 2));
}

main().catch((error) => {
  console.error('FAIL', error.message);
  console.log(JSON.stringify({ total: results.length, failed: 1, error: error.message }, null, 2));
  process.exit(1);
});
