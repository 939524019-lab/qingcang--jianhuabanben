/**
 * v2.54.0 客户余额总账 · 真实接口流转审计
 *
 * 通过 HTTP 接口把真实业务流（预收 → 开单 → 补款 → 退货 → 现金退款 → 撤销/删除）
 * 跑一遍，逐步核对客户余额，并检查余额流水、首页 KPI、单据金额等一致性。
 *
 * 用法：
 *   1) 用空的 DATA_DIR 启动服务（或使用专门的测试实例）
 *   2) node scripts/audit-balance-v254.mjs http://127.0.0.1:4178
 *
 * 任一项失败会以非 0 退出码结束，便于 CI / 发布前检查。
 */
import {
  customerBalance, customerBalanceDetail, customerBalanceEntries, customerLedger, dashboardStats,
} from '../shared/domain.mjs';

const APP = process.argv[2] || process.env.AUDIT_APP || 'http://127.0.0.1:4178';
const results = [];
let area = '初始化';
const check = (ok, name, detail = '') => {
  results.push({ area, ok, name, detail });
  if (!ok) console.log(`FAIL [${area}] ${name} :: ${detail}`);
};
const near = (a, b, t = 0.01) => Math.abs(Number(a) - Number(b)) <= t;
const sum = (rows, fn) => Math.round(rows.reduce((x, r) => x + fn(r), 0) * 100) / 100;

