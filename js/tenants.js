// js/tenants.js — Tenants, Agreements & Opening Balances (P0 Hardened)
import { db, generateId, nprToPaisa, formatNPR } from './db.js';
import { getTodayADNepal } from './bsdate.js';

let activeSubTab = 'tenants';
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

async function getOrgId() {
  const orgs = await db.organizations.toArray();
  return orgs.length > 0 ? orgs[0].id : 'default-org';
}

export function initTenantsModule(container, refreshCallback) {
  onDataChanged = refreshCallback;

  container.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('[data-tenant-subtab]');
    if (tabBtn) {
      activeSubTab = tabBtn.dataset.tenantSubtab;
      await renderTenants(container);
      return;
    }

    const endBtn = e.target.closest('[data-end-agreement]');
    if (endBtn) {
      const agId = endBtn.dataset.endAgreement;
      if (!confirm('Close this agreement and mark the shop vacant? Historical records will be preserved.')) return;
      const ag = await db.agreements.get(agId);
      if (ag) {
        await db.agreements.update(agId, { status: 'closed', closed_at: nowISO() });
        await db.shops.update(ag.shop_id, { status: 'vacant' });
        await logAudit('agreement', agId, 'close', `Closed agreement for shop ${ag.shop_id}`);
        await renderTenants(container);
        onDataChanged();
      }
    }
  });

  container.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const type = form.dataset.tform;
    if (!type) return;

    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;

    try {
      const data = Object.fromEntries(new FormData(form).entries());
      const orgId = await getOrgId();

      if (type === 'tenant') {
        const id = generateId();
        await db.tenants.add({
          id,
          organization_id: orgId,
          tenant_type: data.tenant_type,
          name: data.name.trim(),
          business_name: data.business_name.trim(),
          pan_vat: data.pan_vat.trim(),
          phone: data.phone.trim(),
          address: data.address.trim(),
          guarantor: data.guarantor.trim(),
          notes: data.notes.trim(),
          is_active: 1,
          created_at: nowISO()
        });
        await logAudit('tenant', id, 'create', `Added tenant ${data.name}`);
      } else if (type === 'agreement') {
        const id = generateId();
        const rentPaisa = nprToPaisa(data.monthly_rent_npr);
        const depositPaisa = nprToPaisa(data.deposit_npr);
        const openingRentPaisa = nprToPaisa(data.opening_balance_npr);

        await db.transaction('rw', db.agreements, db.shops, db.transactions, db.audit_logs, async () => {
          await db.agreements.add({
            id,
            organization_id: orgId,
            tenant_id: data.tenant_id,
            shop_id: data.shop_id,
            cycle_type: data.cycle_type,
            due_day: Number(data.due_day || 1),
            grace_days: Number(data.grace_days || 0),
            monthly_rent_paisa: rentPaisa,
            security_deposit_paisa: depositPaisa,
            start_date_ad: data.start_date_ad,
            end_date_ad: data.end_date_ad || '',
            start_date_bs: data.start_date_bs.trim(),
            status: 'active',
            notes: data.notes.trim(),
            created_at: nowISO()
          });

          await db.shops.update(data.shop_id, { status: 'occupied' });

          if (openingRentPaisa > 0) {
            await db.transactions.add({
              id: generateId(),
              agreement_id: id,
              shop_id: data.shop_id,
              tenant_id: data.tenant_id,
              tx_type: 'opening_balance_rent',
              amount_paisa: openingRentPaisa,
              tx_date_ad: data.start_date_ad,
              source_reliability: data.reliability || 'estimated',
              payment_method: 'opening_balance',
              notes: 'Opening rent balance migrated from prior records',
              status: 'completed',
              reversal_of_id: null,
              created_at: nowISO()
            });
          }

          await logAudit('agreement', id, 'create', `Created agreement for shop ${data.shop_id} (${formatNPR(rentPaisa)}/mo)`);
        });
      }

      form.reset();
      await renderTenants(container);
      onDataChanged();
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  return renderTenants(container);
}

