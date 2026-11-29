/**
 * 通用悬停速览：所有数据表的行悬停后弹出该行字段，卡片内容可选中。
 * 销售单行、总账消费记录行已有专用卡片，这里跳过，避免叠两层。
 */
import { esc } from './ui.js';

let hoverTimer = null;
let hideTimer = null;
let hoverKey = '';

function closeCard() {
  clearTimeout(hoverTimer);
  clearTimeout(hideTimer);
  hoverTimer = null;
  hideTimer = null;
  hoverKey = '';
  document.querySelector('#global-hover-card')?.remove();
}

function tableTitle(table) {
  const card = table.closest('.card');
  return card?.querySelector('.card-title')?.textContent?.trim()
    || document.querySelector('.page-heading h1')?.textContent?.trim()
    || '数据详情';
}

function rowPairs(row, table) {
  const headers = [...table.querySelectorAll('thead th')].map((th) => th.innerText.trim());
  const values = [...row.children].map((td) => td.innerText.trim().replace(/\s+/g, ' '));
  const pairs = [];
  values.forEach((value, i) => {
    const label = headers[i] || '';
    if (!value || value === '—' || ['操作', '勾选', ''].includes(label)) return;
    if (value.length > 300) return;
    pairs.push([label, value]);
  });
  return pairs;
}

function showCard(row) {
  const table = row.closest('table');
  if (!table || !table.querySelector('thead')) return;
  const pairs = rowPairs(row, table);
  if (!pairs.length) return;
  closeCard();
  const card = document.createElement('div');
  card.id = 'global-hover-card';
  card.className = 'sale-hover-card global-hover-card';
  card.innerHTML = `<div class="hcard-head"><strong>${esc(pairs[0][1])}</strong><span class="muted" style="font-size:10px">悬停窗口 · 内容可选中</span></div>
    <div class="hcard-section"><div class="hcard-title">${esc(tableTitle(table))}</div>
      <table class="hcard-table"><tbody>${pairs.map(([label, value]) => `<tr><th style="width:86px;vertical-align:top">${esc(label || '字段')}</th><td>${esc(value)}</td></tr>`).join('')}</tbody></table>
    </div>`;
  document.body.appendChild(card);
  card.addEventListener('mouseenter', () => { clearTimeout(hideTimer); hideTimer = null; });
  // 离开卡片也留 2.4 秒，斜着移出去/选字时不会瞬间消失；点外部仍立即关闭
  card.addEventListener('mouseleave', () => { clearTimeout(hideTimer); hideTimer = setTimeout(closeCard, 2400); });
  const rect = row.getBoundingClientRect();
  const width = card.offsetWidth;
  const height = card.offsetHeight;
  let left = rect.right + 12;
  if (left + width > window.innerWidth - 8) left = Math.max(8, rect.left - width - 12);
  let top = Math.min(rect.top, window.innerHeight - height - 12);
  top = Math.max(8, top);
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
}

document.addEventListener('mouseover', (event) => {
  if (event.target.closest('.sale-hover-card')) return; // 悬停卡片自己的行，不要再触发/关闭
  if (event.target.closest('input, select, textarea')) return;
  const row = event.target.closest('tbody tr');
  if (!row || row.hidden) return;
  if (row.matches('#sale-table tbody tr.sale-row')) return; // 销售单专用卡片
  if (row.matches('[data-stmt-kind]')) return; // 消费记录专用卡片
  const table = row.closest('table');
  if (!table) return;
  const key = `${table.id || ''}|${row.dataset.id || row.dataset.no || row.rowIndex}`;
  if (key === hoverKey) { clearTimeout(hideTimer); hideTimer = null; return; }
  // 已经有卡片时，鼠标可能只是斜着穿过别的行去卡片：不要立刻关，
  // 给 2.4 秒的宽限；真正进入卡片会由卡片的 mouseenter 取消关闭。
  if (document.querySelector('#global-hover-card')) {
    clearTimeout(hoverTimer);
    clearTimeout(hideTimer);
    hideTimer = setTimeout(closeCard, 2400);
    return;
  }
  closeCard();
  hoverKey = key;
  const target = row;
  hoverTimer = setTimeout(() => showCard(target), 800);
});

document.addEventListener('mouseout', (event) => {
  if (event.target.closest('.sale-hover-card')) return;
  const row = event.target.closest('tbody tr');
  if (!row) return;
  const next = event.relatedTarget?.closest?.('tbody tr');
  if (next === row) return;
  // 正移向悬停卡片：先不关，卡片 mouseenter 会清掉隐藏计时
  if (event.relatedTarget?.closest?.('.sale-hover-card')) { clearTimeout(hideTimer); hideTimer = null; return; }
  clearTimeout(hoverTimer);
  if (!document.querySelector('#global-hover-card')) { hoverKey = ''; return; }
  clearTimeout(hideTimer);
  hideTimer = setTimeout(closeCard, 2400);
});

document.addEventListener('scroll', closeCard, true);
document.addEventListener('click', (event) => {
  if (!event.target.closest('#global-hover-card')) closeCard();
}, true);
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeCard(); });