class Api {
  constructor() { this.c = new Map(); this.csrf = ''; }
  cookie() { return [...this.c].map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(path, opts = {}) {
    const headers = {};
    if (this.c.size) headers.Cookie = this.cookie();
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.csrf && opts.method && opts.method !== 'GET') headers['X-CSRF-Token'] = this.csrf;
    const res = await fetch(APP + path, {
      method: opts.method || 'GET',
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(';')[0];
      const i = pair.indexOf('=');
      if (i > 0) this.c.set(pair.slice(0, i), pair.slice(i + 1));
    }
    let data = {};
    try { data = await res.json(); } catch { /* ignore */ }
    return { status: res.status, data };
  }
}

const api = new Api();
async function act(type, payload) {
  const r = await api.req('/api/action', { method: 'POST', body: { type, payload } });
  return { ok: r.status === 200 && r.data.ok !== false, error: r.data.error || (r.status !== 200 ? `HTTP ${r.status}` : ''), state: r.data.state };
}
async function must(type, payload) {
  const r = await act(type, payload);
  if (!r.ok) throw new Error(`${type} 失败：${r.error}`);
  return r.state;
}
const state = async () => (await api.req('/api/state')).data.state;
const bal = (st, id) => customerBalance(st, id);
const S = Date.now().toString().slice(-6);

// ---------- 初始化 ----------
const boot = (await api.req('/api/bootstrap')).data;
if (boot.needsSetup) {
  const r = await api.req('/api/setup', { method: 'POST', body: { name: '余额审计', username: 'auditbal', password: 'audit2026x' } });
  if (r.status !== 200) throw new Error(`setup 失败：${r.data.error || r.status}`);
  api.csrf = r.data.csrf;
} else {
  const r = await api.req('/api/login', { method: 'POST', body: { username: 'auditbal', password: 'audit2026x' } });
  if (r.status !== 200) throw new Error(`登录失败（请用空的 DATA_DIR 启动测试实例）：${r.data.error || r.status}`);
  api.csrf = r.data.csrf;
}
await must('supplier.create', { input: { name: '审计供应商' } });
await must('product.create', { input: { code: `AUD-${S}`, name: '审计礼盒', costPrice: 600, salePrice: 1000 } });
const baseState = await state();
const prodId = baseState.products.find((p) => p.code === `AUD-${S}`).id;

async function newCustomer(label) {
  const st = await must('customer.create', { input: { name: `审计-${label}-${S}` } });
  return st.customers.at(-1).id;
}
async function newSale(custId, { qty = 1, price = 1000, received = 0, date = '2026-11-20' } = {}) {
  const st = await must('sale.create', { input: { customerId: custId, date, received, lines: [{ productId: prodId, price, qty }] } });
  return st.sales.at(-1);
}
async function returnAll(custId, saleId, date = '2026-11-21') {
  const st = await state();
  const sale = st.sales.find((s) => s.id === saleId);
  const items = sale.lines.map((l) => ({ lineId: l.id, qty: l.qty - (l.returnedQty || 0) }));
  await must('sale.partialReturn', { id: saleId, items, date, reason: '审计整单退' });
}

// ---------- A. 验收表：预收 → 开单 → 补款 → 退货 → 现金退款 ----------
area = 'A 验收流程';
const custA = await newCustomer('验收');
await must('receipt.create', { customerId: custA, amount: 20000, date: '2026-11-20', method: '银行转账' });
let st = await state();
check(near(bal(st, custA), 20000), '预收 20000 → 20000', `${bal(st, custA)}`);

await newSale(custA, { qty: 8 });
st = await state();
const saleA1 = st.sales.filter((s) => s.customerId === custA).at(-1);
check(near(bal(st, custA), 12000), '开单 8000 → 12000', `${bal(st, custA)}`);

await newSale(custA, { qty: 15 });
st = await state();
const saleA2 = st.sales.filter((s) => s.customerId === custA).at(-1);
check(near(bal(st, custA), -3000), '开单 15000 → -3000', `${bal(st, custA)}`);

await must('sale.payment', { id: saleA2.id, amount: 3000, date: '2026-11-20', method: '微信' });
st = await state();
check(near(bal(st, custA), 0), '补款 3000 → 0', `${bal(st, custA)}`);

const lineA1 = (await state()).sales.find((s) => s.id === saleA1.id).lines[0];
await must('sale.partialReturn', { id: saleA1.id, items: [{ lineId: lineA1.id, qty: 2 }], date: '2026-11-21', reason: '退两盒' });
st = await state();
check(near(bal(st, custA), 2000), '退货 2000 → 2000', `${bal(st, custA)}`);
const roA = st.returnOrders.at(-1);
check(roA && near(Math.abs(roA.amount), 2000), '生成 -2000 退货单', roA ? roA.amount : '无');
check(!st.receipts.some((r) => (r.refunds || []).length), '退货不再生成收款单退款', '');

await must('receipt.refund', { customerId: custA, amount: 2000, date: '2026-11-21', method: '微信' });
st = await state();
check(near(bal(st, custA), 0), '现金退款 2000 → 0', `${bal(st, custA)}`);
check(st.refundPayouts.some((p) => near(p.amount, 2000)), '写入 refundPayouts 2000', '');

// ---------- B. 撤销现金退款 ----------
area = 'B 撤销现金退款';
st = await state();
const payoutId = st.refundPayouts.at(-1).id;
await must('customer.payout.void', { payoutId });
st = await state();
check(near(bal(st, custA), 2000), '撤销后余额回到 2000', `${bal(st, custA)}`);
check(!st.refundPayouts.some((p) => p.id === payoutId), '撤销后支出记录删除', '');

// ---------- C. 删除退货单：余额回落 ----------
area = 'C 删除退货单';
st = await state();
const beforeC = bal(st, custA);
const roId = st.returnOrders.at(-1).id;
await must('return.delete', { id: roId });
st = await state();
check(near(bal(st, custA), beforeC - 2000), '删除退货单后余额回落 2000', `${beforeC} → ${bal(st, custA)}`);

// ---------- D. 删除收款单：余额减少 ----------
area = 'D 删除收款单';
st = await state();
const receipt20k = st.receipts.find((r) => near(r.amount, 20000) && r.customerId === custA);
await must('receipt.delete', { id: receipt20k.id });
st = await state();
check(near(bal(st, custA), -20000), '删除 20000 收款单后余额 -20000', `${bal(st, custA)}`);

// ---------- E. 删除销售单（含退货单）----------
area = 'E 删除销售单';
const custE = await newCustomer('删单');
const saleE = await newSale(custE, { qty: 2, received: 500 });
await returnAll(custE, saleE.id);
st = await state();
const beforeE = bal(st, custE);
const roE = st.returnOrders.find((r) => r.originalSaleId === saleE.id);
check(st.returnOrders.some((r) => r.originalSaleId === saleE.id), '删除前存在关联退货单', '');
await must('sale.batchDelete', { ids: [saleE.id] });
st = await state();
check(!st.sales.some((s) => s.id === saleE.id), '销售单已删除', '');
check(!st.returnOrders.some((r) => r.originalSaleId === saleE.id), '关联退货单已删除', '');
check(near(bal(st, custE), beforeE), '删除销售单（销售与退货同时移除）后余额不变', `${beforeE} → ${bal(st, custE)}`);

// ---------- F. 超额收款 ----------
area = 'F 超额收款';
const custF = await newCustomer('超收');
const saleF = await newSale(custF, { qty: 1 });
const payF = await act('sale.payment', { id: saleF.id, amount: 1500, date: '2026-11-20', method: '微信' });
st = await state();
const saleFnow = st.sales.find((s) => s.id === saleF.id);
check(payF.ok, '超过待收的收款不再拒绝', payF.error);
check(near(saleFnow.received, 1000), '本单已收封顶 1000', `${saleFnow.received}`);
check(near(bal(st, custF), 500), '超出 500 留作客户余额', `${bal(st, custF)}`);

// ---------- G. 取消已收款订单 ----------
area = 'G 取消已收款订单';
const custG = await newCustomer('取消');
const saleG = await newSale(custG, { qty: 1, received: 300 });
st = await state();
check(near(bal(st, custG), -700), '取消前余额 -700', `${bal(st, custG)}`);
await must('sale.status', { id: saleG.id, status: 'cancelled' });
st = await state();
const saleGnow = st.sales.find((s) => s.id === saleG.id);
check(saleGnow.status === 'cancelled', '订单已取消', saleGnow.status);
check(near(bal(st, custG), 300), '取消后余额 +300（已收转余额）', `${bal(st, custG)}`);
check(near(saleGnow.received, 0), '取消后本单已收归零', `${saleGnow.received}`);

// ---------- H. 退货超过已收：形成欠款/正余额 ----------
area = 'H 退货超过已收';
const custH = await newCustomer('欠款');
const saleH = await newSale(custH, { qty: 2, received: 100 });
st = await state();
check(near(bal(st, custH), -1900), '退货前余额 -1900', `${bal(st, custH)}`);
await returnAll(custH, saleH.id);
st = await state();
check(near(bal(st, custH), 100), '整单退货后余额 +100（原已收）', `${bal(st, custH)}`);
check(st.sales.find((s) => s.id === saleH.id).status === 'returned', '整单退货后状态已退货', st.sales.find((s) => s.id === saleH.id).status);

// ---------- I. 整单退货 + 撤销退货 ----------
area = 'I 整单退货/撤销';
const custI = await newCustomer('撤销退货');
const saleI = await newSale(custI, { qty: 1, received: 500 });
await must('sale.status', { id: saleI.id, status: 'processing' });
await must('sale.status', { id: saleI.id, status: 'shipped', extra: { trackingNo: 'AUD' + S } });
await must('sale.status', { id: saleI.id, status: 'returned', extra: { reason: '拒收' } });
st = await state();
check(near(bal(st, custI), 500), '整单退货后余额 500', `${bal(st, custI)}`);
check(near(st.sales.find((s) => s.id === saleI.id).received, 0), '整单退货后已收归零', '');
await must('sale.status', { id: saleI.id, status: 'shipped' });
st = await state();
const saleInow = st.sales.find((s) => s.id === saleI.id);
check(saleInow.status === 'shipped', '撤销退货后状态回到已发货', saleInow.status);
check(!st.returnOrders.some((r) => r.originalSaleId === saleI.id), '撤销退货后负数退货单删除', '');
check(near(bal(st, custI), -500), '撤销退货后余额 -500', `${bal(st, custI)}`);
check(near(saleInow.received, 500), '撤销退货后本单已收恢复 500', `${saleInow.received}`);

// ---------- J. 开单抵扣（合并核销）----------
area = 'J 开单抵扣';
const custJ = await newCustomer('抵扣');
await must('receipt.create', { customerId: custJ, amount: 1000, date: '2026-11-20', method: '银行' });
const saleJ = await newSale(custJ, { qty: 1, price: 800 });
st = await state();
check(near(bal(st, custJ), 200), '预收 1000 + 开单 800 → 200', `${bal(st, custJ)}`);
await must('receipt.allocate.merge', { customerId: custJ, allocations: [{ saleId: saleJ.id, amount: 800 }] });
st = await state();
check(near(bal(st, custJ), 200), '开单抵扣后余额不变 200', `${bal(st, custJ)}`);
check(near(st.sales.find((s) => s.id === saleJ.id).received, 800), '开单抵扣后本单已收 800', '');

// ---------- K. 负余额不能现金退款 ----------
area = 'K 负余额退款';
const custK = await newCustomer('负余额');
await newSale(custK, { qty: 1 });
st = await state();
check(near(bal(st, custK), -1000), '开单后余额 -1000', `${bal(st, custK)}`);
const refundK = await act('receipt.refund', { customerId: custK, amount: 100, date: '2026-11-20', method: '微信' });
check(!refundK.ok, '欠款客户不能现金退款', refundK.error);

// ---------- L. 整单退货不产生退款、现金退款单号 XJ ----------
area = 'L 退款单号/独立性';
const custL = await newCustomer('退款单号');
const saleL = await newSale(custL, { qty: 2, received: 500 });
st = await state();
const payoutCountBefore = st.refundPayouts.length;
await must('sale.status', { id: saleL.id, status: 'processing' });
await must('sale.status', { id: saleL.id, status: 'shipped', extra: { trackingNo: 'AUDL' + S } });
await must('sale.status', { id: saleL.id, status: 'returned', extra: { reason: '整单退' } });
st = await state();
check(st.refundPayouts.length === payoutCountBefore, '整单退货不自动产生现金退款', `${payoutCountBefore} → ${st.refundPayouts.length}`);
check(!st.receipts.some((r) => (r.refunds || []).length), '整单退货不写收款单退款', '');
const refundL = await act('receipt.refund', { customerId: custL, amount: 500, date: '2026-11-22', method: '微信' });
check(refundL.ok, '整单退货后可单独现金退款', refundL.error);
st = await state();
const lastPayout = st.refundPayouts.at(-1);
check(lastPayout && /^XJ\d{6}-\d{3}$/.test(lastPayout.no), '现金退款单号为 XJ+年月+序号', lastPayout ? lastPayout.no : '无');
check(near(bal(st, custL), 0), '退款后余额 0', `${bal(st, custL)}`);

// ---------- N. 撤销部分退货 ----------
area = 'N 撤销部分退货';
const custN = await newCustomer('撤销部分退');
const saleN = await newSale(custN, { qty: 2, received: 500 });
st = await state();
const lineN = st.sales.find((s) => s.id === saleN.id).lines[0];
await must('sale.partialReturn', { id: saleN.id, items: [{ lineId: lineN.id, qty: 1 }], date: '2026-11-22', reason: '部分退' });
st = await state();
check(near(bal(st, custN), -500), '部分退货后余额 -500', `${bal(st, custN)}`);
const recN = st.sales.find((s) => s.id === saleN.id).returns.at(-1);
await must('sale.partialReturn.void', { id: saleN.id, returnId: recN.id });
st = await state();
const saleNnow = st.sales.find((s) => s.id === saleN.id);
check(near(bal(st, custN), -1500), '撤销部分退货后余额回到 -1500', `${bal(st, custN)}`);
check(near(saleNnow.lines[0].returnedQty, 0), '撤销后已退数量归零', `${saleNnow.lines[0].returnedQty}`);
check(near(saleNnow.received, 500), '撤销后本单已收恢复 500', `${saleNnow.received}`);
check(!st.returnOrders.some((r) => r.originalSaleId === saleN.id), '撤销后退货单删除', '');

// ---------- O. 撤销核销 ----------
area = 'O 撤销核销';
const custO = await newCustomer('撤销核销');
await must('receipt.create', { customerId: custO, amount: 1000, date: '2026-11-20', method: '银行' });
const saleO = await newSale(custO, { qty: 1, price: 800 });
st = await state();
check(near(bal(st, custO), 200), '开单后余额 200', `${bal(st, custO)}`);
await must('receipt.allocate.merge', { customerId: custO, allocations: [{ saleId: saleO.id, amount: 800 }] });
st = await state();
const rcO = st.receipts.find((r) => r.customerId === custO && near(r.amount, 1000));
await must('receipt.allocation.void', { id: rcO.id, allocationId: rcO.allocations[0].id });
st = await state();
check(near(bal(st, custO), 200), '撤销核销后余额不变 200', `${bal(st, custO)}`);
check(near(st.sales.find((s) => s.id === saleO.id).received, 0), '撤销核销后本单已收归零', '');

// ---------- P. 作废收款单 ----------
area = 'P 作废收款单';
const custP = await newCustomer('作废收款');
await must('receipt.create', { customerId: custP, amount: 1000, date: '2026-11-20', method: '银行' });
const saleP = await newSale(custP, { qty: 1, price: 800 });
await must('receipt.allocate.merge', { customerId: custP, allocations: [{ saleId: saleP.id, amount: 800 }] });
st = await state();
const rcP = st.receipts.find((r) => r.customerId === custP && near(r.amount, 1000));
await must('receipt.cancel', { id: rcP.id });
st = await state();
check(near(bal(st, custP), -800), '作废收款单后余额 -800', `${bal(st, custP)}`);
check(near(st.sales.find((s) => s.id === saleP.id).received, 0), '作废后本单已收归零', '');
await must('receipt.delete', { id: rcP.id });
st = await state();
check(near(bal(st, custP), -800), '删除已作废收款单余额不变', `${bal(st, custP)}`);

// ---------- Q. 删除一笔收款 ----------
area = 'Q 删除一笔收款';
const custQ = await newCustomer('删收款');
const saleQ = await newSale(custQ, { qty: 1 });
await must('sale.payment', { id: saleQ.id, amount: 300, date: '2026-11-20', method: '微信' });
st = await state();
check(near(bal(st, custQ), -700), '收款后余额 -700', `${bal(st, custQ)}`);
const payQ = st.sales.find((s) => s.id === saleQ.id).payments[0];
await must('sale.payment.remove', { id: saleQ.id, paymentId: payQ.id });
st = await state();
check(near(bal(st, custQ), -1000), '删除收款后余额 -1000', `${bal(st, custQ)}`);
check(near(st.sales.find((s) => s.id === saleQ.id).received, 0), '删除后本单已收归零', '');

// ---------- R. 开单超收（兼容字段）----------
area = 'R 开单超收';
const custR = await newCustomer('开单超收');
const saleR = await newSale(custR, { qty: 1, received: 1500 });
st = await state();
check(near(st.sales.find((s) => s.id === saleR.id).received, 1000), '开单超收时本单已收封顶 1000', '');
check(near(bal(st, custR), 500), '超收部分 500 留作余额', `${bal(st, custR)}`);

// ---------- S. 删除客户保护 ----------
area = 'S 删除客户保护';
const custS = await newCustomer('删客户');
await must('receipt.create', { customerId: custS, amount: 100, date: '2026-11-20', method: '现金' });
const delS = await act('customer.delete', { id: custS });
check(!delS.ok, '有收款/余额的客户不能删除', delS.error);

// ---------- T. 退款关联校验 ----------
area = 'T 退款关联校验';
const custT1 = await newCustomer('退款关联1');
await must('receipt.create', { customerId: custT1, amount: 100, date: '2026-11-20', method: '现金' });
const custT2 = await newCustomer('退款关联2');
const saleT2 = await newSale(custT2, { qty: 1, price: 100 });
const badT = await act('receipt.refund', { customerId: custT1, amount: 10, date: '2026-11-20', method: '微信', saleId: saleT2.id });
check(!badT.ok, '现金退款不能关联别家客户的销售单', badT.error);

// ---------- U. 批量删除销售单 ----------
area = 'U 批量删除销售单';
const custU = await newCustomer('批量删单');
const sU1 = await newSale(custU, { qty: 1 });
const sU2 = await newSale(custU, { qty: 1 });
st = await state();
check(near(bal(st, custU), -2000), '两张单后余额 -2000', `${bal(st, custU)}`);
await must('sale.batchDelete', { ids: [sU1.id, sU2.id] });
st = await state();
check(!st.sales.some((s) => s.id === sU1.id || s.id === sU2.id), '两张销售单已删除', '');
check(near(bal(st, custU), 0), '批量删除后余额 0', `${bal(st, custU)}`);

// ---------- V. 并发收款 ----------
area = 'V 并发收款';
const custV = await newCustomer('并发收款');
const saleV = await newSale(custV, { qty: 1, price: 1000 });
const [pv1, pv2] = await Promise.all([
  act('sale.payment', { id: saleV.id, amount: 400, date: '2026-11-20', method: '微信' }),
  act('sale.payment', { id: saleV.id, amount: 400, date: '2026-11-20', method: '银行' }),
]);
st = await state();
const saleVnow = st.sales.find((s) => s.id === saleV.id);
check(pv1.ok && pv2.ok, '两笔并发收款都成功', `${pv1.error || ''} ${pv2.error || ''}`);
check(saleVnow.received <= saleVnow.totalAmount + 0.01, '并发收款不超过订单金额', `${saleVnow.received}/${saleVnow.totalAmount}`);
check(near(bal(st, custV), -200), '并发收款后余额 -200', `${bal(st, custV)}`);

// ---------- W. 兼容：结清应退走现金退款 ----------
area = 'W 结清应退兼容';
const custW = await newCustomer('结清应退');
await must('receipt.create', { customerId: custW, amount: 1000, date: '2026-11-20', method: '银行' });
const saleW = await newSale(custW, { qty: 1, price: 600 });
st = await state();
check(near(bal(st, custW), 400), '预收 1000 + 开单 600 → 400', `${bal(st, custW)}`);
const payW = await act('customer.refundCredit.pay', { customerId: custW, amount: 100, date: '2026-11-22', method: '微信' });
check(payW.ok, '结清应退兼容接口可用', payW.error);
st = await state();
check(near(bal(st, custW), 300), '结清后余额 300', `${bal(st, custW)}`);
check(st.refundPayouts.some((p) => p.customerId === custW && near(p.amount, 100)), '结清走现金退款支出', '');

// ---------- X. 整单退货后撤销，状态回到退货前 ----------
area = 'X 撤销退货状态';
const custX = await newCustomer('撤销状态');
const saleX = await newSale(custX, { qty: 1 });
st = await state();
const lineX = st.sales.find((s) => s.id === saleX.id).lines[0];
await must('sale.partialReturn', { id: saleX.id, items: [{ lineId: lineX.id, qty: 1 }], date: '2026-11-22' });
st = await state();
check(st.sales.find((s) => s.id === saleX.id).status === 'returned', '全退后状态已退货', st.sales.find((s) => s.id === saleX.id).status);
const recX = st.sales.find((s) => s.id === saleX.id).returns[0];
await must('sale.partialReturn.void', { id: saleX.id, returnId: recX.id });
st = await state();
check(st.sales.find((s) => s.id === saleX.id).status === 'pending', '撤销后退回待确认，而不是已发货', st.sales.find((s) => s.id === saleX.id).status);

// ---------- Y. 部分退货同一行重复提交 ----------
area = 'Y 退货重复行';
const custY = await newCustomer('重复退货');
const saleY = await newSale(custY, { qty: 2 });
st = await state();
const lineY = st.sales.find((s) => s.id === saleY.id).lines[0];
const dupY = await act('sale.partialReturn', { id: saleY.id, items: [{ lineId: lineY.id, qty: 2 }, { lineId: lineY.id, qty: 2 }], date: '2026-11-22' });
check(!dupY.ok, '同一行重复提交不能退超', dupY.error);
st = await state();
check(near(st.sales.find((s) => s.id === saleY.id).lines[0].returnedQty, 0), '重复提交未写入已退数量', '');

// ---------- M. 一致性不变量 ----------
area = 'M 一致性不变量';
const all = await state();
const customersById = new Map(all.customers.map((c) => [c.id, c]));
for (const c of all.customers) {
  const detail = customerBalanceDetail(all, c.id);
  const ledger = customerLedger(all, c.id);
  const entries = customerBalanceEntries(all, c.id).entries;
  check(near(detail.balance, customerBalance(all, c.id)), `${c.name} 分项余额与 customerBalance 一致`, `${detail.balance} vs ${customerBalance(all, c.id)}`);
  check(near(ledger.balance, detail.balance), `${c.name} customerLedger.balance 一致`, `${ledger.balance} vs ${detail.balance}`);
  check(near(ledger.prepaid, Math.max(0, detail.balance)) && near(ledger.owed, Math.max(0, -detail.balance)), `${c.name} 预收/待收拆分一致`, '');
  if (entries.length) {
    const last = entries[entries.length - 1].balanceAfter;
    const total = sum(entries, (e) => e.amount);
    check(near(last, detail.balance), `${c.name} 流水期末余额一致`, `${last} vs ${detail.balance}`);
    check(near(total, detail.balance), `${c.name} 流水合计一致`, `${total} vs ${detail.balance}`);
  }
}
const dash = dashboardStats(all);
const prepaid = sum(all.customers, (c) => Math.max(0, customerBalance(all, c.id)));
const owed = sum(all.customers, (c) => Math.max(0, -customerBalance(all, c.id)));
check(near(dash.balanceSummary.prepaid, prepaid), '首页预收 KPI = Σ正余额', `${dash.balanceSummary.prepaid} vs ${prepaid}`);
check(near(dash.balanceSummary.owed, owed), '首页待收 KPI = Σ负余额', `${dash.balanceSummary.owed} vs ${owed}`);
for (const s of all.sales) {
  if (s.received > s.totalAmount + 0.01) check(false, `销售单 ${s.no} 已收不超过订单金额`, `${s.received} > ${s.totalAmount}`);
}
for (const r of all.receipts) {
  const alloc = sum(r.allocations || [], (a) => a.amount);
  const refund = sum(r.refunds || [], (x) => x.amount);
  if (alloc + refund > r.amount + 0.01) check(false, `收款单 ${r.no} 核销+退款不超金额`, `${alloc}+${refund} > ${r.amount}`);
}
for (const p of all.refundPayouts) {
  if (!(p.amount > 0)) check(false, `现金退款 ${p.no} 金额必须大于 0`, `${p.amount}`);
  if (!customersById.has(p.customerId)) check(false, `现金退款 ${p.no} 客户必须存在`, p.customerId);
}
for (const ro of all.returnOrders) {
  if (!(ro.amount < 0)) check(false, `退货单 ${ro.no} 金额应为负数`, `${ro.amount}`);
  if (!all.sales.some((s) => s.id === ro.originalSaleId)) check(false, `退货单 ${ro.no} 原销售单应存在`, ro.originalSaleId);
}

// ---------- 汇总 ----------
const pass = results.filter((r) => r.ok).length;
const fail = results.length - pass;
console.log(`\n=== v2.54.0 余额总账接口审计 === 通过 ${pass} / 失败 ${fail}`);
if (fail) {
  for (const r of results.filter((x) => !x.ok)) console.log(`- [${r.area}] ${r.name} :: ${r.detail}`);
  process.exitCode = 1;
} else {
  console.log('全部通过：预收/开单/补款/退货/现金退款/撤销/删除/抵扣/取消/一致性。');
}
