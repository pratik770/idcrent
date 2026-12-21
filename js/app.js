import { db, initializeDatabase, checkStorageStatus, formatNPR } from './db.js';
import { initPropertiesModule, renderProperties } from './properties.js';
import { initTenantsModule, renderTenants } from './tenants.js';
import { initCollectModule, renderCollect } from './collect.js';
import { initUtilitiesModule, renderUtilities } from './utilities.js';
import { initFinanceModule, renderFinance } from './finance.js';
import { initReportsModule, renderReports } from './reports.js';
import { exportEncryptedBackup, restoreEncryptedBackup } from './backup.js';
import { getTodayBSPretty, getTodayADNepal, adToBsPretty, adToBsString, bsToAdString } from './bsdate.js';

const themeBtn = document.getElementById('theme-toggle');
const dbStatusBadge = document.getElementById('db-status');
const storageInfo = document.getElementById('storage-info');
const backupStatus = document.getElementById('backup-status');
const updateBtn = document.getElementById('check-update-btn');
const openOpsBtn = document.getElementById('open-ops-btn');
const openReportsBtn = document.getElementById('open-reports-btn');
const todayBsEl = document.getElementById('today-bs-date');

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

// Backup & Restore UI
const exportBtn = document.getElementById('export-backup-btn');
const backupPass = document.getElementById('backup-passphrase');
const backupFeedback = document.getElementById('backup-feedback');
const restoreBtn = document.getElementById('restore-backup-btn');
const restoreFile = document.getElementById('restore-file');
const restorePass = document.getElementById('restore-passphrase');
const restoreFeedback = document.getElementById('restore-feedback');

// Audit Log UI
const auditLogList = document.getElementById('audit-log-list');
const refreshAuditBtn = document.getElementById('refresh-audit-btn');

// BS <-> AD Converter UI
const convAdInput = document.getElementById('conv-ad-input');
const convBsInput = document.getElementById('conv-bs-input');
const convAdToBsBtn = document.getElementById('conv-ad-to-bs');
const convBsToAdBtn = document.getElementById('conv-bs-to-ad');
const convResult = document.getElementById('conv-result');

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

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

async function updateVersionBadge() {
  const verEl = document.getElementById('app-version-info');
  if (!verEl) return;

  // Read ?v=XX from the loaded styles.css link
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

  // Also check active Cache Storage name (e.g., idcrent-shell-v23)
  let swCache = 'none';
  if ('caches' in window) {
    try {
      const keys = await caches.keys();
      const match = keys.find((k) => k.startsWith('idcrent-shell-'));
      if (match) swCache = match.replace('idcrent-shell-', '');
    } catch (_) {}
  }

  verEl.textContent = `CSS Version: v${cssVer} · Cache: ${swCache}`;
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
    await renderAuditLogs();
  }
  if (target === 'dashboard') await refreshDashboard();
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

if (openOpsBtn) openOpsBtn.addEventListener('click', () => switchView('finance'));
if (openReportsBtn) openReportsBtn.addEventListener('click', () => switchView('reports'));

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

  let rentCollectedPaisa = 0;
  for (const tx of allTx) {
    if (tx.status === 'reversed') continue;
    if (tx.tx_type === 'rent_payment') {
      rentCollectedPaisa += Number(tx.amount_paisa || 0);
    }
  }

  let paidExpensesPaisa = 0;
  for (const ex of expenses) {
    if (ex.status === 'paid') paidExpensesPaisa += Number(ex.amount_paisa || 0);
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

    dbStatusBadge.textContent = 'Local DB Ready';
    dbStatusBadge.className = 'badge badge-ok';

    await refreshDashboard();
    await initPropertiesModule(propertiesView, refreshDashboard);
    await initTenantsModule(tenantsView, refreshDashboard);
    await initCollectModule(collectView, refreshDashboard);
    await initUtilitiesModule(utilitiesView, refreshDashboard);
    await initFinanceModule(financeView, refreshDashboard);
    await initReportsModule(reportsView);

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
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