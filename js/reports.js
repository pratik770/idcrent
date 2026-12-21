// js/reports.js — BS Month, Shrawan–Ashadh Fiscal Year Filters, Equity Split & CSV Exports (v5)
import { db, formatNPR } from './db.js';
import { getTodayADNepal, adToBsString } from './bsdate.js';

let activeSubTab = 'summary';
let filterMode = 'all'; // 'all' | 'fy' | 'month'
let filterValue = '';

const BS_MONTHS = [
  'Baisakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin',
  'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'
];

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

function getBsMeta(adDate) {
  if (!adDate) return null;
  const bs = adToBsString(adDate);
  if (!bs) return null;
  const [year, month] = bs.split('-').map(Number);
  if (!year || !month || month < 1 || month > 12) return null;

  const fyStart = month >= 4 ? year : year - 1;
  const fyEndShort = String(fyStart + 1).slice(-2);
  const fy = `${fyStart}/${fyEndShort}`;
  const monthKey = `${year}-${String(month).padStart(2, '0')}`;
  const monthLabel = `${BS_MONTHS[month - 1]} ${year}`;
  return { bs, year, month, monthKey, monthLabel, fy };
}

function matchesFilter(adDate, mode, value) {
  if (mode === 'all' || !value) return true;
  const meta = getBsMeta(adDate);
  if (!meta) return false;
  if (mode === 'fy') return meta.fy === value;
  if (mode === 'month') return meta.monthKey === value;
  return true;
}

function getFilterTag() {
  if (filterMode === 'fy' && filterValue) return `FY${filterValue.replace('/', '-')}`;
  if (filterMode === 'month' && filterValue) return `BS-${filterValue}`;
  return getTodayADNepal();
}

