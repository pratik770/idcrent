// js/reports.js — Phase 7 Step 1: Reports & CSV/Excel Exports
import { db, formatNPR } from './db.js';

let activeSubTab = 'summary';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function csvCell(val) {
  const s = String(val ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function downloadCSV(filename, headers, rows) {
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(csvCell).join(','));
  }
  // UTF-8 BOM ensures Excel/Numbers opens Nepali/special characters cleanly
  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function paisaToDecimal(paisa) {
  return (Number(paisa || 0) / 100).toFixed(2);
}

function computeRentBalance(txList) {
  let charged = 0;
  let paid = 0;
  for (const tx of txList) {
    if (tx.status === 'reversed') continue;
    if (tx.tx_type === 'opening_balance_rent' || tx.tx_type === 'rent_charge') {
      charged += Number(tx.amount_paisa || 0);
    } else if (tx.tx_type === 'rent_payment' || tx.tx_type === 'reversal') {
      paid += Number(tx.amount_paisa || 0);
    }
  }
  return { charged, paid, outstanding: charged - paid };
}

function computeUtilBalance(txList, type) {
  let charged = 0;
  let paid = 0;
  for (const tx of txList) {
    if (tx.status === 'reversed') continue;
    if (tx.tx_type === `${type}_charge`) charged += Number(tx.amount_paisa || 0);
    if (tx.tx_type === `${type}_payment`) paid += Number(tx.amount_paisa || 0);
  }
  return { charged, paid, outstanding: charged - paid };
}

export function initReportsModule(container) {
  container.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('[data-rep-subtab]');
    if (tabBtn) {
      activeSubTab = tabBtn.dataset.repSubtab;
      await renderReports(container);
      return;
    }

    const expBtn = e.target.closest('[data-export-csv]');
    if (expBtn) {
      await handleExport(expBtn.dataset.exportCsv);
    }
  });

  return renderReports(container);
}

async function handleExport(type) {
  const dateTag = new Date().toISOString().slice(0, 10);
  const [buildings, shops, tenants, owners, agreements, allTx, expenses, dists] = await Promise.all([
    db.buildings.toArray(),
    db.shops.toArray(),
    db.tenants.toArray(),
    db.owners.toArray(),
    db.agreements.toArray(),
    db.transactions.toArray(),
    db.expenses.toArray(),
    db.owner_distributions.toArray()
  ]);

  const bldMap = Object.fromEntries(buildings.map((b) => [b.id, b.name]));
  const shopMap = Object.fromEntries(shops.map((s) => [s.id, s]));
  const tenantMap = Object.fromEntries(tenants.map((t) => [t.id, t]));
  const ownMap = Object.fromEntries(owners.map((o) => [o.id, o.name]));

  if (type === 'outstanding') {
    const rows = agreements
      .filter((a) => a.status === 'active')
      .map((a) => {
        const s = shopMap[a.shop_id];
        const t = tenantMap[a.tenant_id];
        const rBal = computeRentBalance(allTx.filter((x) => x.agreement_id === a.id));
        const eBal = computeUtilBalance(allTx.filter((x) => x.shop_id === a.shop_id), 'electricity');
        const wBal = computeUtilBalance(allTx.filter((x) => x.shop_id === a.shop_id), 'water');
        return [
          bldMap[s?.building_id] || '',
          s?.display_code || '',
          t?.name || '',
          t?.phone || '',
          paisaToDecimal(a.monthly_rent_paisa),
          paisaToDecimal(rBal.charged),
          paisaToDecimal(rBal.paid),
          paisaToDecimal(rBal.outstanding),
          paisaToDecimal(eBal.outstanding),
          paisaToDecimal(wBal.outstanding)
        ];
      });
    downloadCSV(
      `idcrent-outstanding-${dateTag}.csv`,
      ['Building', 'Shop', 'Tenant', 'Phone', 'Monthly Rent (NPR)', 'Rent Charged', 'Rent Paid', 'Rent Due', 'Electricity Due', 'Water Due'],
      rows
    );
  } else if (type === 'transactions') {
    const rows = allTx.map((tx) => [
      tx.tx_date_ad || '',
      tx.receipt_no || '',
      tx.tx_type || '',
      shopMap[tx.shop_id]?.display_code || '',
      tenantMap[tx.tenant_id]?.name || '',
      paisaToDecimal(tx.amount_paisa),
      tx.payment_method || '',
      tx.status || '',
      tx.notes || ''
    ]);
    downloadCSV(
      `idcrent-transactions-${dateTag}.csv`,
      ['Date (AD)', 'Receipt No', 'Type', 'Shop', 'Tenant', 'Amount (NPR)', 'Method', 'Status', 'Notes'],
      rows
    );
  } else if (type === 'expenses') {
    const rows = expenses.map((ex) => [
      ex.expense_date_ad || '',
      ex.category || '',
      bldMap[ex.building_id] || 'General',
      ex.description || '',
      paisaToDecimal(ex.amount_paisa),
      ex.status || '',
      ex.notes || ''
    ]);
    downloadCSV(
      `idcrent-expenses-${dateTag}.csv`,
      ['Date (AD)', 'Category', 'Building', 'Description', 'Amount (NPR)', 'Status', 'Notes'],
      rows
    );
  } else if (type === 'payouts') {
    const rows = dists.map((d) => [
      d.dist_date_ad || '',
      ownMap[d.owner_id] || '',
      bldMap[d.building_id] || 'General',
      d.dist_type || '',
      paisaToDecimal(d.amount_paisa),
      d.notes || ''
    ]);
    downloadCSV(
      `idcrent-owner-payouts-${dateTag}.csv`,
      ['Date (AD)', 'Owner', 'Building', 'Type', 'Amount (NPR)', 'Notes'],
      rows
    );
  }
}

