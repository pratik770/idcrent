import { db, initializeDatabase, checkStorageStatus } from './db.js';

const themeBtn = document.getElementById('theme-toggle');
const dbStatusBadge = document.getElementById('db-status');
const storageInfo = document.getElementById('storage-info');
const backupStatus = document.getElementById('backup-status');

const statBuildings = document.getElementById('stat-buildings');
const statShops = document.getElementById('stat-shops');
const statOwners = document.getElementById('stat-owners');
const statUsers = document.getElementById('stat-users');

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

async function refreshDashboard() {
  const [buildings, shops, owners, users] = await Promise.all([
    db.buildings.count(),
    db.shops.count(),
    db.owners.count(),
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