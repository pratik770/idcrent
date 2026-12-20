import { db, initializeDatabase, checkStorageStatus } from './db.js';
import { initPropertiesModule, renderProperties } from './properties.js';
import { initTenantsModule, renderTenants } from './tenants.js';
import { initCollectModule, renderCollect } from './collect.js';
import { initUtilitiesModule, renderUtilities } from './utilities.js';
import { exportEncryptedBackup, restoreEncryptedBackup } from './backup.js';

const themeBtn = document.getElementById('theme-toggle');
const dbStatusBadge = document.getElementById('db-status');
const storageInfo = document.getElementById('storage-info');
const backupStatus = document.getElementById('backup-status');
const updateBtn = document.getElementById('check-update-btn');

const statBuildings = document.getElementById('stat-buildings');
const statShops = document.getElementById('stat-shops');
const statOwners = document.getElementById('stat-owners');
const statUsers = document.getElementById('stat-users');

const propertiesView = document.getElementById('view-properties');
const tenantsView = document.getElementById('view-tenants');
const collectView = document.getElementById('view-collect');
const utilitiesView = document.getElementById('view-utilities');

// Backup & Restore UI
const exportBtn = document.getElementById('export-backup-btn');
const backupPass = document.getElementById('backup-passphrase');
const backupFeedback = document.getElementById('backup-feedback');
const restoreBtn = document.getElementById('restore-backup-btn');
const restoreFile = document.getElementById('restore-file');
const restorePass = document.getElementById('restore-passphrase');
const restoreFeedback = document.getElementById('restore-feedback');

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

// Bottom Navigation Switching
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const target = btn.dataset.view;
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    document.getElementById(`view-${target}`).classList.add('active');
    if (target === 'properties') await renderProperties(propertiesView);
    if (target === 'tenants') await renderTenants(tenantsView);
    if (target === 'collect') await renderCollect(collectView);
    if (target === 'utilities') await renderUtilities(utilitiesView);
    if (target === 'dashboard') await refreshDashboard();
  });
});

// Export Encrypted Backup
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

// Restore Encrypted Backup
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
    } catch (err) {
      restoreFeedback.textContent = `Error: ${err.message}`;
    }
  });
}

// Manual Service Worker Update Check
if (updateBtn) {
  updateBtn.addEventListener('click', async () => {
    if (!('serviceWorker' in navigator)) return;
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg) {
      await reg.update();
      updateBtn.textContent = 'Update checked — reloading...';
      setTimeout(() => location.reload(), 600);
    }
  });
}

async function refreshDashboard() {
  const [buildings, shops, owners, users] = await Promise.all([
    db.buildings.where('is_active').equals(1).count(),
    db.shops.count(),
    db.owners.where('is_active').equals(1).count(),
    db.users.count()
  ]);

  statBuildings.textContent = buildings;
  statShops.textContent = shops;
  statOwners.textContent = owners;
  statUsers.textContent = users;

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