// @ts-check
import { csvEscape } from './csvSafe';

/**
 * @param {unknown} rawYear
 * @returns {number}
 */
export function resolveCalendarTaxYear(rawYear) {
  const n = Number(rawYear);
  if (Number.isInteger(n) && n >= 2000 && n <= 2100) return n;
  return new Date().getUTCFullYear();
}

/**
 * Pure browser + server CSV builder for IRS Form 1099-MISC promotional recipients.
 *
 * @param {{
 *   year?: unknown,
 *   payerName?: string | null,
 *   payerEin?: string | null,
 *   recipients?: Array<Record<string, any>>,
 *   reportableOnly?: boolean,
 * } | null | undefined} params
 * @returns {string}
 */
export function buildVenue1099MiscCsv(params) {
  const year = resolveCalendarTaxYear(params?.year);
  const payerName = String(params?.payerName || '');
  const payerEin = String(params?.payerEin || '');
  const list = (Array.isArray(params?.recipients) ? params.recipients : []).filter((r) =>
    params?.reportableOnly === false ? true : Boolean(r?.requires_1099_misc),
  );

  /** @type {Array<Array<unknown>>} */
  const rows = [
    [
      'Tax Year',
      'Payer Name',
      'Payer EIN',
      'Member Number',
      'Recipient Legal Name',
      'W-9 TIN Status',
      'TIN Last 4',
      'Box 3 Other Income / Prizes (USD)',
      'High Hands (USD)',
      'Splash Pots (USD)',
      'Bad Beat Shares (USD)',
      'Hot Seats (USD)',
      'Drawings (USD)',
      'Mystery Draws (USD)',
      'Zero-Buy-In Freerolls (USD)',
      'Other Promotions (USD)',
      'Payout Count',
      'RG Marketing Compliance',
      'Contact Email',
      'Contact Phone',
    ],
  ];

  for (const r of list) {
    const bd = r?.breakdown || {};
    rows.push([
      year,
      payerName,
      payerEin,
      r?.member_number || '',
      r?.player_name || '',
      r?.tin_on_file ? 'Verified v1: Encrypted' : 'Missing W-9',
      r?.tin_last4 ? `***-**-${r.tin_last4}` : '',
      Number(r?.ytd_usd || 0).toFixed(2),
      Number(bd.high_hand_usd || 0).toFixed(2),
      Number(bd.splash_pot_usd || 0).toFixed(2),
      Number(bd.bad_beat_usd || 0).toFixed(2),
      Number(bd.hot_seat_usd || 0).toFixed(2),
      Number(bd.drawing_usd || 0).toFixed(2),
      Number(bd.mystery_draw_usd || 0).toFixed(2),
      Number(bd.freeroll_usd || 0).toFixed(2),
      Number(bd.other_promo_usd || 0).toFixed(2),
      Number(r?.payout_count || 0),
      r?.rg_self_excluded ? 'DO NOT MARKET - RG SELF-EXCLUDED' : 'Eligible',
      r?.rg_self_excluded ? '[REDACTED - RG SELF-EXCLUSION]' : (r?.contact_email || ''),
      r?.rg_self_excluded ? '[REDACTED - RG SELF-EXCLUSION]' : (r?.contact_phone || ''),
    ]);
  }

  return rows.map((row) => row.map(csvEscape).join(',')).join('\r\n') + '\r\n';
}
