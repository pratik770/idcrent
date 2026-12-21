// js/sync.js — P2 JSON Delta Export/Import & Last-Write-Wins Merge (Note 8 Server Ready)
import { db, getDeviceId, generateId } from './db.js';
import { getTodayADNepal } from './bsdate.js';

export const SYNC_TABLES = [
  'ownership_shares',
  'buildings',
  'shops',
  'tenants',
  'agreements',
  'rent_periods',
  'transactions',
  'meters',
  'meter_readings',
  'expenses',
  'owner_distributions',
  'cash_handovers'
];

function nowISO() {
  return new Date().toISOString();
}

export async function exportSyncDelta() {
  const deviceId = await getDeviceId();
  const lastSyncSetting = await db.app_settings.get('last_sync_at');
  const since = lastSyncSetting?.value || null;
  const exportedAt = nowISO();

  const tables = {};
  let totalRecords = 0;

  for (const name of SYNC_TABLES) {
    if (!db[name]) continue;
    const rows = await db[name].toArray();
    const changed = since
      ? rows.filter((r) => (r.updated_at || r.created_at || '') > since)
      : rows;
    tables[name] = changed;
    totalRecords += changed.length;
  }

  const payload = {
    schema: 'idcrent-delta-v1',
    device_id: deviceId,
    since,
    exported_at: exportedAt,
    total_records: totalRecords,
    tables
  };

  const filename = `idcrent-delta-${deviceId}-${getTodayADNepal()}.json`;
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  await db.app_settings.put({ key: 'last_sync_at', value: exportedAt });
  await db.audit_logs.add({
    id: generateId(),
    timestamp: exportedAt,
    entity_type: 'sync',
    entity_id: deviceId,
    action: 'export_delta',
    summary: `Exported ${totalRecords} changed record(s)${since ? ` since ${since}` : ' (full initial delta)'}`,
    actor_id: deviceId
  });

  return { filename, totalRecords, since, exportedAt };
}

export async function importSyncDelta(file) {
  const text = await file.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON file.');
  }

  if (payload?.schema !== 'idcrent-delta-v1' || !payload?.tables) {
    throw new Error('Unsupported file format. Expected an idcrent-delta-v1 JSON file.');
  }

  const deviceId = await getDeviceId();
  let added = 0;
  let updated = 0;
  let skipped = 0;

  await db.transaction('rw', SYNC_TABLES.map((t) => db[t]).filter(Boolean), async () => {
    for (const name of SYNC_TABLES) {
      const incoming = payload.tables[name];
      if (!Array.isArray(incoming) || incoming.length === 0 || !db[name]) continue;

      const existingRows = await db[name].toArray();
      const existingMap = new Map(existingRows.map((r) => [r.id, r]));
      const toPut = [];

      for (const rec of incoming) {
        if (!rec || !rec.id) continue;
        const local = existingMap.get(rec.id);
        if (!local) {
          toPut.push(rec);
          added += 1;
        } else {
          const incomingTime = rec.updated_at || rec.created_at || '';
          const localTime = local.updated_at || local.created_at || '';
          if (incomingTime > localTime) {
            toPut.push(rec);
            updated += 1;
          } else {
            skipped += 1;
          }
        }
      }

      if (toPut.length > 0) {
        await db[name].bulkPut(toPut);
      }
    }
  });

  const mergedAt = nowISO();
  await db.audit_logs.add({
    id: generateId(),
    timestamp: mergedAt,
    entity_type: 'sync',
    entity_id: payload.device_id || 'unknown',
    action: 'import_delta',
    summary: `Merged delta: ${added} added, ${updated} updated, ${skipped} kept local`,
    actor_id: deviceId
  });

  return { added, updated, skipped, sourceDevice: payload.device_id || 'unknown' };
}