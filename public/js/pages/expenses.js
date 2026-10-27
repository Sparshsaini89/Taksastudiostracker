// Business expense register.
import { GET, POST, PUT, esc, inr, today, store, toast, showError, openForm, confirmDialog, dataTable, pageHead, demoTag, opts, actualTag } from '../core.js';

const CATS = ['Rent', 'Electricity', 'Internet', 'Software subscriptions', 'Marketing', 'Photography', 'Packaging supplies', 'Repairs', 'Transport', 'Professional fees', 'Bank charges', 'Other'];

export async function render(el) {
  const [rows, products] = await Promise.all([GET('/api/e/expenses?archived=1'), store.products()]);
  const live = rows.filter((r) => !r.voided);
  const total = live.reduce((a, r) => a + r.amount, 0);
  el.innerHTML = `${pageHead('Expenses', { sub: 'Rent, internet, software, marketing and other business costs. Voided entries stay in the audit trail.', actions: '<button class="btn-primary" data-new>+ New expense</button>' })}
    <div class="notice">Tick <b>“Already included in product costing”</b> for costs you recover through cost sheets (e.g. the electricity bill when electricity is costed per print). They are excluded from operating expenses so they are not counted twice.</div>
    <div class="kpis" style="margin-bottom:14px"><div class="kpi"><div class="label">Recorded expenses ${actualTag()}</div><div class="value">${inr(total)}</div><div class="foot">${live.length} entries · ${inr(live.filter((r) => r.included_in_costing).reduce((a, r) => a + r.amount, 0))} already in costing</div></div></div>
    <div data-t></div>`;
  const fields = [
    { key: 'date', label: 'Date', type: 'date', required: true },
    { key: 'category', label: 'Category', type: 'select', required: true, blank: false, options: CATS.map((c) => [c, c]) },
    { key: 'amount', label: 'Amount', type: 'money', required: true, min: 0.01 },
    { key: 'payment_status', label: 'Payment status', type: 'select', blank: false, options: [['paid', 'Paid'], ['unpaid', 'Unpaid'], ['partial', 'Partly paid']] },
    { key: 'supplier', label: 'Supplier / payee' }, { key: 'reference', label: 'Reference / invoice' },
    { key: 'allocation', label: 'Allocate to', type: 'select', blank: false, options: [['period', 'The month it was incurred'], ['spread', 'Spread over several months'], ['product', 'A specific product']] },
    { key: 'spread_months', label: 'Spread over (months)', type: 'number', min: 1, max: 120, step: 1 },
    { key: 'product_id', label: 'Product (if allocated)', type: 'select', options: opts(products) },
    { key: 'recurring', label: 'Recurring expense', type: 'checkbox' },
    { key: 'recurrence', label: 'Recurs', type: 'select', options: [['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['yearly', 'Yearly']] },
    { key: 'included_in_costing', label: 'Already included in product costing', type: 'checkbox', help: 'excluded from operating expenses' },
    { key: 'notes', label: 'Notes', type: 'textarea', wide: true },
  ];
  const form = (x) => openForm({
    title: x ? 'Edit expense' : 'New expense', fields, values: x || { date: today(), category: 'Rent', payment_status: 'paid', allocation: 'period', spread_months: 1 },
    async onSubmit(v, close) { if (x) await PUT(`/api/e/expenses/${x.id}`, v); else await POST('/api/e/expenses', v); close(); toast('Expense saved.'); render(el); },
  });
  dataTable(el.querySelector('[data-t]'), {
    rows, onRowClick: (x) => (x.voided ? null : form(x)), rowClass: (x) => (x.voided ? 'muted-row' : ''), empty: 'No expenses recorded.',
    columns: [
      { key: 'date', label: 'Date', type: 'date' }, { key: 'category', label: 'Category', render: (x) => `${esc(x.category)}${demoTag(x)}${x.voided ? ' <span class="tag bad">void</span>' : ''}` },
      { key: 'supplier', label: 'Supplier' }, { key: 'amount', label: 'Amount', type: 'money' },
      { key: 'allocation', label: 'Allocation', render: (x) => (x.allocation === 'spread' ? `spread ${x.spread_months} months` : x.allocation === 'product' ? esc(products.find((p) => p.id === x.product_id)?.name || 'product') : 'period') },
      { key: 'included_in_costing', label: 'In costing', render: (x) => (x.included_in_costing ? '<span class="tag info">excluded from opex</span>' : '') },
      { key: 'payment_status', label: 'Payment' }, { key: 'recurring', label: 'Recurring', render: (x) => (x.recurring ? esc(x.recurrence || 'yes') : '') },
      { key: 'notes', label: 'Notes', render: (x) => esc(x.void_reason ? `Void: ${x.void_reason}` : x.notes || '') },
      { key: 'v', label: '', sort: false, render: (x) => (x.voided ? '' : `<button class="btn-sm" data-void="${x.id}">Void</button>`) },
    ],
  });
  el.querySelector('[data-new]').addEventListener('click', () => form(null));
  el.querySelector('[data-t]').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-void]'); if (!b) return;
    const reason = await confirmDialog({ title: 'Void this expense?', message: 'It will be excluded from reports but kept on record with your reason.', confirmLabel: 'Void', danger: true, reason: true });
    if (!reason) return;
    try { await POST(`/api/e/expenses/${b.dataset.void}/archive`, { reason }); toast('Expense voided.'); render(el); } catch (err) { showError(err); }
  });
}
