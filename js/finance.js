// js/finance.js — Expenses, Contractors, Cash Handovers, Owners & Equity Shares (v5 + BS Picker)
import { db, generateId, nprToPaisa, formatNPR, stampSyncMeta } from './db.js';
import { getTodayADNepal } from './bsdate.js';
import { enhanceBsDatePickers } from './bspicker.js';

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

    const markPaidBtn = e.target.closest('[data-mark-expense-paid]');
    if (markPaidBtn) {
      const id = markPaidBtn.dataset.markExpensePaid;
      const ex = await db.expenses.get(id);
      if (!ex) return;
      const updated = await stampSyncMeta({ ...ex, status: 'paid' }, false);
      await db.expenses.put(updated);
      await logAudit('expense', id, 'mark_paid', `Marked expense paid (${formatNPR(ex.amount_paisa)})`);
      await renderFinance(container);
      onDataChanged();
      return;
    }

    const confirmHandoverBtn = e.target.closest('[data-confirm-handover]');
    if (confirmHandoverBtn) {
      const id = confirmHandoverBtn.dataset.confirmHandover;
      const h = await db.cash_handovers.get(id);
      if (!h) return;
      const updated = await stampSyncMeta({ ...h, status: 'confirmed' }, false);
      await db.cash_handovers.put(updated);
      await logAudit('cash_handover', id, 'confirm', `Confirmed handover from ${h.collector_name} (${formatNPR(h.amount_paisa)})`);
      await renderFinance(container);
      onDataChanged();
      return;
    }

    const delShareBtn = e.target.closest('[data-delete-share]');
    if (delShareBtn) {
      const id = delShareBtn.dataset.deleteShare;
      if (!confirm('Remove this ownership share entry?')) return;
      const share = await db.ownership_shares.get(id);
      if (share) {
        await db.ownership_shares.delete(id);
        await logAudit('ownership_share', id, 'delete', `Removed ${share.share_percent}% share`);
        await renderFinance(container);
        onDataChanged();
      }
      return;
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
        const amt = nprToPaisa(data.amount_npr);
        if (amt <= 0) return alert('Amount must be greater than 0.');
        const id = generateId();
        const rec = await stampSyncMeta({
          id,
          building_id: data.building_id || null,
          category: data.category,
          description: data.description.trim(),
          amount_paisa: amt,
          expense_date_ad: data.expense_date_ad,
          contractor_id: data.contractor_id || null,
          status: data.status,
          notes: data.notes.trim(),
          created_at: nowISO()
        }, true);
        await db.expenses.add(rec);
        await logAudit('expense', id, 'create', `${data.category}: ${data.description.trim()} (${formatNPR(amt)})`);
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
        await logAudit('contractor', id, 'create', `Added contractor ${data.name.trim()}`);
      } else if (type === 'handover') {
        const amt = nprToPaisa(data.amount_npr);
        if (amt <= 0) return alert('Amount must be greater than 0.');
        const id = generateId();
        const rec = await stampSyncMeta({
          id,
          collector_name: data.collector_name.trim(),
          handed_to: data.handed_to.trim(),
          amount_paisa: amt,
          handover_date_ad: data.handover_date_ad,
          payment_method: data.payment_method,
          status: data.status,
          notes: data.notes.trim(),
          created_at: nowISO()
        }, true);
        await db.cash_handovers.add(rec);
        await logAudit('cash_handover', id, 'create', `${data.collector_name.trim()} → ${data.handed_to.trim()}: ${formatNPR(amt)}`);
      } else if (type === 'owner') {
        const id = generateId();
        await db.owners.add({
          id,
          organization_id: 'default',
          name: data.name.trim(),
          phone: data.phone.trim(),
          is_active: 1,
          created_at: nowISO()
        });
        await logAudit('owner', id, 'create', `Added owner ${data.name.trim()}`);
      } else if (type === 'share') {
        const pct = Number(data.share_percent);
        if (Number.isNaN(pct) || pct <= 0 || pct > 100) {
          return alert('Share percent must be between 0.01 and 100.');
        }
        const existing = await db.ownership_shares
          .where('building_id').equals(data.building_id)
          .toArray();
        const otherTotal = existing
          .filter((s) => s.owner_id !== data.owner_id && !s.deleted_at)
          .reduce((sum, s) => sum + Number(s.share_percent || 0), 0);
        if (otherTotal + pct > 100.01) {
          return alert(`Cannot exceed 100% total share for this building (currently ${otherTotal.toFixed(2)}% allocated to other owners).`);
        }

        const prev = existing.find((s) => s.owner_id === data.owner_id && !s.deleted_at);
        const id = prev ? prev.id : generateId();
        const rec = await stampSyncMeta({
          id,
          building_id: data.building_id,
          owner_id: data.owner_id,
          share_percent: pct,
          created_at: prev ? prev.created_at : nowISO()
        }, !prev);
        await db.ownership_shares.put(rec);
        await logAudit('ownership_share', id, prev ? 'update' : 'create', `Set ${pct}% equity share`);
      } else if (type === 'distribution') {
        const amt = nprToPaisa(data.amount_npr);
        if (amt <= 0) return alert('Amount must be greater than 0.');
        const id = generateId();
        const rec = await stampSyncMeta({
          id,
          owner_id: data.owner_id,
          building_id: data.building_id || null,
          dist_date_ad: data.dist_date_ad,
          dist_type: data.dist_type,
          amount_paisa: amt,
          notes: data.notes.trim(),
          created_at: nowISO()
        }, true);
        await db.owner_distributions.add(rec);
        await logAudit('owner_distribution', id, 'create', `${data.dist_type}: ${formatNPR(amt)}`);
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
    const [buildings, expenses, contractors, owners, shares, dists, handovers] = await Promise.all([
      db.buildings.where('is_active').equals(1).toArray(),
      db.expenses.toArray(),
      db.contractors.where('is_active').equals(1).toArray(),
      db.owners.where('is_active').equals(1).toArray(),
      db.ownership_shares.toArray(),
      db.owner_distributions.toArray(),
      db.cash_handovers ? db.cash_handovers.toArray() : Promise.resolve([])
    ]);

    const bldMap = Object.fromEntries(buildings.map((b) => [b.id, b.name]));
    const ownMap = Object.fromEntries(owners.map((o) => [o.id, o.name]));
    const conMap = Object.fromEntries(contractors.map((c) => [c.id, c.name]));

    const activeShares = shares.filter((s) => !s.deleted_at);
    const activeHandovers = handovers.filter((h) => !h.deleted_at);

    const tabs = [
      { id: 'expenses', label: `Expenses (${expenses.length})` },
      { id: 'handovers', label: `Handovers (${activeHandovers.length})` },
      { id: 'owners', label: `Owners (${owners.length})` },
      { id: 'contractors', label: `Vendors (${contractors.length})` }
    ];

    let bodyHtml = '';

    if (activeSubTab === 'expenses') {
      const sorted = [...expenses].sort((a, b) => (b.expense_date_ad || '').localeCompare(a.expense_date_ad || ''));
      const paidTotal = sorted.filter((e) => e.status === 'paid').reduce((s, e) => s + Number(e.amount_paisa || 0), 0);
      const pendTotal = sorted.filter((e) => e.status !== 'paid').reduce((s, e) => s + Number(e.amount_paisa || 0), 0);

      bodyHtml = `
        <section class="card">
          <h2>Add Expense</h2>
          <form class="form-stack" data-fform="expense">
            <label class="field">Category
              <select name="category">
                <option value="Repair & Maintenance">Repair & Maintenance</option>
                <option value="Staff Salary">Staff Salary</option>
                <option value="Security">Security</option>
                <option value="Cleaning">Cleaning</option>
                <option value="Tax / Municipal">Tax / Municipal</option>
                <option value="Insurance">Insurance</option>
                <option value="Utilities (Common)">Utilities (Common)</option>
                <option value="Other">Other</option>
              </select>
            </label>
            <label class="field">Building (Optional)
              <select name="building_id">
                <option value="">General / Portfolio</option>
                ${buildings.map((b) => `<option value="${b.id}">${escapeHtml(b.name)}</option>`).join('')}
              </select>
            </label>
            <label class="field">Description *
              <input name="description" placeholder="e.g., Corridor LED replacement" required />
            </label>
            <label class="field">Amount (NPR) *
              <input name="amount_npr" type="number" step="0.01" placeholder="2500" required />
            </label>
            <label class="field">Date (AD / BS) *
              <input name="expense_date_ad" type="date" data-bs-picker value="${getTodayADNepal()}" required />
            </label>
            <label class="field">Contractor / Vendor (Optional)
              <select name="contractor_id">
                <option value="">None</option>
                ${contractors.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
              </select>
            </label>
            <label class="field">Status
              <select name="status">
                <option value="paid">Paid</option>
                <option value="pending">Pending</option>
              </select>
            </label>
            <label class="field">Notes (Optional)
              <input name="notes" placeholder="Bill # / details" />
            </label>
            <button type="submit" class="btn btn-primary">Save Expense</button>
          </form>
        </section>

        <section class="card">
          <h2>Expense Register</h2>
          <p class="muted" style="margin-bottom:8px;">Paid: <strong>${formatNPR(paidTotal)}</strong> · Pending: <strong>${formatNPR(pendTotal)}</strong></p>
          <div class="list">
            ${sorted.length === 0 ? '<p class="muted">No expenses logged yet.</p>' : sorted.map((ex) => `
              <div class="list-item">
                <div>
                  <div class="list-item-title">${escapeHtml(ex.description)}</div>
                  <div class="list-item-sub">
                    ${escapeHtml(ex.category)} · ${escapeHtml(bldMap[ex.building_id] || 'General')} · ${escapeHtml(ex.expense_date_ad || '')}
                    ${ex.contractor_id ? ` · ${escapeHtml(conMap[ex.contractor_id] || '')}` : ''}
                  </div>
                </div>
                <div style="text-align:right;">
                  <div class="list-item-title">${formatNPR(ex.amount_paisa)}</div>
                  ${ex.status === 'paid'
                    ? '<span class="badge badge-ok">Paid</span>'
                    : `<button class="btn btn-sm btn-primary" data-mark-expense-paid="${ex.id}" style="margin-top:4px;">Mark Paid</button>`}
                </div>
              </div>
            `).join('')}
          </div>
        </section>
      `;
    } else if (activeSubTab === 'handovers') {
      const sorted = [...activeHandovers].sort((a, b) => (b.handover_date_ad || '').localeCompare(a.handover_date_ad || ''));
      const confirmedTotal = sorted.filter((h) => h.status === 'confirmed').reduce((s, h) => s + Number(h.amount_paisa || 0), 0);
      const pendingTotal = sorted.filter((h) => h.status !== 'confirmed').reduce((s, h) => s + Number(h.amount_paisa || 0), 0);

      bodyHtml = `
        <section class="card">
          <h2>Log Collector Cash Handover</h2>
          <p class="muted" style="margin-bottom:8px;">Track cash or bank transfers handed over by a field collector to an owner or office.</p>
          <form class="form-stack" data-fform="handover">
            <label class="field">Collector Name *
              <input name="collector_name" placeholder="e.g., Suresh" required />
            </label>
            <label class="field">Handed Over To *
              <input name="handed_to" placeholder="e.g., Office Safe / Owner" required />
            </label>
            <label class="field">Amount (NPR) *
              <input name="amount_npr" type="number" step="0.01" placeholder="25000" required />
            </label>
            <label class="field">Method
              <select name="payment_method">
                <option value="cash">Cash</option>
                <option value="bank_deposit">Bank Deposit</option>
                <option value="bank_transfer">Bank Transfer</option>
                <option value="esewa">eSewa</option>
                <option value="khalti">Khalti</option>
              </select>
            </label>
            <label class="field">Date (AD / BS) *
              <input name="handover_date_ad" type="date" data-bs-picker value="${getTodayADNepal()}" required />
            </label>
            <label class="field">Status
              <select name="status">
                <option value="confirmed">Confirmed</option>
                <option value="pending">Pending Confirmation</option>
              </select>
            </label>
            <label class="field">Notes (Optional)
              <input name="notes" placeholder="e.g., Poush week 1 collection" />
            </label>
            <button type="submit" class="btn btn-primary">Save Handover</button>
          </form>
        </section>

        <section class="card">
          <h2>Handover History</h2>
          <p class="muted" style="margin-bottom:8px;">Confirmed: <strong>${formatNPR(confirmedTotal)}</strong> · Pending: <strong>${formatNPR(pendingTotal)}</strong></p>
          <div class="list">
            ${sorted.length === 0 ? '<p class="muted">No handovers logged yet.</p>' : sorted.map((h) => `
              <div class="list-item">
                <div>
                  <div class="list-item-title">${escapeHtml(h.collector_name)} → ${escapeHtml(h.handed_to)}</div>
                  <div class="list-item-sub">${escapeHtml(h.handover_date_ad || '')} · ${escapeHtml((h.payment_method || '').replace(/_/g, ' '))}</div>
                  ${h.notes ? `<div class="list-item-sub">${escapeHtml(h.notes)}</div>` : ''}
                </div>
                <div style="text-align:right;">
                  <div class="list-item-title">${formatNPR(h.amount_paisa)}</div>
                  ${h.status === 'confirmed'
                    ? '<span class="badge badge-ok">Confirmed</span>'
                    : `<button class="btn btn-sm btn-primary" data-confirm-handover="${h.id}" style="margin-top:4px;">Confirm</button>`}
                </div>
              </div>
            `).join('')}
          </div>
        </section>
      `;
    } else if (activeSubTab === 'owners') {
      const sortedDists = [...dists].sort((a, b) => (b.dist_date_ad || '').localeCompare(a.dist_date_ad || ''));
      bodyHtml = `
        <section class="card">
          <h2>Add Owner</h2>
          <form class="form-stack" data-fform="owner">
            <label class="field">Owner Name *
              <input name="name" placeholder="e.g., Father / Pratik" required />
            </label>
            <label class="field">Phone (Optional)
              <input name="phone" type="tel" placeholder="98XXXXXXXX" />
            </label>
            <button type="submit" class="btn btn-primary">Save Owner</button>
          </form>
        </section>

        ${owners.length > 0 && buildings.length > 0 ? `
        <section class="card">
          <h2>Assign Building Equity Share (%)</h2>
          <p class="muted" style="margin-bottom:8px;">Used in <strong>Reports → Equity Split</strong> to calculate each owner's share of net income.</p>
          <form class="form-stack" data-fform="share">
            <label class="field">Building *
              <select name="building_id" required>
                ${buildings.map((b) => `<option value="${b.id}">${escapeHtml(b.name)}</option>`).join('')}
              </select>
            </label>
            <label class="field">Owner *
              <select name="owner_id" required>
                ${owners.map((o) => `<option value="${o.id}">${escapeHtml(o.name)}</option>`).join('')}
              </select>
            </label>
            <label class="field">Share Percent (%) *
              <input name="share_percent" type="number" step="0.01" min="0.01" max="100" placeholder="50" required />
            </label>
            <button type="submit" class="btn btn-primary">Save Equity Share</button>
          </form>
          <div class="list">
            ${activeShares.length === 0 ? '<p class="muted">No equity shares configured yet.</p>' : activeShares.map((sh) => `
              <div class="list-item">
                <div>
                  <div class="list-item-title">${escapeHtml(bldMap[sh.building_id] || 'Building')} · ${escapeHtml(ownMap[sh.owner_id] || 'Owner')}</div>
                  <div class="list-item-sub">Ownership Share</div>
                </div>
                <div class="row" style="gap:8px;">
                  <span class="badge badge-ok">${Number(sh.share_percent)}%</span>
                  <button class="btn btn-sm btn-danger" data-delete-share="${sh.id}">×</button>
                </div>
              </div>
            `).join('')}
          </div>
        </section>
        ` : ''}

        ${owners.length > 0 ? `
        <section class="card">
          <h2>Log Owner Payout / Contribution</h2>
          <form class="form-stack" data-fform="distribution">
            <label class="field">Owner *
              <select name="owner_id" required>
                ${owners.map((o) => `<option value="${o.id}">${escapeHtml(o.name)}</option>`).join('')}
              </select>
            </label>
            <label class="field">Building (Optional)
              <select name="building_id">
                <option value="">General / Portfolio</option>
                ${buildings.map((b) => `<option value="${b.id}">${escapeHtml(b.name)}</option>`).join('')}
              </select>
            </label>
            <label class="field">Type
              <select name="dist_type">
                <option value="payout">Payout to Owner</option>
                <option value="contribution">Capital Contribution</option>
              </select>
            </label>
            <label class="field">Amount (NPR) *
              <input name="amount_npr" type="number" step="0.01" placeholder="50000" required />
            </label>
            <label class="field">Date (AD / BS) *
              <input name="dist_date_ad" type="date" data-bs-picker value="${getTodayADNepal()}" required />
            </label>
            <label class="field">Notes (Optional)
              <input name="notes" placeholder="e.g., Poush distribution" />
            </label>
            <button type="submit" class="btn btn-primary">Save Entry</button>
          </form>
        </section>` : ''}

        <section class="card">
          <h2>Owner Distributions (${sortedDists.length})</h2>
          <div class="list">
            ${sortedDists.length === 0 ? '<p class="muted">No owner payouts recorded yet.</p>' : sortedDists.map((d) => `
              <div class="list-item">
                <div>
                  <div class="list-item-title">${escapeHtml(ownMap[d.owner_id] || 'Owner')} · ${escapeHtml(d.dist_type)}</div>
                  <div class="list-item-sub">${escapeHtml(bldMap[d.building_id] || 'General')} · ${escapeHtml(d.dist_date_ad || '')}</div>
                </div>
                <div class="list-item-title">${formatNPR(d.amount_paisa)}</div>
              </div>
            `).join('')}
          </div>
        </section>
      `;
    } else {
      bodyHtml = `
        <section class="card">
          <h2>Add Contractor / Vendor</h2>
          <form class="form-stack" data-fform="contractor">
            <label class="field">Name *
              <input name="name" placeholder="e.g., Ramesh Electrician" required />
            </label>
            <label class="field">Specialty
              <input name="specialty" placeholder="e.g., Electrical, Plumbing" />
            </label>
            <label class="field">Phone
              <input name="phone" type="tel" placeholder="98XXXXXXXX" />
            </label>
            <label class="field">Notes (Optional)
              <input name="notes" placeholder="Rates / remarks" />
            </label>
            <button type="submit" class="btn btn-primary">Save Contractor</button>
          </form>
        </section>

        <section class="card">
          <h2>Saved Contractors (${contractors.length})</h2>
          <div class="list">
            ${contractors.length === 0 ? '<p class="muted">No contractors saved yet.</p>' : contractors.map((c) => `
              <div class="list-item">
                <div>
                  <div class="list-item-title">${escapeHtml(c.name)}</div>
                  <div class="list-item-sub">${escapeHtml(c.specialty || 'General')} · ${escapeHtml(c.phone || 'No phone')}</div>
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
    enhanceBsDatePickers(container);
  } catch (err) {
    container.innerHTML = `<section class="card"><h2>Finance Load Error</h2><p class="muted">${escapeHtml(err.message)}</p></section>`;
  }
}