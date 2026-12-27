/**
 * Turnkey Corporate & 501(c)(3) Charity Poker Night Mode + Sponsor TV Takeover (Phase 3 - Item #18)
 *
 * Implements:
 *   1. Strict `https://` Sponsor Logo URL validator with private-network / SSRF block
 *      and optional domain allowlist.
 *   2. IRS Publication 1771 Quid-Pro-Quo 501(c)(3) Charity Poker Split-Receipt Calculator
 *      separating tax-deductible charitable contribution cents from prize-pool and
 *      food/hospitality fair-market-value (FMV) cents, with automatic >$75 written
 *      quid-pro-quo disclosure text.
 *   3. Flat-Fee B2B Corporate Poker Night Invoice Summary (table rentals, dealer
 *      staffing, AV/TV sponsor takeover, catering, tax, and deposit balance).
 *
 * Rule 0: Zero U+2014 em-dashes anywhere.
 */
import { formatDateKey } from './businessDate';

function computeIsomorphicReceiptDigest12(input) {
  const nodeCrypto = typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function'
    ? process.getBuiltinModule('node:crypto')
    : null;
  if (nodeCrypto && typeof nodeCrypto.createHash === 'function') {
    return nodeCrypto.createHash('sha256').update(String(input), 'utf8').digest('hex').slice(0, 12).toUpperCase();
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const s = String(input);
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).slice(0, 12).toUpperCase();
}

export const IRS_QUID_PRO_QUO_DISCLOSURE_THRESHOLD_CENTS = 7500; // $75.00 per IRS Pub. 1771 / IRC Sec. 6115

const PRIVATE_HOST_RE = /^(?:localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?|\[?fe80:.*\]?|\[?fc00:.*\]?|\[?fd00:.*\]?)$/i;
const EIN_RE = /^\d{2}-?\d{7}$/;

function cleanText(raw, maxLen = 160) {
  return String(raw ?? '')
    .replace(/\u2014/g, '-')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function toNonNegCents(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n);
}

/**
 * Validate a sponsor logo URL enforcing `https://`, blocking private/loopback
 * hosts and embedded credentials, and optionally checking an `allowedHosts` list.
 */
