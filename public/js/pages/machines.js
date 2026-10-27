// Printer & machine register, maintenance log, electricity tariffs.
import { GET, POST, PUT, esc, inr, n, pct, date, today, invalidate, toast, showError, openForm, confirmDialog, dataTable, simpleTable, pageHead, demoTag, opts, daysAgo } from '../core.js';

export async function render(el) {
  const [stats, events, tariffs] = await Promise.all([GET(`/api/printers/stats?from=${daysAgo(29)}&to=${today()}`), GET('/api/e/machine_events?archived=1'), GET('/api/e/tariffs?archived=1')]);
  invalidate('printers', 'tariffs');
  el.innerHTML = `${pageHead('Machines', { sub: 'Depreciation = (purchase price − residual value) ÷ expected productive printing hours. Utilisation uses productive printing hours, not calendar time.', actions: '<button data-event>+ Log maintenance / repair</button><button class="btn-primary" data-new>+ New printer</button>' })}
    <div class="card"><div class="card-head"><h2>Printers</h2><span class="hint">Last 30 days for period figures</span></div><div data-p></div></div>
    <div class="card"><div class="card-head"><h2>Maintenance, repairs &amp; downtime</h2></div><div data-e></div></div>
    <div class="card"><div class="card-head"><h2>Electricity tariffs</h2><button class="btn-sm" data-tariff>+ New tariff</button></div>
      <p class="muted small">Changing a rate updates live costing; saved cost sheet versions keep the rate they were saved with. Mark a tariff verified once checked against a bill.</p><div data-t></div></div>`;
  const pfields = [
    { key: 'name', label: 'Name', required: true }, { key: 'model', label: 'Model' },
    { key: 'purchase_price', label: 'Purchase price', type: 'money', min: 0 }, { key: 'purchase_date', label: 'Purchase date', type: 'date' },
    { key: 'residual_value', label: 'Estimated residual value', type: 'money', min: 0 },
    { key: 'useful_hours', label: 'Expected useful printing hours', type: 'number', unit: 'h', min: 0, help: 'Productive hours over its life.' },
    { key: 'power_watts', label: 'Average power while printing', type: 'number', unit: 'W', min: 0 },
    { key: 'maintenance_per_hour', label: 'Maintenance allowance', type: 'number', unit: '₹/h', min: 0, step: '0.01', help: 'Nozzles, belts, PEI sheets… per printing hour.' },
    { key: 'opening_hours', label: 'Hours already printed', type: 'number', unit: 'h', min: 0 },
    { key: 'maintenance_interval_hours', label: 'Service every', type: 'number', unit: 'h', min: 0 },
    { key: 'status', label: 'Status', type: 'select', blank: false, options: [['active', 'Active'], ['maintenance', 'In maintenance'], ['retired', 'Retired']] },
    { key: 'notes', label: 'Notes', type: 'textarea', wide: true },
  ];
  const pform = (p) => openForm({ title: p ? `Edit ${p.name}` : 'New printer', fields: pfields, values: p || { status: 'active' }, intro: p ? '<p class="muted small">Saved cost sheets keep the machine values they were saved with.</p>' : '', async onSubmit(v, close) { if (p) await PUT(`/api/e/printers/${p.id}`, v); else await POST('/api/e/printers', v); invalidate('printers'); close(); toast('Printer saved.'); render(el); } });
  dataTable(el.querySelector('[data-p]'), {
    rows: stats, search: false, onRowClick: (p) => pform(p), rowClass: (p) => (p.archived ? 'muted-row' : ''), empty: 'No printers yet.',
    columns: [
      { key: 'name', label: 'Printer', render: (p) => `<b>${esc(p.name)}</b>${demoTag(p)}<div class="muted small">${esc(p.model || '')} · ${esc(p.status)}</div>` },
      { key: 'depreciation_per_hour', label: 'Depreciation', type: 'num', render: (p) => (p.depreciation_per_hour !== null ? `₹${n(p.depreciation_per_hour, 2)}/h` : '—') },
      { key: 'maintenance_per_hour', label: 'Maint. allowance', render: (p) => `₹${n(p.maintenance_per_hour)}/h` },
      { key: 'power_watts', label: 'Power', render: (p) => `${n(p.power_watts, 0)} W` },
      { key: 'accumulated_hours', label: 'Printing hours', type: 'num', render: (p) => `${n(p.accumulated_hours, 1)} h${p.remaining_life_hours !== null ? `<div class="muted small">${n(p.remaining_life_hours, 0)} h life left</div>` : ''}` },
      { key: 'utilization_pct', label: 'Utilisation (30d)', type: 'pct' },
      { key: 'failure_rate_pct', label: 'Failure rate (30d)', type: 'pct' },
      { key: 'maintenance_cost', label: 'Maint. spend (30d)', type: 'money' },
      { key: 'maintenance_due_in', label: 'Next service', render: (p) => (p.maintenance_due_in === null ? '—' : p.maintenance_due_in <= 0 ? `<span class="tag bad">overdue ${n(-p.maintenance_due_in, 0)} h</span>` : `in ${n(p.maintenance_due_in, 0)} h`) },
      { key: 'x', label: '', sort: false, render: (p) => `<button class="btn-sm" data-arch="${p.id}" data-a="${p.archived ? 0 : 1}">${p.archived ? 'Unarchive' : 'Archive'}</button>` },
    ],
  });
  const printers = stats;
  const eform = () => openForm({
    title: 'Log machine event', fields: [
      { key: 'printer_id', label: 'Printer', type: 'select', required: true, options: opts(printers.filter((p) => !p.archived)) }, { key: 'date', label: 'Date', type: 'date', required: true },
      { key: 'type', label: 'Type', type: 'select', blank: false, options: [['maintenance', 'Scheduled maintenance'], ['repair', 'Repair'], ['downtime', 'Downtime'], ['failure', 'Print failure / fault'], ['note', 'Note']] },
      { key: 'cost', label: 'Cost', type: 'money', min: 0 }, { key: 'downtime_hours', label: 'Downtime', type: 'number', unit: 'h', min: 0 },
      { key: 'resets_maintenance', label: 'Counts as a completed service (resets the service counter)', type: 'checkbox' },
      { key: 'notes', label: 'Notes', type: 'textarea', wide: true },
    ], values: { date: today(), type: 'maintenance', resets_maintenance: true },
    intro: '<p class="muted small">Maintenance spend is reported separately. If you also want it in operating expenses, record it in Expenses.</p>',
    async onSubmit(v, close) { await POST('/api/e/machine_events', v); close(); toast('Event logged.'); render(el); },
  });
  dataTable(el.querySelector('[data-e]'), {
    rows: events, search: true, rowClass: (x) => (x.voided ? 'muted-row' : ''), empty: 'No events logged.',
    columns: [
      { key: 'date', label: 'Date', type: 'date' }, { key: 'printer_id', label: 'Printer', render: (x) => esc(printers.find((p) => p.id === x.printer_id)?.name || '') },
      { key: 'type', label: 'Type', render: (x) => `${esc(x.type)}${x.resets_maintenance ? ' <span class="tag good">service</span>' : ''}${x.voided ? ' <span class="tag bad">void</span>' : ''}` },
      { key: 'cost', label: 'Cost', type: 'money' }, { key: 'downtime_hours', label: 'Downtime h', type: 'num' }, { key: 'notes', label: 'Notes' },
      { key: 'x', label: '', sort: false, render: (x) => (x.voided ? '' : `<button class="btn-sm" data-void-ev="${x.id}">Void</button>`) },
    ],
  });
  const tfields = [{ key: 'name', label: 'Name', required: true }, { key: 'rate_per_kwh', label: 'Rate', type: 'number', unit: '₹/kWh', required: true, min: 0, step: '0.01' }, { key: 'effective_from', label: 'Effective from', type: 'date', required: true }, { key: 'verified', label: 'Verified from an electricity bill', type: 'checkbox' }, { key: 'notes', label: 'Notes', type: 'textarea', wide: true }];
  const tform = (t) => openForm({ title: t ? `Edit ${t.name}` : 'New tariff', fields: tfields, values: t || { effective_from: today() }, async onSubmit(v, close) { if (t) await PUT(`/api/e/tariffs/${t.id}`, v); else await POST('/api/e/tariffs', v); invalidate('tariffs'); close(); toast('Tariff saved.'); render(el); } });
  el.querySelector('[data-t]').innerHTML = simpleTable([
    { label: 'Tariff', render: (t) => `<b>${esc(t.name)}</b>${demoTag(t)}` }, { label: 'Rate', render: (t) => `₹${n(t.rate_per_kwh)}/kWh` }, { label: 'From', render: (t) => date(t.effective_from) },
    { label: 'Status', render: (t) => (t.verified ? '<span class="tag good">verified</span>' : '<span class="tag est">estimate</span>') }, { label: 'Notes', render: (t) => esc(t.notes || '') },
    { label: '', render: (t) => `<button class="btn-sm" data-edit-t="${t.id}">Edit</button>` },
  ], tariffs, { empty: 'No tariffs. Add your electricity rate so cost sheets can use it.' });
  el.querySelector('[data-new]').addEventListener('click', () => pform(null));
  el.querySelector('[data-event]').addEventListener('click', eform);
  el.querySelector('[data-tariff]').addEventListener('click', () => tform(null));
  el.querySelector('[data-t]').addEventListener('click', (e) => { const b = e.target.closest('[data-edit-t]'); if (b) tform(tariffs.find((t) => t.id === Number(b.dataset.editT))); });
  el.querySelector('[data-p]').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-arch]'); if (!b) return;
    try { await POST(`/api/e/printers/${b.dataset.arch}/archive`, { archived: b.dataset.a === '1' }); invalidate('printers'); render(el); } catch (err) { showError(err); }
  });
  el.querySelector('[data-e]').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-void-ev]'); if (!b) return;
    const reason = await confirmDialog({ title: 'Void this event?', message: 'It will no longer count toward maintenance spend.', confirmLabel: 'Void', danger: true, reason: true });
    if (!reason) return;
    try { await POST(`/api/e/machine_events/${b.dataset.voidEv}/archive`, { reason }); render(el); } catch (err) { showError(err); }
  });
  void pct;
}
