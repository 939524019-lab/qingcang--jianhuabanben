/**
 * 接口冒烟脚本（v2.69 起）：在一个全新数据目录上跑一遍登录/写冲突/物流预览/导出/推送等关键接口。
 *
 * 用法（不要指向线上 4173，必须用临时端口 + 临时 DATA_DIR）：
 *   $env:PORT=4175; $env:DATA_DIR="E:\春节进销存系统\tmp-smoke-data"; node server.js
 *   node scripts/smoke-api.mjs                     # 默认 http://127.0.0.1:4175
 *   $env:SMOKE_BASE="http://127.0.0.1:4176"; node scripts/smoke-api.mjs
 */
import ExcelJS from 'exceljs';

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:4175';
let cookie = '';
let csrf = '';
const results = [];
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond) });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
};

async function api(path, { method = 'GET', body, raw = false } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (csrf && method !== 'GET') headers['X-CSRF-Token'] = csrf;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  if (sc.length) cookie = sc.map((c) => c.split(';')[0]).join('; ');
  if (raw) return res;
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
const action = (type, payload) => api('/api/action', { method: 'POST', body: { type, payload } });

async function main() {
  const health = await api('/api/health');
  ok('健康检查', health.data.ok === true, `v${health.data.version} rev=${health.data.revision}`);
  if ((health.data.sales || 0) > 0) {
    console.error('这个冒烟脚本会创建测试数据，只能对临时实例跑；当前实例已有销售单，已中止。');
    process.exit(2);
  }

  const setup = await api('/api/setup', { method: 'POST', body: { name: '冒烟', username: 'smoke', password: 'smoke12345' } });
  ok('初始化管理员', setup.status === 200);
  csrf = setup.data.csrf;

  const sup = await action('supplier.create', { input: { name: '甲供应商' } });
  const cust = await action('customer.create', { input: { name: '张三', contact: '张三', phone: '13800001111', address: '杭州市西湖区文一路 1 号' } });
  const prod = await action('product.create', { input: { name: '新春坚果礼盒', spec: '大盒', unit: '盒', costPrice: 45, salePrice: 99, supplierId: sup.data.state.suppliers[0].id } });
  const sale = await action('sale.create', {
    input: { customerId: cust.data.state.customers[0].id, date: '2026-11-25', freight: 10, lines: [{ productId: prod.data.state.products[0].id, qty: 2, price: 99 }] },
  });
  const po = (sale.data.state.purchases || [])[0];
  ok('销售后自动生成采购单', Boolean(po), po?.no || '');

  // 写冲突（T21）
  const rev = sale.data.state.revision;
  const custId = cust.data.state.customers[0].id;
  const custCode = cust.data.state.customers[0].code;
  const first = await action('customer.update', { id: custId, input: { code: custCode, name: '张三改名' }, baseRevision: rev });
  ok('同一 revision 提交成功', first.status === 200, `status=${first.status} ${first.data.error || ''}`);
  const stale = await action('customer.update', { id: custId, input: { code: custCode, name: '张三又改' }, baseRevision: rev });
  ok('过期 revision 被拒绝（409）', stale.status === 409 && stale.data.code === 'STALE_REVISION', stale.data.code || '');
  const noRev = await action('customer.update', { id: custId, input: { code: custCode, name: '张三三改' } });
  ok('不带 baseRevision 兼容', noRev.status === 200);

  // v2.80：销售单列表走 SQL 分页
  const page1 = await api('/api/sales/page?page=1&size=50');
  ok('SQL 分页返回当页数据', page1.status === 200 && page1.data.total >= 1 && (page1.data.rows || []).length >= 1,
    'total=' + page1.data.total + ' rows=' + (page1.data.rows || []).length);
  const searchNo = await api('/api/sales/page?page=1&size=50&q=' + encodeURIComponent('XS'));
  ok('SQL 搜索按单号命中', searchNo.status === 200 && searchNo.data.total >= 1, 'total=' + searchNo.data.total);

  // 采购推送（T08）
  const push = await action('purchase.push', { id: po.id });
  ok('未配置 webhook 时回退文本', push.data.pushed === false && String(push.data.text || '').includes('【采购下单】'), push.data.reason || '');

  // H5 分享令牌（T05/T06/T07）
  const saleId = sale.data.state.sales[0].id;
  const tokenRes = await action('sale.h5Token', { id: saleId, days: 7 });
  const share = tokenRes.data?.result?.share;
  ok('生成 H5 分享链接', Boolean(share?.token), share ? share.expiresAt : '');
  const h5 = await api('/api/h5/lookup', { method: 'POST', body: { token: share.token } });
  ok('分享链接能查到订单', h5.status === 200 && (h5.data.sales || []).length === 1);
  const h5Text = JSON.stringify(h5.data);
  ok('H5 不泄露成本/毛利/完整手机号', !h5Text.includes('totalCost') && !/"1[3-9]\d{9}"/.test(h5Text));
  await action('sale.h5Token.revoke', { saleId });
  const h5revoked = await api('/api/h5/lookup', { method: 'POST', body: { token: share.token } });
  ok('撤销后链接失效', h5revoked.status === 404, h5revoked.data.error || '');
  const h5log = await api('/api/h5-queries?limit=10');
  ok('H5 查询日志管理员可读', h5log.status === 200 && (h5log.data.queries || []).length >= 2);

  // 物流 Excel 预览（T01）
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('物流回填');
  ws.addRow(['电话', '收件人', '快递公司', '物流单号', '运费']);
  ws.addRow(['13800001111', '张三', '', 'SF1234567890', 12]);
  ws.addRow(['13900002222', '李四', '', '7812', '']);
  const buf = await wb.xlsx.writeBuffer();
  const preview = await api('/api/logistics/preview', { method: 'POST', body: { fileBase64: Buffer.from(buf).toString('base64') } });
  ok('物流预览返回 200', preview.status === 200 && preview.data.ok === true, preview.data.error || '');
  const rows = preview.data.rows || [];
  ok('解析 2 行', rows.length === 2);
  ok('空快递公司按单号猜顺丰', rows[0]?.expressCompany === '顺丰');
  ok('4 位纯数字单号可识别（猜中通）', rows[1]?.expressCompany === '中通', rows[1]?.error || '');
  ok('物流模板可下载', (await api('/api/template/logistics', { raw: true })).status === 200);

  // 导出（T17 回归）
  const exp = await api('/api/export/xlsx?type=sales&order=date,no', { raw: true });
  ok('导出可用', exp.status === 200);

  // 前端资源（T13/T08/T19 的入口标记）
  const salesJs = await (await fetch(BASE + '/views/sales.js')).text();
  const purchaseJs = await (await fetch(BASE + '/views/purchases.js')).text();
  const appJs = await (await fetch(BASE + '/app.js')).text();
  ok('销售详情有撤销整单退货入口', salesJs.includes('sale-undo-return'));
  ok('采购详情有推送采购群入口', purchaseJs.includes('push-purchase'));
  ok('弹窗 Enter 不再提交', appJs.includes('form[data-form]'));
  ok('服务端分页默认化逻辑存在', salesJs.includes('serverPaging'));
  ok('拆单入口存在', salesJs.includes('sale-split'));

  // 地址导入预览（T10：可选商品编码/数量列）
  const awb = new ExcelJS.Workbook();
  const aws = awb.addWorksheet('地址清单');
  aws.addRow(['收件人', '电话', '省市区', '详细地址', '商品编码', '数量']);
  aws.addRow(['张三', '13800001111', '浙江省杭州市', '西湖区文一路 1 号', 'GIFT-001', 2]);
  const abuf = await awb.xlsx.writeBuffer();
  const addrPreview = await api('/api/addresses/preview', { method: 'POST', body: { fileBase64: Buffer.from(abuf).toString('base64') } });
  ok('地址预览返回 200', addrPreview.status === 200 && addrPreview.data.ok === true, addrPreview.data.error || '');
  ok('地址预览带出商品编码与数量', addrPreview.data.rows?.[0]?.productCode === 'GIFT-001' && addrPreview.data.rows?.[0]?.qty === 2, JSON.stringify(addrPreview.data.rows?.[0] || {}));

  // 备份（T22）
  const backups0 = await api('/api/backups');
  ok('备份列表可读', backups0.status === 200 && Array.isArray(backups0.data.backups), `${(backups0.data.backups || []).length} 份`);
  const mk = await api('/api/backups', { method: 'POST', body: { action: 'create' } });
  ok('立即备份可用', mk.status === 200 && mk.data.ok === true && Boolean(mk.data.name), mk.data.name || mk.data.error || '');

  const failed = results.filter((x) => !x.pass);
  console.log(`\n总计 ${results.length} 项，失败 ${failed.length} 项`);
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error('SMOKE ERROR:', error.message);
  process.exitCode = 1;
});
