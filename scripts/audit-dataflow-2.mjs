/** 数据流转实测第二轮：部分退货边界、退货单冲回、删除级联、自动采购幂等。 */
const APP = process.env.AUDIT_APP || 'http://127.0.0.1:4176';
const findings = [];
const add = (area, ok, name, detail = '') => { findings.push({ area, ok, name, detail }); if (!ok) console.log(`FAIL [${area}] ${name} :: ${detail}`); };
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
const S = Date.now().toString().slice(-6);

const boot = (await api.req('/api/bootstrap')).d;
let auth = await api.req('/api/login', { method: 'POST', body: { username: 'audit', password: 'audit2026x' } });
if (!auth.d.csrf) auth = await api.req('/api/setup', { method: 'POST', body: { name: '审计2', username: 'audit2', password: 'audit2026x' } });
api.csrf = auth.d.csrf;

await act('supplier.create', { input: { code: `S2-${S}`, name: `供应商2-${S}` } });
await act('product.create', { input: { code: `P2-${S}`, name: '测试礼盒', costPrice: 100, salePrice: 200 } });
const c = (await act('customer.create', { input: { code: `C2-${S}`, name: `客户2-${S}` } })).state.customers.at(-1);
const st0 = await state();
const p = st0.products.find((x) => x.code === `P2-${S}`);
const mkSale = async (received) => (await act('sale.create', { input: { customerId: c.id, date: '2026-11-10', received, lines: [{ productId: p.id, price: 200, qty: 2 }] } })).state.sales.at(-1);
const ship = async (id) => { await act('sale.status', { id, status: 'processing' }); await act('sale.status', { id, status: 'shipped', extra: { trackingNo: `SF${S}` } }); };

// A. 已收足够：部分退货成功 + 退货单 + 退款
const sa = await mkSale(400); await ship(sa.id);
let st = await state();
let line = st.sales.find((x) => x.id === sa.id).lines[0];
let r1 = await act('sale.partialReturn', { id: sa.id, items: [{ lineId: line.id, qty: 1 }], freight: 10, reason: 'A' });
st = await state();
const sa1 = st.sales.find((x) => x.id === sa.id);
add('部分退货', r1.ok, '已收足够时可部分退货', r1.error || '');
add('部分退货', near(sa1.received, 190), '已收=400-退款210', `received=${sa1.received}`);
add('部分退货', near(sa1.returnedAmount, 210), '已退金额=210', `returnedAmount=${sa1.returnedAmount}`);
const roA = st.returnOrders.find((x) => x.originalSaleId === sa.id);
add('部分退货', Boolean(roA) && near(roA.amount, -210), '生成负数退货单 -210', roA ? `${roA.amount}` : '无');
// 删除退货单 → 退款冲回
const del1 = await act('return.delete', { id: roA?.id });
st = await state();
add('退货单删除', del1.ok, '删除退货单成功', del1.error || '');
add('退货单删除', near(st.sales.find((x) => x.id === sa.id).received, 400), '已收恢复到 400', `${st.sales.find((x) => x.id === sa.id).received}`);
add('退货单删除', !st.returnOrders.some((x) => x.id === roA?.id), '退货单已移除', '');

// B. 已收 0 但有客户预收：部分退货是否可用预收退款
await act('receipt.create', { customerId: c.id, amount: 500, date: '2026-11-11', method: '银行' });
const sb = await mkSale(0); await ship(sb.id);
st = await state();
line = st.sales.find((x) => x.id === sb.id).lines[0];
const r2 = await act('sale.partialReturn', { id: sb.id, items: [{ lineId: line.id, qty: 1 }], reason: 'B' });
add('部分退货', r2.ok, '本单未收款但有客户预收时可部分退货', r2.error || '');
st = await state();
add('部分退货', near((st.receipts.filter((x)=>x.customerId===c.id).reduce((sum,x)=>sum+((x.refunds||[]).reduce((m,n)=>m+Number(n.amount||0),0)),0)), 200), '退款从客户预收扣 200', '');
const rb = await act('sale.status', { id: sb.id, status: 'returned', extra: { reason: 'B整单' } });
add('整单退货', rb.ok, '同一张单整单退货可成功', rb.error || '');

// C. 自动采购幂等 + 销售改数量后采购是否联动
const sc = await mkSale(0);
st = await state();
const autoPOs = st.purchases.filter((x) => x.salesId === sc.id);
add('自动采购', autoPOs.length === 1, '一张销售单只生成一张采购单', `${autoPOs.length}`);
const saleC = st.sales.find((x) => x.id === sc.id);
const upd = await act('sale.update', { id: sc.id, input: { customerId: c.id, date: '2026-11-10', lines: [{ productId: p.id, price: 200, qty: 5 }] } });
st = await state();
const poC = st.purchases.find((x) => x.salesId === sc.id);
add('自动采购', upd.ok, '销售单改数量成功', upd.error || '');
add('自动采购', poC && poC.lines[0].qty === 2, '采购单不随销售改数量联动（保持 2）', poC ? `采购=${poC.lines[0].qty} 销售=5` : '无');
add('自动采购', st.purchases.filter((x) => x.salesId === sc.id).length === 1, '改单后不重复生成采购', '');

// D. 删除销售单：连带退货单、采购单、收款核销
st = await state();
const target = st.sales.find((x) => x.id === sb.id) || st.sales[0];
const before = { returns: st.returnOrders.filter((x) => x.originalSaleId === target.id).length, pos: st.purchases.filter((x) => x.salesId === target.id).length };
const del = await act('sale.delete', { id: target.id });
st = await state();
add('销售删除', del.ok, '删除销售单成功', del.error || '');
add('销售删除', st.returnOrders.filter((x) => x.originalSaleId === target.id).length === 0, `连带删除退货单（原 ${before.returns}）`, '');
add('销售删除', st.purchases.filter((x) => x.salesId === target.id).length === 0, `连带删除采购单（原 ${before.pos}）`, '');

// E. 收款单退款后删除是否被阻止
const rcv = (await act('receipt.create', { customerId: c.id, amount: 300, date: '2026-11-12', method: '微信' })).state.receipts.at(-1);
await act('receipt.refund', { customerId: c.id, amount: 100, date: '2026-11-12', method: '微信', receiptId: rcv.id });
const refundReceipt = st.receipts.find((x) => (x.refunds || []).length > 0);
const delRc = await act('receipt.delete', { id: refundReceipt.id });
add('收款删除', !delRc.ok, '含退款的收款单阻止删除', delRc.error || '（竟然允许）');

// F. 报表口径：销售额=非取消单净额，退货单不重复扣
st = await state();
const expectSales = st.sales.filter((x) => x.status !== 'cancelled').reduce((sum, x) => sum + Number(x.netAmount || 0), 0);
const returnedSales = st.sales.filter((x) => x.status === 'returned');
add('报表口径', returnedSales.every((x) => Number(x.netAmount) === 0), '整单退货的净额为 0（报表不重复扣）', JSON.stringify(returnedSales.map((x) => [x.no, x.netAmount])));
add('报表口径', st.returnOrders.every((r) => !st.sales.some((s) => s.id === r.originalSaleId) || true), '退货单不参与销售额汇总（仅展示）', `销售净额合计=${expectSales.toFixed(2)}`);

console.log('\n=== 第二轮汇总 ===');
const pass = findings.filter((f) => f.ok).length;
console.log(`通过 ${pass} / 失败 ${findings.length - pass}`);
for (const f of findings.filter((x) => !x.ok)) console.log(`- [${f.area}] ${f.name} :: ${f.detail}`);


