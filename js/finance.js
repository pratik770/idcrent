// js/finance.js — Expenses, Contractors & Owner Distributions (P0 Hardened)
import { db, generateId, nprToPaisa, formatNPR } from './db.js';
import { getTodayADNepal } from './bsdate.js';

let activeSubTab = 'expenses';
let onDataChanged = () => {};

function nowISO() {
  return new Date().toISOString();
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function logAudit(entity_type, entity_id, action, summary) {
  await db.audit_logs.add({
    id: generateId(),
    timestamp: nowISO(),
    entity_type,
    entity_id,
    action,
    summary,
    actor_id: 'local-super-admin'
  });
}

export function initFinanceModule(container, refreshCallback) {
  onDataChanged = refreshCallback;

  container.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('[data-fin-subtab]');
    if (tabBtn) {
      activeSubTab = tabBtn.dataset.finSubtab;
      await renderFinance(container);
      return;
    }

    const markPaidBtn = e.target.closest('[data-mark-exp-paid]');
    if (markPaidBtn) {
      const id = markPaidBtn.dataset.markExpPaid;
      await db.expenses.update(id, { status: 'paid' });
      await logAudit('expense', id, 'mark_paid', 'Marked expense as paid');
      await renderFinance(container);
      onDataChanged();
    }
  });

  container.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const type = form.dataset.fform;
    if (!type) return;

    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;

    try {
      const data = Object.fromEntries(new FormData(form).entries());

      if (type === 'expense') {
        const id = generateId();
        const amountPaisa = nprToPaisa(data.amount_npr);
        await db.expenses.add({
          id,
          building_id: data.building_id || '',
          contractor_id: data.contractor_id || '',
          category: data.category,
          description: data.description.trim(),
          amount_paisa: amountPaisa,
          expense_date_ad: data.expense_date_ad,
          status: data.status,
          notes: data.notes.trim(),
          created_at: nowISO()
        });
        await logAudit('expense', id, 'create', `${data.category}: ${formatNPR(amountPaisa)}`);
      } else if (type === 'contractor') {
        const id = generateId();
        await db.contractors.add({
          id,
          name: data.name.trim(),
          specialty: data.specialty.trim(),
          phone: data.phone.trim(),
          notes: data.notes.trim(),
          is_active: 1,
          created_at: nowISO()
        });
        await logAudit('contractor', id, 'create', `Added contractor ${data.name}`);
      } else if (type === 'distribution') {
        const id = generateId();
        const amountPaisa = nprToPaisa(data.amount_npr);
        await db.owner_distributions.add({
          id,
          owner_id: data.owner_id,
          building_id: data.building_id || '',
          dist_type: data.dist_type,
          amount_paisa: amountPaisa,
          dist_date_ad: data.dist_date_ad,
          notes: data.notes.trim(),
          created_at: nowISO()
        });
        await logAudit('owner_distribution', id, 'create', `${data.dist_type}: ${formatNPR(amountPaisa)}`);
      }

      form.reset();
      await renderFinance(container);
      onDataChanged();
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  return renderFinance(container);
}

