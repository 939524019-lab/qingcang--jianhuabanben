/**
 * 单据页模板（v1）
 * ---------------------------------------------------------------------------
 * 销售单详情 / 新建销售单 / 编辑销售单 / 退货单 …… 所有「一张单据」的页面
 * 都用这一套骨架，长得一样，用户只需要学一次：
 *
 *   ┌ 页头：单据标题 + 状态徽标 · 副标题（客户 · 日期 · 制单）   [返回列表]
 *   ├ 卡片
 *   │   ├ （可选）信息条：金额/收款/毛利 等一排 pill
 *   │   ├ （可选）页签：概览 / 子单 / 发货 / 收款 / 退货 / 日志
 *   │   ├ 正文：分区小节（标题 + 说明 + 内容），表单和详情共用同一套字号、间距
 *   │   └ （可选）右侧栏：本单汇总
 *   └ 底部操作条：左边次要操作（取消/返回），右边主操作（保存/收款/打印）
 *
 * 用法：import { docPageHTML } from '../doc-page.js';
 *   docPageHTML({ title, badge, subtitle, backHref, infoBar, tabs, body, side, footer })
 */
import { esc } from './ui.js';

/**
 * @param {object} opts
 * @param {string} opts.title        单据标题（单号或「新建销售单」）
 * @param {string} [opts.badge]      状态徽标 HTML（statusBadge 的输出）
 * @param {string} [opts.subtitle]   副标题，例：`客户 · 日期 · 制单 刘峰`
 * @param {string} [opts.backHref]   返回链接，默认不显示返回按钮
 * @param {string} [opts.backText]   返回按钮文字，默认「返回列表」
 * @param {string} [opts.infoBar]    信息条 HTML（一排 pill）
 * @param {string} [opts.tabs]       页签 HTML（整段，含按钮）
 * @param {string} [opts.body]       正文 HTML
 * @param {string} [opts.side]       右侧栏 HTML（本单汇总）
 * @param {string} [opts.footer]     底部操作条 HTML
 * @param {string} [opts.className]  额外 class（挂在 .sp-doc 上）
 * @param {boolean} [opts.scrollBody] 正文内部滚动（默认 true）
 */
export function docPageHTML(opts = {}) {
  const {
    title = '',
    badge = '',
    subtitle = '',
    backHref = '',
    backText = '返回列表',
    headActions = '',
    infoBar = '',
    tabs = '',
    body = '',
    side = '',
    footer = '',
    className = '',
    scrollBody = true,
  } = opts;

  return `<div class="section-stack sp-page sp-doc ${className}">
    <div class="sp-doc-head">
      <div class="sp-doc-head-main">
        <h2 class="sp-doc-title">${title}${badge ? ` ${badge}` : ''}</h2>
        ${subtitle ? `<p class="sp-doc-sub">${subtitle}</p>` : ''}
      </div>
      ${(backHref || headActions) ? `<div class="sp-doc-head-actions">${headActions}${backHref ? `<button class="btn ghost" data-nav="${esc(backHref)}" type="button">${esc(backText)}</button>` : ''}</div>` : ''}
    </div>

    <div class="sp-doc-card${scrollBody ? '' : ' no-scroll'}">
      ${infoBar ? `<div class="sp-doc-info">${infoBar}</div>` : ''}
      ${tabs ? `<div class="sp-doc-tabs">${tabs}</div>` : ''}
      <div class="sp-doc-body${side ? ' has-side' : ''}">
        <div class="sp-doc-main">${body}</div>
        ${side ? `<aside class="sp-doc-side">${side}</aside>` : ''}
      </div>
      ${footer ? `<div class="sp-doc-foot">${footer}</div>` : ''}
    </div>
  </div>`;
}

/** 正文里的一个分区：标题 + 说明 + 内容（表单和详情共用） */
export function docSectionHTML(title, desc, content, actions = '') {
  return `<section class="doc-section">
    <header class="doc-section-head">
      <div><h3>${esc(title)}</h3>${desc ? `<p>${esc(desc)}</p>` : ''}</div>
      ${actions ? `<div class="doc-section-actions">${actions}</div>` : ''}
    </header>
    <div class="doc-section-body">${content}</div>
  </section>`;
}

/** 单据状态流程条：steps = [{key,label}]，current = 当前 key */
export function docStepperHTML(steps = [], current = '') {
  const idx = steps.findIndex((s) => s.key === current);
  const html = steps.map((step, i) => {
    const state = idx < 0 ? 'todo' : i < idx ? 'done' : i === idx ? 'current' : 'todo';
    return `<span class="doc-step ${state}">${esc(step.label)}</span>`;
  }).join('');
  return `<div class="doc-steps">${html}</div>`;
}

/**
 * 密集 label:value 网格（一行 4 格，1px 分格线，和 ERP 单据一致）
 * items: [{ label, value(HTML), span?, mono? }]
 */
export function docKVHTML(items = [], cols = 4) {
  const cells = items.map((it) => `<div class="doc-kv-item${it.span ? ` span-${it.span}` : ''}">
      <span class="doc-kv-k">${esc(it.label)}</span>
      <span class="doc-kv-v${it.mono ? ' mono' : ''}">${it.value ?? '—'}</span>
    </div>`).join('');
  return `<div class="doc-kv" style="--doc-kv-cols:${cols}">${cells}</div>`;
}