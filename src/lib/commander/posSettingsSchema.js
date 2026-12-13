/**
 * Shared Casino POS & Thermal Print Settings Schema (Client + Server)
 *
 * Pure, dependency-free validator/normalizer shared by:
 *  - `pages/api/settings.js` (Supabase `commander_venue_settings.desk_customization.tc_config.pos_print_settings`)
 *  - `src/lib/commander/escposPrinter.js` (local workstation settings + venue profile hydration)
 */

export const VALID_TOURNAMENT_TEMPLATE_IDS = Object.freeze([
  'classic-casino',
  'championship-mspt',
  'modern-high-contrast',
]);

export const DEFAULT_TOURNAMENT_TEMPLATE_ID = 'classic-casino';
export const MAX_SAVED_VLAN_PRINTERS = 16;
export const MAX_LEGAL_COPY_CHARS = 280;

export function isStrictPrivateLanIpv4(value) {
  const raw = String(value || '').trim();
  if (!raw) return false;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (!m) return false;
  const octets = [];
  for (let i = 1; i <= 4; i += 1) {
    const part = m[i];
    if (part.length > 1 && part.startsWith('0')) return false;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
    octets.push(n);
  }
  const [a, b, c, d] = octets;
  if (a === 192 && b === 168) return d >= 1 && d <= 254;
  if (a === 10) {
    if (b === 0 && c === 0 && d === 0) return false;
    if (b === 255 && c === 255 && d === 255) return false;
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    if (b === 16 && c === 0 && d === 0) return false;
    if (b === 31 && c === 255 && d === 255) return false;
    return true;
  }
  return false;
}

function sanitizeLanIp(value) {
  const raw = String(value || '').trim();
  return isStrictPrivateLanIpv4(raw) ? raw : '';
}

function sanitizeLegalCopy(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LEGAL_COPY_CHARS);
}

export function sanitizeSavedVlanPrinters(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const ip = sanitizeLanIp(item);
    if (ip && !seen.has(ip)) {
      seen.add(ip);
      out.push(ip);
      if (out.length >= MAX_SAVED_VLAN_PRINTERS) break;
    }
  }
  return out;
}

export function normalizeVenuePosPrintSettings(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const tpl = String(src.tournamentTemplate || '').trim();
  return {
    tournamentTemplate: VALID_TOURNAMENT_TEMPLATE_IDS.includes(tpl) ? tpl : DEFAULT_TOURNAMENT_TEMPLATE_ID,
    paperWidth: src.paperWidth === '58mm' ? '58mm' : '80mm',
    density: src.density === 'dark' || src.density === 'extra-dark' ? src.density : 'normal',
    receiptLang: src.receiptLang === 'en' || src.receiptLang === 'es' ? src.receiptLang : 'auto',
    dualCopyTournament: Boolean(src.dualCopyTournament),
    dualCopyCashier: Boolean(src.dualCopyCashier),
    cashDrawerKickCashier: Boolean(src.cashDrawerKickCashier),
    cutMode: src.cutMode === 'full' ? 'full' : 'partial',
    marginTrim: src.marginTrim === 'compact' ? 'compact' : 'standard',
    buzzerOnQueue: Boolean(src.buzzerOnQueue),
    show1dBarcode: Boolean(src.show1dBarcode),
    customDisclaimer: sanitizeLegalCopy(src.customDisclaimer),
    customMediaRelease: sanitizeLegalCopy(src.customMediaRelease),
    failoverHost: sanitizeLanIp(src.failoverHost),
    savedVlanPrinters: sanitizeSavedVlanPrinters(src.savedVlanPrinters),
    rolePrinters: {
      cage: sanitizeLanIp(src.rolePrinters?.cage),
      tournament: sanitizeLanIp(src.rolePrinters?.tournament),
      floor: sanitizeLanIp(src.rolePrinters?.floor),
    },
    cloudPrntEnabled: Boolean(src.cloudPrntEnabled),
  };
}

