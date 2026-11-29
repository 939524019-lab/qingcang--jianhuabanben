/**
 * 销售单改动 → 采购单差异（只算差异，不写数据；写入由服务端按勾选应用）
 * ---------------------------------------------------------------------------
 * 设计要点：
 * 1. 只处理「待下单 / 供应商已发」的采购单；已到货、已取消、已有付款的不自动改，
 *    单独列进 manual 交人工处理（那是已经发生的成本，自动改会造成账实不符）。
 * 2. 差异是「行级」的：改数量 / 加一行 / 删一行，每行都能单独勾选。
 * 3. 纯函数，方便单测；不 mutate 入参。
 */

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const round2 = (v) => Math.round((num(v) + Number.EPSILON) * 100) / 100;
const EDITABLE = ['pending', 'ordered'];

/** 采购单归属的供应商：采购单按 supplierId 分组，销售单行按 line.supplierId / 商品 supplierId 归属 */
function lineSupplierId(state, line) {
  if (line.supplierId) return line.supplierId;
  const product = (state.products || []).find((p) => p.id === line.productId);
  return product?.supplierId || '';
}

/** 行的唯一键：优先 productId，退回商品编码，再退回品名 */
function lineKey(line) {
  return line.productId || line.code || line.name || '';
}

/** 采购行的单位成本 */
const purchaseCost = (l) => num(l.cost ?? l.price, 0);

/**
 * @param {object} state 整库状态（只读）
 * @param {string} saleId
 * @returns {{saleNo:string, groups:Array, manual:Array, summary:object}}
 */
export function diffPurchaseAgainstSale(state, saleId) {
  const sale = (state.sales || []).find((s) => s.id === saleId);
  if (!sale) return { saleNo: '', groups: [], manual: [], summary: { changes: 0, amountDelta: 0 } };

  const saleLines = (sale.lines || []).filter((l) => num(l.qty, 0) > 0);
  const purchases = (state.purchases || []).filter((p) => p.salesId === saleId && p.status !== 'cancelled');

  const groups = [];
  const manual = [];

  for (const po of purchases) {
    const expected = saleLines.filter((l) => lineSupplierId(state, l) === po.supplierId);
    const current = (po.lines || []).filter((l) => num(l.qty, 0) > 0);
    const items = [];

    const expectedMap = new Map(expected.map((l) => [lineKey(l), l]));
    const currentMap = new Map(current.map((l) => [lineKey(l), l]));

    // 改数量
    for (const [key, saleLine] of expectedMap) {
      const poLine = currentMap.get(key);
      if (!poLine) continue;
      const from = num(poLine.qty, 0);
      const to = num(saleLine.qty, 0);
      if (Math.abs(from - to) < 0.0005) continue;
      items.push({
        type: 'qty',
        key,
        name: saleLine.name || poLine.name || '',
        from,
        to,
        amountDelta: round2((to - from) * purchaseCost(poLine)),
      });
    }
    // 加一行
    for (const [key, saleLine] of expectedMap) {
      if (currentMap.has(key)) continue;
      const qty = num(saleLine.qty, 0);
      items.push({
        type: 'add',
        key,
        name: saleLine.name || '',
        code: saleLine.code || '',
        from: 0,
        to: qty,
        cost: num(saleLine.unitCost, 0),
        amountDelta: round2(qty * num(saleLine.unitCost, 0)),
      });
    }
    // 删一行
    for (const [key, poLine] of currentMap) {
      if (expectedMap.has(key)) continue;
      const qty = num(poLine.qty, 0);
      items.push({
        type: 'remove',
        key,
        name: poLine.name || '',
        from: qty,
        to: 0,
        amountDelta: round2(-qty * purchaseCost(poLine)),
      });
    }

    if (!items.length) {
      groups.push({ purchaseId: po.id, purchaseNo: po.no, supplierName: po.supplierName || '', status: po.status, editable: true, items: [] });
      continue;
    }

    const editable = EDITABLE.includes(po.status);
    if (!editable) {
      const why = [
        po.status === 'received' ? '已到货' : '',
        num(po.paid, 0) > 0 ? `已付款 ¥${num(po.paid, 0)}` : '',
      ].filter(Boolean).join(' · ') || '状态不可改';
      manual.push({
        purchaseId: po.id,
        purchaseNo: po.no,
        supplierName: po.supplierName || '',
        status: po.status,
        reason: why,
        items,
        amountDelta: round2(items.reduce((s, i) => s + i.amountDelta, 0)),
      });
      continue;
    }

    groups.push({
      purchaseId: po.id,
      purchaseNo: po.no,
      supplierName: po.supplierName || '',
      status: po.status,
      editable: true,
      items,
    });
  }

  const allItems = groups.flatMap((g) => g.items);
  return {
    saleNo: sale.no || '',
    groups,
    manual,
    summary: {
      changes: allItems.length,
      amountDelta: round2(allItems.reduce((s, i) => s + i.amountDelta, 0)),
      purchases: groups.filter((g) => g.items.length).length,
    },
  };
}

/**
 * 把差异应用到采购单上（只应用 selected 里的；不传则应用全部可改差异）。
 * selected 的元素是 `${purchaseId}:${type}:${key}`。
 * 返回新 state（不改入参），applied 为实际应用的条数。
 */
export function applyPurchaseSaleSync(state, saleId, selected, actor) {
  const diff = diffPurchaseAgainstSale(state, saleId);
  const next = JSON.parse(JSON.stringify(state));
  const pick = Array.isArray(selected) && selected.length ? new Set(selected) : null;
  const keyOf = (l) => l.productId || l.code || l.name || '';
  let applied = 0;
  const touched = [];

  for (const group of diff.groups) {
    const po = (next.purchases || []).find((p) => p.id === group.purchaseId);
    if (!po) continue;
    let changed = false;

    for (const item of group.items) {
      const id = `${group.purchaseId}:${item.type}:${item.key}`;
      if (pick && !pick.has(id)) continue;
      const lines = po.lines || (po.lines = []);
      const idx = lines.findIndex((l) => keyOf(l) === item.key);

      if (item.type === 'qty' && idx >= 0) {
        lines[idx].qty = item.to;
        lines[idx].amount = round2(item.to * purchaseCost(lines[idx]));
      } else if (item.type === 'add' && idx < 0) {
        lines.push({
          productId: item.key,
          name: item.name || '',
          code: item.code || '',
          qty: item.to,
          cost: num(item.cost, 0),
          amount: round2(num(item.to, 0) * num(item.cost, 0)),
        });
      } else if (item.type === 'remove' && idx >= 0) {
        lines.splice(idx, 1);
      } else {
        continue;
      }
      applied += 1;
      changed = true;
    }

    if (!changed) continue;
    po.goodsAmount = round2((po.lines || []).reduce((sum, l) => sum + num(l.amount, 0), 0));
    po.totalQty = (po.lines || []).reduce((sum, l) => sum + num(l.qty, 0), 0);
    po.totalAmount = round2(po.goodsAmount + num(po.freight, 0));
    po.updatedAt = new Date().toISOString();
    po.syncedFromSaleAt = po.updatedAt;
    po.syncLog = [...(po.syncLog || []), {
      at: po.updatedAt,
      by: actor?.name || actor?.id || '',
      saleNo: diff.saleNo,
      applied: 
        0,
    }];
    po.syncLog[po.syncLog.length - 1].applied = applied;
    touched.push({ id: po.id, no: po.no });
  }

  return { ok: applied > 0, state: next, applied, purchases: touched, saleNo: diff.saleNo };
}
