// js/collect.js — Phase 3 Step 1: Collector Interface, Payments, Receipts & Reversals
import { db, generateId, nprToPaisa, formatNPR } from './db.js';

let activeSubTab = 'collect';
let searchQuery = '';
let selectedAgreementId = null;
let lastReceiptTxId = null;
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

// Compute live balance from immutable transactions ledger (integer paisa)
function computeBalance(txList) {
  let charged = 0;
  let paid = 0;
  for (const tx of txList) {
    if (tx.status === 'reversed') continue;
    if (tx.tx_type === 'opening_balance_rent' || tx.tx_type === 'rent_charge') {
      charged += Number(tx.amount_paisa || 0);
    } else if (tx.tx_type === 'rent_payment') {
      paid += Number(tx.amount_paisa || 0);
    } else if (tx.tx_type === 'reversal') {
      paid += Number(tx.amount_paisa || 0); // stored as negative paisa
    }
  }
  return {
    charged,
    paid,
    outstanding: charged - paid
  };
}

async function getNextReceiptNumber() {
  const setting = await db.app_settings.get('receipt_seq');
  const next = setting ? Number(setting.value) + 1 : 1001;
  await db.app_settings.put({ key: 'receipt_seq', value: next });
  return `IDC-${next}`;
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

    const chargeBtn = e.target.closest('[data-add-monthly-charge]');
    if (chargeBtn) {
      const agId = chargeBtn.dataset.addMonthlyCharge;
      const ag = await db.agreements.get(agId);
      if (!ag) return;
      const today = new Date().toISOString().slice(0, 10);
      const label = prompt('Enter period label (e.g., Poush 2083 or Dec 2026):', today.slice(0, 7));
      if (!label) return;
      const txId = generateId();
      await db.transactions.add({
        id: txId,
        agreement_id: ag.id,
        shop_id: ag.shop_id,
        tenant_id: ag.tenant_id,
        tx_type: 'rent_charge',
        amount_paisa: ag.monthly_rent_paisa,
        tx_date_ad: today,
        period_label: label.trim(),
        payment_method: 'ledger_charge',
        notes: `Monthly rent charge for ${label.trim()}`,
        status: 'completed',
        reversal_of_id: null,
        created_at: nowISO()
      });
      await logAudit('transaction', txId, 'create', `Added rent charge ${formatNPR(ag.monthly_rent_paisa)} for ${label.trim()}`);
      await renderCollect(container);
      onDataChanged();
      return;
    }

    const revBtn = e.target.closest('[data-reverse-tx]');
    if (revBtn) {
      const txId = revBtn.dataset.reverseTx;
      const tx = await db.transactions.get(txId);
      if (!tx || tx.status === 'reversed') return;
      const reason = prompt('Reason for reversing this transaction:');
      if (!reason) return;
      const revId = generateId();
      await db.transaction('rw', db.transactions, db.audit_logs, async () => {
        await db.transactions.update(txId, { status: 'reversed' });
        await db.transactions.add({
          id: revId,
          agreement_id: tx.agreement_id,
          shop_id: tx.shop_id,
          tenant_id: tx.tenant_id,
          tx_type: 'reversal',
          amount_paisa: tx.tx_type === 'rent_payment' ? -tx.amount_paisa : 0,
          tx_date_ad: new Date().toISOString().slice(0, 10),
          payment_method: tx.payment_method,
          notes: `Reversal of ${tx.receipt_no || tx.id}: ${reason.trim()}`,
          status: 'completed',
          reversal_of_id: txId,
          created_at: nowISO()
        });
        await logAudit('transaction', revId, 'reverse', `Reversed tx ${txId}: ${reason.trim()}`);
      });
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

      await logAudit('transaction', txId, 'payment', `Recorded ${formatNPR(amountPaisa)} (${receiptNo})`);
      lastReceiptTxId = txId;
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
  });

  return renderCollect(container);
}

export async function renderCollect(container) {
  try {
    const [agreements, tenants, shops, buildings, allTx] = await Promise.all([
      db.agreements.where('status').equals('active').toArray(),
      db.tenants.toArray(),
      db.shops.toArray(),
      db.buildings.toArray(),
      db.transactions.toArray()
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
          <p class="muted" style="margin-bottom:8px;">Immutable log. Corrections use reversals rather than deleting records.</p>
          <div class="list">
            ${sorted.length === 0 ? '<p class="muted">No transactions recorded yet.</p>' : sorted.map((tx) => {
              const s = shopMap[tx.shop_id];
              const t = tenantMap[tx.tenant_id];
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
                    : (tx.tx_type === 'rent_payment'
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
      const bal = computeBalance(txList);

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
          <button class="btn btn-sm" data-add-monthly-charge="${ag.id}">+ Add Monthly Charge</button>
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
              <input name="tx_date_ad" type="date" value="${new Date().toISOString().slice(0, 10)}" required />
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
          <h2>Quick Collect</h2>
          <label class="field" style="margin-top:8px;">Search shop, tenant, or building
            <input id="collect-search" type="search" value="${escapeHtml(searchQuery)}" placeholder="e.g., B1-G-01 or Ram" />
          </label>
          <div class="list">
            ${filtered.length === 0 ? '<p class="muted">No active agreements found.</p>' : filtered.map((a) => {
              const s = shopMap[a.shop_id];
              const t = tenantMap[a.tenant_id];
              const bal = computeBalance(allTx.filter((x) => x.agreement_id === a.id));
              return `
              <div class="list-item" style="cursor:pointer;" data-open-agreement="${a.id}">
                <div>
                  <div class="list-item-title">${escapeHtml(s?.display_code || 'Shop')} · ${escapeHtml(t?.name || 'Tenant')}</div>
                  <div class="list-item-sub">Rent: ${formatNPR(a.monthly_rent_paisa)}/mo · Due day ${a.due_day}</div>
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