export async function renderTenants(container) {
  try {
    const [tenants, shops, buildings, agreements] = await Promise.all([
      db.tenants.where('is_active').equals(1).toArray(),
      db.shops.toArray(),
      db.buildings.where('is_active').equals(1).toArray(),
      db.agreements.toArray()
    ]);

    const tenantMap = Object.fromEntries(tenants.map((t) => [t.id, t]));
    const shopMap = Object.fromEntries(shops.map((s) => [s.id, s]));
    const bldMap = Object.fromEntries(buildings.map((b) => [b.id, b]));
    const vacantShops = shops.filter((s) => s.status === 'vacant');

    const tabs = [
      { id: 'tenants', label: `Tenants (${tenants.length})` },
      { id: 'agreements', label: `Agreements (${agreements.filter((a) => a.status === 'active').length})` }
    ];

    let bodyHtml = '';

    if (activeSubTab === 'tenants') {
      bodyHtml = `
        <section class="card">
          <h2>Add Tenant</h2>
          <form class="form-stack" data-tform="tenant">
            <label class="field">Tenant Type
              <select name="tenant_type">
                <option value="individual">Individual</option>
                <option value="proprietorship">Sole Proprietorship</option>
                <option value="partnership">Partnership</option>
                <option value="company">Private Limited Company</option>
              </select>
            </label>
            <label class="field">Full Name / Contact Person *
              <input name="name" placeholder="e.g., Ram Bahadur Shrestha" required />
            </label>
            <label class="field">Business / Trading Name (Optional)
              <input name="business_name" placeholder="e.g., Shrestha Electronics" />
            </label>
            <label class="field">Mobile Number *
              <input name="phone" type="tel" placeholder="98XXXXXXXX" required />
            </label>
            <label class="field">PAN / VAT Number (Optional)
              <input name="pan_vat" placeholder="e.g., 601234567" />
            </label>
            <label class="field">Address (Optional)
              <input name="address" placeholder="Ward / City" />
            </label>
            <label class="field">Guarantor Name & Phone (Optional)
              <input name="guarantor" placeholder="Optional" />
            </label>
            <label class="field">Notes (Optional)
              <input name="notes" placeholder="Any remarks" />
            </label>
            <button type="submit" class="btn btn-primary">Save Tenant</button>
          </form>
        </section>
        <section class="card">
          <h2>Tenants (${tenants.length})</h2>
          <div class="list">
            ${tenants.length === 0 ? '<p class="muted">No tenants added yet.</p>' : tenants.map((t) => {
              const activeCount = agreements.filter((a) => a.tenant_id === t.id && a.status === 'active').length;
              return `
              <div class="list-item">
                <div>
                  <div class="list-item-title">${escapeHtml(t.name)} ${t.business_name ? `(${escapeHtml(t.business_name)})` : ''}</div>
                  <div class="list-item-sub">${escapeHtml(t.phone)} · ${escapeHtml(t.tenant_type)} · ${activeCount} active shop(s)</div>
                </div>
                <span class="badge ${activeCount > 0 ? 'badge-ok' : 'badge-vacant'}">${activeCount > 0 ? 'Active' : 'No Shop'}</span>
              </div>`;
            }).join('')}
          </div>
        </section>
      `;
    } else {
      bodyHtml = `
        <section class="card">
          <h2>Create Rental Agreement</h2>
          ${tenants.length === 0 || vacantShops.length === 0
            ? '<p class="muted">You need at least one Tenant and one Vacant Shop to create an agreement.</p>'
            : `
          <form class="form-stack" data-tform="agreement">
            <label class="field">Tenant *
              <select name="tenant_id" required>
                ${tenants.map((t) => `<option value="${t.id}">${escapeHtml(t.name)}${t.business_name ? ' — ' + escapeHtml(t.business_name) : ''}</option>`).join('')}
              </select>
            </label>
            <label class="field">Vacant Shop *
              <select name="shop_id" required>
                ${vacantShops.map((s) => `<option value="${s.id}">${escapeHtml(s.display_code)} (${escapeHtml(bldMap[s.building_id]?.name || 'Building')})</option>`).join('')}
              </select>
            </label>
            <label class="field">Monthly Rent (NPR) *
              <input name="monthly_rent_npr" type="number" step="0.01" placeholder="25000" required />
            </label>
            <label class="field">Security Deposit (NPR)
              <input name="deposit_npr" type="number" step="0.01" value="0" />
            </label>
            <label class="field">Rental Cycle
              <select name="cycle_type">
                <option value="BS">Nepali Month (Bikram Sambat)</option>
                <option value="AD">Gregorian Month (AD)</option>
                <option value="CUSTOM">Custom Monthly Cycle</option>
              </select>
            </label>
            <label class="field">Due Day of Month
              <input name="due_day" type="number" min="1" max="32" value="1" required />
            </label>
            <label class="field">Grace Period (Days)
              <input name="grace_days" type="number" min="0" max="60" value="0" />
            </label>
            <label class="field">Start Date (AD) *
              <input name="start_date_ad" type="date" value="${getTodayADNepal()}" required />
            </label>
            <label class="field">Start Date (BS label, e.g., 2083-09-05)
              <input name="start_date_bs" placeholder="YYYY-MM-DD (BS)" />
            </label>
            <label class="field">End Date (AD, optional)
              <input name="end_date_ad" type="date" />
            </label>
            <label class="field">Opening Rent Balance (NPR, if migrating old dues)
              <input name="opening_balance_npr" type="number" step="0.01" value="0" />
            </label>
            <label class="field">Historical Record Reliability
              <select name="reliability">
                <option value="verified">Verified</option>
                <option value="reconstructed">Reconstructed</option>
                <option value="estimated">Estimated</option>
                <option value="unknown">Unknown</option>
              </select>
            </label>
            <label class="field">Notes / Special Terms
              <input name="notes" placeholder="Escalation, utilities, etc." />
            </label>
            <button type="submit" class="btn btn-primary">Activate Agreement</button>
          </form>`}
        </section>
        <section class="card">
          <h2>Agreements (${agreements.length})</h2>
          <div class="list">
            ${agreements.length === 0 ? '<p class="muted">No agreements created yet.</p>' : agreements.map((a) => {
              const t = tenantMap[a.tenant_id];
              const s = shopMap[a.shop_id];
              return `
              <div class="list-item">
                <div>
                  <div class="list-item-title">${escapeHtml(s?.display_code || 'Shop')} · ${escapeHtml(t?.name || 'Tenant')}</div>
                  <div class="list-item-sub">${formatNPR(a.monthly_rent_paisa)}/mo · Deposit: ${formatNPR(a.security_deposit_paisa)} · ${escapeHtml(a.cycle_type)} day ${a.due_day}</div>
                </div>
                <div class="row">
                  <span class="badge ${a.status === 'active' ? 'badge-ok' : 'badge-vacant'}">${escapeHtml(a.status)}</span>
                  ${a.status === 'active' ? `<button class="btn btn-sm btn-danger" data-end-agreement="${a.id}">Close</button>` : ''}
                </div>
              </div>`;
            }).join('')}
          </div>
        </section>
      `;
    }

    container.innerHTML = `
      <div class="pill-tabs">
        ${tabs.map((t) => `<button class="pill-tab ${activeSubTab === t.id ? 'active' : ''}" data-tenant-subtab="${t.id}">${t.label}</button>`).join('')}
      </div>
      ${bodyHtml}
    `;
  } catch (err) {
    container.innerHTML = `
      <section class="card">
        <h2>Tenants Load Error</h2>
        <p class="muted">${escapeHtml(err.message)}</p>
      </section>
    `;
  }
}