import { db, initializeDatabase, checkStorageStatus, formatNPR, getDeviceId, hashPin } from './db.js';
import { initPropertiesModule, renderProperties } from './properties.js';
import { initTenantsModule, renderTenants } from './tenants.js';
import { initCollectModule, renderCollect } from './collect.js';
import { initUtilitiesModule, renderUtilities } from './utilities.js';
import { initFinanceModule, renderFinance } from './finance.js';
import { initReportsModule, renderReports } from './reports.js';
import { exportEncryptedBackup, restoreEncryptedBackup } from './backup.js';
import { exportSyncDelta, importSyncDelta } from './sync.js';
import { getTodayBSPretty, getTodayADNepal, adToBsPretty, adToBsString, bsToAdString } from './bsdate.js';

const BS_MONTHS = [
  'Baisakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin',
  'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'
];

// Dashboard Period Filter State
let dashFilterMode = 'all'; // 'all' | 'fy' | 'month'
let dashFilterValue = '';

const themeBtn = document.getElementById('theme-toggle');
const dbStatusBadge = document.getElementById('db-status');
const storageInfo = document.getElementById('storage-info');
const backupStatus = document.getElementById('backup-status');
const updateBtn = document.getElementById('check-update-btn');
const openOpsBtn = document.getElementById('open-ops-btn');
const openReportsBtn = document.getElementById('open-reports-btn');
const todayBsEl = document.getElementById('today-bs-date');

const dashFilterModeEl = document.getElementById('dash-filter-mode');
const dashFilterValueEl = document.getElementById('dash-filter-value');

const statBuildings = document.getElementById('stat-buildings');
const statShops = document.getElementById('stat-shops');
const statCollected = document.getElementById('stat-collected');
const statExpenses = document.getElementById('stat-expenses');

const propertiesView = document.getElementById('view-properties');
const tenantsView = document.getElementById('view-tenants');
const collectView = document.getElementById('view-collect');
const utilitiesView = document.getElementById('view-utilities');
const financeView = document.getElementById('view-finance');
const reportsView = document.getElementById('view-reports');

// PIN Lock UI
const pinLockScreen = document.getElementById('pin-lock-screen');
const pinUnlockInput = document.getElementById('pin-unlock-input');
const pinUnlockBtn = document.getElementById('pin-unlock-btn');
const pinUnlockError = document.getElementById('pin-unlock-error');
const pinStatusEl = document.getElementById('pin-status');
const pinSetupInput = document.getElementById('pin-setup-input');
const pinSaveBtn = document.getElementById('pin-save-btn');
const pinLockNowBtn = document.getElementById('pin-lock-now-btn');
const pinDisableBtn = document.getElementById('pin-disable-btn');
const pinFeedback = document.getElementById('pin-feedback');

// Backup & Restore UI
const exportBtn = document.getElementById('export-backup-btn');
const backupPass = document.getElementById('backup-passphrase');
const backupFeedback = document.getElementById('backup-feedback');
const restoreBtn = document.getElementById('restore-backup-btn');
const restoreFile = document.getElementById('restore-file');
const restorePass = document.getElementById('restore-passphrase');
const restoreFeedback = document.getElementById('restore-feedback');

// Sync Delta UI
const syncDeviceInfo = document.getElementById('sync-device-info');
const exportDeltaBtn = document.getElementById('export-delta-btn');
const importDeltaFile = document.getElementById('import-delta-file');
const importDeltaBtn = document.getElementById('import-delta-btn');
const syncFeedback = document.getElementById('sync-feedback');

// Audit Log UI
const auditLogList = document.getElementById('audit-log-list');
const refreshAuditBtn = document.getElementById('refresh-audit-btn');