export async function renderReports(container) {
  try {
    const [buildings, shops, tenants, agreements, allTx, expenses, dists] = await Promise.all([
      db.buildings.where('is_active').equals(1).toArray(),
      db.shops.toArray(),
      db.tenants.toArray(),
      db.agreements.toArray(),
      db.transactions.toArray(),
      db.expenses.toArray(),
      db.owner_distributions.toArray()
    ]);

    const bldMap = Object.fromEntries(buildings.map((b) => [b.id, b.name]));
    const shopMap = Object.fromEntries(shops.map((s) => [s.id, s]));
    const tenantMap = Object.fromEntries(tenants.map((t) => [t.id, t]));

    const activeAgreements = agreements.filter((a) => a.status === 'active');
    const rentTotals = computeRentBalance(allTx);
    const elecTotals = computeUtilBalance(allTx, 'electricity');
    const waterTotals = computeUtilBalance(allTx, 'water');

    const paidExpenses = expenses.filter((e) => e.status === 'paid').reduce((s, e) => s + Number(e.amount_paisa || 0), 0);
    const pendingExpenses = expenses.filter((e) => e.status !== 'paid').reduce((s, e) => s + Number(e.amount_paisa || 0), 0);
    const totalPayouts = dists.filter((d) => d.dist_type === 'payout').reduce((s, d) => s + Number(d.amount_paisa || 0), 0);

    const occupiedCount = shops.filter((s) => s.status === 'occupied').length;
    const occupancyPct = shops.length > 0 ? Math.round((occupiedCount / shops.length) * 100) : 0;

    const tabs = [
      { id: 'summary', label: 'Summary' },
      { id: 'outstanding', label: 'Outstanding' },
      { id: 'exports', label: 'CSV Exports' }
    ];

    let bodyHtml = '';

    if (activeSubTab === 'summary') {
      bodyHtml = `
        <section class="card">
          <h2>Portfolio Summary</h2>
          <div class="stat-grid">
            <div class="stat-box">
              <div class="stat-label">Occupancy</div>
              <div class="stat-value">${occupancyPct}%</div>
              <div class="list-item-sub">${occupiedCount}/${shops.length} shops</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Rent Collected</div>
              <div class="stat-value" style="font-size:1rem;">${formatNPR(rentTotals.paid)}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Rent Outstanding</div>
              <div class="stat-value" style="font-size:1rem; color:${rentTotals.outstanding > 0 ? 'var(--warning)' : 'var(--success)'};">${formatNPR(rentTotals.outstanding)}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Utilities Due</div>
              <div class="stat-value" style="font-size:1rem;">${formatNPR(elecTotals.outstanding + waterTotals.outstanding)}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Expenses Paid</div>
              <div class="stat-value" style="font-size:1rem;">${formatNPR(paidExpenses)}</div>
              <div class="list-item-sub">Pending: ${formatNPR(pendingExpenses)}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Owner Payouts</div>
              <div class="stat-value" style="font-size:1rem;">${formatNPR(totalPayouts)}</div>
            </div>
          </div>
        </section>
      `;
    } else if (activeSubTab === 'outstanding') {
      bodyHtml = `
        <section class="card">
          <h2>Shop-Wise Outstanding Balances</h2>
          <div class="list">
            ${activeAgreements.length === 0 ? '<p class="muted">No active agreements yet.</p>' : activeAgreements.map((a) => {
              const s = shopMap[a.shop_id];
              const t = tenantMap[a.tenant_id];
              const rBal = computeRentBalance(allTx.filter((x) => x.agreement_id === a.id));
              const eBal = computeUtilBalance(allTx.filter((x) => x.shop_id === a.shop_id), 'electricity');
              const wBal = computeUtilBalance(allTx.filter((x) => x.shop_id === a.shop_id), 'water');
              return `
              <div class="list-item">
                <div>
                  <div class="list-item-title">${escapeHtml(s?.display_code || 'Shop')} · ${escapeHtml(t?.name || 'Tenant')}</div>
                  <div class="list-item-sub">${escapeHtml(bldMap[s?.building_id] || '')} · Elec due: ${formatNPR(eBal.outstanding)} · Water due: ${formatNPR(wBal.outstanding)}</div>
                </div>
                <div style="text-align:right;">
                  <div class="list-item-title" style="color:${rBal.outstanding > 0 ? 'var(--warning)' : 'var(--success)'};">${formatNPR(rBal.outstanding)}</div>
                  <div class="list-item-sub">Rent due</div>
                </div>
              </div>`;
            }).join('')}
          </div>
        </section>
      `;
    } else {
      bodyHtml = `
        <section class="card">
          <h2>Export to CSV / Excel / Numbers</h2>
          <p class="muted" style="margin-bottom:10px;">
            Files download locally to your iPhone Files app. Zero data is uploaded to any server.
          </p>
          <div class="form-stack">
            <button class="btn btn-primary" data-export-csv="outstanding">Export Outstanding Balances (.csv)</button>
            <button class="btn btn-primary" data-export-csv="transactions">Export Full Transaction Ledger (.csv)</button>
            <button class="btn btn-primary" data-export-csv="expenses">Export Expense Register (.csv)</button>
            <button class="btn btn-primary" data-export-csv="payouts">Export Owner Payouts (.csv)</button>
          </div>
        </section>
      `;
    }

    container.innerHTML = `
      <div class="pill-tabs">
        ${tabs.map((t) => `<button class="pill-tab ${activeSubTab === t.id ? 'active' : ''}" data-rep-subtab="${t.id}">${t.label}</button>`).join('')}
      </div>
      ${bodyHtml}
    `;
  } catch (err) {
    container.innerHTML = `<section class="card"><h2>Reports Load Error</h2><p class="muted">${escapeHtml(err.message)}</p></section>`;
  }
}