// js/db.js — Local IndexedDB schema (Dexie.js)
export const db = new Dexie('IDCRentDB');

// v1 — Phase 1 tables
db.version(1).stores({
  organizations: 'id, name, created_at',
  owners: 'id, organization_id, name, phone, is_active',
  ownership_shares: 'id, building_id, owner_id',
  locations: 'id, organization_id, name, city, district',
  buildings: 'id, organization_id, location_id, code, name, is_active',
  floors: 'id, building_id, floor_number, name',
  shops: 'id, organization_id, building_id, floor_id, display_code, status',
  users: 'id, username, role, phone, email, is_active',
  app_settings: 'key',
  audit_logs: 'id, timestamp, entity_type, entity_id, action, actor_id',
  backup_history: 'id, timestamp, backup_type, status',
  sync_queue: 'id, status, created_at, entity_type, entity_id',
  media_blobs: 'id, entity_type, entity_id, created_at'
});

// v2 — Phase 2: Tenants, Agreements, Rent Periods & Immutable Transactions
db.version(2).stores({
  tenants: 'id, organization_id, name, business_name, phone, tenant_type, is_active',
  agreements: 'id, organization_id, tenant_id, shop_id, status, start_date_ad, end_date_ad',
  rent_periods: 'id, agreement_id, shop_id, tenant_id, period_label, due_date_ad, status',
  transactions: 'id, agreement_id, shop_id, tenant_id, tx_type, tx_date_ad, status, reversal_of_id'
});

// v3 — Phase 4: Utilities
db.version(3).stores({
  meters: 'id, shop_id, utility_type, meter_no, is_active',
  utility_tariffs: 'id, utility_type, effective_from_ad, is_active',
  meter_readings: 'id, meter_id, shop_id, utility_type, reading_date_ad, status'
});

// v4 — Phase 5: Expenses, Contractors & Owner Distributions
db.version(4).stores({
  expenses: 'id, building_id, category, expense_date_ad, status, contractor_id',
  contractors: 'id, name, specialty, phone, is_active',
  owner_distributions: 'id, owner_id, building_id, dist_date_ad, dist_type'
});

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

// Atomic receipt number generator (prevents duplicate IDC-XXXX numbers)
export async function getNextReceiptNumber() {
  return db.transaction('rw', db.app_settings, async () => {
    const setting = await db.app_settings.get('receipt_seq');
    const next = setting ? Number(setting.value) + 1 : 1001;
    await db.app_settings.put({ key: 'receipt_seq', value: next });
    return `IDC-${next}`;
  });
}

export function nprToPaisa(nprInput) {
  const cleaned = String(nprInput ?? '0').replace(/,/g, '').trim();
  const num = Number(cleaned);
  if (Number.isNaN(num)) return 0;
  return Math.round(num * 100);
}

export function formatNPR(paisa) {
  const npr = (Number(paisa || 0) / 100);
  const formatted = npr.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return `NPR ${formatted}`;
}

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