function computeRentBalance(txList) {
  let charged = 0;
  let paid = 0;
  for (const tx of txList) {
    if (tx.status === 'reversed') continue;
    if (tx.tx_type === 'opening_balance_rent' || tx.tx_type === 'rent_charge') {
      charged += Number(tx.amount_paisa || 0);
    } else if (tx.tx_type === 'rent_payment') {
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
  return { received, deducted, refunded, held: received - deducted - refunded };
}

function collectFilterOptions(allTx, expenses, dists) {
  const todayMeta = getBsMeta(getTodayADNepal());
  const fySet = new Set();
  const monthMap = new Map();

  if (todayMeta) {
    fySet.add(todayMeta.fy);
    monthMap.set(todayMeta.monthKey, todayMeta.monthLabel);
  }

  const addDate = (d) => {
    const m = getBsMeta(d);
    if (!m) return;
    fySet.add(m.fy);
    monthMap.set(m.monthKey, m.monthLabel);
  };

  allTx.forEach((tx) => addDate(tx.tx_date_ad));
  expenses.forEach((ex) => addDate(ex.expense_date_ad));
  dists.forEach((d) => addDate(d.dist_date_ad));

  const fyList = Array.from(fySet).sort((a, b) => b.localeCompare(a));
  const monthList = Array.from(monthMap.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([key, label]) => ({ key, label }));

  return { fyList, monthList, todayMeta };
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

  container.addEventListener('change', async (e) => {
    if (e.target.id === 'rep-filter-mode') {
      filterMode = e.target.value;
      const todayMeta = getBsMeta(getTodayADNepal());
      if (filterMode === 'fy') filterValue = todayMeta ? todayMeta.fy : '';
      else if (filterMode === 'month') filterValue = todayMeta ? todayMeta.monthKey : '';
      else filterValue = '';
      await renderReports(container);
    } else if (e.target.id === 'rep-filter-value') {
      filterValue = e.target.value;
      await renderReports(container);
    }
  });

  return renderReports(container);
}

async function handleExport(type) {
  const tag = getFilterTag();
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

  const fTx = allTx.filter((tx) => matchesFilter(tx.tx_date_ad, filterMode, filterValue));
  const fExpenses = expenses.filter((ex) => matchesFilter(ex.expense_date_ad, filterMode, filterValue));
  const fDists = dists.filter((d) => matchesFilter(d.dist_date_ad, filterMode, filterValue));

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
        const rBal = computeRentBalance(fTx.filter((x) => x.agreement_id === a.id));
        const eBal = computeUtilBalance(fTx.filter((x) => x.shop_id === a.shop_id), 'electricity');
        const wBal = computeUtilBalance(fTx.filter((x) => x.shop_id === a.shop_id), 'water');
        const dBal = computeDepositBalance(allTx.filter((x) => x.agreement_id === a.id));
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
          paisaToDecimal(wBal.outstanding),
          paisaToDecimal(dBal.held)
        ];
      });
    downloadCSV(
      `idcrent-outstanding-${tag}.csv`,
      ['Building', 'Shop', 'Tenant', 'Phone', 'Monthly Rent (NPR)', 'Rent Charged', 'Rent Paid', 'Rent Due', 'Electricity Due', 'Water Due', 'Deposit Held'],
      rows
    );
  } else if (type === 'transactions') {
    const rows = fTx.map((tx) => [
      tx.tx_date_ad || '',
      adToBsString(tx.tx_date_ad) || '',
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
      `idcrent-transactions-${tag}.csv`,
      ['Date (AD)', 'Date (BS)', 'Receipt No', 'Type', 'Shop', 'Tenant', 'Amount (NPR)', 'Method', 'Status', 'Notes'],
      rows
    );
  } else if (type === 'expenses') {
    const rows = fExpenses.map((ex) => [
      ex.expense_date_ad || '',
      adToBsString(ex.expense_date_ad) || '',
      ex.category || '',
      bldMap[ex.building_id] || 'General',
      ex.description || '',
      paisaToDecimal(ex.amount_paisa),
      ex.status || '',
      ex.notes || ''
    ]);
    downloadCSV(
      `idcrent-expenses-${tag}.csv`,
      ['Date (AD)', 'Date (BS)', 'Category', 'Building', 'Description', 'Amount (NPR)', 'Status', 'Notes'],
      rows
    );
  } else if (type === 'payouts') {
    const rows = fDists.map((d) => [
      d.dist_date_ad || '',
      adToBsString(d.dist_date_ad) || '',
      ownMap[d.owner_id] || '',
      bldMap[d.building_id] || 'General',
      d.dist_type || '',
      paisaToDecimal(d.amount_paisa),
      d.notes || ''
    ]);
    downloadCSV(
      `idcrent-owner-payouts-${tag}.csv`,
      ['Date (AD)', 'Date (BS)', 'Owner', 'Building', 'Type', 'Amount (NPR)', 'Notes'],
      rows
    );
  }
}