// BS <-> AD Converter UI
const convAdInput = document.getElementById('conv-ad-input');
const convBsInput = document.getElementById('conv-bs-input');
const convAdToBsBtn = document.getElementById('conv-ad-to-bs');
const convBsToAdBtn = document.getElementById('conv-bs-to-ad');
const convResult = document.getElementById('conv-result');

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getBsMeta(adDate) {
  if (!adDate) return null;
  const bs = adToBsString(adDate);
  if (!bs) return null;
  const [year, month] = bs.split('-').map(Number);
  if (!year || !month || month < 1 || month > 12) return null;
  const fyStart = month >= 4 ? year : year - 1;
  const fy = `${fyStart}/${String(fyStart + 1).slice(-2)}`;
  const monthKey = `${year}-${String(month).padStart(2, '0')}`;
  const monthLabel = `${BS_MONTHS[month - 1]} ${year}`;
  return { bs, year, month, monthKey, monthLabel, fy };
}

function matchesDashFilter(adDate) {
  if (dashFilterMode === 'all' || !dashFilterValue) return true;
  const meta = getBsMeta(adDate);
  if (!meta) return false;
  return dashFilterMode === 'fy' ? meta.fy === dashFilterValue : meta.monthKey === dashFilterValue;
}

if (convAdInput) convAdInput.value = getTodayADNepal();
if (convAdToBsBtn) {
  convAdToBsBtn.addEventListener('click', () => {
    const pretty = adToBsPretty(convAdInput.value);
    const shortBs = adToBsString(convAdInput.value);
    if (shortBs) convBsInput.value = shortBs;
    convResult.textContent = pretty ? `BS: ${pretty}` : 'Invalid AD date or out of range (1975–2099 BS).';
  });
}
if (convBsToAdBtn) {
  convBsToAdBtn.addEventListener('click', () => {
    const ad = bsToAdString(convBsInput.value.trim());
    if (ad) convAdInput.value = ad;
    convResult.textContent = ad ? `AD: ${ad}` : 'Invalid BS date format. Use YYYY-MM-DD.';
  });
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  themeBtn.textContent = theme === 'dark' ? '☀️ Light' : '🌙 Dark';
}

themeBtn.addEventListener('click', async () => {
  const current = document.documentElement.getAttribute('data-theme') || 'dark';
  const next = current === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  await db.app_settings.put({ key: 'theme', value: next });
});

async function refreshPinUI() {
  const pinRow = await db.app_settings.get('app_pin_hash');
  const enabled = !!(pinRow && pinRow.value);
  if (pinStatusEl) {
    pinStatusEl.textContent = enabled
      ? 'PIN lock is ENABLED on this device.'
      : 'PIN lock is currently OFF.';
  }
  if (pinLockNowBtn) pinLockNowBtn.style.display = enabled ? '' : 'none';
  if (pinDisableBtn) pinDisableBtn.style.display = enabled ? '' : 'none';
  return enabled;
}

if (pinSaveBtn) {
  pinSaveBtn.addEventListener('click', async () => {
    const pin = (pinSetupInput.value || '').trim();
    if (!/^\d{4,8}$/.test(pin)) {
      pinFeedback.textContent = 'PIN must be 4 to 8 digits.';
      return;
    }
    const hashed = await hashPin(pin);
    await db.app_settings.put({ key: 'app_pin_hash', value: hashed });
    pinSetupInput.value = '';
    pinFeedback.textContent = 'PIN saved and enabled.';
    await refreshPinUI();
  });
}

if (pinDisableBtn) {
  pinDisableBtn.addEventListener('click', async () => {
    if (!confirm('Disable local PIN lock on this device?')) return;
    await db.app_settings.delete('app_pin_hash');
    pinFeedback.textContent = 'PIN lock disabled.';
    await refreshPinUI();
  });
}

if (pinLockNowBtn) {
  pinLockNowBtn.addEventListener('click', () => {
    pinUnlockError.textContent = '';
    pinUnlockInput.value = '';
    pinLockScreen.style.display = 'flex';
  });
}