export function validateSponsorLogoHttpsUrl(rawUrl, { allowedHosts = null } = {}) {
  if (rawUrl === null || rawUrl === undefined || String(rawUrl).trim() === '') {
    return { ok: true, url: null };
  }
  const str = String(rawUrl).trim();
  if (str.length > 1024) {
    return { ok: false, error: 'Sponsor Logo URL Exceeds 1024 Characters' };
  }

  let parsed;
  try {
    parsed = new URL(str);
  } catch {
    return { ok: false, error: 'Invalid Sponsor Logo URL Format' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Sponsor Logo URL Must Use HTTPS (https://)' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Sponsor Logo URL Cannot Contain Embedded Credentials' };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host
    || !host.includes('.')
    || PRIVATE_HOST_RE.test(host)
    || host.endsWith('.local')
    || host.endsWith('.internal')
  ) {
    return { ok: false, error: 'Sponsor Logo URL Must Reference A Public HTTPS Domain' };
  }

  if (Array.isArray(allowedHosts) && allowedHosts.length > 0) {
    const normalizedAllow = allowedHosts.map((h) => String(h || '').trim().toLowerCase()).filter(Boolean);
    const matchesAllow = normalizedAllow.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`),
    );
    if (!matchesAllow) {
      return { ok: false, error: 'Sponsor Logo Domain Is Not In Allowed HTTPS Host List' };
    }
  }

  return { ok: true, url: parsed.toString() };
}

/**
 * Compute an IRS Pub. 1771 compliant 501(c)(3) quid-pro-quo split donation receipt.
 */
export function computeCharity501c3SplitReceipt({
  grossPaymentCents,
  prizePoolAllocationCents = 0,
  hospitalityFairMarketValueCents = 0,
  donorName = '',
  donorEmail = null,
  charityName = '',
  charityEin = '',
  eventName = 'Charity Poker Night',
  eventDate = null,
  receiptNumber = null,
} = {}) {
  const grossCents = toNonNegCents(grossPaymentCents);
  if (grossCents <= 0) {
    return { ok: false, error: 'grossPaymentCents Must Be A Positive Integer Amount In Cents' };
  }

  const cleanDonor = cleanText(donorName, 120);
  if (!cleanDonor) {
    return { ok: false, error: 'Donor Name Is Required For 501(c)(3) Split Receipt' };
  }

  const cleanCharity = cleanText(charityName, 140);
  if (!cleanCharity) {
    return { ok: false, error: '501(c)(3) Organization Name Is Required' };
  }

  const rawEin = String(charityEin || '').trim();
  if (rawEin && !EIN_RE.test(rawEin)) {
    return { ok: false, error: 'Charity EIN Must Match XX-XXXXXXX Format' };
  }
  const formattedEin = rawEin
    ? (rawEin.includes('-') ? rawEin : `${rawEin.slice(0, 2)}-${rawEin.slice(2)}`)
    : null;

  const prizeCents = toNonNegCents(prizePoolAllocationCents);
  const hospitalityCents = toNonNegCents(hospitalityFairMarketValueCents);
  const goodsAndServicesCents = prizeCents + hospitalityCents;
  const deductibleCents = Math.max(0, grossCents - goodsAndServicesCents);
  const excessBenefitCents = Math.max(0, goodsAndServicesCents - grossCents);

  const quidProQuoDisclosureRequired =
    grossCents > IRS_QUID_PRO_QUO_DISCLOSURE_THRESHOLD_CENTS && goodsAndServicesCents > 0;

  const safeEventName = cleanText(eventName, 140) || 'Charity Poker Night';
  const safeDate = cleanText(eventDate || formatDateKey(new Date()), 32);

  const digest = computeIsomorphicReceiptDigest12(
    `${cleanCharity}|${formattedEin || ''}|${cleanDonor}|${grossCents}|${goodsAndServicesCents}|${safeDate}`
  );

  const resolvedReceiptNumber = cleanText(receiptNumber, 48) || `RCP-501C3-${digest}`;

  const disclosureText = goodsAndServicesCents > 0
    ? `IRS Pub. 1771 Quid-Pro-Quo Disclosure: The amount of your contribution that is deductible for federal income tax purposes is limited to the excess of money contributed ($${(grossCents / 100).toFixed(2)}) over the fair market value of goods, hospitality, and tournament prize-pool entry privileges provided by ${cleanCharity} ($${(goodsAndServicesCents / 100).toFixed(2)}). Estimated tax-deductible charitable contribution: $${(deductibleCents / 100).toFixed(2)}.`
    : `IRS Pub. 1771 Acknowlegment: No goods or services were provided by ${cleanCharity} in exchange for this contribution of $${(grossCents / 100).toFixed(2)}.`;

  return {
    ok: true,
    receipt: {
      receipt_number: resolvedReceiptNumber,
      donor_name: cleanDonor,
      donor_email: donorEmail ? cleanText(donorEmail, 160) : null,
      charity_name: cleanCharity,
      charity_ein: formattedEin,
      event_name: safeEventName,
      event_date: safeDate,
      gross_payment_cents: grossCents,
      prize_pool_value_cents: prizeCents,
      hospitality_fmv_cents: hospitalityCents,
      goods_and_services_value_cents: goodsAndServicesCents,
      tax_deductible_contribution_cents: deductibleCents,
      excess_benefit_cents: excessBenefitCents,
      quid_pro_quo_disclosure_required: quidProQuoDisclosureRequired,
      irs_pub_1771_disclosure: disclosureText,
      gross_payment_usd: grossCents / 100,
      goods_and_services_value_usd: goodsAndServicesCents / 100,
      tax_deductible_contribution_usd: deductibleCents / 100,
    },
  };
}

/**
 * Generate a flat-fee B2B Corporate Event Invoice Summary (zero pot rake).
 */
export function generateCorporateB2bInvoiceSummary({
  clientCompany = 'Corporate Sponsor',
  eventName = 'Corporate Poker Night',
  eventDate = null,
  tableCount = 4,
  hoursBooked = 4,
  flatTableHourRateCents = 15000,
  flatPackageFeeCents = 0,
  dealerStaffingFeeCents = 0,
  avSponsorTakeoverFeeCents = 0,
  cateringHospitalityCents = 0,
  taxRateBps = 0,
  depositPaidCents = 0,
} = {}) {
  const tables = Math.max(1, Math.min(100, Math.trunc(Number(tableCount) || 1)));
  const hours = Math.max(1, Math.min(24, Number(hoursBooked) || 1));
  const tableHourRate = toNonNegCents(flatTableHourRateCents);
  const packageFee = toNonNegCents(flatPackageFeeCents);
  const dealerFee = toNonNegCents(dealerStaffingFeeCents);
  const avFee = toNonNegCents(avSponsorTakeoverFeeCents);
  const cateringFee = toNonNegCents(cateringHospitalityCents);
  const taxBps = Math.max(0, Math.min(2500, Math.trunc(Number(taxRateBps) || 0)));
  const depositCents = toNonNegCents(depositPaidCents);

  const tableRentalCents = packageFee > 0
    ? packageFee
    : Math.round(tables * hours * tableHourRate);

  const lineItems = [
    {
      code: packageFee > 0 ? 'FLAT_EVENT_PACKAGE' : 'PRIVATE_TABLE_RENTAL',
      description: packageFee > 0
        ? `Turnkey Private Event Package (${tables} Tables X ${hours} Hours)`
        : `Private Poker Table & Equipment Rental (${tables} Tables X ${hours} Hours)`,
      amount_cents: tableRentalCents,
    },
  ];
  if (dealerFee > 0) {
    lineItems.push({
      code: 'DEALER_FLOOR_STAFFING',
      description: 'Dedicated Professional Dealers & Tournament Director Staffing',
      amount_cents: dealerFee,
    });
  }
  if (avFee > 0) {
    lineItems.push({
      code: 'SPONSOR_TV_TAKEOVER',
      description: 'Custom Sponsor Logo Wallboard, Clock Branding & Room TV Takeover',
      amount_cents: avFee,
    });
  }
  if (cateringFee > 0) {
    lineItems.push({
      code: 'CATERING_HOSPITALITY',
      description: 'Food, Beverage & VIP Lounge Hospitality Package',
      amount_cents: cateringFee,
    });
  }

  const subtotalCents = lineItems.reduce((sum, item) => sum + item.amount_cents, 0);
  const taxCents = Math.round((subtotalCents * taxBps) / 10000);
  const totalCents = subtotalCents + taxCents;
  const balanceDueCents = Math.max(0, totalCents - depositCents);

  return {
    client_company: cleanText(clientCompany, 140) || 'Corporate Sponsor',
    event_name: cleanText(eventName, 140) || 'Corporate Poker Night',
    event_date: cleanText(eventDate, 32) || null,
    table_count: tables,
    hours_booked: hours,
    zero_pot_rake_b2b_mode: true,
    line_items: lineItems,
    subtotal_cents: subtotalCents,
    tax_rate_bps: taxBps,
    tax_cents: taxCents,
    total_cents: totalCents,
    deposit_paid_cents: depositCents,
    balance_due_cents: balanceDueCents,
    total_usd: totalCents / 100,
    balance_due_usd: balanceDueCents / 100,
  };
}

/**
 * Validate and normalize `commander_venue_settings.corporate_event_mode` JSONB config.
 */
export function sanitizeCorporateEventConfig(raw = {}, { allowedLogoHosts = null } = {}) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const mode = String(input.mode || 'corporate_b2b').trim().toLowerCase();
  if (mode !== 'corporate_b2b' && mode !== 'charity_501c3') {
    return { ok: false, error: 'Mode Must Be corporate_b2b Or charity_501c3' };
  }

  const logoCheck = validateSponsorLogoHttpsUrl(input.sponsor_logo_url, {
    allowedHosts: allowedLogoHosts,
  });
  if (!logoCheck.ok) {
    return { ok: false, error: logoCheck.error };
  }

  const rawEin = String(input.charity_ein || '').trim();
  if (mode === 'charity_501c3' && rawEin && !EIN_RE.test(rawEin)) {
    return { ok: false, error: 'Charity EIN Must Match XX-XXXXXXX Format' };
  }

  const config = {
    enabled: Boolean(input.enabled === true),
    mode,
    event_name: cleanText(input.event_name || 'Private Poker Night', 140),
    organization_name: cleanText(input.organization_name || input.client_company || input.charity_name || '', 140),
    charity_ein: rawEin
      ? (rawEin.includes('-') ? rawEin : `${rawEin.slice(0, 2)}-${rawEin.slice(2)}`)
      : '',
    sponsor_name: cleanText(input.sponsor_name || '', 120),
    sponsor_logo_url: logoCheck.url,
    tv_takeover_enabled: Boolean(input.tv_takeover_enabled === true),
    tv_banner_headline: cleanText(input.tv_banner_headline || '', 160),
    table_count: Math.max(1, Math.min(100, Math.trunc(Number(input.table_count) || 4))),
    hours_booked: Math.max(1, Math.min(24, Number(input.hours_booked) || 4)),
    flat_table_hour_rate_cents: toNonNegCents(input.flat_table_hour_rate_cents ?? 15000),
    flat_package_fee_cents: toNonNegCents(input.flat_package_fee_cents ?? 0),
    dealer_staffing_fee_cents: toNonNegCents(input.dealer_staffing_fee_cents ?? 0),
    av_sponsor_takeover_fee_cents: toNonNegCents(input.av_sponsor_takeover_fee_cents ?? 0),
    catering_hospitality_cents: toNonNegCents(input.catering_hospitality_cents ?? 0),
    default_entry_donation_cents: toNonNegCents(input.default_entry_donation_cents ?? 25000),
    default_prize_allocation_cents: toNonNegCents(input.default_prize_allocation_cents ?? 5000),
    default_hospitality_fmv_cents: toNonNegCents(input.default_hospitality_fmv_cents ?? 3500),
    updated_at: new Date().toISOString(),
  };

  return { ok: true, config };
}

export default {
  IRS_QUID_PRO_QUO_DISCLOSURE_THRESHOLD_CENTS,
  validateSponsorLogoHttpsUrl,
  computeCharity501c3SplitReceipt,
  generateCorporateB2bInvoiceSummary,
  sanitizeCorporateEventConfig,
};
