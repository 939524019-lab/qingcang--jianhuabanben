/**
 * 统一筛选引擎：搜索框 + 多条件组合 + 已选条件 chips。
 * 销售单、采购单共用这一套，避免两套过滤互不相通。
 */
import { esc, icon, money } from './ui.js';

/** 每张卡片绑定一个筛选状态对象 */
export const filterState = new Map();

function ensure(tableId, defaults = {}) {
  if (!filterState.has(tableId)) {
    filterState.set(tableId, { keyword: '', ...defaults });
  }
  return filterState.get(tableId);
}

export function resetFilters(tableId, defaults = {}) {
  filterState.set(tableId, { keyword: '', ...defaults });
}

export function setFilter(tableId, key, value) {
  const state = ensure(tableId);
  state[key] = value;
}

/**
 * 生成筛选栏 HTML。
 * fields: [{ key, label, type: 'select'|'date'|'text'|'number', options?: [{value,label}] }]
 */
export function filterBarHTML(tableId, fields, options = {}) {
  const state = ensure(tableId);
  const inputs = fields.map((field) => {
    const value = state[field.key] ?? '';
    if (field.type === 'select') {
      const options = [{ value: '', label: field.placeholder || '全部' }, ...(field.options || [])];
      return `<div class="field"><label>${esc(field.label)}</label>
        <select data-filter-key="${esc(field.key)}" data-filter-table="${esc(tableId)}"${field.width ? ` style="min-width:${field.width}"` : ''}>
          ${options.map((o) => `<option value="${esc(o.value)}" ${String(value) === String(o.value) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
        </select></div>`;
    }
    if (field.type === 'date') {
      return `<div class="field"><label>${esc(field.label)}</label><input type="date" data-filter-key="${esc(field.key)}" data-filter-table="${esc(tableId)}" value="${esc(value)}" /></div>`;
    }
    if (field.type === 'number') {
      return `<div class="field"><label>${esc(field.label)}</label><input type="number" data-filter-key="${esc(field.key)}" data-filter-table="${esc(tableId)}" value="${esc(value)}" placeholder="${esc(field.placeholder || '')}" style="width:110px" /></div>`;
    }
    return `<div class="field"><label>${esc(field.label)}</label><input type="text" data-filter-key="${esc(field.key)}" data-filter-table="${esc(tableId)}" value="${esc(value)}" placeholder="${esc(field.placeholder || '')}" style="width:140px" /></div>`;
  }).join('');
  return `<div class="filter-bar" data-filter-bar="${esc(tableId)}">
    <div class="search-box">${icon('search')}<input id="${esc(tableId)}-search" data-filter-key="keyword" data-filter-table="${esc(tableId)}" value="${esc(state.keyword || '')}" placeholder="${esc(options.searchPlaceholder || '粘贴单号 / 名称 / 物流单号')}" autocomplete="off" style="width:280px" /></div>
    ${inputs}
    ${options.tailHTML ? `<div class="filter-tail">${options.tailHTML}</div>` : ''}
    <button class="btn sm ghost" data-action="clear-filters" data-table="${esc(tableId)}" type="button">清除条件</button>
    <div class="filter-chips" id="${esc(tableId)}-chips"></div>
  </div>`;
}

export function renderChips(tableId, fields) {
  const slot = document.querySelector(`#${CSS.escape(tableId)}-chips`);
  if (!slot) return;
  const state = ensure(tableId);
  const chips = [];
  if (state.keyword) chips.push({ key: 'keyword', label: `关键词：${state.keyword}` });
  for (const field of fields) {
    const value = state[field.key];
    if (value === undefined || value === null || value === '' || value === 'all') continue;
    let display = value;
    if (field.type === 'select') {
      display = field.options?.find((o) => String(o.value) === String(value))?.label || value;
    }
    if (field.type === 'number') display = `¥${value}`;
    chips.push({ key: field.key, label: `${field.label}：${display}` });
  }
  slot.innerHTML = chips.length
    ? chips.map((c) => `<button class="filter-chip" data-action="remove-filter" data-table="${esc(tableId)}" data-key="${esc(c.key)}" type="button">${esc(c.label)} <span aria-hidden="true">×</span></button>`).join('')
    : '';
}

/* ---------------- 分页状态 ---------------- */
export const PAGE_SIZES = [50, 100, 200, 500];
const pagerState = new Map();

function ensurePager(tableId) {
  if (!pagerState.has(tableId)) pagerState.set(tableId, { page: 1, size: 100 });
  return pagerState.get(tableId);
}

export function getPager(tableId) {
  return { ...ensurePager(tableId) };
}

/** 筛选条件变化时回到第一页 */
export function resetPage(tableId) {
  ensurePager(tableId).page = 1;
}

export function setPage(tableId, page) {
  const p = ensurePager(tableId);
  p.page = Math.max(1, Number(page) || 1);
}

export function setPageSize(tableId, size) {
  const p = ensurePager(tableId);
  p.size = PAGE_SIZES.includes(Number(size)) ? Number(size) : 100;
  p.page = 1;
}

/**
 * 应用筛选 + 分页。matcher(row, state) 返回 true 表示命中。
 * 返回 { matched, pageRows, total, page, pages, size }。
 */
export function applyFilters(tableId, { rowSelector, matcher, countEl, emptyEl, noun, pagerEl, sumEls } = {}) {
  const table = document.getElementById(tableId);
  if (!table) return { matched: [], pageRows: [], total: 0, page: 1, pages: 1, size: 100 };
  const state = ensure(tableId);
  const rows = [...table.querySelectorAll(rowSelector)];
  const matched = rows.filter((row) => matcher(row, state));

  const pager = ensurePager(tableId);
  const total = matched.length;
  const usePager = Boolean(pagerEl);
  const pages = usePager ? Math.max(1, Math.ceil(total / pager.size)) : 1;
  pager.pages = pages;
  if (!usePager) {
    pager.page = 1;
  } else {
    if (pager.page > pages) pager.page = pages;
    if (pager.page < 1) pager.page = 1;
  }
  const start = usePager ? (pager.page - 1) * pager.size : 0;
  const pageRows = usePager ? matched.slice(start, start + pager.size) : matched;
  const pageSet = new Set(pageRows);

  rows.forEach((row) => { row.hidden = !pageSet.has(row); });

  if (emptyEl) {
    const empty = document.querySelector(emptyEl);
    if (empty) empty.hidden = total > 0;
  }
  if (countEl) {
    const el = document.querySelector(countEl);
    if (el) {
      el.textContent = total
        ? (usePager ? `共 ${total} ${noun || '条'} · 第 ${pager.page}/${pages} 页` : `共 ${total} ${noun || '条'}`)
        : `共 0 ${noun || '条'}`;
    }
  }
  if (sumEls && sumEls.length) {
    for (const { el, key } of sumEls) {
      const node = document.querySelector(el);
      if (!node) continue;
      const sum = matched.reduce((acc, row) => acc + (Number(row.dataset[key]) || 0), 0);
      node.dataset.sum = String(sum);
    }
  }
  if (pagerEl) {
    for (const selector of [].concat(pagerEl)) {
      renderPager(tableId, selector, { total, page: pager.page, pages, size: pager.size, noun });
    }
  }
  return { matched, pageRows, total, page: pager.page, pages, size: pager.size };
}

function renderPager(tableId, selector, { total, page, pages, size, noun }) {
  const box = document.querySelector(selector);
  if (!box) return;
  if (!total) { box.innerHTML = ''; return; }
  const numbers = [];
  const windowSize = 7;
  let from = Math.max(1, page - Math.floor(windowSize / 2));
  const to = Math.min(pages, from + windowSize - 1);
  from = Math.max(1, to - windowSize + 1);
  for (let i = from; i <= to; i += 1) numbers.push(i);
  box.innerHTML = `<div class="pager">
    <span class="pager-info">共 ${total} ${noun || '条'} · 每页 ${size} 条</span>
    <div class="pager-controls">
      <button class="btn sm ghost" data-pager="first" data-table="${esc(tableId)}" ${page <= 1 ? 'disabled' : ''} type="button">首页</button>
      <button class="btn sm ghost" data-pager="prev" data-table="${esc(tableId)}" ${page <= 1 ? 'disabled' : ''} type="button">上一页</button>
      ${numbers.map((n) => `<button class="btn sm ${n === page ? 'primary' : 'ghost'} pager-num" data-pager="goto" data-page="${n}" data-table="${esc(tableId)}" type="button">${n}</button>`).join('')}
      <button class="btn sm ghost" data-pager="next" data-table="${esc(tableId)}" ${page >= pages ? 'disabled' : ''} type="button">下一页</button>
      <button class="btn sm ghost" data-pager="last" data-table="${esc(tableId)}" ${page >= pages ? 'disabled' : ''} type="button">末页</button>
      <select class="pager-size" data-pager-size="1" data-table="${esc(tableId)}" aria-label="每页条数">
        ${PAGE_SIZES.map((s) => `<option value="${s}" ${s === size ? 'selected' : ''}>${s} 条/页</option>`).join('')}
      </select>
    </div>
  </div>`;
}

/** 分页按钮点击 */
export function bindPager(onChange) {
  document.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-pager]');
    if (!btn) return;
    const tableId = btn.dataset.table;
    const pager = ensurePager(tableId);
    const action = btn.dataset.pager;
    if (action === 'prev') setPage(tableId, pager.page - 1);
    if (action === 'next') setPage(tableId, pager.page + 1);
    if (action === 'first') setPage(tableId, 1);
    if (action === 'last') setPage(tableId, pager.pages || 1);
    if (action === 'goto') setPage(tableId, btn.dataset.page);
    onChange(tableId);
  });
  document.addEventListener('change', (event) => {
    const sel = event.target.closest('[data-pager-size]');
    if (!sel) return;
    setPageSize(sel.dataset.table, sel.value);
    onChange(sel.dataset.table);
  });
}

/** 通用：把行数据解析成可搜索的文本 */
export function rowText(row) {
  return (row.dataset.search || '').toLowerCase();
}

/** 关键词匹配：支持一次粘贴多个单号/名称/物流单号，用空格、换行、逗号、分号分隔，命中任意一个即可 */
export function keywordTokens(keyword) {
  return String(keyword || '')
    .split(/[\s,，;；、|]+/)
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
}

export function matchKeyword(row, keyword) {
  const tokens = keywordTokens(keyword);
  if (!tokens.length) return true;
  const haystack = rowText(row);
  return tokens.some((token) => haystack.includes(token));
}

/** 数值区间 */
export function inRange(value, min, max) {
  const n = Number(value) || 0;
  if (min !== '' && min !== undefined && min !== null && n < Number(min)) return false;
  if (max !== '' && max !== undefined && max !== null && n > Number(max)) return false;
  return true;
}

/** 日期区间（字符串比较，ISO 格式安全） */
export function inDateRange(date, from, to) {
  if (from && date < from) return false;
  if (to && date > to) return false;
  return true;
}

/** 统一监听筛选输入（输入框输入做 300ms 防抖，选择/日期/清除立即生效） */
export function bindFilterInputs(onChange) {
  const timers = new Map();
  const debounced = (tableId, options) => {
    clearTimeout(timers.get(tableId));
    timers.set(tableId, setTimeout(() => {
      timers.delete(tableId);
      onChange(tableId, options);
    }, 300));
  };
  // 单行输入框粘贴多行内容时，把换行转成空格，避免多个单号被粘成一串
  document.addEventListener('paste', (event) => {
    const el = event.target.closest('[data-filter-key="keyword"]');
    if (!el) return;
    const text = event.clipboardData?.getData('text') || '';
    if (!/[\r\n]/.test(text)) return;
    event.preventDefault();
    const cleaned = text.split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean).join(' ');
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    el.value = el.value.slice(0, start) + cleaned + el.value.slice(end);
    setFilter(el.dataset.filterTable, 'keyword', el.value);
    debounced(el.dataset.filterTable, { resetPage: true });
  });
  document.addEventListener('input', (event) => {
    const el = event.target.closest('[data-filter-key]');
    if (!el) return;
    setFilter(el.dataset.filterTable, el.dataset.filterKey, el.value);
    debounced(el.dataset.filterTable, { resetPage: true });
  });
  document.addEventListener('change', (event) => {
    const el = event.target.closest('[data-filter-key]');
    if (!el) return;
    setFilter(el.dataset.filterTable, el.dataset.filterKey, el.value);
    onChange(el.dataset.filterTable, { resetPage: true });
  });
  document.addEventListener('click', (event) => {
    const clear = event.target.closest('[data-action="clear-filters"]');
    if (clear) {
      resetFilters(clear.dataset.table);
      onChange(clear.dataset.table, { rerender: true, resetPage: true });
      return;
    }
    const chip = event.target.closest('[data-action="remove-filter"]');
    if (chip) {
      const state = ensure(chip.dataset.table);
      state[chip.dataset.key] = chip.dataset.key === 'keyword' ? '' : '';
      const input = document.querySelector(`[data-filter-table="${chip.dataset.table}"][data-filter-key="${chip.dataset.key}"]`);
      if (input) input.value = '';
      onChange(chip.dataset.table, { rerender: true, resetPage: true });
    }
  });
}

export function getFilterState(tableId) {
  return { ...ensure(tableId) };
}

/** 金额展示，供筛选栏统计使用 */
export function sumOf(rows, key) {
  return rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0);
}

export { money };
