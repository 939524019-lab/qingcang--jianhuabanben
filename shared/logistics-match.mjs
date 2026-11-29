/**
 * 物流单号 ↔ 包裹 的匹配逻辑
 * ---------------------------------------------------------------------------
 * 解决的问题：从微信/快递系统粘一大段文字，怎么知道哪个单号是哪一单的。
 *
 * 现实里的三种粘贴格式都要吃得下：
 *   SF15174254
 *   SF15174254 西西
 *   SF15174254 西西 15958030597
 *   SF15174254 西西 15958030597 浙江省杭州市…
 *
 * 匹配规则（宁可不配，不能配错）：
 *   1. 有手机号：按手机号后 4 位 + 姓名一起对；对不上再只按手机号对
 *   2. 只有姓名：按姓名对
 *   3. 都对不上 / 只有单号：留空，标「待指定」，由人下拉选
 *   4. 命中多个候选（同地址同姓名不同供应商这种）：标「有歧义」，把候选列出来让人选
 *   5. 指定 supplierId 时只在那个供应商的包裹里找（一批单号来自同一个供应商时用）
 */

const COURIER_RULES = [
  [/^SF/i, '顺丰'],
  [/^JD/i, '京东'],
  [/^DB/i, '德邦'],
  [/^YT/i, '圆通'],
  [/^ZTO/i, '中通'],
  [/^YD/i, '韵达'],
  [/^JT/i, '极兔'],
  [/^STO/i, '申通'],
  [/^EMS/i, 'EMS'],
];

/** 从单号前缀猜快递公司（纯文本规则，不联网） */
export function courierOf(trackingNo) {
  const no = String(trackingNo || '').trim();
  for (const [re, name] of COURIER_RULES) if (re.test(no)) return name;
  return '';
}

const PHONE_RE = /1[3-9]\d{9}/;
const NAME_RE = /^[\u4e00-\u9fa5]{2,4}$/;

const isAddressLike = (t) => /(省|市|区|县|镇|乡|村|路|街|道|巷|号|栋|幢|单元|室|楼|小区|大厦|广场|园|苑|座)/.test(t);

/**
 * 把一整段粘贴文本解析成候选行。
 * @param {string} text
 * @returns {Array<{no:string, courier:string, name:string, phone:string, raw:string, lineNo:number}>}
 */
export function parseTrackingText(text) {
  // 记下原始行号：弹窗里要显示「来自粘贴第 N 行」，空行/表头不影响定位
  const lines = String(text || '')
    .split(/\r\n|\r|\n/)
    .map((line, index) => ({ text: line.trim(), lineNo: index + 1 }))
    .filter((x) => x.text);
  const out = [];
  for (const { text: line, lineNo } of lines) {
    // 单号：字母 + 数字组合，至少 8 位（够宽松，兼容各家格式）
    const noMatch = line.match(/[A-Za-z]{1,6}\d{6,}|\d{10,}/);
    if (!noMatch) continue;
    const no = noMatch[0].toUpperCase();
    const phoneMatch = line.match(PHONE_RE);
    const phone = phoneMatch ? phoneMatch[0] : '';
    // 姓名：去掉单号/电话/地址后剩下的 2-4 个汉字
    const rest = line
      .replace(noMatch[0], ' ')
      .replace(phone || '\u0000', ' ')
      .split(/[\s,，;；、|]+/)
      .filter(Boolean);
    const name = rest.find((t) => NAME_RE.test(t) && !isAddressLike(t)) || '';
    out.push({ no, courier: courierOf(no), name, phone, raw: line, lineNo });
  }
  return out;
}

/** 手机号后 4 位，用于宽松匹配（粘贴时常少几位或多空格） */
function phoneTail(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : '';
}

/**
 * 把候选单号分配给包裹。
 *
 * @param {Array} candidates  parseTrackingText 的输出
 * @param {Array} packages    包裹列表 [{ id, receiver, phone, supplierId, supplierName, ... }]
 * @param {object} [opts]
 * @param {string} [opts.supplierId]  只在这个供应商的包裹里匹配（一批单号来自同一供应商时必填）
 * @returns {{rows: Array, assigned: number, pending: number, ok: boolean}}
 *   rows[i].status: 'matched' 已匹配 | 'ambiguous' 有歧义 | 'unmatched' 待指定
 */
export function assignTrackingToPackages(candidates, packages, opts = {}) {
  const supplierId = String(opts.supplierId || '');
  const pool = (packages || []).filter((p) => !supplierId || String(p.supplierId || '') === supplierId);
  const used = new Set();

  const rows = (candidates || []).map((c) => {
    const name = String(c.name || '').trim();
    const tail = phoneTail(c.phone);
    let hits = [];

    if (name || tail) {
      hits = pool.filter((p) => {
        if (used.has(p.id)) return false;
        const pName = String(p.receiver || p.contact || '').trim();
        const pTail = phoneTail(p.phone);
        const nameOk = name ? pName === name : true;
        const phoneOk = tail ? pTail === tail : true;
        if (name && tail) return nameOk && phoneOk;
        if (tail) return phoneOk;
        return nameOk;
      });
      // 姓名+电话都没命中时，退一步只按手机尾号找（防止姓名写错字）
      if (!hits.length && tail) {
        hits = pool.filter((p) => !used.has(p.id) && phoneTail(p.phone) === tail);
      }
    }

    let status = 'unmatched';
    let packageId = '';
    if (hits.length === 1) {
      status = 'matched';
      packageId = hits[0].id;
      used.add(packageId);
    } else if (hits.length > 1) {
      status = 'ambiguous';
    }

    return {
      ...c,
      status,
      packageId,
      candidates: hits.map((p) => ({
        id: p.id,
        label: [p.supplierName, p.receiver || p.contact, p.goodsText].filter(Boolean).join(' · '),
      })),
    };
  });

  const assigned = rows.filter((r) => r.status === 'matched').length;
  const pending = rows.length - assigned;
  return { rows, assigned, pending, ok: rows.length > 0 && pending === 0 };
}