export async function renderFinance(container) {
  try {
    const [buildings, owners, contractors, expenses, dists] = await Promise.all([
      db.buildings.where('is_active').equals(1).toArray(),
      db.owners.where('is_active').equals(1).toArray(),
      db.contractors.where('is_active').equals(1).toArray(),
      db.expenses.toArray(),
      db.owner_distributions.toArray()
    ]);

    const bldMap = Object.fromEntries(buildings.map((b) => [b.id, b.name]));
    const ownMap = Object.fromEntries(owners.map((o) => [o.id, o.name]));
    const conMap = Object.fromEntries(contractors.map((c) => [c.id, c.name]));
    const todayNepal = getTodayADNepal();

    const tabs = [
      { id: 'expenses', label: `Expenses (${expenses.length})` },
      { id: 'owners', label: `Payouts (${dists.length})` },
      { id: 'contractors', label: `Contractors (${contractors.length})` }
    ];

    let bodyHtml = '';

    if (activeSubTab === 'contractors') {
      bodyHtml = `
        <section class="card">
          <h2>Add External Contractor</h2>
          <form class="form-stack" data-fform="contractor">
            <label class="field">Name *
              <input name="name" placeholder="e.g., Hari Electricals" required />
            </label>
            <label class="field">Specialty *
              <input name="specialty" placeholder="Electrician / Plumber / Painter" required />
            </label>
            <label class="field">Phone *
              <input name="phone" type="tel" placeholder="98XXXXXXXX" required />
            </label>
            <label class="field">Notes (Optional)
              <input name="notes" placeholder="Rates, reliability, etc." />
            </label>
            <button type="submit" class="btn btn-primary">Save Contractor</button>
          </form>
        </section>
        <section class="card">
          <h2>Directory (${contractors.length})</h2>
          <div class="list">
            ${contractors.length === 0 ? '<p class="muted">No contractors added yet.</p>' : contractors.map((c) => `
              <div class="list-item">
                <div>
                  <div class="list-item-title">${escapeHtml(c.name)}</div>
                  <div class="list-item-sub">${escapeHtml(c.specialty)} · ${escapeHtml(c.phone)}</div>
                </div>
                <span class="badge badge-ok">Active</span>
              </div>
            `).join('')}
          </div>
        </section>
      `;
    } else if (activeSubTab === 'owners') {
      bodyHtml = `
        <section class="card">
          <h2>Record Owner Allocation / Payout</h2>
          ${owners.length === 0 ? '<p class="muted">Add family owners first in the <strong>Props → Owners</strong> tab.</p>' : `
          <form class="form-stack" data-fform="distribution">
            <label class="field">Owner *
              <select name="owner_id" required>
                ${owners.map((o) => `<option value="${o.id}">${escapeHtml(o.name)}</option>`).join('')}
              </select>
            </label>
            <label class="field">Building (Optional)
              <select name="building_id">
                <option value="">-- Portfolio / General --</option>
                ${buildings.map((b) => `<option value="${b.id}">${escapeHtml(b.name)}</option>`).join('')}
              </select>
            </label>
            <label class="field">Type
              <select name="dist_type">
                <option value="payout">Actual Payout / Withdrawal</option>
                <option value="allocation">Income Allocation</option>
              </select>
            </label>
            <label class="field">Amount (NPR) *
              <input name="amount_npr" type="number" step="0.01" placeholder="50000" required />
            </label>
            <label class="field">Date (AD) *
              <input name="dist_date_ad" type="date" value="${todayNepal}" required />
            </label>
            <label class="field">Notes (Optional)
              <input name="notes" placeholder="e.g., Monthly family distribution" />
            </label>
            <button type="submit" class="btn btn-primary">Record Entry</button>
          </form>`}
        </section>
        <section class="card">
          <h2>Distribution History (${dists.length})</h2>
          <div class="list">
            ${dists.length === 0 ? '<p class="muted">No distributions recorded yet.</p>' : [...dists].sort((a, b) => (b.dist_date_ad || '').localeCompare(a.dist_date_ad || '')).map((d) => `
              <div class="list-item">
                <div>
                  <div class="list-item-title">${escapeHtml(ownMap[d.owner_id] || 'Owner')} · ${escapeHtml(d.dist_type)}</div>
                  <div class="list-item-sub">${escapeHtml(d.dist_date_ad)} · ${escapeHtml(bldMap[d.building_id] || 'General')} ${d.notes ? '· ' + escapeHtml(d.notes) : ''}</div>
                </div>
                <div class="list-item-title">${formatNPR(d.amount_paisa)}</div>
              </div>
            `).join('')}
          </div>
        </section>
      `;
    } else {
      const sorted = [...expenses].sort((a, b) => (b.expense_date_ad || '').localeCompare(a.expense_date_ad || ''));
      bodyHtml = `
        <section class="card">
          <h2>Log Expense</h2>
          <form class="form-stack" data-fform="expense">
            <label class="field">Category
              <select name="category">
                <option value="repairs">Repairs & Maintenance</option>
                <option value="salaries">Staff Salaries</option>
                <option value="utilities">Common Utilities</option>
                <option value="taxes">Taxes / Municipal</option>
                <option value="building">Building Costs</option>
                <option value="other">Other</option>
              </select>
            </label>
            <label class="field">Building (Optional)
              <select name="building_id">
                <option value="">-- Portfolio / General --</option>
                ${buildings.map((b) => `<option value="${b.id}">${escapeHtml(b.name)}</option>`).join('')}
              </select>
            </label>
            <label class="field">Contractor (Optional)
              <select name="contractor_id">
                <option value="">-- None --</option>
                ${contractors.map((c) => `<option value="${c.id}">${escapeHtml(c.name)} (${escapeHtml(c.specialty)})</option>`).join('')}
              </select>
            </label>
            <label class="field">Description *
              <input name="description" placeholder="e.g., Shutter repair on B1-G-02" required />
            </label>
            <label class="field">Amount (NPR) *
              <input name="amount_npr" type="number" step="0.01" placeholder="2500" required />
            </label>
            <label class="field">Date (AD) *
              <input name="expense_date_ad" type="date" value="${todayNepal}" required />
            </label>
            <label class="field">Status
              <select name="status">
                <option value="paid">Paid</option>
                <option value="pending">Pending / Unpaid</option>
              </select>
            </label>
            <label class="field">Notes (Optional)
              <input name="notes" placeholder="Bill # or remarks" />
            </label>
            <button type="submit" class="btn btn-primary">Save Expense</button>
          </form>
        </section>
        <section class="card">
          <h2>Expense Register (${sorted.length})</h2>
          <div class="list">
            ${sorted.length === 0 ? '<p class="muted">No expenses logged yet.</p>' : sorted.map((ex) => `
              <div class="list-item">
                <div>
                  <div class="list-item-title">${escapeHtml(ex.description)}</div>
                  <div class="list-item-sub">${escapeHtml(ex.category)} · ${escapeHtml(ex.expense_date_ad)} · ${escapeHtml(bldMap[ex.building_id] || 'General')}${ex.contractor_id ? ' · ' + escapeHtml(conMap[ex.contractor_id] || '') : ''}</div>
                </div>
                <div style="text-align:right;">
                  <div class="list-item-title">${formatNPR(ex.amount_paisa)}</div>
                  ${ex.status === 'paid'
                    ? '<span class="badge badge-ok">Paid</span>'
                    : `<button class="btn btn-sm btn-primary" data-mark-exp-paid="${ex.id}" style="margin-top:4px;">Mark Paid</button>`}
                </div>
              </div>
            `).join('')}
          </div>
        </section>
      `;
    }

    container.innerHTML = `
      <div class="pill-tabs">
        ${tabs.map((t) => `<button class="pill-tab ${activeSubTab === t.id ? 'active' : ''}" data-fin-subtab="${t.id}">${t.label}</button>`).join('')}
      </div>
      ${bodyHtml}
    `;
  } catch (err) {
    container.innerHTML = `<section class="card"><h2>Finance Load Error</h2><p class="muted">${escapeHtml(err.message)}</p></section>`;
  }
}