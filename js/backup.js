// js/backup.js — Encrypted Local Backup & Restore (P0 Hardened)
import { db, generateId } from './db.js';

const BACKUP_FORMAT_VERSION = 1;
const MIN_PASSPHRASE_LENGTH = 8;
const PBKDF2_ITERATIONS = 100000;

function bufToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBuf(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function deriveKey(passphrase, salt) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256'
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function exportEncryptedBackup(passphrase) {
  if (!passphrase || passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Please enter a backup passphrase (at least ${MIN_PASSPHRASE_LENGTH} characters).`);
  }

  const tables = {};
  for (const table of db.tables) {
    tables[table.name] = await table.toArray();
  }

  const payload = {
    app: 'IDCRent',
    format_version: BACKUP_FORMAT_VERSION,
    db_version: db.verno,
    exported_at: new Date().toISOString(),
    tables
  };

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt);
  const encoded = new TextEncoder().encode(JSON.stringify(payload));

  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoded
  );

  const envelope = {
    idcrent_backup: true,
    encrypted: true,
    format_version: BACKUP_FORMAT_VERSION,
    created_at: payload.exported_at,
    salt: bufToBase64(salt),
    iv: bufToBase64(iv),
    data: bufToBase64(ciphertext)
  };

  const dateTag = payload.exported_at.slice(0, 10);
  const filename = `idcrent-backup-${dateTag}.json`;
  const blob = new Blob([JSON.stringify(envelope)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  const timestamp = payload.exported_at;
  await db.app_settings.put({ key: 'last_backup_at', value: timestamp });
  await db.backup_history.add({
    id: generateId(),
    timestamp,
    backup_type: 'full_encrypted',
    status: 'completed'
  });

  return { filename, timestamp, tableCount: Object.keys(tables).length };
}

export async function restoreEncryptedBackup(file, passphrase) {
  if (!file) throw new Error('Please choose a backup .json file.');
  if (!passphrase) throw new Error('Please enter the passphrase used for this backup.');

  const text = await file.text();
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch {
    throw new Error('Selected file is not valid JSON.');
  }

  if (!envelope.idcrent_backup || !envelope.encrypted) {
    throw new Error('This file does not appear to be an encrypted IDCRent backup.');
  }

  if (envelope.format_version !== undefined && envelope.format_version > BACKUP_FORMAT_VERSION) {
    throw new Error(`Backup format v${envelope.format_version} is newer than this app supports (v${BACKUP_FORMAT_VERSION}).`);
  }

  const salt = new Uint8Array(base64ToBuf(envelope.salt));
  const iv = new Uint8Array(base64ToBuf(envelope.iv));
  const ciphertext = base64ToBuf(envelope.data);
  const key = await deriveKey(passphrase, salt);

  let decrypted;
  try {
    decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      ciphertext
    );
  } catch {
    throw new Error('Wrong passphrase or corrupted backup file.');
  }

  const payload = JSON.parse(new TextDecoder().decode(decrypted));
  if (!payload.tables || typeof payload.tables !== 'object') {
    throw new Error('Backup payload is missing table data.');
  }

  if (payload.app && payload.app !== 'IDCRent') {
    throw new Error('This backup does not belong to IDCRent.');
  }

  if (payload.db_version !== undefined && Number(payload.db_version) > db.verno) {
    throw new Error(`Backup DB schema v${payload.db_version} is newer than this app (v${db.verno}). Update the app first.`);
  }

  const tableNames = Object.keys(payload.tables).filter((name) =>
    db.tables.some((t) => t.name === name)
  );

  if (tableNames.length === 0) {
    throw new Error('No compatible tables found inside this backup.');
  }

  await db.transaction('rw', tableNames.map((n) => db.table(n)), async () => {
    for (const name of tableNames) {
      const table = db.table(name);
      await table.clear();
      const rows = payload.tables[name];
      if (Array.isArray(rows) && rows.length > 0) {
        await table.bulkPut(rows);
      }
    }
  });

  return {
    exported_at: payload.exported_at,
    restoredTables: tableNames.length
  };
}