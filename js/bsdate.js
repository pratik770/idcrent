// js/bsdate.js — Verified offline-capable BS <-> AD date conversion
import DateConverter from 'https://cdn.jsdelivr.net/npm/@remotemerge/nepali-date-converter@1.2.7/+esm';

const BS_MONTHS = [
  'Baisakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin',
  'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'
];

function pad(n) {
  return String(n).padStart(2, '0');
}

export function adToBsString(adDateStr) {
  if (!adDateStr) return '';
  try {
    const { year, month, date } = new DateConverter(adDateStr).toBs();
    return `${year}-${pad(month)}-${pad(date)}`;
  } catch {
    return '';
  }
}

export function adToBsPretty(adDateStr) {
  if (!adDateStr) return '';
  try {
    const { year, month, date, day } = new DateConverter(adDateStr).toBs();
    return `${day}, ${date} ${BS_MONTHS[month - 1]} ${year} BS`;
  } catch {
    return '';
  }
}

export function bsToAdString(bsDateStr) {
  if (!bsDateStr) return '';
  try {
    const { year, month, date } = new DateConverter(bsDateStr).toAd();
    return `${year}-${pad(month)}-${pad(date)}`;
  } catch {
    return '';
  }
}

export function getTodayADNepal() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kathmandu',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

export function getTodayBSPretty() {
  return adToBsPretty(getTodayADNepal());
}