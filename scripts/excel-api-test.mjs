/** Excel 导入导出接口测试。用法：node scripts/excel-api-test.mjs [base] */
import ExcelJS from 'exceljs';

const base = process.argv[2] || 'http://127.0.0.1:4176';

class Client {
  constructor() { this.cookies = new Map(); this.csrf = ''; }
  cookieHeader() { return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(response) {
    for (const line of response.headers.getSetCookie?.() || []) {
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
    const response = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    this.store(response);
    const type = response.headers.get('content-type') || '';
    if (type.includes('json')) return { status: response.status, data: await response.json(), response };
    return { status: response.status, buffer: Buffer.from(await response.arrayBuffer()), response };
  }
  async login(username, password) {
    const r = await this.request('/api/login', { method: 'POST', body: { username, password }, csrf: false });
    if (r.status !== 200) throw new Error(`登录失败：${r.data?.error || r.status}`);
    this.csrf = r.data.csrf;
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(`断言失败：${message}`);
}

async function fillTemplate(client, type, rows) {
  const template = await client.request(`/api/template/${type}`);
  assert(template.status === 200, `${type} 模板下载应成功`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(template.buffer);
  const sheet = wb.worksheets[0];
  rows.forEach((row) => sheet.addRow(row));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function importFile(client, type, buffer) {
  return client.request('/api/import', {
    method: 'POST',
    body: { type, fileBase64: buffer.toString('base64') },
  });
}

const client = new Client();
const boot = await client.request('/api/bootstrap', { csrf: false });
if (!boot.data.needsSetup) throw new Error('测试服务应为空库');
const setup = await client.request('/api/setup', {
  method: 'POST', csrf: false,
  body: { name: 'Excel测试', username: 'exceladmin', password: 'excel2026' },
});
assert(setup.status === 200, `创建测试管理员失败：${setup.data?.error}`);
client.csrf = setup.data.csrf || '';

await client.login('exceladmin', 'excel2026');

// 供应商
let buffer = await fillTemplate(client, 'suppliers', [['S001', '杭州锦礼食品', '陈经理', '13800000000', '杭州', '']]);
let r = await importFile(client, 'suppliers', buffer);
assert(r.status === 200 && r.data.ok, `供应商导入失败：${r.data?.error}`);
assert(r.data.result.created === 1, '供应商应新增 1 条');

// 客户
buffer = await fillTemplate(client, 'customers', [['C001', '云启科技', '周女士', '13900000000', '滨江地址', '需要开票']]);
r = await importFile(client, 'customers', buffer);
assert(r.status === 200 && r.data.ok, `客户导入失败：${r.data?.error}`);

// 商品
buffer = await fillTemplate(client, 'products', [
  ['GIFT-001', '新春坚果礼盒', '礼盒', '8 件套', '盒', 'S001', 128, 198, '烫金', '在售'],
  ['ITEM-001', '手工曲奇', '单品', '400g', '罐', 'S001', 28, 45, '', '在售'],
]);
r = await importFile(client, 'products', buffer);
assert(r.status === 200 && r.data.ok, `商品导入失败：${r.data?.error}`);
assert(r.data.result.created === 2, '商品应新增 2 条');

// 销售单：两行同一分组
buffer = await fillTemplate(client, 'sales', [
  ['S-001', '2026-11-18', 'C001', '周女士', '13900000000', '滨江地址', 'GIFT-001', 198, 10, 500, '待确认', '', '', '企业年货'],
  ['S-001', '', '', '', '', '', 'ITEM-001', 45, 20, '', '', '', '', ''],
]);
r = await importFile(client, 'sales', buffer);
assert(r.status === 200 && r.data.ok, `销售单导入失败：${r.data?.error}`);
assert(r.data.result.created === 1, '应生成 1 张销售单');
assert(r.data.state.sales[0].lines.length === 2, '销售单应包含 2 行商品');
assert(r.data.state.sales[0].totalAmount === 2880, '销售金额应为 2880');

// 商品再次导入：按编码更新
buffer = await fillTemplate(client, 'products', [['GIFT-001', '新春坚果礼盒（改名）', '礼盒', '8 件套', '盒', 'S001', 130, 208, '', '在售']]);
r = await importFile(client, 'products', buffer);
assert(r.status === 200 && r.data.ok, `商品更新失败：${r.data?.error}`);
assert(r.data.result.updated === 1, '商品应更新 1 条');
assert(r.data.state.products.find((p) => p.code === 'GIFT-001').name.includes('改名'), '商品名称应更新');

// 采购单
const saleNo = r.data.state.sales[0].no;
buffer = await fillTemplate(client, 'purchases', [
  ['P-001', '2026-11-18', 'S001', saleNo, 'GIFT-001', 130, 10, 500, '已下单', '2026-11-22', '顺丰', 'SF001', ''],
]);
r = await importFile(client, 'purchases', buffer);
assert(r.status === 200 && r.data.ok, `采购单导入失败：${r.data?.error}`);
assert(r.data.state.purchases[0].salesNo === saleNo, '采购单应关联销售单');

// 错误模板：缺商品编码
buffer = await fillTemplate(client, 'products', [['', '', '礼盒', '', '盒', 'S001', 10, 20, '', '在售']]);
r = await importFile(client, 'products', buffer);
assert(r.status === 422, '错误行应返回 422');
assert(r.data.result.failed >= 1, '应报告失败行');

// 导出
for (const type of ['products', 'suppliers', 'customers', 'sales', 'purchases', 'all']) {
  const resource = await client.request(`/api/export/xlsx?type=${type}`);
  assert(resource.status === 200, `${type} 导出应成功`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(resource.buffer);
  assert(wb.worksheets.length >= 1, `${type} 导出应包含工作表`);
}
const report = await client.request('/api/export/xlsx?type=report&from=2026-11-01&to=2026-11-30');
assert(report.status === 200, '报表导出应成功');
const reportWb = new ExcelJS.Workbook();
await reportWb.xlsx.load(report.buffer);
assert(reportWb.worksheets.some((s) => s.name === '经营汇总'), '报表应包含经营汇总');

console.log('Excel 接口测试通过：模板、供应商/客户/商品导入、销售单合并、采购单关联、错误行报告、6 类 Excel 导出');
