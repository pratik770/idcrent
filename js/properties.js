// js/properties.js — Property Hierarchy CRUD + Shop QR Codes (P0 Hardened)
import { db, generateId } from './db.js';

let activeSubTab = 'buildings';
let onDataChanged = () => {};

function nowISO() {
  return new Date().toISOString();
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

async function ensureDefaultOrg() {
  const orgs = await db.organizations.toArray();
  if (orgs.length > 0) return orgs[0];
  const org = {
    id: generateId(),
    name: 'Family Rental Portfolio',
    city: 'Bharatpur',
    country: 'Nepal',
    created_at: nowISO()
  };
  await db.organizations.add(org);
  return org;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function openShopQR(shop, buildingName) {
  const modal = document.getElementById('qr-modal');
  const title = document.getElementById('qr-title');
  const sub = document.getElementById('qr-sub');
  const canvasWrap = document.getElementById('qr-canvas');
  if (!modal || !canvasWrap) return;

  title.textContent = shop.display_code;
  sub.textContent = `${buildingName}${shop.name ? ' · ' + shop.name : ''}`;
  canvasWrap.innerHTML = '';

  if (typeof QRCode === 'undefined') {
    canvasWrap.innerHTML = '<p style="color:#000;">QR library not loaded yet. Check for App Update while online.</p>';
  } else {
    new QRCode(canvasWrap, {
      text: `idcrent://shop/${shop.id}`,
      width: 200,
      height: 200,
      colorDark: '#0f172a',
      colorLight: '#ffffff'
    });
  }

  modal.style.display = 'flex';
}

export function initPropertiesModule(container, refreshCallback) {
  onDataChanged = refreshCallback;

  container.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('[data-subtab]');
    if (tabBtn) {
      activeSubTab = tabBtn.dataset.subtab;
      renderProperties(container);
      return;
    }

    const qrBtn = e.target.closest('[data-qr-shop]');
    if (qrBtn) {
      const shop = await db.shops.get(qrBtn.dataset.qrShop);
      if (shop) {
        const bld = await db.buildings.get(shop.building_id);
        openShopQR(shop, bld ? bld.name : 'Building');
      }
      return;
    }

    const delBtn = e.target.closest('[data-delete-type]');
    if (delBtn) {
      handleArchive(delBtn.dataset.deleteType, delBtn.dataset.deleteId, container);
    }
  });

  container.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const type = form.dataset.form;
    if (!type) return;

    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;

    try {
      const data = Object.fromEntries(new FormData(form).entries());
      const org = await ensureDefaultOrg();

      if (type === 'org') {
        await db.organizations.update(org.id, {
          name: data.name.trim(),
          city: data.city.trim()
        });
        await logAudit('organization', org.id, 'update', `Updated org to ${data.name}`);
      } else if (type === 'owner') {
        const id = generateId();
        await db.owners.add({
          id,
          organization_id: org.id,
          name: data.name.trim(),
          phone: data.phone.trim(),
          notes: data.notes.trim(),
          is_active: 1,
          created_at: nowISO()
        });
        await logAudit('owner', id, 'create', `Added owner ${data.name}`);
      } else if (type === 'location') {
        const id = generateId();
        await db.locations.add({
          id,
          organization_id: org.id,
          name: data.name.trim(),
          city: data.city.trim(),
          district: data.district.trim(),
          created_at: nowISO()
        });
        await logAudit('location', id, 'create', `Added location ${data.name}`);
      } else if (type === 'building') {
        const id = generateId();
        await db.buildings.add({
          id,
          organization_id: org.id,
          location_id: data.location_id || '',
          code: data.code.trim().toUpperCase(),
          name: data.name.trim(),
          address: data.address.trim(),
          has_floors: data.has_floors === 'yes',
          is_active: 1,
          created_at: nowISO()
        });
        await logAudit('building', id, 'create', `Added building ${data.name}`);
      } else if (type === 'floor') {
        const id = generateId();
        await db.floors.add({
          id,
          building_id: data.building_id,
          floor_number: Number(data.floor_number || 0),
          name: data.name.trim(),
          created_at: nowISO()
        });
        await logAudit('floor', id, 'create', `Added floor ${data.name}`);
      } else if (type === 'shop') {
        const id = generateId();
        await db.shops.add({
          id,
          organization_id: org.id,
          building_id: data.building_id,
          floor_id: data.floor_id || '',
          display_code: data.display_code.trim(),
          name: data.name.trim(),
          area_sqft: data.area_sqft ? Number(data.area_sqft) : null,
          electricity_meter_id: data.electricity_meter_id.trim(),
          water_meter_id: data.water_meter_id.trim(),
          status: 'vacant',
          notes: data.notes.trim(),
          created_at: nowISO()
        });
        await logAudit('shop', id, 'create', `Added shop ${data.display_code}`);
      }

      form.reset();
      await renderProperties(container);
      onDataChanged();
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  return renderProperties(container);
}

async function handleArchive(type, id, container) {
  if (type === 'shop') {
    const [agCount, txCount, meterCount] = await Promise.all([
      db.agreements.where('shop_id').equals(id).count(),
      db.transactions.where('shop_id').equals(id).count(),
      db.meters.where('shop_id').equals(id).count()
    ]);
    if (agCount > 0 || txCount > 0 || meterCount > 0) {
      alert('Cannot delete this shop because it has linked agreements, transactions, or meters. Close its agreement instead to preserve history.');
      return;
    }
  } else if (type === 'floor') {
    const shopCount = await db.shops.where('floor_id').equals(id).count();
    if (shopCount > 0) {
      alert(`Cannot delete this floor because ${shopCount} shop(s) are assigned to it.`);
      return;
    }
  } else if (type === 'location') {
    const bldCount = await db.buildings.where('location_id').equals(id).count();
    if (bldCount > 0) {
      alert(`Cannot delete this location because ${bldCount} building(s) are assigned to it.`);
      return;
    }
  }

  if (!confirm(`Remove this ${type} from the active list?`)) return;
  if (type === 'owner') await db.owners.update(id, { is_active: 0 });
  if (type === 'building') await db.buildings.update(id, { is_active: 0 });
  if (type === 'shop') await db.shops.delete(id);
  if (type === 'floor') await db.floors.delete(id);
  if (type === 'location') await db.locations.delete(id);
  await logAudit(type, id, 'remove', `Removed ${type}`);
  await renderProperties(container);
  onDataChanged();
}

export async function renderProperties(container) {
  const org = await ensureDefaultOrg();
  const [owners, locations, buildings, floors, shops] = await Promise.all([
    db.owners.where('is_active').equals(1).toArray(),
    db.locations.toArray(),
    db.buildings.where('is_active').equals(1).toArray(),
    db.floors.toArray(),
    db.shops.toArray()
  ]);

  const locMap = Object.fromEntries(locations.map((l) => [l.id, l.name]));
  const bldMap = Object.fromEntries(buildings.map((b) => [b.id, b.name]));
  const flrMap = Object.fromEntries(floors.map((f) => [f.id, f.name]));

  const tabs = [
    { id: 'buildings', label: `Buildings (${buildings.length})` },
    { id: 'shops', label: `Shops (${shops.length})` },
    { id: 'floors', label: `Floors (${floors.length})` },
    { id: 'owners', label: `Owners (${owners.length})` },
    { id: 'locations', label: `Locations (${locations.length})` },
    { id: 'org', label: 'Org' }
  ];

  let bodyHtml = '';

  if (activeSubTab === 'org') {
    bodyHtml = `
      <section class="card">
        <h2>Organization Profile</h2>
        <p class="muted">Displayed on receipts and reports later. Easy to rename anytime.</p>
        <form class="form-stack" data-form="org">
          <label class="field">Organization Name
            <input name="name" value="${escapeHtml(org.name)}" required />
          </label>
          <label class="field">Primary City
            <input name="city" value="${escapeHtml(org.city || '')}" placeholder="Bharatpur" />
          </label>
          <button type="submit" class="btn btn-primary">Save Organization</button>
        </form>
      </section>
    `;
  } else if (activeSubTab === 'owners') {
    bodyHtml = `
      <section class="card">
        <h2>Add Family / Property Owner</h2>
        <form class="form-stack" data-form="owner">
          <label class="field">Owner Name *
            <input name="name" placeholder="e.g., Father / Pratik" required />
          </label>
          <label class="field">Phone Number
            <input name="phone" type="tel" placeholder="98XXXXXXXX" />
          </label>
          <label class="field">Notes (Optional)
            <input name="notes" placeholder="Co-owner, allocation notes..." />
          </label>
          <button type="submit" class="btn btn-primary">Add Owner</button>
        </form>
      </section>
      <section class="card">
        <h2>Owners (${owners.length})</h2>
        <div class="list">
          ${owners.length === 0 ? '<p class="muted">No owners added yet.</p>' : owners.map((o) => `
            <div class="list-item">
              <div>
                <div class="list-item-title">${escapeHtml(o.name)}</div>
                <div class="list-item-sub">${escapeHtml(o.phone || 'No phone')} ${o.notes ? '· ' + escapeHtml(o.notes) : ''}</div>
              </div>
              <button class="btn btn-sm btn-danger" data-delete-type="owner" data-delete-id="${o.id}">Remove</button>
            </div>
          `).join('')}
        </div>
      </section>
    `;
  } else if (activeSubTab === 'locations') {
    bodyHtml = `
      <section class="card">
        <h2>Add Location / Area</h2>
        <form class="form-stack" data-form="location">
          <label class="field">Area / Locality Name *
            <input name="name" placeholder="e.g., Narayanghat, Pulchowk" required />
          </label>
          <label class="field">City *
            <input name="city" value="Bharatpur" required />
          </label>
          <label class="field">District
            <input name="district" value="Chitwan" />
          </label>
          <button type="submit" class="btn btn-primary">Add Location</button>
        </form>
      </section>
      <section class="card">
        <h2>Locations (${locations.length})</h2>
        <div class="list">
          ${locations.length === 0 ? '<p class="muted">No locations added yet.</p>' : locations.map((l) => `
            <div class="list-item">
              <div>
                <div class="list-item-title">${escapeHtml(l.name)}</div>
                <div class="list-item-sub">${escapeHtml(l.city)}${l.district ? ', ' + escapeHtml(l.district) : ''}</div>
              </div>
              <button class="btn btn-sm btn-danger" data-delete-type="location" data-delete-id="${l.id}">Remove</button>
            </div>
          `).join('')}
        </div>
      </section>
    `;
  } else if (activeSubTab === 'buildings') {
    bodyHtml = `
      <section class="card">
        <h2>Add Building</h2>
        <form class="form-stack" data-form="building">
          <label class="field">Building Name *
            <input name="name" placeholder="e.g., Main Commercial Complex" required />
          </label>
          <label class="field">Short Code *
            <input name="code" placeholder="e.g., B1" required />
          </label>
          <label class="field">Location (Optional)
            <select name="location_id">
              <option value="">-- Unassigned --</option>
              ${locations.map((l) => `<option value="${l.id}">${escapeHtml(l.name)} (${escapeHtml(l.city)})</option>`).join('')}
            </select>
          </label>
          <label class="field">Multiple Floors?
            <select name="has_floors">
              <option value="no">Ground floor only (no separate floors)</option>
              <option value="yes">Yes — multi-floor building</option>
            </select>
          </label>
          <label class="field">Street Address
            <input name="address" placeholder="Street / Ward / Landmark" />
          </label>
          <button type="submit" class="btn btn-primary">Add Building</button>
        </form>
      </section>
      <section class="card">
        <h2>Buildings (${buildings.length})</h2>
        <div class="list">
          ${buildings.length === 0 ? '<p class="muted">No buildings added yet.</p>' : buildings.map((b) => {
            const shopCount = shops.filter((s) => s.building_id === b.id).length;
            return `
            <div class="list-item">
              <div>
                <div class="list-item-title">${escapeHtml(b.code)} · ${escapeHtml(b.name)}</div>
                <div class="list-item-sub">${escapeHtml(locMap[b.location_id] || 'No location')} · ${shopCount} shop(s) · ${b.has_floors ? 'Multi-floor' : 'Ground only'}</div>
              </div>
              <button class="btn btn-sm btn-danger" data-delete-type="building" data-delete-id="${b.id}">Remove</button>
            </div>`;
          }).join('')}
        </div>
      </section>
    `;
  } else if (activeSubTab === 'floors') {
    bodyHtml = `
      <section class="card">
        <h2>Add Floor (Optional)</h2>
        ${buildings.length === 0 ? '<p class="muted">Add a building first before creating floors.</p>' : `
        <form class="form-stack" data-form="floor">
          <label class="field">Building *
            <select name="building_id" required>
              ${buildings.map((b) => `<option value="${b.id}">${escapeHtml(b.code)} · ${escapeHtml(b.name)}</option>`).join('')}
            </select>
          </label>
          <label class="field">Floor Number (0 = Ground)
            <input name="floor_number" type="number" value="0" required />
          </label>
          <label class="field">Floor Label *
            <input name="name" placeholder="e.g., Ground Floor, 1st Floor" required />
          </label>
          <button type="submit" class="btn btn-primary">Add Floor</button>
        </form>`}
      </section>
      <section class="card">
        <h2>Floors (${floors.length})</h2>
        <div class="list">
          ${floors.length === 0 ? '<p class="muted">No floors created yet.</p>' : floors.map((f) => `
            <div class="list-item">
              <div>
                <div class="list-item-title">${escapeHtml(f.name)}</div>
                <div class="list-item-sub">${escapeHtml(bldMap[f.building_id] || 'Unknown building')} · Level ${f.floor_number}</div>
              </div>
              <button class="btn btn-sm btn-danger" data-delete-type="floor" data-delete-id="${f.id}">Remove</button>
            </div>
          `).join('')}
        </div>
      </section>
    `;
  } else if (activeSubTab === 'shops') {
    bodyHtml = `
      <section class="card">
        <h2>Add Commercial Shop</h2>
        ${buildings.length === 0 ? '<p class="muted">Add a building first before adding shops.</p>' : `
        <form class="form-stack" data-form="shop">
          <label class="field">Building *
            <select name="building_id" required>
              ${buildings.map((b) => `<option value="${b.id}">${escapeHtml(b.code)} · ${escapeHtml(b.name)}</option>`).join('')}
            </select>
          </label>
          <label class="field">Floor (Optional)
            <select name="floor_id">
              <option value="">-- None / Ground --</option>
              ${floors.map((f) => `<option value="${f.id}">${escapeHtml(bldMap[f.building_id] || '')} — ${escapeHtml(f.name)}</option>`).join('')}
            </select>
          </label>
          <label class="field">Shop Display Code / Number *
            <input name="display_code" placeholder="e.g., B1-G-01 or Shop 1" required />
          </label>
          <label class="field">Shop Name / Description
            <input name="name" placeholder="e.g., Corner shutter near gate" />
          </label>
          <label class="field">Area (sq. ft., optional)
            <input name="area_sqft" type="number" step="0.01" placeholder="250" />
          </label>
          <label class="field">Electricity Meter ID (optional)
            <input name="electricity_meter_id" placeholder="e.g., E-101" />
          </label>
          <label class="field">Water Meter ID (optional)
            <input name="water_meter_id" placeholder="e.g., W-101" />
          </label>
          <label class="field">Notes (optional)
            <input name="notes" placeholder="Any remarks" />
          </label>
          <button type="submit" class="btn btn-primary">Add Shop</button>
        </form>`}
      </section>
      <section class="card">
        <h2>Shops (${shops.length})</h2>
        <div class="list">
          ${shops.length === 0 ? '<p class="muted">No shops added yet.</p>' : shops.map((s) => `
            <div class="list-item">
              <div>
                <div class="list-item-title">${escapeHtml(s.display_code)} ${s.name ? '· ' + escapeHtml(s.name) : ''}</div>
                <div class="list-item-sub">${escapeHtml(bldMap[s.building_id] || 'Unknown')}${s.floor_id ? ' · ' + escapeHtml(flrMap[s.floor_id] || '') : ''}${s.area_sqft ? ' · ' + s.area_sqft + ' sq.ft' : ''}</div>
              </div>
              <div class="row">
                <span class="badge ${s.status === 'occupied' ? 'badge-ok' : 'badge-vacant'}">${escapeHtml(s.status)}</span>
                <button class="btn btn-sm" data-qr-shop="${s.id}">QR</button>
                <button class="btn btn-sm btn-danger" data-delete-type="shop" data-delete-id="${s.id}">Del</button>
              </div>
            </div>
          `).join('')}
        </div>
      </section>
    `;
  }

  container.innerHTML = `
    <div class="pill-tabs">
      ${tabs.map((t) => `<button class="pill-tab ${activeSubTab === t.id ? 'active' : ''}" data-subtab="${t.id}">${t.label}</button>`).join('')}
    </div>
    ${bodyHtml}
  `;
}