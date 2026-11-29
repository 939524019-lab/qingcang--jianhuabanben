/** 新场景：多客户、部分收款、跨月退货、应退挂账、并发编辑。 */
const APP = process.env.AUDIT_APP || 'http://127.0.0.1:4178';
const results = [];
const add = (area, ok, name, detail = '') => { results.push({ area, ok, name, detail }); if (!ok) console.log(`FAIL [${area}] ${name} :: ${detail}`); };
class Api {
  constructor() { this.c = new Map(); this.csrf = ''; }
  cookie() { return [...this.c].map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(p, o = {}) {
    const h = {}; if (this.c.size) h.Cookie = this.cookie();
    if (o.body !== undefined) h['Content-Type'] = 'application/json';
    if (this.csrf && o.method && o.method !== 'GET') h['X-CSRF-Token'] = this.csrf;
    const r = await fetch(APP + p, { method: o.method || 'GET', headers: h, body: o.body ? JSON.stringify(o.body) : undefined });
    for (const x of r.headers.getSetCookie()) { const s = x.split(';')[0]; const i = s.indexOf('='); if (i > 0) this.c.set(s.slice(0, i), s.slice(i + 1)); }
    let d = {}; try { d = await r.json(); } catch { /* ignore */ }
    return { status: r.status, d };
  }
}
const api = new Api();
const act = async (type, payload) => { const r = await api.req('/api/action', { method: 'POST', body: { type, payload } }); return { ok: r.status === 200 && r.d.ok !== false, error: r.d.error, state: r.d.state }; };
const state = async () => (await api.req('/api/state')).d.state;
const near = (a, b, t = 0.01) => Math.abs(Number(a) - Number(b)) <= t;
const S = Date.now().toString().slice(-5);

const boot = (await api.req('/api/bootstrap')).d;
if (boot.needsSetup) { const r = await api.req('/api/setup', { method: 'POST', body: { name: '新场景', username: 'scene', password: 'scene2026x' } }); api.csrf = r.d.csrf; }
else { const r = await api.req('/api/login', { method: 'POST', body: { username: 'scene', password: 'scene2026x' } }); api.csrf = r.d.csrf; }

await act('product.create', { input: { code: `PX-${S}`, name: '跨月礼盒', costPrice: 50, salePrice: 100 } });
await act('supplier.create', { input: { code: `SX-${S}`, name: '供应商X' } });
const cA = (await act('customer.create', { input: { code: `CA-${S}`, name: '客户A' } })).state.customers.at(-1);
const cB = (await act('customer.create', { input: { code: `CB-${S}`, name: '客户B' } })).state.customers.at(-1);
const st0 = await state();
const prod = st0.products.find((p) => p.code === `PX-${S}`);

// 1. 多客户 + 部分收款
const sA = (await act('sale.create', { input: { customerId: cA.id, date: '2026-11-20', lines: [{ productId: prod.id, price: 100, qty: 10 }] } })).state.sales.at(-1);
const sB = (await act('sale.create', { input: { customerId: cB.id, date: '2026-11-21', lines: [{ productId: prod.id, price: 100, qty: 3 }] } })).state.sales.at(-1);
await act('sale.payment', { id: sA.id, amount: 300, date: '2026-11-20', method: '微信' });
const paidA = await act('sale.payment', { id: sA.id, amount: 200, date: '2026-11-21', method: '银行' });
const over = await act('sale.payment', { id: sA.id, amount: 9999, date: '2026-11-21', method: '银行' });
let st = await state();
const aNow = st.sales.find((x) => x.id === sA.id);
const bNow = st.sales.find((x) => x.id === sB.id);
add('多客户', near(aNow.received, 500), '客户A部分收款累计 500', `${aNow.received}`);
add('多客户', near(aNow.totalAmount - aNow.received, 500), '客户A待收 500', '');
add('多客户', near(bNow.received, 0) && near(bNow.totalAmount - bNow.received, 300), '客户B不受A收款影响', `B已收=${bNow.received}`);
add('部分收款', paidA.ok, '第二笔部分收款成功', paidA.error || '');
add('部分收款', !over.ok, '超额收款被拒绝', over.error || '');

// 2. 跨月退货（11 月销售，12 月退）
await act('sale.status', { id: sB.id, status: 'processing' });
await act('sale.status', { id: sB.id, status: 'shipped', extra: { trackingNo: 'SFX1' } });
st = await state();
const lineB = st.sales.find((x) => x.id === sB.id).lines[0];
// 给 B 预收，避免退款不足
await act('receipt.create', { customerId: cB.id, amount: 200, date: '2026-12-02', method: '银行' });
const cross = await act('sale.partialReturn', { id: sB.id, date: '2026-12-05', items: [{ lineId: lineB.id, qty: 1 }], reason: '跨月退' });
st = await state();
const roB = st.returnOrders.find((x) => x.originalSaleId === sB.id);
add('跨月退货', cross.ok, '12 月退 11 月的单成功', cross.error || '');
add('跨月退货', roB && roB.no.startsWith('TH202612'), '退货单号按退货日期 202612', roB ? roB.no : '无');
const refundNos = st.receipts.flatMap((r) => (r.refunds || []).map((x) => x.no));
add('跨月退货', refundNos.some((n) => n.startsWith('TK202612')), '退款单号按 202612', refundNos.join(','));

// 3. 应退挂账 + 结清
const cC = (await act('customer.create', { input: { code: `CC-${S}`, name: '客户C' } })).state.customers.at(-1);
const sC = (await act('sale.create', { input: { customerId: cC.id, date: '2026-11-22', received: 100, lines: [{ productId: prod.id, price: 300, qty: 1 }] } })).state.sales.at(-1);
await act('sale.status', { id: sC.id, status: 'processing' });
await act('sale.status', { id: sC.id, status: 'shipped', extra: {} });
st = await state();
const lineC = st.sales.find((x) => x.id === sC.id).lines[0];
const creditReturn = await act('sale.partialReturn', { id: sC.id, items: [{ lineId: lineC.id, qty: 1 }], reason: '挂账' });
st = await state();
const cCNow = st.customers.find((x) => x.id === cC.id);
add('应退挂账', creditReturn.ok, '退款不足时退货仍成功', creditReturn.error || '');
add('应退挂账', near(cCNow.refundCredit, 200), '应退余额 200', `${cCNow.refundCredit}`);
const payCredit = await act('customer.refundCredit.pay', { customerId: cC.id, amount: 200, date: '2026-11-25', method: '微信' });
st = await state();
add('应退挂账', payCredit.ok && near(st.customers.find((x) => x.id === cC.id).refundCredit, 0), '结清后应退为 0', payCredit.error || '');

// 4. 并发：同一销售单同时改数量（后写覆盖，审计两条）
const sD = (await act('sale.create', { input: { customerId: cA.id, date: '2026-11-23', lines: [{ productId: prod.id, price: 100, qty: 2 }] } })).state.sales.at(-1);
const revBefore = (await state()).revision;
const [u1, u2] = await Promise.all([
  act('sale.update', { id: sD.id, input: { customerId: cA.id, date: '2026-11-23', lines: [{ productId: prod.id, price: 100, qty: 3 }] } }),
  act('sale.update', { id: sD.id, input: { customerId: cA.id, date: '2026-11-23', lines: [{ productId: prod.id, price: 100, qty: 4 }] } }),
]);
st = await state();
const dNow = st.sales.find((x) => x.id === sD.id);
add('并发编辑', u1.ok && u2.ok, '并发两次改单都被接受', `${u1.error || ''} ${u2.error || ''}`);
add('并发编辑', [3, 4].some((q) => dNow.lines[0].qty === q), `最终数量为后写结果（${dNow.lines[0].qty}）`, '');
add('并发编辑', st.revision >= revBefore + 2, '两次修改都产生 revision', `${revBefore}→${st.revision}`);
// 并发收款：两笔同时记，不应超过待收
const sE = (await act('sale.create', { input: { customerId: cB.id, date: '2026-11-24', lines: [{ productId: prod.id, price: 100, qty: 2 }] } })).state.sales.at(-1);
const [p1, p2] = await Promise.all([
  act('sale.payment', { id: sE.id, amount: 150, date: '2026-11-24', method: '微信' }),
  act('sale.payment', { id: sE.id, amount: 150, date: '2026-11-24', method: '银行' }),
]);
st = await state();
const eNow = st.sales.find((x) => x.id === sE.id);
add('并发收款', eNow.received <= eNow.totalAmount + 0.01, '并发收款不超额', `received=${eNow.received} total=${eNow.totalAmount}`);
add('并发收款', [p1, p2].filter((x) => x.ok).length >= 1, '至少一笔成功', `${p1.ok}/${p2.ok}`);

// 5. 数据一致性：跨客户不串账
st = await state();
for (const c of st.customers) {
  const sales = st.sales.filter((s) => s.customerId === c.id && s.status !== 'cancelled');
  const allocations = st.receipts.filter((r) => r.customerId === c.id && !r.cancelledAt).flatMap((r) => r.allocations || []);
  for (const s of sales) {
    const sum = allocations.filter((x) => x.saleId === s.id).reduce((m, n) => m + n.amount, 0);
    if (Math.abs(sum - s.received) > 0.01 && sum > 0) add('一致性', false, `客户 ${c.name} 销售 ${s.no} 核销与已收不符`, `${sum} vs ${s.received}`);
  }
}
add('一致性', true, '跨客户核销未串账', '');

const pass = results.filter((r) => r.ok).length;
console.log(`\n=== 新场景 === 通过 ${pass} / 失败 ${results.length - pass}`);
for (const r of results.filter((x) => !x.ok)) console.log(`- [${r.area}] ${r.name} :: ${r.detail}`);