export async function renderReports(container) {
  try {
    const [buildings, shops, tenants, owners, shares, agreements, allTx, expenses, dists] = await Promise.all([
      db.buildings.where('is_active').equals(1).toArray(),
      db.shops.toArray(),
      db.tenants.toArray(),
      db.owners.where('is_active').equals(1).toArray(),
      db.ownership_shares.toArray(),
      db.agreements.toArray(),
      db.transactions.toArray(),
      db.expenses.toArray(),
      db.owner_distributions.toArray()
    ]);

    const { fyList, monthList } = collectFilterOptions(allTx, expenses, dists);
    if (filterMode === 'fy' && !filterValue && fyList.length > 0) filterValue = fyList[0];
    if (filterMode === 'month' && !filterValue && monthList.length > 0) filterValue = monthList[0].key;

    const fTx = allTx.filter((tx) => matchesFilter(tx.tx_date_ad, filterMode, filterValue));
    const fExpenses = expenses.filter((ex) => matchesFilter(ex.expense_date_ad, filterMode, filterValue));
    const fDists = dists.filter((d) => matchesFilter(d.dist_date_ad, filterMode, filterValue));

    const bldMap = Object.fromEntries(buildings.map((b) => [b.id, b.name]));
    const shopMap = Object.fromEntries(shops.map((s) => [s.id, s]));
    const tenantMap = Object.fromEntries(tenants.map((t) => [t.id, t]));
    const ownMap = Object.fromEntries(owners.map((o) => [o.id, o.name]));
    const activeShares = shares.filter((s) => !s.deleted_at);

    const activeAgreements = agreements.filter((a) => a.status === 'active');
    const rentTotals = computeRentBalance(fTx);
    const elecTotals = computeUtilBalance(fTx, 'electricity');
    const waterTotals = computeUtilBalance(fTx, 'water');
    const depositTotals = computeDepositBalance(allTx);

    const paidExpenses = fExpenses.filter((e) => e.status === 'paid').reduce((s, e) => s + Number(e.amount_paisa || 0), 0);
    const pendingExpenses = fExpenses.filter((e) => e.status !== 'paid').reduce((s, e) => s + Number(e.amount_paisa || 0), 0);
    const totalPayouts = fDists.filter((d) => d.dist_type === 'payout').reduce((s, d) => s + Number(d.amount_paisa || 0), 0);

    const occupiedCount = shops.filter((s) => s.status === 'occupied').length;
    const occupancyPct = shops.length > 0 ? Math.round((occupiedCount / shops.length) * 100) : 0;

    const periodLabel = filterMode === 'fy'
      ? `Fiscal Year ${filterValue} (Shrawan–Ashadh)`
      : (filterMode === 'month'
          ? (monthList.find((m) => m.key === filterValue)?.label || filterValue)
          : 'All Time');

    const filterHtml = `
      <section class="card" style="padding:12px 14px;">
        <div class="row" style="gap:8px;">
          <select id="rep-filter-mode" style="flex:1 1 130px;">
            <option value="all" ${filterMode === 'all' ? 'selected' : ''}>All Time</option>
            <option value="fy" ${filterMode === 'fy' ? 'selected' : ''}>Fiscal Year (BS)</option>
            <option value="month" ${filterMode === 'month' ? 'selected' : ''}>BS Month</option>
          </select>
          ${filterMode === 'fy' ? `
            <select id="rep-filter-value" style="flex:1 1 140px;">
              ${fyList.map((fy) => `<option value="${fy}" ${filterValue === fy ? 'selected' : ''}>FY ${fy}</option>`).join('')}
            </select>
          ` : ''}
          ${filterMode === 'month' ? `
            <select id="rep-filter-value" style="flex:1 1 140px;">
              ${monthList.map((m) => `<option value="${m.key}" ${filterValue === m.key ? 'selected' : ''}>${escapeHtml(m.label)}</option>`).join('')}
            </select>
          ` : ''}
        </div>
        <p class="muted" style="margin-top:6px;">Showing: <strong>${escapeHtml(periodLabel)}</strong></p>
      </section>
    `;

    const tabs = [
      { id: 'summary', label: 'Summary' },
      { id: 'outstanding', label: 'Outstanding' },
      { id: 'equity', label: 'Equity Split' },
      { id: 'exports', label: 'CSV Exports' }
    ];

    let bodyHtml = '';

    if (activeSubTab === 'summary') {
      bodyHtml = `
        <section class="card">
          <h2>Portfolio Summary</h2>
          <div class="stat-grid">
            <div class="stat-box">
              <div class="stat-label">Occupancy (Live)</div>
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
            <div class="stat-box">
              <div class="stat-label">Deposits Held (All-Time)</div>
              <div class="stat-value" style="font-size:1rem;">${formatNPR(depositTotals.held)}</div>
              <div class="list-item-sub">Separate from rent</div>
            </div>
          </div>
        </section>
      `;
    } else if (activeSubTab === 'outstanding') {
      bodyHtml = `
        <section class="card">
          <h2>Shop-Wise Balances (${escapeHtml(periodLabel)})</h2>
          <div class="list">
            ${activeAgreements.length === 0 ? '<p class="muted">No active agreements yet.</p>' : activeAgreements.map((a) => {
              const s = shopMap[a.shop_id];
              const t = tenantMap[a.tenant_id];
              const rBal = computeRentBalance(fTx.filter((x) => x.agreement_id === a.id));
              const eBal = computeUtilBalance(fTx.filter((x) => x.shop_id === a.shop_id), 'electricity');
              const wBal = computeUtilBalance(fTx.filter((x) => x.shop_id === a.shop_id), 'water');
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
    } else if (activeSubTab === 'equity') {
      // Compute building-wise rent collected minus paid expenses, then split by ownership_shares
      const bldRows = buildings.map((b) => {
        const bShopIds = new Set(shops.filter((s) => s.building_id === b.id).map((s) => s.id));
        const bRentPaid = fTx
          .filter((tx) => tx.status !== 'reversed' && tx.tx_type === 'rent_payment' && bShopIds.has(tx.shop_id))
          .reduce((sum, tx) => sum + Number(tx.amount_paisa || 0), 0);
        const bExpenses = fExpenses
          .filter((ex) => ex.status === 'paid' && ex.building_id === b.id)
          .reduce((sum, ex) => sum + Number(ex.amount_paisa || 0), 0);
        const bNet = bRentPaid - bExpenses;
        const bShares = activeShares.filter((sh) => sh.building_id === b.id);
        return { b, bRentPaid, bExpenses, bNet, bShares };
      });

      bodyHtml = `
        <section class="card">
          <h2>Owner Equity Split (${escapeHtml(periodLabel)})</h2>
          <p class="muted" style="margin-bottom:8px;">Calculated from Rent Collected minus Building-Assigned Paid Expenses.</p>
          ${bldRows.length === 0 ? '<p class="muted">No buildings yet.</p>' : bldRows.map((row) => `
            <div style="margin-top:12px; padding-top:10px; border-top:1px solid var(--border);">
              <div class="row">
                <strong>${escapeHtml(row.b.name)}</strong>
                <span class="badge ${row.bNet >= 0 ? 'badge-ok' : 'badge-warn'}">Net: ${formatNPR(row.bNet)}</span>
              </div>
              <p class="muted" style="margin:4px 0 8px;">Rent: ${formatNPR(row.bRentPaid)} · Expenses: ${formatNPR(row.bExpenses)}</p>
              ${row.bShares.length === 0
                ? '<p class="muted">No equity shares assigned yet (set in Open Ops → Owners).</p>'
                : `<div class="list">
                    ${row.bShares.map((sh) => {
                      const shareAmt = Math.round((row.bNet * Number(sh.share_percent || 0)) / 100);
                      return `
                      <div class="list-item">
                        <div>
                          <div class="list-item-title">${escapeHtml(ownMap[sh.owner_id] || 'Owner')}</div>
                          <div class="list-item-sub">${Number(sh.share_percent)}% equity share</div>
                        </div>
                        <div class="list-item-title">${formatNPR(shareAmt)}</div>
                      </div>`;
                    }).join('')}
                  </div>`
              }
            </div>
          `).join('')}
        </section>
      `;
    } else {
      bodyHtml = `
        <section class="card">
          <h2>Export to CSV / Excel / Numbers</h2>
          <p class="muted" style="margin-bottom:10px;">
            Exports respect the active filter: <strong>${escapeHtml(periodLabel)}</strong>.
          </p>
          <div class="form-stack">
            <button class="btn btn-primary" data-export-csv="outstanding">Export Outstanding Balances (.csv)</button>
            <button class="btn btn-primary" data-export-csv="transactions">Export Transaction Ledger (.csv)</button>
            <button class="btn btn-primary" data-export-csv="expenses">Export Expense Register (.csv)</button>
            <button class="btn btn-primary" data-export-csv="payouts">Export Owner Payouts (.csv)</button>
          </div>
        </section>
      `;
    }

    container.innerHTML = `
      ${filterHtml}
      <div class="pill-tabs">
        ${tabs.map((t) => `<button class="pill-tab ${activeSubTab === t.id ? 'active' : ''}" data-rep-subtab="${t.id}">${t.label}</button>`).join('')}
      </div>
      ${bodyHtml}
    `;
  } catch (err) {
    container.innerHTML = `<section class="card"><h2>Reports Load Error</h2><p class="muted">${escapeHtml(err.message)}</p></section>`;
  }
}