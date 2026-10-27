// Business expenses. Every entry feeds the dashboard and reports; voided entries stay in the audit trail.
import { GET, POST, PUT, esc, inr, n, qs, today, store, toast, showError, openForm, confirmDialog, dataTable, pageHead, demoTag, opts, kpi, rangeFilter, bindRange, paymentTag } from '../core.js';

const CATS = ['Raw materials', 'Packaging', 'Electricity', 'Machine maintenance', 'Shipping', 'Marketing', 'Software', 'Rent', 'Internet', 'Other expenses'];
const METHODS = ['UPI', 'Cash', 'Bank transfer', 'Card', 'Cheque', 'Other'];
const MAX_RECEIPT = 2.5 * 1024 * 1024;

export async function render(el, parts, query) {
  const [all, products] = await Promise.all([GET('/api/e/expenses?archived=1'), store.products()]);
  const f = { from: query.from || '', to: query.to || '', category: query.category || '', payment: query.payment || '' };
  const rows = all.filter((x) => (!f.from || x.date >= f.from) && (!f.to || x.date <= f.to) && (!f.category || x.category === f.category) && (!f.payment || x.payment_status === f.payment));
  const live = rows.filter((r) => !r.voided);
  const total = live.reduce((a, r) => a + r.amount, 0), inCosting = live.filter((r) => r.included_in_costing).reduce((a, r) => a + r.amount, 0);
  const cats = [...new Set([...CATS, ...all.map((x) => x.category)])];
  el.innerHTML = `${pageHead('Expenses', { sub: 'Record what the business spends. Totals appear on the dashboard and in reports straight away.', actions: '<button class="btn-primary" data-new>+ Record expense</button>' })}
    <div class="filters">${rangeFilter(f)}
      <label class="field">Category<select data-f="category"><option value="">All</option>${cats.map((c) => `<option ${f.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label class="field">Payment<select data-f="payment"><option value="">Any</option>${[['paid', 'Paid'], ['unpaid', 'Unpaid'], ['partial', 'Partly paid']].map(([k, l]) => `<option value="${k}" ${f.payment === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
    <div class="kpis" style="margin-bottom:14px">
      ${kpi('Expenses', inr(total), `${live.length} entr${live.length === 1 ? 'y' : 'ies'}`, 'hero')}
      ${kpi('Counted in profit', inr(total - inCosting), 'Operating expenses')}
      ${kpi('Already in product costs', inr(inCosting), 'Not counted again in profit')}
      ${kpi('Unpaid', inr(live.filter((r) => r.payment_status !== 'paid').reduce((a, r) => a + r.amount, 0)))}
    </div>
    <div data-t></div>`;
  let receipt;
  const fields = [
    { key: 'title', label: 'Expense title', required: true, placeholder: 'e.g. PLA restock, Instagram ads' },
    { key: 'amount', label: 'Amount', type: 'money', required: true, min: 0.01 },
    { key: 'date', label: 'Date', type: 'date', required: true },
    { key: 'category', label: 'Category', type: 'select', required: true, blank: false, options: cats.map((c) => [c, c]) },
    { key: 'payment_status', label: 'Payment status', type: 'select', blank: false, options: [['paid', 'Paid'], ['unpaid', 'Unpaid'], ['partial', 'Partly paid']] },
    { key: 'payment_method', label: 'Payment method', type: 'select', options: METHODS.map((m) => [m, m]) },
    { key: 'supplier', label: 'Supplier / recipient' },
    { key: 'reference', label: 'Invoice / reference no.' },
    { key: 'included_in_costing', label: 'Already included in product costs', type: 'checkbox', wide: true, help: 'e.g. electricity or filament you already cost per print. It stays recorded but is not counted twice in profit.' },
    { key: 'notes', label: 'Notes', type: 'textarea', wide: true },
    { html: '<div class="wide"><label class="field">Receipt or invoice (image or PDF, optional)<input type="file" accept="image/*,application/pdf" data-receipt></label><div class="muted small" data-receipt-info></div></div>' },
    { key: 'allocation', label: 'Spread the cost', type: 'select', blank: false, options: [['period', 'No: counts on its date'], ['spread', 'Yes: over several months'], ['product', 'Allocate to one product']] },
    { key: 'spread_months', label: 'Months to spread over', type: 'number', min: 1, max: 120, step: 1 },
    { key: 'product_id', label: 'Product (if allocated)', type: 'select', options: opts(products) },
  ];
  const form = (x) => {
    receipt = undefined;
    const m = openForm({
      title: x ? 'Edit expense' : 'Record expense', fields, wide: true,
      values: x ? { ...x, title: x.title || x.category } : { date: today(), category: 'Raw materials', payment_status: 'paid', payment_method: 'UPI', allocation: 'period', spread_months: 1 },
      extraFoot: x?.has_receipt ? `<a class="btn" href="/api/expenses/${x.id}/receipt" target="_blank" rel="noopener">View receipt</a>` : '',
      async onSubmit(v, close) {
        const body = { ...v };
        if (receipt) Object.assign(body, receipt);
        if (x) await PUT(`/api/e/expenses/${x.id}`, body); else await POST('/api/e/expenses', body);
        close(); toast(x ? 'Expense updated.' : 'Expense recorded.'); render(el, parts, query);
      },
    });
    if (x?.has_receipt) m.el.querySelector('[data-receipt-info]').textContent = `Attached: ${x.receipt_name || 'receipt'}. Choose a file to replace it.`;
    m.el.querySelector('[data-receipt]').addEventListener('change', (e) => {
      const file = e.target.files[0]; if (!file) return;
      if (file.size > MAX_RECEIPT) { toast('That file is over 2.5 MB. Use a smaller photo or PDF.', 'error'); e.target.value = ''; return; }
      const rd = new FileReader();
      rd.onload = () => { receipt = { receipt: rd.result, receipt_name: file.name }; m.el.querySelector('[data-receipt-info]').textContent = `Will attach: ${file.name}`; };
      rd.readAsDataURL(file);
    });
  };
  dataTable(el.querySelector('[data-t]'), {
    rows, onRowClick: (x) => (x.voided ? null : form(x)), rowClass: (x) => (x.voided ? 'muted-row' : ''), empty: 'No expenses recorded for these filters.',
    columns: [
      { key: 'date', label: 'Date', type: 'date' },
      { key: 'title', label: 'Expense', render: (x) => `<b>${esc(x.title || x.category)}</b>${demoTag(x)}${x.voided ? ' <span class="tag bad">void</span>' : ''}${x.has_receipt ? ` <a href="/api/expenses/${x.id}/receipt" target="_blank" rel="noopener" class="small" title="Open receipt">📎</a>` : ''}<div class="muted small">${esc(x.void_reason ? `Void: ${x.void_reason}` : x.notes || '')}</div>` },
      { key: 'category', label: 'Category' },
      { key: 'supplier', label: 'Supplier / recipient' },
      { key: 'amount', label: 'Amount', type: 'money' },
      { key: 'payment_status', label: 'Payment', render: (x) => `${paymentTag(x.payment_status === 'partial' ? 'partial' : x.payment_status)}${x.payment_method ? `<div class="muted small">${esc(x.payment_method)}</div>` : ''}` },
      { key: 'included_in_costing', label: 'In profit', render: (x) => (x.included_in_costing ? '<span class="tag info" title="Already inside product costs">No, in costing</span>' : x.allocation === 'spread' ? `Spread ${n(x.spread_months, 0)} mo` : 'Yes') },
      { key: 'v', label: '', sort: false, render: (x) => (x.voided ? '' : `<button class="btn-sm" data-void="${x.id}">Void</button>`) },
    ],
  });
  el.querySelector('[data-new]').addEventListener('click', () => form(null));
  if (query.add === '1') { history.replaceState(null, '', '#/expenses'); form(null); }
  const read = (k) => el.querySelector(`[data-f=${k}]`).value;
  const go = (r = {}) => { location.hash = `#/expenses${qs({ from: r.from ?? read('from'), to: r.to ?? read('to'), category: read('category'), payment: read('payment') })}`; };
  el.querySelectorAll('[data-f]').forEach((x) => x.addEventListener('change', () => go()));
  bindRange(el, go);
  el.querySelector('[data-t]').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-void]'); if (!b) return;
    const reason = await confirmDialog({ title: 'Void this expense?', message: 'It is removed from totals and reports but kept on record with your reason.', confirmLabel: 'Void', danger: true, reason: true });
    if (!reason) return;
    try { await POST(`/api/e/expenses/${b.dataset.void}/archive`, { reason }); toast('Expense voided.'); render(el, parts, query); } catch (err) { showError(err); }
  });
}