if (pinUnlockBtn) {
  pinUnlockBtn.addEventListener('click', async () => {
    const pin = (pinUnlockInput.value || '').trim();
    const saved = await db.app_settings.get('app_pin_hash');
    if (!saved || !saved.value) {
      pinLockScreen.style.display = 'none';
      return;
    }
    const hashed = await hashPin(pin);
    if (hashed === saved.value) {
      pinUnlockInput.value = '';
      pinUnlockError.textContent = '';
      pinLockScreen.style.display = 'none';
    } else {
      pinUnlockError.textContent = 'Incorrect PIN. Please try again.';
    }
  });
}

async function updateVersionBadge() {
  const verEl = document.getElementById('app-version-info');
  if (!verEl) return;

  const cssLink = document.querySelector('link[href*="styles.css"]');
  let cssVer = 'unversioned';
  if (cssLink) {
    try {
      const url = new URL(cssLink.href);
      cssVer = url.searchParams.get('v') || 'unversioned';
    } catch (_) {
      cssVer = 'unknown';
    }
  }

  let swCache = 'none';
  if ('caches' in window) {
    try {
      const keys = await caches.keys();
      const match = keys.find((k) => k.startsWith('idcrent-shell-'));
      if (match) swCache = match.replace('idcrent-shell-', '');
    } catch (_) {}
  }

  verEl.textContent = `CSS Version: ${cssVer} · Cache: ${swCache}`;
}

async function refreshSyncUI() {
  if (!syncDeviceInfo) return;
  const deviceId = await getDeviceId();
  const lastSync = await db.app_settings.get('last_sync_at');
  syncDeviceInfo.textContent = `Device ID: ${deviceId} · Last sync: ${lastSync?.value ? new Date(lastSync.value).toLocaleString() : 'Never'}`;
}

if (exportDeltaBtn) {
  exportDeltaBtn.addEventListener('click', async () => {
    syncFeedback.textContent = 'Building sync delta...';
    try {
      const res = await exportSyncDelta();
      syncFeedback.textContent = `Exported ${res.filename} (${res.totalRecords} record(s)).`;
      await refreshSyncUI();
      await renderAuditLogs();
    } catch (err) {
      syncFeedback.textContent = `Error: ${err.message}`;
    }
  });
}

if (importDeltaBtn) {
  importDeltaBtn.addEventListener('click', async () => {
    const file = importDeltaFile.files && importDeltaFile.files[0];
    if (!file) {
      syncFeedback.textContent = 'Please select a sync delta .json file first.';
      return;
    }
    syncFeedback.textContent = 'Merging sync delta...';
    try {
      const res = await importSyncDelta(file);
      importDeltaFile.value = '';
      syncFeedback.textContent = `Merged from ${res.sourceDevice}: ${res.added} added, ${res.updated} updated, ${res.skipped} kept local.`;
      await refreshDashboard();
      await refreshSyncUI();
      await renderAuditLogs();
    } catch (err) {
      syncFeedback.textContent = `Error: ${err.message}`;
    }
  });
}

async function renderAuditLogs() {
  if (!auditLogList) return;
  try {
    const logs = await db.audit_logs.toArray();
    logs.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
    const recent = logs.slice(0, 50);

    if (recent.length === 0) {
      auditLogList.innerHTML = '<p class="muted">No audit entries yet.</p>';
      return;
    }

    auditLogList.innerHTML = recent.map((l) => `
      <div class="list-item">
        <div>
          <div class="list-item-title">${escapeHtml(String(l.entity_type || '').toUpperCase())} · ${escapeHtml(l.action || '')}</div>
          <div class="list-item-sub">${escapeHtml(l.summary || '')}</div>
          <div class="list-item-sub">${l.timestamp ? new Date(l.timestamp).toLocaleString() : ''}</div>
        </div>
      </div>
    `).join('');
  } catch (err) {
    auditLogList.innerHTML = `<p class="muted">Error loading logs: ${escapeHtml(err.message)}</p>`;
  }
}

if (refreshAuditBtn) {
  refreshAuditBtn.addEventListener('click', renderAuditLogs);
}

