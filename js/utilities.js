// js/utilities.js — Meters, Tariffs, Readings & Utility Ledgers (P0 Hardened)
import { db, generateId, getNextReceiptNumber, nprToPaisa, formatNPR } from './db.js';
import { getTodayADNepal } from './bsdate.js';

let activeSubTab = 'readings';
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

function computeUtilityBalance(txList, utilityType) {
  const chargeType = `${utilityType}_charge`;
  const payType = `${utilityType}_payment`;
  let charged = 0;
  let paid = 0;
  for (const tx of txList) {
    if (tx.status === 'reversed') continue;
    if (tx.tx_type === chargeType) charged += Number(tx.amount_paisa || 0);
    if (tx.tx_type === payType) paid += Number(tx.amount_paisa || 0);
  }
  return { charged, paid, outstanding: charged - paid };
}

function getLatestRate(tariffs, utilityType) {
  const found = tariffs
    .filter((t) => t.utility_type === utilityType)
    .sort((a, b) => {
      const byDate = (b.effective_from_ad || '').localeCompare(a.effective_from_ad || '');
      return byDate !== 0 ? byDate : (b.created_at || '').localeCompare(a.created_at || '');
    })[0];
  return found ? (found.rate_per_unit_paisa / 100) : '';
}

export function initUtilitiesModule(container, refreshCallback) {
  onDataChanged = refreshCallback;

  // Auto-update rate input when meter dropdown changes
  container.addEventListener('change', (e) => {
    if (e.target.id === 'util-meter-select') {
      const opt = e.target.selectedOptions[0];
      const rateInput = container.querySelector('#util-rate-input');
      if (opt && rateInput && opt.dataset.defaultRate !== undefined) {
        rateInput.value = opt.dataset.defaultRate;
      }
    }
  });

  container.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('[data-util-subtab]');
    if (tabBtn) {
      activeSubTab = tabBtn.dataset.utilSubtab;
      await renderUtilities(container);
      return;
    }

    const payBtn = e.target.closest('[data-pay-utility]');
    if (payBtn) {
      const { payUtility: shopId, utilType } = payBtn.dataset;
      const amtStr = prompt(`Enter ${utilType} payment amount (NPR):`);
      if (!amtStr) return;
      const amountPaisa = nprToPaisa(amtStr);
      if (amountPaisa <= 0) {
        alert('Amount must be greater than 0.');
        return;
      }
      const methodInput = prompt('Payment method (cash / bank_transfer / bank_qr / esewa / khalti / cheque):', 'cash');
      if (!methodInput) return;
      const allowed = ['cash', 'bank_transfer', 'bank_qr', 'esewa', 'khalti', 'cheque'];
      const method = methodInput.trim().toLowerCase();
      if (!allowed.includes(method)) {
        alert(`Invalid method. Use one of: ${allowed.join(', ')}`);
        return;
      }

      const ag = await db.agreements.where('shop_id').equals(shopId).filter((a) => a.status === 'active').first();
      const receiptNo = await getNextReceiptNumber();
      const txId = generateId();
      await db.transactions.add({
        id: txId,
        agreement_id: ag ? ag.id : '',
        shop_id: shopId,
        tenant_id: ag ? ag.tenant_id : '',
        tx_type: `${utilType}_payment`,
        amount_paisa: amountPaisa,
        tx_date_ad: getTodayADNepal(),
        payment_method: method,
        receipt_no: receiptNo,
        notes: `${utilType} bill payment`,
        status: 'completed',
        reversal_of_id: null,
        created_at: nowISO()
      });
      await logAudit('transaction', txId, 'utility_payment', `Paid ${formatNPR(amountPaisa)} for ${utilType} via ${method} (${receiptNo})`);
      alert(`Recorded ${formatNPR(amountPaisa)} · Receipt ${receiptNo}`);
      await renderUtilities(container);
      onDataChanged();
    }
  });

  container.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const type = form.dataset.uform;
    if (!type) return;

    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;

    try {
      const data = Object.fromEntries(new FormData(form).entries());

      if (type === 'meter') {
        const id = generateId();
        await db.meters.add({
          id,
          shop_id: data.shop_id,
          utility_type: data.utility_type,
          meter_no: data.meter_no.trim(),
          initial_reading: Number(data.initial_reading || 0),
          is_active: 1,
          created_at: nowISO()
        });
        await logAudit('meter', id, 'create', `Added ${data.utility_type} meter ${data.meter_no}`);
      } else if (type === 'tariff') {
        const id = generateId();
        const ratePaisa = nprToPaisa(data.rate_per_unit_npr);
        await db.utility_tariffs.add({
          id,
          utility_type: data.utility_type,
          label: data.label.trim(),
          rate_per_unit_paisa: ratePaisa,
          effective_from_ad: data.effective_from_ad,
          is_active: 1,
          created_at: nowISO()
        });
        await logAudit('utility_tariff', id, 'create', `Set ${data.utility_type} rate ${formatNPR(ratePaisa)}/unit`);
      } else if (type === 'reading') {
        const meter = await db.meters.get(data.meter_id);
        if (!meter) return;
        const prevReadings = await db.meter_readings.where('meter_id').equals(meter.id).toArray();
        // Sort by reading_date_ad DESC, then created_at DESC for same-day tie-breaker
        prevReadings.sort((a, b) => {
          const byDate = (b.reading_date_ad || '').localeCompare(a.reading_date_ad || '');
          return byDate !== 0 ? byDate : (b.created_at || '').localeCompare(a.created_at || '');
        });
        const previous = prevReadings.length > 0 ? Number(prevReadings[0].current_reading) : Number(meter.initial_reading || 0);
        const current = Number(data.current_reading);

        if (Number.isNaN(current) || current < previous) {
          alert(`Current reading (${current}) cannot be less than previous reading (${previous}).`);
          return;
        }

        const units = Number((current - previous).toFixed(2));
        const ratePaisa = nprToPaisa(data.rate_per_unit_npr);
        const amountPaisa = Math.round(units * ratePaisa);
        const readingId = generateId();
        const txId = generateId();

        const ag = await db.agreements.where('shop_id').equals(meter.shop_id).filter((a) => a.status === 'active').first();

        await db.transaction('rw', db.meter_readings, db.transactions, db.audit_logs, async () => {
          await db.meter_readings.add({
            id: readingId,
            meter_id: meter.id,
            shop_id: meter.shop_id,
            utility_type: meter.utility_type,
            previous_reading: previous,
            current_reading: current,
            units_consumed: units,
            rate_per_unit_paisa: ratePaisa,
            amount_paisa: amountPaisa,
            reading_date_ad: data.reading_date_ad,
            billing_period: data.billing_period.trim(),
            status: 'verified',
            notes: data.notes.trim(),
            created_at: nowISO()
          });

          if (amountPaisa > 0) {
            await db.transactions.add({
              id: txId,
              agreement_id: ag ? ag.id : '',
              shop_id: meter.shop_id,
              tenant_id: ag ? ag.tenant_id : '',
              tx_type: `${meter.utility_type}_charge`,
              amount_paisa: amountPaisa,
              tx_date_ad: data.reading_date_ad,
              period_label: data.billing_period.trim(),
              payment_method: 'meter_reading',
              notes: `${meter.utility_type} meter ${meter.meter_no}: ${previous} → ${current} (${units} units @ ${formatNPR(ratePaisa)})`,
              status: 'completed',
              reversal_of_id: null,
              created_at: nowISO()
            });
          }

          await logAudit('meter_reading', readingId, 'create', `${meter.utility_type} ${previous}→${current} (${units}u = ${formatNPR(amountPaisa)})`);
        });
      }

      form.reset();
      await renderUtilities(container);
      onDataChanged();
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  return renderUtilities(container);
}

