const form = document.querySelector('#h5-form');
const errorEl = document.querySelector('#h5-error');
const resultEl = document.querySelector('#h5-result');
const statusClass = { pending: '', shipped: 'blue', signed: '', exception: 'red' };

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function money(value) {
  return `¥${Number(value || 0).toFixed(2)}`;
}

function showError(message) {
  errorEl.textContent = message;
  errorEl.hidden = false;
}
function hideError() {
  errorEl.hidden = true;
}

function renderResult(data) {
  resultEl.innerHTML = `<div class="h5-card"><h2>${esc(data.customerName)}${data.groupNo ? ` · ${esc(data.groupNo)}` : ''}</h2>
    ${data.sales.map((s) => `<div class="h5-row"><span>${esc(s.no)} · ${esc(s.date)}</span><strong><span class="h5-badge ${statusClass[s.status] || ''}">${esc(s.statusLabel)}</span> ${money(s.totalAmount)}</strong></div><div class="h5-row"><span>已收 / 未收</span><strong>${money(s.received)} / ${money(s.unpaid)}</strong></div>`).join('')}
  </div>
  ${data.packages.length ? `<div class="h5-card"><h2>包裹物流</h2>${data.packages.map((p) => `<div class="h5-pkg"><strong>${esc(p.no)} · ${esc(p.saleNo)}</strong><div>${esc(p.receiver)} · ${esc(p.phone)}<br/>${esc([p.region, p.address].filter(Boolean).join(' '))}</div><div>${p.expressCompany || p.expressNo ? `${esc(p.expressCompany || '')} ${esc(p.expressNo || '')}` : '暂无物流信息'}</div><div><span class="h5-badge ${statusClass[p.status] || ''}">${({ pending: '待发货', shipped: '已发货', signed: '已签收', exception: '异常' })[p.status] || p.status}</span></div></div>`).join('')}</div>` : ''}`;
  resultEl.hidden = false;
}

async function lookup(payload) {
  const res = await fetch('/api/h5/lookup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(data.error || '查询失败');
  renderResult(data);
}

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  hideError();
  resultEl.hidden = true;
  try {
    await lookup({
      no: document.querySelector('#h5-no').value.trim(),
      last4: document.querySelector('#h5-last4').value.trim(),
    });
  } catch (error) {
    showError(error.message);
  }
});

/* v2.71（T05）：分享链接 /h5?t=xxx 直接带出订单，不用输单号和后四位 */
const shareToken = new URLSearchParams(location.search).get('t');
if (shareToken) {
  form?.closest('.h5-card, .card, section')?.setAttribute('hidden', 'hidden');
  form?.setAttribute('hidden', 'hidden');
  document.querySelector('#h5-share-hint')?.removeAttribute('hidden');
  document.body.classList.add('h5-token-mode');
  lookup({ token: shareToken }).catch((error) => showError(error.message));
}