async function switchView(target) {
  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === target);
  });
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  document.getElementById(`view-${target}`).classList.add('active');
  if (target === 'properties') await renderProperties(propertiesView);
  if (target === 'tenants') await renderTenants(tenantsView);
  if (target === 'collect') await renderCollect(collectView);
  if (target === 'utilities') await renderUtilities(utilitiesView);
  if (target === 'finance') await renderFinance(financeView);
  if (target === 'reports') await renderReports(reportsView);
  if (target === 'system') {
    await updateVersionBadge();
    await refreshPinUI();
    await refreshSyncUI();
    await renderAuditLogs();
  }
  if (target === 'dashboard') await refreshDashboard();
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

if (openOpsBtn) openOpsBtn.addEventListener('click', () => switchView('finance'));
if (openReportsBtn) openReportsBtn.addEventListener('click', () => switchView('reports'));

if (dashFilterModeEl) {
  dashFilterModeEl.addEventListener('change', async () => {
    dashFilterMode = dashFilterModeEl.value;
    const todayMeta = getBsMeta(getTodayADNepal());
    if (dashFilterMode === 'fy') dashFilterValue = todayMeta ? todayMeta.fy : '';
    else if (dashFilterMode === 'month') dashFilterValue = todayMeta ? todayMeta.monthKey : '';
    else dashFilterValue = '';
    await refreshDashboard();
  });
}

if (dashFilterValueEl) {
  dashFilterValueEl.addEventListener('change', async () => {
    dashFilterValue = dashFilterValueEl.value;
    await refreshDashboard();
  });
}

if (exportBtn) {
  exportBtn.addEventListener('click', async () => {
    backupFeedback.textContent = 'Encrypting backup...';
    try {
      const res = await exportEncryptedBackup(backupPass.value);
      backupPass.value = '';
      backupFeedback.textContent = `Saved ${res.filename} (${res.tableCount} tables).`;
      await refreshDashboard();
    } catch (err) {
      backupFeedback.textContent = `Error: ${err.message}`;
    }
  });
}

if (restoreBtn) {
  restoreBtn.addEventListener('click', async () => {
    const file = restoreFile.files && restoreFile.files[0];
    if (!file) {
      restoreFeedback.textContent = 'Please select a backup .json file first.';
      return;
    }
    if (!confirm('This will overwrite current local data with the backup. Continue?')) return;

    restoreFeedback.textContent = 'Decrypting and restoring...';
    try {
      const res = await restoreEncryptedBackup(file, restorePass.value);
      restorePass.value = '';
      restoreFile.value = '';
      restoreFeedback.textContent = `Restored ${res.restoredTables} tables from ${new Date(res.exported_at).toLocaleString()}.`;
      await refreshDashboard();
      await renderProperties(propertiesView);
      await renderTenants(tenantsView);
      await renderCollect(collectView);
      await renderUtilities(utilitiesView);
      await renderFinance(financeView);
      await renderReports(reportsView);
      await renderAuditLogs();
    } catch (err) {
      restoreFeedback.textContent = `Error: ${err.message}`;
    }
  });
}

if (updateBtn) {
  updateBtn.addEventListener('click', async () => {
    updateBtn.disabled = true;
    updateBtn.textContent = 'Clearing cache & updating...';

    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((key) => caches.delete(key)));
      }

      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((reg) => reg.unregister()));
      }

      updateBtn.textContent = 'Reloading fresh version...';
      const url = new URL(location.href);
      url.searchParams.set('v', Date.now());
      location.replace(url.toString());
    } catch (err) {
      updateBtn.disabled = false;
      updateBtn.textContent = 'Check for App Update';
      alert('Update failed: ' + err.message);
    }
  });
}

