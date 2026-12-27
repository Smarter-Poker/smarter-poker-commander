/**
 * Mobile Dealer Self-Service Portal Qualification & IRS Form 4070 YTD Summary
 * Phase 3 Wave 2 - Item #3
 *
 * Enforces game-certification eligibility on shift-swap claims (for example,
 * preventing an NLH-only dealer from claiming a PLO or Mixed-Game shift),
 * prevents self-claims, and computes integer-cent YTD IRS Form 4070 tip totals.
 */
import { yearOfKey } from './businessDate';

export const IRS_4070_MONTHLY_THRESHOLD_CENTS = 2000; // $20.00 per calendar month

const GAME_FAMILY_ALIASES = Object.freeze({
  nlh: 'nlh',
  holdem: 'nlh',
  txhe: 'nlh',
  no_limit_holdem: 'nlh',
  limit_holdem: 'limit_holdem',
  lhe: 'limit_holdem',
  plo: 'plo',
  plo4: 'plo',
  plo5: 'plo5',
  plo6: 'plo5',
  big_o: 'plo5',
  bigo: 'plo5',
  omaha: 'plo',
  pot_limit_omaha: 'plo',
  o8: 'omaha_hi_lo',
  omaha8: 'omaha_hi_lo',
  omaha_hilo: 'omaha_hi_lo',
  omaha_hi_lo: 'omaha_hi_lo',
  mixed: 'mixed',
  horse: 'mixed',
  '8game': 'mixed',
  '8_game': 'mixed',
  eight_game: 'mixed',
  stud: 'mixed',
  stud8: 'mixed',
  stud_8: 'mixed',
  razz: 'mixed',
  '2_7': 'mixed',
  '2_7_triple_draw': 'mixed',
  badugi: 'mixed',
  draw: 'mixed',
  tournament: 'tournament',
  mtt: 'tournament',
  sng: 'tournament',
  all: 'all',
  master: 'all',
});

export function normalizeGameCertificationTag(raw) {
  if (raw === null || raw === undefined) return '';
  const cleaned = String(raw)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return '';
  return GAME_FAMILY_ALIASES[cleaned] || cleaned;
}

export function normalizeCertificationList(list) {
  const arr = Array.isArray(list)
    ? list
    : typeof list === 'string' && list.trim()
      ? list.split(',')
      : [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const tag = normalizeGameCertificationTag(item);
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      out.push(tag);
    }
  }
  return out;
}

/**
 * Evaluate whether a dealer is qualified to claim an open shift swap.
 */
export function canDealerClaimShiftSwap({
  dealerCertifications = [],
  requiredGames = [],
  proposerStaffId = null,
  claimantStaffId = null,
} = {}) {
  if (
    proposerStaffId !== null
    && proposerStaffId !== undefined
    && claimantStaffId !== null
    && claimantStaffId !== undefined
    && String(proposerStaffId).trim() !== ''
    && String(proposerStaffId).trim() === String(claimantStaffId).trim()
  ) {
    return {
      allowed: false,
      code: 'SELF_CLAIM_FORBIDDEN',
      missing_certifications: [],
      normalized_certifications: normalizeCertificationList(dealerCertifications),
      normalized_required_games: normalizeCertificationList(requiredGames),
      reason: 'A Dealer Cannot Claim Their Own Shift Swap Proposal',
    };
  }

  const normalizedCerts = normalizeCertificationList(dealerCertifications);
  const normalizedReq = normalizeCertificationList(requiredGames);

  if (normalizedReq.length === 0 || normalizedCerts.includes('all')) {
    return {
      allowed: true,
      code: 'QUALIFIED',
      missing_certifications: [],
      normalized_certifications: normalizedCerts,
      normalized_required_games: normalizedReq,
      reason: 'Dealer Meets All Required Game Certifications',
    };
  }

  const certSet = new Set(normalizedCerts);
  // PLO5 certification also satisfies standard 4-card PLO shifts
  if (certSet.has('plo5')) {
    certSet.add('plo');
  }

  const missing = normalizedReq.filter((game) => !certSet.has(game));
  if (missing.length > 0) {
    return {
      allowed: false,
      code: 'MISSING_GAME_CERTIFICATION',
      missing_certifications: missing,
      normalized_certifications: normalizedCerts,
      normalized_required_games: normalizedReq,
      reason: `Missing Required Game Certification: ${missing.map((g) => g.toUpperCase()).join(', ')}`,
    };
  }

  return {
    allowed: true,
    code: 'QUALIFIED',
    missing_certifications: [],
    normalized_certifications: normalizedCerts,
    normalized_required_games: normalizedReq,
    reason: 'Dealer Meets All Required Game Certifications',
  };
}

/**
 * Sum integer-cent dealer toke / tip-out settlements for IRS Form 4070 YTD reporting.
 */
export function summarizeDealerYtd4070Tips(settlements = [], { taxYear = null } = {}) {
  const rows = Array.isArray(settlements) ? settlements : [];
  const targetYear = taxYear !== null && taxYear !== undefined && Number.isInteger(Number(taxYear))
    ? Number(taxYear)
    : null;

  let grossAmountCents = 0;
  let declaredTipsCents = 0;
  let cashTipoutCents = 0;
  let tournamentTokeCents = 0;
  let totalDownsDealt = 0;
  let settlementCount = 0;
  const monthlyMap = new Map();

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const dateRaw = String(row.business_date || row.created_at || '').trim();
    if (targetYear !== null && dateRaw) {
      const yr = yearOfKey(dateRaw);
      if (Number.isFinite(yr) && yr !== targetYear) continue;
    }

    const gross = Math.max(0, Math.round(Number(row.gross_amount_cents) || 0));
    const declared = Math.max(0, Math.round(Number(row.declared_tips_cents) || 0));
    const effectiveReportable = declared > 0 ? declared : gross;
    const downs = Math.max(0, Number(row.downs_dealt) || 0);
    const sType = String(row.settlement_type || '').trim();

    grossAmountCents += gross;
    declaredTipsCents += effectiveReportable;
    if (sType === 'tournament_toke_pool') {
      tournamentTokeCents += gross;
    } else {
      cashTipoutCents += gross;
    }
    totalDownsDealt = Math.round((totalDownsDealt + downs) * 100) / 100;
    settlementCount += 1;

    const monthMatch = /^(\d{4}-\d{2})/.exec(dateRaw);
    if (monthMatch) {
      const mk = monthMatch[1];
      const prev = monthlyMap.get(mk) || {
        month: mk,
        gross_amount_cents: 0,
        reportable_4070_cents: 0,
        downs_dealt: 0,
        settlement_count: 0,
      };
      prev.gross_amount_cents += gross;
      prev.reportable_4070_cents += effectiveReportable;
      prev.downs_dealt = Math.round((prev.downs_dealt + downs) * 100) / 100;
      prev.settlement_count += 1;
      monthlyMap.set(mk, prev);
    }
  }

  const monthlyBreakdown = [...monthlyMap.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((m) => ({
      ...m,
      form_4070_required: m.reportable_4070_cents >= IRS_4070_MONTHLY_THRESHOLD_CENTS,
    }));

  return {
    tax_year: targetYear,
    settlement_count: settlementCount,
    downs_dealt: totalDownsDealt,
    gross_amount_cents: grossAmountCents,
    declared_tips_cents: declaredTipsCents,
    cash_tipout_cents: cashTipoutCents,
    tournament_toke_cents: tournamentTokeCents,
    irs_4070_reportable_months: monthlyBreakdown.filter((m) => m.form_4070_required).length,
    monthly_breakdown: monthlyBreakdown,
  };
}
