// js/collect.js — Period-Based rent_periods, Full Reversals, FIFO & Deposit Ledger (v32)
import { db, generateId, getNextReceiptNumber, nprToPaisa, formatNPR } from './db.js';
import { getTodayADNepal, adToBsString } from './bsdate.js';

let activeSubTab = 'collect';
let searchQuery = '';
let selectedAgreementId = null;
let lastReceiptTxId = null;
let onDataChanged = () => {};

const BS_MONTHS = [
  'Baisakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin',
  'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'
];

const REVERSIBLE_TYPES = new Set([
  'rent_payment',
  'rent_charge',
  'electricity_charge',
  'electricity_payment',
  'water_charge',
  'water_payment',
  'deposit_received',
  'deposit_deduction',
  'deposit_refund'
]);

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

function normalizeLabel(label) {
  return String(label ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function getDefaultPeriodLabel(cycleType = 'BS', adDate = getTodayADNepal()) {
  if (cycleType === 'BS') {
    const bs = adToBsString(adDate);
    if (bs) {
      const [year, month] = bs.split('-').map(Number);
      if (year && month >= 1 && month <= 12) {
        return `${BS_MONTHS[month - 1]} ${year}`;
      }
    }
  }
  return adDate.slice(0, 7);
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

// Compute live rent balance from immutable transactions ledger (integer paisa)
function computeBalance(txList) {
  let charged = 0;
  let paid = 0;
  let opening = 0;
  for (const tx of txList) {
    if (tx.status === 'reversed') continue;
    if (tx.tx_type === 'opening_balance_rent') {
      const amt = Number(tx.amount_paisa || 0);
      opening += amt;
      charged += amt;
    } else if (tx.tx_type === 'rent_charge') {
      charged += Number(tx.amount_paisa || 0);
    } else if (tx.tx_type === 'rent_payment') {
      paid += Number(tx.amount_paisa || 0);
    }
  }
  return {
    opening,
    charged,
    paid,
    outstanding: charged - paid
  };
}

// Compute security deposit balance separately from rent
function computeDepositBalance(txList) {
  let received = 0;
  let deducted = 0;
  let refunded = 0;
  for (const tx of txList) {
    if (tx.status === 'reversed') continue;
    const amt = Number(tx.amount_paisa || 0);
    if (tx.tx_type === 'deposit_received') received += amt;
    else if (tx.tx_type === 'deposit_deduction') deducted += amt;
    else if (tx.tx_type === 'deposit_refund') refunded += amt;
  }
  return {
    received,
    deducted,
    refunded,
    held: received - deducted - refunded
  };
}

// FIFO reconciliation: net rent payments clear opening balance first, then oldest active rent_periods
async function reconcileAgreementPeriods(agreementId) {
  const [allPeriods, txList] = await Promise.all([
    db.rent_periods.where('agreement_id').equals(agreementId).toArray(),
    db.transactions.where('agreement_id').equals(agreementId).toArray()
  ]);

  const periods = allPeriods.filter((p) => p.status !== 'reversed');
  if (periods.length === 0) return;

  const { opening, paid } = computeBalance(txList);
  let remainingPayment = Math.max(0, paid - opening);

  periods.sort((a, b) => {
    const byDue = (a.due_date_ad || '').localeCompare(b.due_date_ad || '');
    return byDue !== 0 ? byDue : (a.created_at || '').localeCompare(b.created_at || '');
  });

  const updates = [];
  for (const p of periods) {
    const due = Number(p.amount_due_paisa || 0);
    const allocated = Math.min(due, remainingPayment);
    remainingPayment -= allocated;

    let status = 'unpaid';
    if (due === 0 || allocated >= due) status = 'paid';
    else if (allocated > 0) status = 'partial';

    if (p.amount_paid_paisa !== allocated || p.status !== status) {
      updates.push({ ...p, amount_paid_paisa: allocated, status });
    }
  }

  if (updates.length > 0) {
    await db.rent_periods.bulkPut(updates);
  }
}

// Create a single rent period + linked rent_charge atomically, preventing duplicate active labels
async function createRentPeriodCharge(agreement, rawLabel, dueDateAd) {
  const cleanLabel = String(rawLabel ?? '').trim().replace(/\s+/g, ' ');
  if (!cleanLabel) throw new Error('Period label is required.');
  const targetKey = normalizeLabel(cleanLabel);

  return db.transaction('rw', db.rent_periods, db.transactions, db.audit_logs, async () => {
    const [existingPeriods, existingTx] = await Promise.all([
      db.rent_periods.where('agreement_id').equals(agreement.id).toArray(),
      db.transactions.where('agreement_id').equals(agreement.id).toArray()
    ]);

    const dupPeriod = existingPeriods.some(
      (p) => p.status !== 'reversed' && normalizeLabel(p.period_label) === targetKey
    );
    const dupLegacyCharge = existingTx.some(
      (tx) =>
        tx.status !== 'reversed' &&
        tx.tx_type === 'rent_charge' &&
        normalizeLabel(tx.period_label) === targetKey
    );

    if (dupPeriod || dupLegacyCharge) {
      return { skipped: true, label: cleanLabel };
    }

    const periodId = generateId();
    const txId = generateId();
    const createdAt = nowISO();
    const due = Number(agreement.monthly_rent_paisa || 0);

    await db.rent_periods.add({
      id: periodId,
      agreement_id: agreement.id,
      shop_id: agreement.shop_id,
      tenant_id: agreement.tenant_id,
      period_label: cleanLabel,
      cycle_type: agreement.cycle_type || 'BS',
      due_date_ad: dueDateAd,
      amount_due_paisa: due,
      amount_paid_paisa: 0,
      status: due === 0 ? 'paid' : 'unpaid',
      tx_id: txId,
      created_at: createdAt
    });

    await db.transactions.add({
      id: txId,
      agreement_id: agreement.id,
      rent_period_id: periodId,
      shop_id: agreement.shop_id,
      tenant_id: agreement.tenant_id,
      tx_type: 'rent_charge',
      amount_paisa: due,
      tx_date_ad: dueDateAd,
      period_label: cleanLabel,
      payment_method: 'ledger_charge',
      notes: `Monthly rent charge for ${cleanLabel}`,
      status: 'completed',
      reversal_of_id: null,
      created_at: createdAt
    });

    await logAudit('rent_period', periodId, 'create', `Billed ${formatNPR(due)} for ${cleanLabel}`);
    return { skipped: false, periodId, txId, label: cleanLabel };
  });
}

export function initCollectModule(container, refreshCallback) {
  onDataChanged = refreshCallback;

  container.addEventListener('input', (e) => {
    if (e.target.id === 'collect-search') {
      searchQuery = e.target.value.trim().toLowerCase();
      renderCollect(container);
    }
  });

  container.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('[data-collect-subtab]');
    if (tabBtn) {
      activeSubTab = tabBtn.dataset.collectSubtab;
      selectedAgreementId = null;
      lastReceiptTxId = null;
      await renderCollect(container);
      return;
    }

    const openBtn = e.target.closest('[data-open-agreement]');
    if (openBtn) {
      selectedAgreementId = openBtn.dataset.openAgreement;
      lastReceiptTxId = null;
      await renderCollect(container);
      return;
    }

    const backBtn = e.target.closest('[data-collect-back]');
    if (backBtn) {
      selectedAgreementId = null;
      lastReceiptTxId = null;
      await renderCollect(container);
      return;
    }

    const bulkBtn = e.target.closest('[data-bulk-generate-periods]');
    if (bulkBtn) {
      const today = getTodayADNepal();
      const suggested = getDefaultPeriodLabel('BS', today);
      const label = prompt('Generate monthly rent period for ALL active shops.\nEnter period label (duplicates will be skipped automatically):', suggested);
      if (!label || !label.trim()) return;

      bulkBtn.disabled = true;
      try {
        const activeAgreements = await db.agreements.where('status').equals('active').toArray();
        let createdCount = 0;
        let skippedCount = 0;
        for (const ag of activeAgreements) {
          const res = await createRentPeriodCharge(ag, label, today);
          if (res.skipped) skippedCount += 1;
          else {
            createdCount += 1;
            await reconcileAgreementPeriods(ag.id);
          }
        }
        alert(`Period "${label.trim()}": Created ${createdCount}, skipped ${skippedCount} duplicate(s).`);
        await renderCollect(container);
        onDataChanged();
      } catch (err) {
        alert('Bulk generation error: ' + err.message);
      } finally {
        bulkBtn.disabled = false;
      }
      return;
    }

    const chargeBtn = e.target.closest('[data-add-monthly-charge]');
    if (chargeBtn) {
      const agId = chargeBtn.dataset.addMonthlyCharge;
      const ag = await db.agreements.get(agId);
      if (!ag) return;
      const today = getTodayADNepal();
      const suggested = getDefaultPeriodLabel(ag.cycle_type || 'BS', today);
      const label = prompt('Enter period label (e.g., Poush 2083 or 2026-12):', suggested);
      if (!label || !label.trim()) return;

      chargeBtn.disabled = true;
      try {
        const res = await createRentPeriodCharge(ag, label, today);
        if (res.skipped) {
          alert(`Duplicate prevented: "${res.label}" is already billed for this agreement.`);
          return;
        }
        await reconcileAgreementPeriods(ag.id);
        await renderCollect(container);
        onDataChanged();
      } catch (err) {
        alert('Charge error: ' + err.message);
      } finally {
        chargeBtn.disabled = false;
      }
      return;
    }

    const revBtn = e.target.closest('[data-reverse-tx]');
    if (revBtn) {
      const txId = revBtn.dataset.reverseTx;
      const tx = await db.transactions.get(txId);
      if (!tx || tx.status === 'reversed' || !REVERSIBLE_TYPES.has(tx.tx_type)) return;
      const reason = prompt(`Reason for reversing ${tx.tx_type.replace(/_/g, ' ')} (${formatNPR(tx.amount_paisa)}):`);
      if (!reason || !reason.trim()) return;

      const revId = generateId();
      await db.transaction('rw', db.transactions, db.rent_periods, db.audit_logs, async () => {
        await db.transactions.update(txId, { status: 'reversed' });

        if (tx.tx_type === 'rent_charge' && tx.rent_period_id) {
          await db.rent_periods.update(tx.rent_period_id, { status: 'reversed', amount_paid_paisa: 0 });
        }

        await db.transactions.add({
          id: revId,
          agreement_id: tx.agreement_id,
          shop_id: tx.shop_id,
          tenant_id: tx.tenant_id,
          tx_type: 'reversal',
          amount_paisa: -Number(tx.amount_paisa || 0),
          tx_date_ad: getTodayADNepal(),
          payment_method: tx.payment_method,
          notes: `Reversal of ${tx.tx_type} (${tx.receipt_no || tx.period_label || tx.id}): ${reason.trim()}`,
          status: 'completed',
          reversal_of_id: txId,
          created_at: nowISO()
        });
        await logAudit('transaction', revId, 'reverse', `Reversed ${tx.tx_type} (${formatNPR(tx.amount_paisa)}): ${reason.trim()}`);
      });

      if (tx.agreement_id) {
        await reconcileAgreementPeriods(tx.agreement_id);
      }
      await renderCollect(container);
      onDataChanged();
      return;
    }

    const shareBtn = e.target.closest('[data-share-receipt]');
    if (shareBtn) {
      const text = shareBtn.dataset.shareReceipt;
      if (navigator.share) {
        navigator.share({ title: 'IDCRent Receipt', text }).catch(() => {});
      } else {
        navigator.clipboard?.writeText(text);
        alert('Receipt text copied! You can paste it into WhatsApp.');
      }
    }
  });

  container.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const type = form.dataset.cform;
    if (!type) return;

    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;

    try {
      const data = Object.fromEntries(new FormData(form).entries());

      if (type === 'payment') {
        const ag = await db.agreements.get(selectedAgreementId);
        if (!ag) return;
        const amountPaisa = nprToPaisa(data.amount_npr);
        if (amountPaisa <= 0) {
          alert('Enter a payment amount greater than 0.');
          return;
        }

        const receiptNo = await getNextReceiptNumber();
        const txId = generateId();
        await db.transactions.add({
          id: txId,
          agreement_id: ag.id,
          shop_id: ag.shop_id,
          tenant_id: ag.tenant_id,
          tx_type: 'rent_payment',
          amount_paisa: amountPaisa,
          tx_date_ad: data.tx_date_ad,
          payment_method: data.payment_method,
          reference_no: data.reference_no.trim(),
          receipt_no: receiptNo,
          notes: data.notes.trim(),
          status: 'completed',
          reversal_of_id: null,
          created_at: nowISO()
        });

        await reconcileAgreementPeriods(ag.id);
        await logAudit('transaction', txId, 'payment', `Recorded ${formatNPR(amountPaisa)} (${receiptNo})`);
        lastReceiptTxId = txId;
        await renderCollect(container);
        onDataChanged();
      } else if (type === 'deposit') {
        const ag = await db.agreements.get(selectedAgreementId);
        if (!ag) return;
        const amountPaisa = nprToPaisa(data.amount_npr);
        if (amountPaisa <= 0) {
          alert('Enter a deposit amount greater than 0.');
          return;
        }

        const needsReceipt = data.dep_type !== 'deposit_deduction';
        const receiptNo = needsReceipt ? await getNextReceiptNumber() : '';
        const txId = generateId();
        await db.transactions.add({
          id: txId,
          agreement_id: ag.id,
          shop_id: ag.shop_id,
          tenant_id: ag.tenant_id,
          tx_type: data.dep_type,
          amount_paisa: amountPaisa,
          tx_date_ad: data.tx_date_ad,
          payment_method: data.payment_method,
          receipt_no: receiptNo,
          notes: data.notes.trim() || data.dep_type.replace(/_/g, ' '),
          status: 'completed',
          reversal_of_id: null,
          created_at: nowISO()
        });

        await logAudit('transaction', txId, data.dep_type, `${data.dep_type.replace(/_/g, ' ')}: ${formatNPR(amountPaisa)}${receiptNo ? ` (${receiptNo})` : ''}`);
        await renderCollect(container);
        onDataChanged();
      } else if (type === 'zero-visit') {
        const ag = await db.agreements.get(selectedAgreementId);
        if (!ag) return;
        await logAudit(
          'collection_attempt',
          ag.id,
          'zero_payment_visit',
          `Zero-payment visit: ${data.remarks.trim()}`
        );
        alert('Collection attempt logged (no financial transaction created).');
        form.reset();
      }
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  return renderCollect(container);
}

export async function renderCollect(container) {
  try {
    const [agreements, tenants, shops, buildings, allTx, allPeriods] = await Promise.all([
      db.agreements.where('status').equals('active').toArray(),
      db.tenants.toArray(),
      db.shops.toArray(),
      db.buildings.toArray(),
      db.transactions.toArray(),
      db.rent_periods.toArray()
    ]);

    const tenantMap = Object.fromEntries(tenants.map((t) => [t.id, t]));
    const shopMap = Object.fromEntries(shops.map((s) => [s.id, s]));
    const bldMap = Object.fromEntries(buildings.map((b) => [b.id, b]));

    const tabs = [
      { id: 'collect', label: 'Collect Rent' },
      { id: 'ledger', label: `Transactions (${allTx.length})` }
    ];

    let bodyHtml = '';

    if (activeSubTab === 'ledger') {
      const sorted = [...allTx].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
      bodyHtml = `
        <section class="card">
          <h2>Transaction Ledger (${sorted.length})</h2>
          <p class="muted" style="margin-bottom:8px;">Immutable log. Rent, utility, and deposit entries can be reversed with a counter-entry.</p>
          <div class="list">
            ${sorted.length === 0 ? '<p class="muted">No transactions recorded yet.</p>' : sorted.map((tx) => {
              const s = shopMap[tx.shop_id];
              const t = tenantMap[tx.tenant_id];
              const canReverse = tx.status !== 'reversed' && REVERSIBLE_TYPES.has(tx.tx_type);
              return `
              <div class="list-item">
                <div>
                  <div class="list-item-title">${escapeHtml(s?.display_code || 'Shop')} · ${escapeHtml(tx.tx_type.replace(/_/g, ' '))}</div>
                  <div class="list-item-sub">
                    ${escapeHtml(t?.name || '')} · ${escapeHtml(tx.tx_date_ad || '')}
                    ${tx.receipt_no ? ` · <strong>${escapeHtml(tx.receipt_no)}</strong>` : ''}
                    ${tx.payment_method ? ` · ${escapeHtml(tx.payment_method)}` : ''}
                  </div>
                  ${tx.notes ? `<div class="list-item-sub">${escapeHtml(tx.notes)}</div>` : ''}
                </div>
                <div style="text-align:right;">
                  <div class="list-item-title">${formatNPR(tx.amount_paisa)}</div>
                  ${tx.status === 'reversed'
                    ? '<span class="badge badge-warn">Reversed</span>'
                    : (canReverse
                        ? `<button class="btn btn-sm btn-danger" data-reverse-tx="${tx.id}" style="margin-top:4px;">Reverse</button>`
                        : `<span class="badge badge-ok">${escapeHtml(tx.status)}</span>`)}
                </div>
              </div>`;
            }).join('')}
          </div>
        </section>
      `;
    } else if (selectedAgreementId) {
      const ag = agreements.find((a) => a.id === selectedAgreementId);
      const t = tenantMap[ag.tenant_id];
      const s = shopMap[ag.shop_id];
      const txList = allTx.filter((x) => x.agreement_id === ag.id);
      const agPeriods = allPeriods
        .filter((p) => p.agreement_id === ag.id)
        .sort((a, b) => (b.due_date_ad || '').localeCompare(a.due_date_ad || '') || (b.created_at || '').localeCompare(a.created_at || ''));
      const bal = computeBalance(txList);
      const dep = computeDepositBalance(txList);

      let receiptHtml = '';
      if (lastReceiptTxId) {
        const rtx = allTx.find((x) => x.id === lastReceiptTxId);
        if (rtx) {
          const shareText = `IDCRent Receipt ${rtx.receipt_no}\nShop: ${s?.display_code || ''}\nTenant: ${t?.name || ''}\nAmount Paid: ${formatNPR(rtx.amount_paisa)}\nMethod: ${rtx.payment_method}\nDate: ${rtx.tx_date_ad}\nRemaining Balance: ${formatNPR(bal.outstanding)}`;
          receiptHtml = `
            <section class="card" style="border-color: var(--success);">
              <h2>Receipt Generated · ${escapeHtml(rtx.receipt_no)}</h2>
              <p class="muted" style="margin:6px 0;">
                <strong>${escapeHtml(t?.name || '')}</strong> (${escapeHtml(s?.display_code || '')})<br/>
                Paid: <strong>${formatNPR(rtx.amount_paisa)}</strong> via ${escapeHtml(rtx.payment_method)}<br/>
                Remaining Balance: <strong>${formatNPR(bal.outstanding)}</strong>
              </p>
              <button class="btn btn-primary" data-share-receipt="${escapeHtml(shareText)}">Share / Copy for WhatsApp</button>
            </section>
          `;
        }
      }

      bodyHtml = `
        <div class="row">
          <button class="btn btn-sm" data-collect-back="1">← Back to Shops</button>
          <button class="btn btn-sm" data-add-monthly-charge="${ag.id}">+ Bill Rent Period</button>
        </div>

        ${receiptHtml}

        <section class="card">
          <h2>${escapeHtml(s?.display_code || 'Shop')} · ${escapeHtml(t?.name || 'Tenant')}</h2>
          <p class="muted">${escapeHtml(bldMap[s?.building_id]?.name || '')} · Rent: ${formatNPR(ag.monthly_rent_paisa)}/mo · Due day ${ag.due_day}</p>
          <div class="stat-grid">
            <div class="stat-box">
              <div class="stat-label">Total Charged / Opening</div>
              <div class="stat-value" style="font-size:1.05rem;">${formatNPR(bal.charged)}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Outstanding Balance</div>
              <div class="stat-value" style="font-size:1.05rem; color: ${bal.outstanding > 0 ? 'var(--warning)' : 'var(--success)'};">${formatNPR(bal.outstanding)}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Deposit Held (Ledger)</div>
              <div class="stat-value" style="font-size:1.05rem;">${formatNPR(dep.held)}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Deposit Agreed</div>
              <div class="stat-value" style="font-size:1.05rem;">${formatNPR(ag.security_deposit_paisa || 0)}</div>
            </div>
          </div>
        </section>

        <section class="card">
          <h2>Rent Periods (${agPeriods.length})</h2>
          <p class="muted" style="margin-bottom:6px;">Duplicate labels are blocked. Payments clear opening dues first, then oldest period.</p>
          <div class="list">
            ${agPeriods.length === 0 ? '<p class="muted">No rent periods billed yet. Tap <strong>+ Bill Rent Period</strong> above.</p>' : agPeriods.map((p) => {
              const badgeCls = p.status === 'paid' ? 'badge-ok' : (p.status === 'partial' ? 'badge-warn' : 'badge-vacant');
              return `
              <div class="list-item">
                <div>
                  <div class="list-item-title">${escapeHtml(p.period_label)}</div>
                  <div class="list-item-sub">Due: ${escapeHtml(p.due_date_ad || '')} · Paid ${formatNPR(p.amount_paid_paisa)} / ${formatNPR(p.amount_due_paisa)}</div>
                </div>
                <span class="badge ${badgeCls}">${escapeHtml(p.status)}</span>
              </div>`;
            }).join('')}
          </div>
        </section>

        <section class="card">
          <h2>Record Payment</h2>
          <form class="form-stack" data-cform="payment">
            <label class="field">Amount Received (NPR) *
              <input name="amount_npr" type="number" step="0.01" placeholder="${(bal.outstanding > 0 ? (bal.outstanding / 100) : (ag.monthly_rent_paisa / 100))}" required />
            </label>
            <label class="field">Payment Method
              <select name="payment_method">
                <option value="cash">Cash</option>
                <option value="bank_transfer">Bank Transfer</option>
                <option value="bank_qr">Bank QR</option>
                <option value="esewa">eSewa</option>
                <option value="khalti">Khalti</option>
                <option value="cheque">Cheque</option>
              </select>
            </label>
            <label class="field">Date (AD) *
              <input name="tx_date_ad" type="date" value="${getTodayADNepal()}" required />
            </label>
            <label class="field">Reference / Cheque No. (Optional)
              <input name="reference_no" placeholder="Txn ID / Cheque #" />
            </label>
            <label class="field">Remarks (Optional)
              <input name="notes" placeholder="e.g., Partial for Poush" />
            </label>
            <button type="submit" class="btn btn-primary">Record Payment & Issue Receipt</button>
          </form>
        </section>

        <section class="card">
          <h2>Security Deposit Ledger</h2>
          <p class="muted" style="margin-bottom:6px;">Tracked separately from rent. Received: ${formatNPR(dep.received)} · Deducted: ${formatNPR(dep.deducted)} · Refunded: ${formatNPR(dep.refunded)}</p>
          <form class="form-stack" data-cform="deposit">
            <label class="field">Entry Type
              <select name="dep_type">
                <option value="deposit_received">Deposit Received</option>
                <option value="deposit_deduction">Deposit Deduction (Damage / Dues)</option>
                <option value="deposit_refund">Deposit Refund</option>
              </select>
            </label>
            <label class="field">Amount (NPR) *
              <input name="amount_npr" type="number" step="0.01" placeholder="50000" required />
            </label>
            <label class="field">Method
              <select name="payment_method">
                <option value="cash">Cash</option>
                <option value="bank_transfer">Bank Transfer</option>
                <option value="bank_qr">Bank QR</option>
                <option value="esewa">eSewa</option>
                <option value="khalti">Khalti</option>
                <option value="cheque">Cheque</option>
                <option value="adjustment">Adjustment</option>
              </select>
            </label>
            <label class="field">Date (AD) *
              <input name="tx_date_ad" type="date" value="${getTodayADNepal()}" required />
            </label>
            <label class="field">Notes (Optional)
              <input name="notes" placeholder="e.g., Initial deposit / Move-out refund" />
            </label>
            <button type="submit" class="btn">Save Deposit Entry</button>
          </form>
        </section>

        <section class="card">
          <h2>Zero-Payment Visit (No Cash Collected)</h2>
          <form class="form-stack" data-cform="zero-visit">
            <label class="field">Remarks *
              <input name="remarks" placeholder="e.g., Shop closed / promised Friday" required />
            </label>
            <button type="submit" class="btn">Log Visit Attempt</button>
          </form>
        </section>
      `;
    } else {
      const filtered = agreements.filter((a) => {
        if (!searchQuery) return true;
        const s = shopMap[a.shop_id];
        const t = tenantMap[a.tenant_id];
        const b = bldMap[s?.building_id];
        const hay = `${s?.display_code || ''} ${t?.name || ''} ${t?.business_name || ''} ${b?.name || ''}`.toLowerCase();
        return hay.includes(searchQuery);
      });

      bodyHtml = `
        <section class="card">
          <div class="row">
            <h2>Quick Collect</h2>
            ${agreements.length > 0 ? `<button class="btn btn-sm btn-primary" data-bulk-generate-periods="1">+ Bill All Active</button>` : ''}
          </div>
          <label class="field" style="margin-top:8px;">Search shop, tenant, or building
            <input id="collect-search" type="search" value="${escapeHtml(searchQuery)}" placeholder="e.g., B1-G-01 or Ram" />
          </label>
          <div class="list">
            ${filtered.length === 0 ? '<p class="muted">No active agreements found.</p>' : filtered.map((a) => {
              const s = shopMap[a.shop_id];
              const t = tenantMap[a.tenant_id];
              const bal = computeBalance(allTx.filter((x) => x.agreement_id === a.id));
              const openPeriods = allPeriods.filter((p) => p.agreement_id === a.id && p.status !== 'paid' && p.status !== 'reversed').length;
              return `
              <div class="list-item" style="cursor:pointer;" data-open-agreement="${a.id}">
                <div>
                  <div class="list-item-title">${escapeHtml(s?.display_code || 'Shop')} · ${escapeHtml(t?.name || 'Tenant')}</div>
                  <div class="list-item-sub">Rent: ${formatNPR(a.monthly_rent_paisa)}/mo · Due day ${a.due_day}${openPeriods > 0 ? ` · ${openPeriods} open period(s)` : ''}</div>
                </div>
                <div style="text-align:right;">
                  <div class="list-item-title" style="font-size:0.88rem;">${formatNPR(bal.outstanding)}</div>
                  <div class="list-item-sub">${bal.outstanding > 0 ? 'Due' : 'Clear'}</div>
                </div>
              </div>`;
            }).join('')}
          </div>
        </section>
      `;
    }

    container.innerHTML = `
      <div class="pill-tabs">
        ${tabs.map((t) => `<button class="pill-tab ${activeSubTab === t.id ? 'active' : ''}" data-collect-subtab="${t.id}">${t.label}</button>`).join('')}
      </div>
      ${bodyHtml}
    `;
  } catch (err) {
    container.innerHTML = `
      <section class="card">
        <h2>Collect Load Error</h2>
        <p class="muted">${escapeHtml(err.message)}</p>
      </section>
    `;
  }
}