export async function renderUtilities(container) {
  try {
    const [shops, meters, tariffs, readings, allTx] = await Promise.all([
      db.shops.toArray(),
      db.meters.where('is_active').equals(1).toArray(),
      db.utility_tariffs.where('is_active').equals(1).toArray(),
      db.meter_readings.toArray(),
      db.transactions.toArray()
    ]);

    const shopMap = Object.fromEntries(shops.map((s) => [s.id, s]));
    const latestElecRate = getLatestRate(tariffs, 'electricity');
    const latestWaterRate = getLatestRate(tariffs, 'water');
    const todayNepal = getTodayADNepal();

    const tabs = [
      { id: 'readings', label: `Readings (${readings.length})` },
      { id: 'balances', label: 'Utility Balances' },
      { id: 'meters', label: `Meters (${meters.length})` },
      { id: 'tariffs', label: `Tariffs (${tariffs.length})` }
    ];

    let bodyHtml = '';

    if (activeSubTab === 'meters') {
      bodyHtml = `
        <section class="card">
          <h2>Add Shop Meter</h2>
          ${shops.length === 0 ? '<p class="muted">Add shops first in the Properties tab.</p>' : `
          <form class="form-stack" data-uform="meter">
            <label class="field">Shop *
              <select name="shop_id" required>
                ${shops.map((s) => `<option value="${s.id}">${escapeHtml(s.display_code)} ${s.name ? '· ' + escapeHtml(s.name) : ''}</option>`).join('')}
              </select>
            </label>
            <label class="field">Utility Type
              <select name="utility_type">
                <option value="electricity">Electricity</option>
                <option value="water">Water</option>
              </select>
            </label>
            <label class="field">Meter Number / ID *
              <input name="meter_no" placeholder="e.g., E-101 or W-101" required />
            </label>
            <label class="field">Initial Reading
              <input name="initial_reading" type="number" step="0.01" value="0" />
            </label>
            <button type="submit" class="btn btn-primary">Save Meter</button>
          </form>`}
        </section>
        <section class="card">
          <h2>Active Meters (${meters.length})</h2>
          <div class="list">
            ${meters.length === 0 ? '<p class="muted">No meters added yet.</p>' : meters.map((m) => `
              <div class="list-item">
                <div>
                  <div class="list-item-title">${escapeHtml(m.meter_no)} · ${escapeHtml(m.utility_type)}</div>
                  <div class="list-item-sub">Shop: ${escapeHtml(shopMap[m.shop_id]?.display_code || 'Unknown')} · Start: ${m.initial_reading}</div>
                </div>
                <span class="badge badge-ok">Active</span>
              </div>
            `).join('')}
          </div>
        </section>
      `;
    } else if (activeSubTab === 'tariffs') {
      bodyHtml = `
        <section class="card">
          <h2>Set Configurable Rate</h2>
          <p class="muted" style="margin-bottom:6px;">No rates are hardcoded. Add effective-dated rates here.</p>
          <form class="form-stack" data-uform="tariff">
            <label class="field">Utility Type
              <select name="utility_type">
                <option value="electricity">Electricity</option>
                <option value="water">Water</option>
              </select>
            </label>
            <label class="field">Rate Label *
              <input name="label" placeholder="e.g., Commercial Unit Rate" required />
            </label>
            <label class="field">Rate per Unit (NPR) *
              <input name="rate_per_unit_npr" type="number" step="0.01" placeholder="12.00" required />
            </label>
            <label class="field">Effective From (AD) *
              <input name="effective_from_ad" type="date" value="${todayNepal}" required />
            </label>
            <button type="submit" class="btn btn-primary">Save Tariff</button>
          </form>
        </section>
        <section class="card">
          <h2>Saved Tariffs (${tariffs.length})</h2>
          <div class="list">
            ${tariffs.length === 0 ? '<p class="muted">No tariffs configured yet.</p>' : tariffs.map((t) => `
              <div class="list-item">
                <div>
                  <div class="list-item-title">${escapeHtml(t.utility_type)} · ${escapeHtml(t.label)}</div>
                  <div class="list-item-sub">Effective: ${escapeHtml(t.effective_from_ad)}</div>
                </div>
                <div class="list-item-title">${formatNPR(t.rate_per_unit_paisa)}/u</div>
              </div>
            `).join('')}
          </div>
        </section>
      `;
    } else if (activeSubTab === 'balances') {
      bodyHtml = `
        <section class="card">
          <h2>Shop Utility Balances</h2>
          <div class="list">
            ${shops.length === 0 ? '<p class="muted">No shops yet.</p>' : shops.map((s) => {
              const sTx = allTx.filter((x) => x.shop_id === s.id);
              const eBal = computeUtilityBalance(sTx, 'electricity');
              const wBal = computeUtilityBalance(sTx, 'water');
              if (eBal.charged === 0 && wBal.charged === 0) return '';
              return `
              <div class="list-item" style="flex-direction:column; align-items:stretch;">
                <div class="row">
                  <div class="list-item-title">${escapeHtml(s.display_code)}</div>
                  <div class="list-item-sub">Separate from rent ledger</div>
                </div>
                <div class="row" style="margin-top:6px;">
                  <span class="list-item-sub">Electricity Due: <strong>${formatNPR(eBal.outstanding)}</strong></span>
                  ${eBal.outstanding > 0 ? `<button class="btn btn-sm btn-primary" data-pay-utility="${s.id}" data-util-type="electricity">Pay Elec</button>` : ''}
                </div>
                <div class="row" style="margin-top:4px;">
                  <span class="list-item-sub">Water Due: <strong>${formatNPR(wBal.outstanding)}</strong></span>
                  ${wBal.outstanding > 0 ? `<button class="btn btn-sm btn-primary" data-pay-utility="${s.id}" data-util-type="water">Pay Water</button>` : ''}
                </div>
              </div>`;
            }).join('') || '<p class="muted">No utility bills generated yet.</p>'}
          </div>
        </section>
      `;
    } else {
      const sortedReadings = [...readings].sort((a, b) => {
        const byDate = (b.reading_date_ad || '').localeCompare(a.reading_date_ad || '');
        return byDate !== 0 ? byDate : (b.created_at || '').localeCompare(a.created_at || '');
      });
      const firstMeter = meters[0];
      const defaultRate = firstMeter
        ? (firstMeter.utility_type === 'water' ? latestWaterRate : latestElecRate)
        : '';

      bodyHtml = `
        <section class="card">
          <h2>Record Meter Reading</h2>
          ${meters.length === 0 ? '<p class="muted">Add a meter first under the <strong>Meters</strong> pill.</p>' : `
          <form class="form-stack" data-uform="reading">
            <label class="field">Select Meter *
              <select id="util-meter-select" name="meter_id" required>
                ${meters.map((m) => {
                  const mRate = m.utility_type === 'water' ? latestWaterRate : latestElecRate;
                  return `<option value="${m.id}" data-default-rate="${mRate}">${escapeHtml(shopMap[m.shop_id]?.display_code || 'Shop')} · ${escapeHtml(m.utility_type)} (${escapeHtml(m.meter_no)})</option>`;
                }).join('')}
              </select>
            </label>
            <label class="field">Current Reading *
              <input name="current_reading" type="number" step="0.01" placeholder="e.g., 1450" required />
            </label>
            <label class="field">Rate per Unit (NPR) *
              <input id="util-rate-input" name="rate_per_unit_npr" type="number" step="0.01" value="${defaultRate}" placeholder="12.00" required />
            </label>
            <label class="field">Reading Date (AD) *
              <input name="reading_date_ad" type="date" value="${todayNepal}" required />
            </label>
            <label class="field">Billing Period Label (e.g., Poush 2083)
              <input name="billing_period" placeholder="Poush 2083" required />
            </label>
            <label class="field">Notes (Optional)
              <input name="notes" placeholder="Any remarks" />
            </label>
            <button type="submit" class="btn btn-primary">Save Verified Reading & Bill</button>
          </form>`}
        </section>
        <section class="card">
          <h2>Reading History (${sortedReadings.length})</h2>
          <div class="list">
            ${sortedReadings.length === 0 ? '<p class="muted">No readings recorded yet.</p>' : sortedReadings.map((r) => `
              <div class="list-item">
                <div>
                  <div class="list-item-title">${escapeHtml(shopMap[r.shop_id]?.display_code || 'Shop')} · ${escapeHtml(r.utility_type)}</div>
                  <div class="list-item-sub">${r.previous_reading} → ${r.current_reading} (${r.units_consumed} units) · ${escapeHtml(r.billing_period || r.reading_date_ad)}</div>
                </div>
                <div class="list-item-title">${formatNPR(r.amount_paisa)}</div>
              </div>
            `).join('')}
          </div>
        </section>
      `;
    }

    container.innerHTML = `
      <div class="pill-tabs">
        ${tabs.map((t) => `<button class="pill-tab ${activeSubTab === t.id ? 'active' : ''}" data-util-subtab="${t.id}">${t.label}</button>`).join('')}
      </div>
      ${bodyHtml}
    `;
  } catch (err) {
    container.innerHTML = `<section class="card"><h2>Utilities Load Error</h2><p class="muted">${escapeHtml(err.message)}</p></section>`;
  }
}