async function refreshDashboard() {
  await updateVersionBadge();

  if (todayBsEl) {
    const pretty = getTodayBSPretty();
    if (pretty) todayBsEl.textContent = `Today: ${pretty}`;
  }

  const [buildings, shops, allTx, expenses] = await Promise.all([
    db.buildings.where('is_active').equals(1).count(),
    db.shops.count(),
    db.transactions.toArray(),
    db.expenses.toArray()
  ]);

  // Populate Dashboard filter dropdowns from recorded dates + today
  if (dashFilterValueEl) {
    if (dashFilterMode === 'all') {
      dashFilterValueEl.style.display = 'none';
    } else {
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

      dashFilterValueEl.style.display = '';
      if (dashFilterMode === 'fy') {
        const list = Array.from(fySet).sort((a, b) => b.localeCompare(a));
        if (!dashFilterValue || !list.includes(dashFilterValue)) dashFilterValue = list[0] || '';
        dashFilterValueEl.innerHTML = list.map((fy) => `<option value="${fy}" ${dashFilterValue === fy ? 'selected' : ''}>FY ${fy}</option>`).join('');
      } else {
        const list = Array.from(monthMap.entries()).sort((a, b) => b[0].localeCompare(a[0]));
        if (!dashFilterValue || !monthMap.has(dashFilterValue)) dashFilterValue = list[0]?.[0] || '';
        dashFilterValueEl.innerHTML = list.map(([key, label]) => `<option value="${key}" ${dashFilterValue === key ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('');
      }
    }
  }

  let rentCollectedPaisa = 0;
  for (const tx of allTx) {
    if (tx.status === 'reversed') continue;
    if (tx.tx_type === 'rent_payment' && matchesDashFilter(tx.tx_date_ad)) {
      rentCollectedPaisa += Number(tx.amount_paisa || 0);
    }
  }

  let paidExpensesPaisa = 0;
  for (const ex of expenses) {
    if (ex.status === 'paid' && matchesDashFilter(ex.expense_date_ad)) {
      paidExpensesPaisa += Number(ex.amount_paisa || 0);
    }
  }

  statBuildings.textContent = buildings;
  statShops.textContent = shops;
  statCollected.textContent = formatNPR(rentCollectedPaisa);
  statExpenses.textContent = formatNPR(paidExpensesPaisa);

  const storage = await checkStorageStatus();
  storageInfo.textContent =
    `Local storage used: ${storage.usageMB} MB (Quota: ${storage.quotaMB} MB) · Persistent: ${storage.persisted ? 'Yes' : 'Not granted'}`;

  const lastBackup = await db.app_settings.get('last_backup_at');
  if (lastBackup && lastBackup.value) {
    backupStatus.textContent = `Last backup: ${new Date(lastBackup.value).toLocaleString()}`;
    backupStatus.className = 'badge badge-ok';
  } else {
    backupStatus.textContent = 'No backup yet';
    backupStatus.className = 'badge badge-warn';
  }
}

async function boot() {
  try {
    await db.open();
    await initializeDatabase();

    const savedTheme = await db.app_settings.get('theme');
    applyTheme(savedTheme ? savedTheme.value : 'dark');

    const pinEnabled = await refreshPinUI();
    if (pinEnabled && pinLockScreen) {
      pinLockScreen.style.display = 'flex';
    }

    dbStatusBadge.textContent = 'Local DB Ready';
    dbStatusBadge.className = 'badge badge-ok';

    await refreshDashboard();
    await refreshSyncUI();
    await initPropertiesModule(propertiesView, refreshDashboard);
    await initTenantsModule(tenantsView, refreshDashboard);
    await initCollectModule(collectView, refreshDashboard);
    await initUtilitiesModule(utilitiesView, refreshDashboard);
    await initFinanceModule(financeView, refreshDashboard);
    await initReportsModule(reportsView);

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch((err) => {
        console.warn('Service worker registration failed:', err);
      });
    }
  } catch (err) {
    dbStatusBadge.textContent = 'DB Error';
    dbStatusBadge.className = 'badge badge-warn';
    storageInfo.textContent = 'Failed to initialize IndexedDB: ' + err.message;
  }
}

boot();