export function validateVenuePosPrintSettings(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return 'POS Print Settings Must Be An Object';
  }
  if (raw.tournamentTemplate !== undefined && !VALID_TOURNAMENT_TEMPLATE_IDS.includes(String(raw.tournamentTemplate).trim())) {
    return 'Tournament Receipt Template Must Be Classic-Casino, Championship-Mspt, Or Modern-High-Contrast';
  }
  if (raw.paperWidth !== undefined && raw.paperWidth !== '80mm' && raw.paperWidth !== '58mm') {
    return 'Paper Width Must Be 80mm Or 58mm';
  }
  if (raw.density !== undefined && !['normal', 'dark', 'extra-dark'].includes(raw.density)) {
    return 'Print Darkness Must Be Normal, Dark, Or Extra-Dark';
  }
  if (raw.receiptLang !== undefined && !['auto', 'en', 'es'].includes(raw.receiptLang)) {
    return 'Receipt Language Must Be Auto, En, Or Es';
  }
  if (raw.cutMode !== undefined && raw.cutMode !== 'partial' && raw.cutMode !== 'full') {
    return 'Cut Mode Must Be Partial Or Full';
  }
  if (raw.marginTrim !== undefined && raw.marginTrim !== 'standard' && raw.marginTrim !== 'compact') {
    return 'Margin Trim Must Be Standard Or Compact';
  }
  for (const [k, label] of [
    ['dualCopyTournament', 'Dual Copy Tournament'],
    ['dualCopyCashier', 'Dual Copy Cashier'],
    ['cashDrawerKickCashier', 'Cash Drawer Kick On Cashier'],
    ['buzzerOnQueue', 'Star Buzzer On Queue'],
    ['show1dBarcode', 'Show 1D Barcode'],
    ['cloudPrntEnabled', 'Star CloudPRNT'],
  ]) {
    if (raw[k] !== undefined && typeof raw[k] !== 'boolean') {
      return `${label} Must Be True Or False`;
    }
  }
  if (raw.failoverHost !== undefined && String(raw.failoverHost).trim() !== '' && !isStrictPrivateLanIpv4(raw.failoverHost)) {
    return 'Failover Printer Must Be A Valid Local Network IPv4 Address';
  }
  if (raw.savedVlanPrinters !== undefined) {
    if (!Array.isArray(raw.savedVlanPrinters) || raw.savedVlanPrinters.length > MAX_SAVED_VLAN_PRINTERS) {
      return `Saved VLAN Printers Must Be An Array Of Up To ${MAX_SAVED_VLAN_PRINTERS} IPv4 Addresses`;
    }
    for (const ip of raw.savedVlanPrinters) {
      if (!isStrictPrivateLanIpv4(ip)) {
        return 'Each Saved VLAN Printer Must Be A Valid Local Network IPv4 Address';
      }
    }
  }
  if (raw.rolePrinters !== undefined) {
    if (!raw.rolePrinters || typeof raw.rolePrinters !== 'object' || Array.isArray(raw.rolePrinters)) {
      return 'Desk Role Printers Must Be An Object';
    }
    for (const role of ['cage', 'tournament', 'floor']) {
      const val = raw.rolePrinters[role];
      if (val !== undefined && String(val).trim() !== '' && !isStrictPrivateLanIpv4(val)) {
        return `Desk Printer (${role}) Must Be A Valid Local Network IPv4 Address`;
      }
    }
  }
  if (raw.customDisclaimer !== undefined && (typeof raw.customDisclaimer !== 'string' || raw.customDisclaimer.length > MAX_LEGAL_COPY_CHARS)) {
    return `Custom Legal Disclaimer Must Be At Most ${MAX_LEGAL_COPY_CHARS} Characters`;
  }
  if (raw.customMediaRelease !== undefined && (typeof raw.customMediaRelease !== 'string' || raw.customMediaRelease.length > MAX_LEGAL_COPY_CHARS)) {
    return `Custom Media Release Must Be At Most ${MAX_LEGAL_COPY_CHARS} Characters`;
  }
  return null;
}
