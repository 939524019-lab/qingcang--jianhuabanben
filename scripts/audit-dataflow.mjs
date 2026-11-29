/** 数据流转实测：真实业务流程 + 全量一致性核对 + 边界探针。 */
const APP = process.env.AUDIT_APP || 'http://127.0.0.1:4176';
const out = [];
const anomalies = [];
const note = (area, name, ok, detail) => { out.push({ area, name, ok, detail }); if (!ok) anomalies.push({ area, name, detail }); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Api {
  constructor() { this.c = new Map(); this.csrf = ''; }
  cookie() { return [...this.c].map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(p, o = {}) {
    const h = {};
    if (this.c.size) h.Cookie = this.cookie();
    if (o.body !== undefined) h['Content-Type'] = 'application/json';
    if (this.csrf && o.method && o.method !== 'GET') h['X-CSRF-Token'] = this.csrf;
    const r = await fetch(APP + p, { method: o.method || 'GET', headers: h, body: o.body ? JSON.stringify(o.body) : undefined });
    for (const x of r.headers.getSetCookie()) { const s = x.split(';')[0]; const i = s.indexOf('='); if (i > 0) this.c.set(s.slice(0, i), s.slice(i + 1)); }
    let d = {}; try { d = await r.json(); } catch { /* ignore */ }
    return { status: r.status, d };
  }
}
const api = new Api();
const state = async () => (await api.req('/api/state')).d.state;
const act = async (type, payload) => {
  const r = await api.req('/api/action', { method: 'POST', body: { type, payload } });
  return { ok: r.status === 200 && r.d.ok !== false, error: r.d.error, data: r.d };
};
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const near = (a, b, tol = 0.01) => Math.abs(Number(a) - Number(b)) <= tol;

let st = (await api.req('/api/bootstrap')).d;
if (st.needsSetup) {
  const r = await api.req('/api/setup', { method: 'POST', body: { name: '审计', username: 'audit', password: 'audit2026x' } });
  api.csrf = r.d.csrf;
} else {
  let r = await api.req('/api/login', { method: 'POST', body: { username: 'audit', password: 'audit2026x' } });
  if (!r.d.csrf) r = await api.req('/api/setup', { method: 'POST', body: { name: '审计', username: 'audit', password: 'audit2026x' } });
  api.csrf = r.d.csrf;
}
st = await state();

// ---------- 准备基础资料 ----------
await act('supplier.create', { input: { code: 'S-A', name: '甲方礼盒厂', contact: '张', phone: '13800000001' } });
await act('product.create', { input: { code: 'P-A', name: '坚果礼盒', costPrice: 100, salePrice: 200 } });
await act('product.create', { input: { code: 'P-B', name: '茶叶礼盒', costPrice: 40, salePrice: 90 } });
const cA = (await act('customer.create', { input: { code: 'C-A', name: '客户甲', contact: '李', phone: '13900000001' } })).data.state.customers.at(-1);
const cB = (await act('customer.create', { input: { code: 'C-B', name: '客户乙', contact: '王', phone: '13900000002' } })).data.state.customers.at(-1);
st = await state();
const pA = st.products.find((p) => p.code === 'P-A');
const pB = st.products.find((p) => p.code === 'P-B');
const sup = st.suppliers.find((s) => s.code === 'S-A');

// ---------- 场景 1：销售 + 自动采购 + 首款 ----------
const sale1 = (await act('sale.create', {
  input: { customerId: cA.id, date: '2026-11-01', received: 150, paymentMethod: '微信', freight: 20,
    lines: [{ productId: pA.id, price: 200, qty: 2 }, { productId: pB.id, price: 90, qty: 1 }] },
})).data.state.sales.at(-1);
st = await state();
const po1 = st.purchases.find((p) => p.salesId === sale1.id);
note('自动采购', '销售单生成自动采购单', Boolean(po1), po1 ? po1.no : '未生成');
if (po1) {
  note('自动采购', '采购数量与销售一致', po1.lines.reduce((s, l) => s + l.qty, 0) === 3, `采购 ${po1.lines.map((l) => l.qty).join('+')}`);
  note('自动采购', '采购成本取商品成本价', po1.lines.every((l) => near(l.cost, st.products.find((p) => p.id === l.productId).costPrice)), JSON.stringify(po1.lines.map((l) => l.cost)));
}
note('销售金额', '总额=货品+运费', near(sale1.totalAmount, 2 * 200 + 90 + 20), `${sale1.totalAmount}`);
note('销售收款', '首款入账', near(sale1.received, 150), `received=${sale1.received}`);
note('销售收款', '待收=总额-已收', near(sale1.totalAmount - sale1.received, sale1.totalAmount - 150), `unpaid=${sale1.totalAmount - sale1.received}`);

// ---------- 场景 2：客户预收 + 合并核销 ----------
const rc = (await act('receipt.create', { customerId: cB.id, amount: 500, date: '2026-11-02', method: '银行' })).data.state;
const rcId = rc.receipts.at(-1).id;
const sale2 = (await act('sale.create', { input: { customerId: cB.id, date: '2026-11-03', lines: [{ productId: pA.id, price: 200, qty: 1 }] } })).data.state.sales.at(-1);
const alloc = await act('receipt.allocate', { id: rcId, allocations: [{ saleId: sale2.id, amount: 200 }] });
note('收款核销', '预收核销到销售单', alloc.ok, alloc.error || '');
st = await state();
const rcAfter = st.receipts.find((r) => r.id === rcId);
note('收款核销', '核销后预收余额=300', near(rcAfter.amount - rcAfter.allocations.reduce((s, a) => s + a.amount, 0) - (rcAfter.refunds || []).reduce((s, a) => s + a.amount, 0), 300), JSON.stringify(rcAfter.allocations));
note('客户余额', '客户乙待收=0', near(st.sales.find((s) => s.id === sale2.id).totalAmount - st.sales.find((s) => s.id === sale2.id).received, 0), 'sale2');

// ---------- 场景 3：发货 → 部分退货（退款超过已收）----------
await act('sale.status', { id: sale1.id, status: 'processing' });
await act('sale.status', { id: sale1.id, status: 'shipped', extra: { shippingCompany: '顺丰', trackingNo: 'SF0001' } });
await act('receipt.create', { customerId: cA.id, amount: 300, date: '2026-11-04', method: '银行' });
st = await state();
const lineA = st.sales.find((s) => s.id === sale1.id).lines.find((l) => l.productId === pA.id);
const pr = await act('sale.partialReturn', { id: sale1.id, items: [{ lineId: lineA.id, qty: 1 }], freight: 10, reason: '退一盒' });
note('部分退货', '部分退货成功', pr.ok, pr.error || '');
st = await state();
const s1 = st.sales.find((s) => s.id === sale1.id);
note('部分退货', '已退金额=货品+退运费', near(s1.returnedAmount, 210), `returnedAmount=${s1.returnedAmount}`);
note('部分退货', '已收不超退货金额时不为负', s1.received >= 0, `received=${s1.received}`);
const ro = st.returnOrders.find((r) => r.originalSaleId === sale1.id);
note('退货单', '金额为负且=-(货品+运费)', ro && near(ro.amount, -210), ro ? `${ro.amount}` : '未生成');
note('退货单', '商品小计与金额一致', ro && near(ro.items.reduce((s, i) => s + i.amount, 0) + ro.freight, Math.abs(ro.amount)), ro ? JSON.stringify(ro.items) : '');
const rWithRefund = st.receipts.flatMap((r) => (r.refunds || []).map((x) => ({ ...x, receiptNo: r.no })));
note('退款', '退款金额不超过本单已收+客户预收', rWithRefund.filter((x) => x.saleId === sale1.id).reduce((s, x) => s + x.amount, 0) <= 450, JSON.stringify(rWithRefund));

// ---------- 场景 4：整单退货（另一张待确认单）----------
const whole = await act('sale.status', { id: sale2.id, status: 'returned', extra: { reason: '客户取消' } });
note('整单退货', '待确认单可直接整单退货', whole.ok, whole.error || '');
st = await state();
const ro2 = st.returnOrders.find((r) => r.originalSaleId === sale2.id);
note('整单退货', '生成负数退货单', Boolean(ro2), ro2 ? ro2.no : '');
note('整单退货', '销售单状态=已退货', st.sales.find((s) => s.id === sale2.id).status === 'returned', '');

// ---------- 一致性核对 ----------
function checkAll(s, tag) {
  const sales = s.sales || [];
  const receipts = s.receipts || [];
  // 单据内部
  for (const sale of sales) {
    const alloc = receipts.filter((r) => !r.cancelledAt).flatMap((r) => (r.allocations || []).filter((a) => a.saleId === sale.id));
    const allocSum = round2(alloc.reduce((x, y) => x + y.amount, 0));
    const refundSum = round2(receipts.flatMap((r) => (r.refunds || []).filter((x) => x.saleId === sale.id)).reduce((x, y) => x + y.amount, 0));
    const expected = round2(allocSum);
    if (!near(sale.received, expected) && allocSum) {
      note('一致性', `${tag} 销售单 ${sale.no} received 与核销不符`, false, `received=${sale.received} alloc=${allocSum} refund=${refundSum}`);
    }
    if (sale.received < -0.01) note('一致性', `${tag} 销售单 ${sale.no} 已收为负`, false, `${sale.received}`);
    if (sale.unpaid < -0.01) note('一致性', `${tag} 销售单 ${sale.no} 待收为负`, false, `${sale.unpaid}`);
  }
  for (const r of receipts) {
    if (r.cancelledAt) continue;
    const alloc = round2((r.allocations || []).reduce((x, y) => x + y.amount, 0));
    const refund = round2((r.refunds || []).reduce((x, y) => x + y.amount, 0));
    if (alloc + refund - r.amount > 0.01) note('一致性', `${tag} 收款单 ${r.no} 核销+退款超过金额`, false, `amount=${r.amount} alloc=${alloc} refund=${refund}`);
    if (refund - r.amount > 0.01) note('一致性', `${tag} 收款单 ${r.no} 退款超过金额`, false, `${refund} > ${r.amount}`);
  }
  for (const ro of s.returnOrders || []) {
    const goods = round2((ro.items || []).reduce((x, y) => x + y.amount, 0));
    if (!near(ro.amount, -(goods + round2(ro.freight || 0)))) {
      note('一致性', `${tag} 退货单 ${ro.no} 金额与明细不符`, false, `amount=${ro.amount} goods=${goods} freight=${ro.freight}`);
    }
    if (!sales.some((x) => x.id === ro.originalSaleId)) note('一致性', `${tag} 退货单 ${ro.no} 原单不存在`, false, ro.originalSaleId);
  }
  for (const p of s.purchases || []) {
    const paid = round2((p.payments || []).reduce((x, y) => x + y.amount, 0));
    if (!near(p.paid, paid)) note('一致性', `${tag} 采购单 ${p.no} paid 与付款流水不符`, false, `${p.paid} vs ${paid}`);
    if (p.salesId && !sales.some((x) => x.id === p.salesId)) note('一致性', `${tag} 采购单 ${p.no} 关联销售单不存在`, false, p.salesId);
  }
  // 客户余额
  for (const c of s.customers || []) {
    const cs = sales.filter((x) => x.customerId === c.id && x.status !== 'cancelled');
    const active = cs.filter((x) => x.status !== 'returned');
    const unpaid = round2(active.reduce((x, y) => x + Math.max(0, y.unpaid), 0));
    const advance = round2(receipts.filter((r) => r.customerId === c.id && !r.cancelledAt).reduce((x, y) => {
      const a = round2((y.allocations || []).reduce((m, n) => m + n.amount, 0));
      const f = round2((y.refunds || []).reduce((m, n) => m + n.amount, 0));
      return x + Math.max(0, y.amount - a - f);
    }, 0));
    // 通过前端同款公式二次核对（API state 无 ledger，这里用 domain 公式复算后仅记录负数/异常）
    if (unpaid < -0.01 || advance < -0.01) note('一致性', `${tag} 客户 ${c.name} 余额异常`, false, `unpaid=${unpaid} advance=${advance}`);
  }
}
checkAll(await state(), 'S1');
note('一致性', '场景核对完成', true, '见上方异常项');

// ---------- 边界探针 ----------
async function probe(name, fn, expectFail) {
  const before = await state();
  const res = await fn();
  const after = await state();
  const changed = JSON.stringify(before.sales) !== JSON.stringify(after.sales)
    || JSON.stringify(before.receipts) !== JSON.stringify(after.receipts)
    || JSON.stringify(before.purchases) !== JSON.stringify(after.purchases);
  const ok = expectFail ? !res.ok : res.ok;
  note('边界', name, ok, `ok=${res.ok} error=${res.error || ''} 数据${changed ? '有' : '无'}变化`);
  return { res, after };
}
await probe('退货数量超过剩余应拒绝', () => act('sale.partialReturn', { id: sale1.id, items: [{ lineId: lineA.id, qty: 99 }] }), true);
await probe('已收为 0 时无预收可退应拒绝', () => act('receipt.refund', { customerId: cA.id, amount: 999, date: '2026-11-05', method: '微信' }), true);
await probe('收款金额超过订单待收应拒绝', () => act('sale.payment', { id: sale1.id, amount: 99999, date: '2026-11-05', method: '微信' }), true);
const po2 = (await act('purchase.create', { input: { supplierId: sup.id, date: '2026-11-06', lines: [{ productId: pA.id, cost: 100, qty: 1 }] } })).data.state.purchases.at(-1);
await probe('采购付款超过采购金额应拒绝', () => act('purchase.payment', { id: po2.id, amount: 99999, date: '2026-11-06', method: '银行' }), true);
await probe('删除不存在的退货单应拒绝', () => act('return.delete', { id: 'rt_not_exist' }), true);

// 删除退货单 → 退款冲回
const refundsBeforeDelete = (await state()).receipts.flatMap((r) => r.refunds || []).length;
const deletion = ro ? await act('return.delete', { id: ro.id }) : { ok: false, error: '退货单未生成，跳过' };
st = await state();
const refundsAfterDelete = st.receipts.flatMap((r) => r.refunds || []).length;
note('退货删除', '删除退货单成功', deletion.ok, deletion.error || '');
note('退货删除', '退款记录被冲回', refundsAfterDelete < refundsBeforeDelete, `${refundsBeforeDelete} → ${refundsAfterDelete}`);
note('退货删除', '已退数量恢复', st.sales.find((s) => s.id === sale1.id).lines.find((l) => l.id === lineA.id).returnedQty === 0, '');

// 删除有核销的收款单 → 待收恢复
const rcB = st.receipts.find((r) => r.customerId === cB.id && !r.cancelledAt);
const saleB = st.sales.find((s) => s.customerId === cB.id && s.status !== 'returned' && s.status !== 'cancelled');
if (rcB && saleB) {
  const deletion2 = await act('receipt.delete', { id: rcB.id });
  st = await state();
  const saleBAfter = st.sales.find((s) => s.id === saleB.id);
  note('收款删除', '删除有核销的收款单', deletion2.ok, deletion2.error || '');
  note('收款删除', '销售单待收恢复', near(saleBAfter.unpaid, saleBAfter.totalAmount), `unpaid=${saleBAfter.unpaid} total=${saleBAfter.totalAmount}`);
}

// 删除销售单 → 自动采购/手动采购一并删除、收款转预收
st = await state();
const saleToDelete = st.sales.find((s) => s.status === 'shipped' || s.status === 'processing' || s.status === 'pending');
if (saleToDelete) {
  const receiptsBefore = st.receipts.find((r) => (r.allocations || []).some((a) => a.saleId === saleToDelete.id));
  const del = await act('sale.delete', { id: saleToDelete.id });
  st = await state();
  note('销售删除', '删除销售单成功', del.ok, del.error || '');
  note('销售删除', '关联采购单已清理', !st.purchases.some((p) => p.salesId === saleToDelete.id), '');
  if (receiptsBefore) {
    const rcNow = st.receipts.find((r) => r.id === receiptsBefore.id);
    note('销售删除', '核销已解除', rcNow && !rcNow.allocations.some((a) => a.saleId === saleToDelete.id), '');
  }
}

// 批量删除原子性：包含不存在 id 应整批失败
const beforeBatch = await state();
const batchBad = await act('sale.batchDelete', { ids: [beforeBatch.sales[0]?.id, 'sale_not_exist'] });
const afterBatch = await state();
note('批量删除', '含无效 id 整批拒绝且不改数据', !batchBad.ok && beforeBatch.sales.length === afterBatch.sales.length, `ok=${batchBad.ok} error=${batchBad.error || ''} 数量 ${beforeBatch.sales.length}→${afterBatch.sales.length}`);

checkAll(await state(), 'S2');

// ---------- 汇总 ----------
const byArea = {};
for (const item of out) {
  byArea[item.area] = byArea[item.area] || { pass: 0, fail: 0 };
  byArea[item.area][item.ok ? 'pass' : 'fail'] += 1;
}
console.log('\n=== 数据流转实测 ===');
for (const [area, stat] of Object.entries(byArea)) console.log(`${area}: 通过 ${stat.pass} / 失败 ${stat.fail}`);
console.log('\n--- 异常/待确认项 ---');
if (!anomalies.length) console.log('（无）');
for (const a of anomalies) console.log(`[${a.area}] ${a.name} :: ${a.detail}`);
console.log('\n--- 明细 ---');
for (const i of out) console.log(`${i.ok ? 'PASS' : 'FAIL'} [${i.area}] ${i.name} ${i.ok ? '' : ':: ' + i.detail}`);




