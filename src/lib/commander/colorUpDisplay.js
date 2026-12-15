/**
 * Color-Up Chip Display Helper
 *
 * Maps standard casino chip denominations to colors and inspects upcoming
 * break levels or blind jumps to describe the next chip race-off.
 */

export const CHIP_COLOR_MAP = Object.freeze({
  25: Object.freeze({ value: 25, name: 'Green', hex: '#1054AE' }),
  100: Object.freeze({ value: 100, name: 'Black', hex: '#1E293B' }),
  500: Object.freeze({ value: 500, name: 'Purple', hex: '#1054AE' }),
  1000: Object.freeze({ value: 1000, name: 'Yellow', hex: '#1054AE' }),
  5000: Object.freeze({ value: 5000, name: 'Orange', hex: '#EA580C' }),
  25000: Object.freeze({ value: 25000, name: 'Blue', hex: '#2563EB' }),
  100000: Object.freeze({ value: 100000, name: 'White', hex: '#E2E8F0' }),
});

const ORDERED_DENOMS = [25, 100, 500, 1000, 5000, 25000, 100000];

function parseStructure(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return [];
    }
  }
  return [];
}

function lookupChipMeta(chipValue) {
  const n = Number(chipValue);
  if (CHIP_COLOR_MAP[n]) return CHIP_COLOR_MAP[n];
  return {
    value: n,
    name: 'Standard',
    hex: '#9FB3C8',
  };
}

function formatChipLabel(chipValue, colorName) {
  const formattedVal = Number(chipValue).toLocaleString('en-US');
  return `Racing Off ${colorName} ${formattedVal} Chips`;
}

function smallestNeededDenomForRow(row) {
  if (!row || row.is_break) return null;
  const nums = [
    Number(row.small_blind ?? row.smallBlind ?? 0),
    Number(row.big_blind ?? row.bigBlind ?? 0),
    Number(row.ante ?? 0),
  ].filter((v) => Number.isFinite(v) && v > 0);
  if (nums.length === 0) return null;

  for (let i = ORDERED_DENOMS.length - 1; i >= 0; i -= 1) {
    const denom = ORDERED_DENOMS[i];
    if (nums.every((v) => v % denom === 0)) {
      return denom;
    }
  }
  return ORDERED_DENOMS[0];
}

function parseColorUpValueFromRow(row) {
  if (!row || typeof row !== 'object') return null;
  const direct = Number(row.color_up ?? row.colorUp ?? 0);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const label = String(row.label || '');
  if (/color[\s-]*up|race\s*off/i.test(label)) {
    const m = label.replace(/,/g, '').match(/\b(25|100|500|1000|5000|25000|100000)\b/);
    if (m) return Number(m[1]);
  }
  return null;
}

export function describeNextColorUp(blindStructure, currentLevelIndex = 0) {
  const rows = parseStructure(blindStructure);
  if (rows.length === 0) return null;

  const startIdx = Math.max(0, Math.min(rows.length - 1, Math.floor(Number(currentLevelIndex) || 0)));

  // 1. Prefer explicit upcoming color-up break rows
  for (let i = startIdx; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || !row.is_break) continue;
    const explicitVal = parseColorUpValueFromRow(row);
    if (explicitVal) {
      const meta = lookupChipMeta(explicitVal);
      return {
        chipValue: explicitVal,
        colorName: meta.name,
        colorHex: meta.hex,
        atLevelIndex: i,
        levelsAway: i - startIdx,
        label: formatChipLabel(explicitVal, meta.name),
      };
    }
  }

  // 2. Otherwise infer from blind jumps where the smallest needed denomination permanently rises
  let currentDenom = null;
  for (let i = startIdx; i >= 0; i -= 1) {
    const d = smallestNeededDenomForRow(rows[i]);
    if (d !== null) {
      currentDenom = d;
      break;
    }
  }
  if (currentDenom === null) {
    for (let i = startIdx; i < rows.length; i += 1) {
      const d = smallestNeededDenomForRow(rows[i]);
      if (d !== null) {
        currentDenom = d;
        break;
      }
    }
  }
  if (currentDenom === null) return null;

  for (let i = startIdx + 1; i < rows.length; i += 1) {
    const d = smallestNeededDenomForRow(rows[i]);
    if (d === null || d <= currentDenom) continue;

    // Confirm no later playing level drops back to requiring currentDenom
    let dropsBack = false;
    for (let j = i + 1; j < rows.length; j += 1) {
      const laterD = smallestNeededDenomForRow(rows[j]);
      if (laterD !== null && laterD <= currentDenom) {
        dropsBack = true;
        break;
      }
    }
    if (!dropsBack) {
      const meta = lookupChipMeta(currentDenom);
      // If the row right before i is a break, point to that break
      const targetIdx = (i - 1 > startIdx && rows[i - 1]?.is_break) ? i - 1 : i;
      return {
        chipValue: currentDenom,
        colorName: meta.name,
        colorHex: meta.hex,
        atLevelIndex: targetIdx,
        levelsAway: targetIdx - startIdx,
        label: formatChipLabel(currentDenom, meta.name),
      };
    }
  }

  return null;
}
