/** Small helpers the Cashier page and its actions share. Everything heavy stays behind a lazy import. */
import { extractErrorMessage as apiMessage } from '../../../lib/commander/apiShape';

export const loadResilientWrite = () => import('../../../lib/commander/resilientWrite');

export const loadCashierUtils = () => import('./cashierUtils');

export function extractErrorMessage(payload, fallback = 'Transaction Failed') {
  return typeof payload === 'string' ? payload.trim() || fallback : apiMessage(payload, fallback);
}

/** This page is the practice cashier (practiceWall.js): an imaginary room, and nothing leaves the tab. */
export const practiceOn = () => typeof window !== 'undefined' && Boolean(window.__cashierPractice);

/** True, with a line on the practice bar, when a key would open a screen of the real room: practice stays put. */
export const staysInPractice = () => practiceOn() && window.__cashierPractice.outside();

export const CAGE_OPERATION_LABELS = { cash_out: 'Cash-Out', chip_fill: 'Chip Fill', table_credit: 'Table Credit' };

export function generateCashierUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return '00000000-0000-4000-8000-000000000000'.replace(/[0]/g, () => Math.floor(Math.random() * 16).toString(16));
}

export function formatCurrency(amount) {
  const num = Number(amount);
  const n = Number.isFinite(num) ? Math.round((num + Number.EPSILON) * 100) / 100 : 0;
  const abs = Math.abs(n);
  const formatted = abs.toLocaleString(undefined, {
    minimumFractionDigits: Number.isInteger(abs) ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return n < 0 ? `-$${formatted}` : `$${formatted}`;
}

export const MEMBERSHIP_QUOTE_FAILED = 'Could Not Load Membership Price';

export const DEFAULT_TIME_DURATIONS = [
  { label: '1 Hour', minutes: 60 },
  { label: '2 Hours', minutes: 120 },
  { label: '3 Hours', minutes: 180 },
  { label: '4 Hours', minutes: 240 },
  { label: '5 Hr Pack', minutes: 300 },
  { label: '20 Hr Pack', minutes: 1200 },
];

export function buildStaffOverrideHeaders(staff) {
  const headers = { 'Content-Type': 'application/json' };
  if (staff && typeof staff === 'object' && staff.sig) {
    headers['x-staff-override'] = JSON.stringify(staff);
  }
  return headers;
}
