// js/db.js — Local IndexedDB schema (Dexie.js)
export const db = new Dexie('IDCRentDB');

db.version(1).stores({
  // Organization & Ownership
  organizations: 'id, name, created_at',
  owners: 'id, organization_id, name, phone, is_active',
  ownership_shares: 'id, building_id, owner_id',

  // Property Hierarchy
  locations: 'id, organization_id, name, city, district',
  buildings: 'id, organization_id, location_id, code, name, is_active',
  floors: 'id, building_id, floor_number, name',
  shops: 'id, organization_id, building_id, floor_id, display_code, status',

  // Users & System
  users: 'id, username, role, phone, email, is_active',
  app_settings: 'key',
  audit_logs: 'id, timestamp, entity_type, entity_id, action, actor_id',
  backup_history: 'id, timestamp, backup_type, status',
  sync_queue: 'id, status, created_at, entity_type, entity_id',
  media_blobs: 'id, entity_type, entity_id, created_at'
});

// Helper: Generate permanent UUIDv4
export function generateId() {
  if (crypto && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// Helper: Request persistent storage on supported browsers
export async function checkStorageStatus() {
  const result = {
    persisted: false,
    usageMB: '0.00',
    quotaMB: 'Unknown'
  };

  if (navigator.storage && navigator.storage.persisted) {
    result.persisted = await navigator.storage.persisted();
    if (!result.persisted && navigator.storage.persist) {
      result.persisted = await navigator.storage.persist();
    }
  }

  if (navigator.storage && navigator.storage.estimate) {
    const est = await navigator.storage.estimate();
    if (est.usage) result.usageMB = (est.usage / (1024 * 1024)).toFixed(2);
    if (est.quota) result.quotaMB = (est.quota / (1024 * 1024)).toFixed(0);
  }

  return result;
}

// Ensure default settings exist on first launch
export async function initializeDatabase() {
  const orgNameSetting = await db.app_settings.get('app_name');
  if (!orgNameSetting) {
    await db.app_settings.bulkPut([
      { key: 'app_name', value: 'IDCRent' },
      { key: 'theme', value: 'dark' },
      { key: 'calendar_primary', value: 'BS' },
      { key: 'currency', value: 'NPR' },
      { key: 'last_backup_at', value: null }
    ]);
  }
}