// js/reports.js — BS Month, Shrawan–Ashadh Fiscal Year Filters, Shop Sheet Lookup + Inline Edit + BS Picker
import { db, formatNPR, nprToPaisa, generateId, stampSyncMeta } from './db.js';
import { getTodayADNepal, adToBsString } from './bsdate.js';
import { enhanceBsDatePickers } from './bspicker.js';

let activeSubTab = 'summary';
let filterMode = 'all'; // 'all' | 'fy' | 'month'
let filterValue = '';
let selectedShopId = '';
let statusFilter = 'all'; // 'all' | 'completed' | 'reversed'
let editingTxId = null;

const BS_MONTHS = [
  'Baisakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin',
  'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'
];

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
  return { opening, charged, paid, outstanding: charged - paid };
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

async function reconcileAgreementPeriods(agreementId) {
  if (!agreementId) return;
  const [allPeriods, txList] = await Promise.all([
    db.rent_periods.where('agreement_id').equals(agreementId).toArray(),
    db.transactions.where('agreement_id').equals(agreementId).toArray()
  ]);

  const periods = allPeriods.filter((p) => p.status !== 'reversed');
  if (periods.length === 0) return;

  const { opening, paid } = computeRentBalance(txList);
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

function buildShopPaymentRows(shopId, fTx, agreements, tenants, buildings, shopMap) {
  const bldMap = Object.fromEntries(buildings.map((b) => [b.id, b.name]));
  const tenantMap = Object.fromEntries(tenants.map((t) => [t.id, t]));
  const shop = shopMap[shopId];
  const activeAg = agreements.find((a) => a.shop_id === shopId && a.status === 'active')
    || agreements.find((a) => a.shop_id === shopId);

  const paymentTypes = new Set(['rent_payment', 'electricity_payment', 'water_payment']);
  const rows = fTx
    .filter((tx) => tx.shop_id === shopId && paymentTypes.has(tx.tx_type))
    .sort((a, b) => (b.tx_date_ad || '').localeCompare(a.tx_date_ad || '') || (b.created_at || '').localeCompare(a.created_at || ''))
    .map((tx) => {
      const rentPaisa = tx.tx_type === 'rent_payment' ? Number(tx.amount_paisa || 0) : 0;
      const utilPaisa = (tx.tx_type === 'electricity_payment' || tx.tx_type === 'water_payment')
        ? Number(tx.amount_paisa || 0)
        : 0;
      const statusLabel = tx.status === 'reversed' ? 'Reversed' : 'Completed';
      const bsDate = adToBsString(tx.tx_date_ad) || '';
      const methodLabel = (tx.payment_method || '').replace(/_/g, ' ');
      const utilTag = tx.tx_type === 'electricity_payment' ? '[Elec] ' : (tx.tx_type === 'water_payment' ? '[Water] ' : '');
      const notesCombined = `${utilTag}${tx.notes || ''}`.trim();

      return {
        id: tx.id,
        txType: tx.tx_type,
        receiptNo: tx.receipt_no || '-',
        dateAd: tx.tx_date_ad || '',
        dateBs: bsDate,
        period: tx.period_label || (bsDate ? bsDate.slice(0, 7) : ''),
        rentPaisa,
        utilPaisa,
        totalPaisa: rentPaisa + utilPaisa,
        status: statusLabel,
        method: methodLabel,
        notes: notesCombined,
        tenantName: tenantMap[tx.tenant_id]?.name || tenantMap[activeAg?.tenant_id]?.name || '-',
        buildingName: bldMap[shop?.building_id] || '-'
      };
    });

  return {
    shop,
    activeAg,
    tenantName: activeAg ? (tenantMap[activeAg.tenant_id]?.name || '-') : '-',
    buildingName: bldMap[shop?.building_id] || '-',
    rows
  };
}

export function initReportsModule(container) {
  container.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('[data-rep-subtab]');
    if (tabBtn) {
      activeSubTab = tabBtn.dataset.repSubtab;
      editingTxId = null;
      await renderReports(container);
      return;
    }

    const editBtn = e.target.closest('[data-edit-tx]');
    if (editBtn) {
      editingTxId = editBtn.dataset.editTx;
      await renderReports(container);
      const editCard = container.querySelector('#rep-edit-card');
      if (editCard) editCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const cancelEditBtn = e.target.closest('[data-cancel-edit]');
    if (cancelEditBtn) {
      editingTxId = null;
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
      editingTxId = null;
      await renderReports(container);
    } else if (e.target.id === 'rep-filter-value') {
      filterValue = e.target.value;
      editingTxId = null;
      await renderReports(container);
    } else if (e.target.id === 'rep-shop-select') {
      selectedShopId = e.target.value;
      editingTxId = null;
      await renderReports(container);
    } else if (e.target.id === 'rep-status-filter') {
      statusFilter = e.target.value;
      editingTxId = null;
      await renderReports(container);
    }
  });

  container.addEventListener('submit', async (e) => {
    const form = e.target;
    if (form.dataset.rform !== 'edit-tx') return;
    e.preventDefault();

    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;

    try {
      const data = Object.fromEntries(new FormData(form).entries());
      const tx = await db.transactions.get(data.tx_id);
      if (!tx) {
        alert('Transaction not found.');
        return;
      }

      const amountPaisa = nprToPaisa(data.amount_npr);
      if (amountPaisa <= 0) {
        alert('Amount must be greater than 0.');
        return;
      }

      const updated = await stampSyncMeta({
        ...tx,
        amount_paisa: amountPaisa,
        tx_date_ad: data.tx_date_ad,
        period_label: data.period_label.trim(),
        payment_method: data.payment_method,
        status: data.status,
        notes: data.notes.trim()
      }, false);

      await db.transactions.put(updated);
      await db.audit_logs.add({
        id: generateId(),
        timestamp: nowISO(),
        entity_type: 'transaction',
        entity_id: tx.id,
        action: 'edit',
        summary: `Edited ${tx.receipt_no || tx.tx_type}: ${formatNPR(tx.amount_paisa)} → ${formatNPR(amountPaisa)} (${data.status})`,
        actor_id: 'local-super-admin'
      });

      if (tx.agreement_id && tx.tx_type === 'rent_payment') {
        await reconcileAgreementPeriods(tx.agreement_id);
      }

      editingTxId = null;
      await renderReports(container);
    } catch (err) {
      alert('Update failed: ' + err.message);
    } finally {
      if (submitBtn) submitBtn.disabled = false;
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

  if (type === 'shop_sheet') {
    const targetShopId = selectedShopId || shops[0]?.id || '';
    const { shop, tenantName, buildingName, rows } = buildShopPaymentRows(targetShopId, fTx, agreements, tenants, buildings, shopMap);
    const filteredRows = statusFilter === 'all'
      ? rows
      : rows.filter((r) => r.status.toLowerCase() === statusFilter);
    const csvRows = filteredRows.map((r) => [
      r.receiptNo,
      shop?.display_code || '',
      buildingName,
      tenantName,
      r.dateAd,
      r.dateBs,
      r.period,
      paisaToDecimal(r.rentPaisa),
      paisaToDecimal(r.utilPaisa),
      paisaToDecimal(r.totalPaisa),
      r.status,
      r.method,
      r.notes
    ]);
    downloadCSV(
      `idcrent-shop-payments-${shop?.display_code || 'shop'}-${tag}.csv`,
      ['Receipt No', 'Shop Code', 'Building', 'Tenant', 'Payment Date (AD)', 'Date (BS)', 'Period', 'Rent (NPR)', 'Utilities (NPR)', 'Total (NPR)', 'Payment Status', 'Method', 'Notes'],
      csvRows
    );
  } else if (type === 'outstanding') {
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

    if (!selectedShopId && shops.length > 0) {
      selectedShopId = shops[0].id;
    }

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
      { id: 'sheet', label: 'Sheet View' },
      { id: 'summary', label: 'Summary' },
      { id: 'outstanding', label: 'Outstanding' },
      { id: 'equity', label: 'Equity Split' },
      { id: 'exports', label: 'CSV Exports' }
    ];

    let bodyHtml = '';

    if (activeSubTab === 'sheet') {
      const { activeAg, tenantName, buildingName, rows } = buildShopPaymentRows(
        selectedShopId, fTx, agreements, tenants, buildings, shopMap
      );
      const visibleRows = statusFilter === 'all'
        ? rows
        : rows.filter((r) => r.status.toLowerCase() === statusFilter);

      const completedRows = rows.filter((r) => r.status === 'Completed');
      const rentPaidPaisa = completedRows.reduce((s, r) => s + r.rentPaisa, 0);
      const utilPaidPaisa = completedRows.reduce((s, r) => s + r.utilPaisa, 0);
      const totalPaidPaisa = rentPaidPaisa + utilPaidPaisa;

      let editCardHtml = '';
      if (editingTxId) {
        const txToEdit = allTx.find((t) => t.id === editingTxId);
        if (txToEdit) {
          const methods = ['cash', 'bank_transfer', 'bank_qr', 'esewa', 'khalti', 'cheque'];
          editCardHtml = `
            <section id="rep-edit-card" class="card" style="border-color: var(--primary, #2563eb);">
              <div class="row" style="margin-bottom:8px;">
                <h2 style="font-size:1rem;">Edit Payment · ${escapeHtml(txToEdit.receipt_no || txToEdit.tx_type.replace(/_/g, ' '))}</h2>
                <button type="button" class="btn btn-sm" data-cancel-edit="1">Cancel</button>
              </div>
              <form class="form-stack" data-rform="edit-tx">
                <input type="hidden" name="tx_id" value="${escapeHtml(txToEdit.id)}" />
                <label class="field">Amount (NPR) *
                  <input name="amount_npr" type="number" step="0.01" value="${paisaToDecimal(txToEdit.amount_paisa)}" required />
                </label>
                <label class="field">Payment Date (AD / BS) *
                  <input name="tx_date_ad" type="date" data-bs-picker value="${escapeHtml(txToEdit.tx_date_ad || getTodayADNepal())}" required />
                </label>
                <label class="field">Period Label (e.g., Poush 2083)
                  <input name="period_label" type="text" value="${escapeHtml(txToEdit.period_label || '')}" placeholder="Optional" />
                </label>
                <label class="field">Payment Method
                  <select name="payment_method">
                    ${methods.map((m) => `<option value="${m}" ${txToEdit.payment_method === m ? 'selected' : ''}>${m.replace(/_/g, ' ')}</option>`).join('')}
                  </select>
                </label>
                <label class="field">Status
                  <select name="status">
                    <option value="completed" ${txToEdit.status !== 'reversed' ? 'selected' : ''}>Completed</option>
                    <option value="reversed" ${txToEdit.status === 'reversed' ? 'selected' : ''}>Reversed</option>
                  </select>
                </label>
                <label class="field">Notes / Remarks
                  <input name="notes" type="text" value="${escapeHtml(txToEdit.notes || '')}" placeholder="Optional" />
                </label>
                <div class="row" style="gap:8px;">
                  <button type="submit" class="btn btn-primary" style="flex:1;">Save Changes</button>
                  <button type="button" class="btn" data-cancel-edit="1" style="flex:1;">Cancel</button>
                </div>
              </form>
            </section>
          `;
        }
      }

      bodyHtml = `
        <section class="card">
          <div class="row" style="gap:8px; flex-wrap:wrap;">
            <select id="rep-shop-select" style="flex:1 1 170px;">
              ${shops.length === 0
                ? '<option value="">No shops</option>'
                : shops.map((s) => `<option value="${s.id}" ${s.id === selectedShopId ? 'selected' : ''}>${escapeHtml(s.display_code)} · ${escapeHtml(bldMap[s.building_id] || '')}</option>`).join('')}
            </select>
            <select id="rep-status-filter" style="flex:1 1 130px;">
              <option value="all" ${statusFilter === 'all' ? 'selected' : ''}>All Statuses</option>
              <option value="completed" ${statusFilter === 'completed' ? 'selected' : ''}>Completed</option>
              <option value="reversed" ${statusFilter === 'reversed' ? 'selected' : ''}>Reversed</option>
            </select>
          </div>
          <p class="muted" style="margin-top:8px;">
            Tenant: <strong>${escapeHtml(tenantName)}</strong> · Building: <strong>${escapeHtml(buildingName)}</strong>
            ${activeAg ? ` · Rate: <strong>${formatNPR(activeAg.monthly_rent_paisa)}/mo</strong>` : ''}
          </p>
          <div class="stat-grid">
            <div class="stat-box">
              <div class="stat-label">Rent Paid</div>
              <div class="stat-value" style="font-size:0.98rem;">${formatNPR(rentPaidPaisa)}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Utilities Paid</div>
              <div class="stat-value" style="font-size:0.98rem;">${formatNPR(utilPaidPaisa)}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Total Paid</div>
              <div class="stat-value" style="font-size:0.98rem; color:var(--success);">${formatNPR(totalPaidPaisa)}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Entries</div>
              <div class="stat-value" style="font-size:0.98rem;">${visibleRows.length}</div>
            </div>
          </div>
        </section>

        ${editCardHtml}

        <section class="card" style="padding:10px;">
          <div class="row" style="margin-bottom:8px;">
            <h2 style="font-size:1rem;">Payment Spreadsheet</h2>
            <button class="btn btn-sm btn-primary" data-export-csv="shop_sheet">Export Shop CSV</button>
          </div>
          <div style="overflow-x:auto; -webkit-overflow-scrolling:touch;">
            <table style="width:100%; min-width:810px; border-collapse:collapse; font-size:0.84rem;">
              <thead>
                <tr style="background:var(--surface-2, #1e293b); color:#fff; text-align:left;">
                  <th style="padding:8px; border:1px solid var(--border);">Receipt</th>
                  <th style="padding:8px; border:1px solid var(--border);">Payment Date</th>
                  <th style="padding:8px; border:1px solid var(--border);">BS Date</th>
                  <th style="padding:8px; border:1px solid var(--border);">Period</th>
                  <th style="padding:8px; border:1px solid var(--border); text-align:right;">Rent (NPR)</th>
                  <th style="padding:8px; border:1px solid var(--border); text-align:right;">Utilities (NPR)</th>
                  <th style="padding:8px; border:1px solid var(--border); text-align:right;">Total (NPR)</th>
                  <th style="padding:8px; border:1px solid var(--border);">Status</th>
                  <th style="padding:8px; border:1px solid var(--border);">Method / Notes</th>
                  <th style="padding:8px; border:1px solid var(--border); text-align:center;">Action</th>
                </tr>
              </thead>
              <tbody>
                ${visibleRows.length === 0
                  ? `<tr><td colspan="10" class="muted" style="padding:12px; text-align:center; border:1px solid var(--border);">No payments recorded for this shop in the selected filter.</td></tr>`
                  : visibleRows.map((r) => {
                    const statusStyle = r.status === 'Reversed'
                      ? 'color:var(--danger, #ef4444); font-weight:600;'
                      : 'color:var(--success, #22c55e); font-weight:600;';
                    const meta = [r.method, r.notes].filter(Boolean).join(' — ');
                    return `
                      <tr>
                        <td style="padding:7px 8px; border:1px solid var(--border); white-space:nowrap;">${escapeHtml(r.receiptNo)}</td>
                        <td style="padding:7px 8px; border:1px solid var(--border); white-space:nowrap;">${escapeHtml(r.dateAd)}</td>
                        <td style="padding:7px 8px; border:1px solid var(--border); white-space:nowrap;">${escapeHtml(r.dateBs)}</td>
                        <td style="padding:7px 8px; border:1px solid var(--border); white-space:nowrap;">${escapeHtml(r.period)}</td>
                        <td style="padding:7px 8px; border:1px solid var(--border); text-align:right; white-space:nowrap;">${paisaToDecimal(r.rentPaisa)}</td>
                        <td style="padding:7px 8px; border:1px solid var(--border); text-align:right; white-space:nowrap;">${paisaToDecimal(r.utilPaisa)}</td>
                        <td style="padding:7px 8px; border:1px solid var(--border); text-align:right; font-weight:600; white-space:nowrap;">${paisaToDecimal(r.totalPaisa)}</td>
                        <td style="padding:7px 8px; border:1px solid var(--border); white-space:nowrap; ${statusStyle}">${escapeHtml(r.status)}</td>
                        <td style="padding:7px 8px; border:1px solid var(--border);">${escapeHtml(meta)}</td>
                        <td style="padding:7px 8px; border:1px solid var(--border); text-align:center; white-space:nowrap;">
                          <button type="button" class="btn btn-sm" data-edit-tx="${escapeHtml(r.id)}">Edit</button>
                        </td>
                      </tr>
                    `;
                  }).join('')}
              </tbody>
            </table>
          </div>
        </section>
      `;
    } else if (activeSubTab === 'summary') {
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
            <button class="btn btn-primary" data-export-csv="shop_sheet">Export Selected Shop Ledger (.csv)</button>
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
    enhanceBsDatePickers(container);
  } catch (err) {
    container.innerHTML = `<section class="card"><h2>Reports Load Error</h2><p class="muted">${escapeHtml(err.message)}</p></section>`;
  }
}