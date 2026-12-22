// js/bspicker.js — Reusable Dual AD / Bikram Sambat (BS) Date Picker Helper
import { adToBsString, bsToAdString } from './bsdate.js';

const BS_MONTHS = [
  'Baisakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin',
  'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'
];

function pad2(n) {
  return String(n).padStart(2, '0');
}

function parseBs(bsStr) {
  if (!bsStr) return null;
  const parts = bsStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return null;
  return { year: parts[0], month: parts[1], day: parts[2] };
}

/**
 * Enhances every <input type="date" data-bs-picker> inside `root`
 * with a live BS badge and a toggleable BS Year / Month / Day selector.
 */
export function enhanceBsDatePickers(root = document) {
  const inputs = root.querySelectorAll('input[type="date"][data-bs-picker]');
  inputs.forEach((input) => {
    if (input.dataset.bsEnhanced === '1') return;
    input.dataset.bsEnhanced = '1';

    const wrap = document.createElement('div');
    wrap.className = 'bs-picker-wrap';
    wrap.style.cssText = 'display:flex; flex-direction:column; gap:6px; margin-top:4px;';

    const bar = document.createElement('div');
    bar.style.cssText = 'display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:0.78rem;';

    const badge = document.createElement('span');
    badge.className = 'muted';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'btn btn-sm';
    toggleBtn.textContent = 'Use BS Calendar';
    toggleBtn.style.cssText = 'padding:2px 8px; font-size:0.75rem;';

    bar.appendChild(badge);
    bar.appendChild(toggleBtn);

    const bsPanel = document.createElement('div');
    bsPanel.style.cssText = 'display:none; gap:6px; align-items:center;';

    const ySel = document.createElement('select');
    const mSel = document.createElement('select');
    const dSel = document.createElement('select');

    for (let y = 2075; y <= 2095; y++) {
      const opt = document.createElement('option');
      opt.value = String(y);
      opt.textContent = `${y}`;
      ySel.appendChild(opt);
    }
    BS_MONTHS.forEach((name, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx + 1);
      opt.textContent = name;
      mSel.appendChild(opt);
    });
    for (let d = 1; d <= 32; d++) {
      const opt = document.createElement('option');
      opt.value = String(d);
      opt.textContent = String(d);
      dSel.appendChild(opt);
    }

    ySel.style.flex = '1 1 70px';
    mSel.style.flex = '1.5 1 100px';
    dSel.style.flex = '0.8 1 55px';

    bsPanel.appendChild(ySel);
    bsPanel.appendChild(mSel);
    bsPanel.appendChild(dSel);

    const syncFromAd = () => {
      const bs = adToBsString(input.value);
      const parsed = parseBs(bs);
      if (parsed) {
        badge.textContent = `BS: ${BS_MONTHS[parsed.month - 1]} ${parsed.day}, ${parsed.year}`;
        ySel.value = String(parsed.year);
        mSel.value = String(parsed.month);
        dSel.value = String(parsed.day);
      } else {
        badge.textContent = 'BS: —';
      }
    };

    const syncFromBs = () => {
      const bsCandidate = `${ySel.value}-${pad2(mSel.value)}-${pad2(dSel.value)}`;
      const ad = bsToAdString(bsCandidate);
      if (ad) {
        input.value = ad;
        badge.textContent = `BS: ${BS_MONTHS[Number(mSel.value) - 1]} ${dSel.value}, ${ySel.value} (${ad})`;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        badge.textContent = 'Invalid BS day for selected month';
      }
    };

    ySel.addEventListener('change', syncFromBs);
    mSel.addEventListener('change', syncFromBs);
    dSel.addEventListener('change', syncFromBs);
    input.addEventListener('change', syncFromAd);

    toggleBtn.addEventListener('click', () => {
      const showingBs = bsPanel.style.display !== 'none';
      bsPanel.style.display = showingBs ? 'none' : 'flex';
      toggleBtn.textContent = showingBs ? 'Use BS Calendar' : 'Hide BS Calendar';
    });

    input.insertAdjacentElement('afterend', wrap);
    wrap.appendChild(bar);
    wrap.appendChild(bsPanel);
    syncFromAd();
  });
}