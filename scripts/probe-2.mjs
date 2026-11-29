/** 探针：部分退货后改单、核销到已退货单、已退货单收款、成员权限。 */
const APP = 'http://127.0.0.1:4179';
class Api {
  constructor() { this.c = new Map(); this.csrf = ''; }
  async req(p, o = {}) {
    const h = {}; if (this.c.size) h.Cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    if (o.body !== undefined) h['Content-Type'] = 'application/json';
    if (this.csrf && o.method && o.method !== 'GET') h['X-CSRF-Token'] = this.csrf;
    const r = await fetch(APP + p, { method: o.method || 'GET', headers: h, body: o.body ? JSON.stringify(o.body) : undefined });
    for (const x of r.headers.getSetCookie()) { const s = x.split(';')[0]; const i = s.indexOf('='); if (i > 0) this.c.set(s.slice(0, i), s.slice(i + 1)); }
    let d = {}; try { d = await r.json(); } catch { /* ignore */ }
    return { s: r.status, d };
  }
}
const api = new Api();
const act = async (type, payload) => { const r = await api.req('/api/action', { method: 'POST', body: { type, payload } }); return { ok: r.s === 200 && r.d.ok !== false, error: r.d.error, state: r.d.state }; };
const state = async () => (await api.req('/api/state')).d.state;

let r = await api.req('/api/bootstrap');
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '审计', username: 'probe', password: 'probe2026x' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'probe', password: 'probe2026x' } });
api.csrf = r.d.csrf;
await act('product.create', { input: { code: 'PP', name: '探针礼盒', costPrice: 100, salePrice: 200 } });
await act('supplier.create', { input: { code: 'SS', name: '探针供应商' } });
let st = await state();
const c1 = (await act('customer.create', { input: { code: 'C1', name: '客户1' } })).state.customers.at(-1);
const c2 = (await act('customer.create', { input: { code: 'C2', name: '客户2' } })).state.customers.at(-1);
st = await state();
const p1 = st.products.find((x) => x.code === 'PP');

// A. 待确认单部分退货后改单
const s1 = (await act('sale.create', { input: { customerId: c1.id, date: '2026-11-25', received: 400, lines: [{ productId: p1.id, price: 200, qty: 2 }] } })).state.sales.at(-1);
const pr = await act('sale.partialReturn', { id: s1.id, items: [{ lineId: s1.lines[0].id, qty: 1 }], reason: '先退' });
st = await state();
console.log('A1 待确认单部分退货:', pr.ok, pr.error || '', 'status=', st.sales[0].status, 'returnedQty=', st.sales[0].lines[0].returnedQty);
const upd = await act('sale.update', { id: s1.id, input: { customerId: c1.id, date: '2026-11-25', lines: [{ productId: p1.id, price: 200, qty: 2 }] } });
st = await state();
console.log('A2 改单:', upd.ok, upd.error || '', 'returnedQty=', st.sales[0].lines[0].returnedQty, 'returns=', st.sales[0].returns?.length, 'returnOrderItemsLineId=', st.returnOrders[0]?.items?.[0]?.lineId, 'saleLineId=', st.sales[0].lines[0].id);
const again = await act('sale.partialReturn', { id: s1.id, items: [{ lineId: st.sales[0].lines[0].id, qty: 2 }], reason: '再退' });
console.log('A3 再退 2 件:', again.ok, again.error || '', '（若能退，说明已退数量丢失）');

// B. 核销到已退货销售单
const s2 = (await act('sale.create', { input: { customerId: c2.id, date: '2026-11-25', lines: [{ productId: p1.id, price: 200, qty: 1 }] } })).state.sales.at(-1);
const rc = (await act('receipt.create', { customerId: c2.id, amount: 500, date: '2026-11-25', method: '银行' })).state.receipts.at(-1);
const ret2 = await act('sale.status', { id: s2.id, status: 'returned' });
const alloc2 = await act('receipt.allocate', { id: rc.id, allocations: [{ saleId: s2.id, amount: 200 }] });
st = await state();
console.log('B 核销到已退货单:', alloc2.ok, alloc2.error || '', 'alloc=', st.receipts.find((x) => x.id === rc.id)?.allocations);

// C. 已退货单记收款
const pay2 = await act('sale.payment', { id: s2.id, amount: 100, date: '2026-11-26', method: '微信' });
console.log('C 已退货单收款:', pay2.ok, pay2.error || '');

// D. 成员删他人销售单
const member = (await act('user.create', { input: { name: '成员甲', username: 'm1', password: 'member2026x', role: 'member' } })).ok;
const m = new Api();
await m.req('/api/login', { method: 'POST', body: { username: 'm1', password: 'member2026x' } });
const ms = await m.req('/api/state');
m.csrf = ms.d.csrf;
const delOther = await m.req('/api/action', { method: 'POST', body: { type: 'sale.delete', payload: { id: st.sales[0].id } } });
console.log('D 成员删他人单:', delOther.s, delOther.d.error || '');
