// @ts-check
/**
 * Verified Tournament Staking / Action-Selling Ledger + Automatic Cage & IRS Form 5754 Split
 * Phase 3 Wave 2 - Item #16
 *
 * Invariants:
 *  - Each backer split satisfies `1 <= share_bps <= 10000` (basis points; 10000 = 100.00%).
 *  - Sum of active/locked backer splits on an entry never exceeds `10000` bps;
 *    the seller retains `10000 - sum(sold_bps)`.
 *  - Adding, editing, or cancelling splits is strictly refused once tournament
 *    registration is closed (`isRegistrationLocked`).
 *  - Payout distribution uses penny-exact largest-remainder integer-cent splitting
 *    (`sum(allocations) === grossPayoutCents`) and assesses per-recipient IRS
 *    Form 5754 / W-2G reportability (`recipientNetCents >= 500000` = $5,000 net of
 *    proportional buy-in basis), applying 24% federal backup withholding when
 *    reportable and TIN is missing.
 */

/**
 * @typedef {object} StakingTournamentLike
 * @property {string} [status]
 * @property {boolean} [registration_closed]
 * @property {boolean} [late_reg_closed]
 * @property {boolean} [is_registration_open]
 * @property {string | null} [registration_closes_at]
 * @property {string | null} [late_reg_ends_at]
 * @property {number | string | null} [late_reg_levels]
 * @property {number | string | null} [current_level]
 * @property {Record<string, any> | null} [settings]
 */

/**
 * @typedef {object} StakingSplitRow
 * @property {string | number | null} [id]
 * @property {string} [status]
 * @property {number | string} [share_bps]
 * @property {number | string | null} [markup]
 * @property {string | null} [backer_name]
 * @property {string | null} [backer_member_id]
 * @property {string | null} [backer_player_id]
 * @property {string | null} [backer_tin_last4]
 * @property {boolean} [tin_on_file]
 * @property {boolean} [has_tin]
 * @property {string | null} [tin_last4]
 */

/**
 * @typedef {object} StakingSellerInfo
 * @property {string | null} [member_id]
 * @property {string | null} [seller_member_id]
 * @property {string | null} [player_id]
 * @property {string | null} [seller_player_id]
 * @property {string | null} [name]
 * @property {string | null} [seller_name]
 * @property {boolean} [tin_on_file]
 * @property {boolean} [has_tin]
 * @property {string | null} [tin_last4]
 * @property {string | null} [backer_tin_last4]
 */

/**
 * @typedef {object} ValidateStakingSubmissionInput
 * @property {StakingTournamentLike | null} [tournament]
 * @property {ReadonlyArray<StakingSplitRow>} [existingSplits]
 * @property {StakingSplitRow} [incomingSplit]
 * @property {string | number | null} [editingSplitId]
 * @property {number} [nowMs]
 */

/**
 * @typedef {{
 *   valid: true,
 *   code: 'VALID',
 *   share_bps: number,
 *   markup: number,
 *   backer_name: string,
 *   backer_tin_last4: string | null,
 *   total_sold_bps: number,
 *   seller_retained_bps: number,
 * } | {
 *   valid: false,
 *   code: string,
 *   message: string,
 *   existing_sold_bps?: number,
 *   available_bps?: number,
 * }} StakingValidationResult
 */

/**
 * @typedef {object} StakingRecipientSeed
 * @property {'seller' | 'backer'} recipient_role
 * @property {string | number | null} split_id
 * @property {string | null} member_id
 * @property {string | null} player_id
 * @property {string} recipient_name
 * @property {number} share_bps
 * @property {number} markup
 * @property {boolean} has_tin
 * @property {string | null} tin_last4
 */

/**
 * @typedef {StakingRecipientSeed & {
 *   share_percent: number,
 *   gross_share_cents: number,
 *   buyin_basis_cents: number,
 *   net_winnings_cents: number,
 *   w2g_reportable: boolean,
 *   form_5754_schedule_required: boolean,
 *   backup_withholding_applied: boolean,
 *   withholding_rate_bps: number,
 *   withholding_cents: number,
 *   net_disbursed_cents: number,
 * }} StakingRecipientAllocation
 */

/**
 * @typedef {object} TournamentStakingPayoutInput
 * @property {number | string} [grossPayoutCents]
 * @property {number | string} [totalBuyinCents]
 * @property {StakingSellerInfo} [seller]
 * @property {ReadonlyArray<StakingSplitRow>} [splits]
 */

/**
 * @typedef {object} TournamentStakingPayoutResult
 * @property {number} gross_payout_cents
 * @property {number} total_buyin_cents
 * @property {number} total_sold_bps
 * @property {number} seller_retained_bps
 * @property {boolean} penny_exact_conserved
 * @property {boolean} form_5754_required
 * @property {number} reportable_recipient_count
 * @property {number} total_withholding_cents
 * @property {number} total_net_disbursed_cents
 * @property {StakingRecipientAllocation[]} allocations
 */

export const TOTAL_STAKING_BPS = 10000;
export const IRS_FORM_5754_NET_THRESHOLD_CENTS = 500000; // $5,000.00 net of proportional buy-in
export const FEDERAL_BACKUP_WITHHOLDING_BPS = 2400; // 24.00%
export const MIN_STAKING_MARKUP = 0.5;
export const MAX_STAKING_MARKUP = 3.0;

const LOCKED_TOURNAMENT_STATUSES = new Set([
  'final_table',
  'hand_for_hand',
  'payouts',
  'completed',
  'cancelled',
]);

/**
 * Determine whether tournament registration has closed (freezing all staking splits).
 *
 * @param {StakingTournamentLike | null} [tournament]
 * @param {number} [nowMs]
 * @returns {boolean}
 */
export function isRegistrationLocked(tournament = {}, nowMs = Date.now()) {
  if (!tournament || typeof tournament !== 'object') return false;
  const status = String(tournament.status || '').trim().toLowerCase();
  if (LOCKED_TOURNAMENT_STATUSES.has(status)) return true;

  if (
    tournament.registration_closed === true
    || tournament.late_reg_closed === true
    || tournament.is_registration_open === false
    || tournament.settings?.registration_closed === true
    || tournament.settings?.late_reg_closed === true
  ) {
    return true;
  }

  const cutoffIso =
    tournament.registration_closes_at
    || tournament.late_reg_ends_at
    || tournament.settings?.late_reg_ends_at
    || null;
  if (cutoffIso) {
    const cutoffMs = Date.parse(String(cutoffIso));
    if (Number.isFinite(cutoffMs) && cutoffMs <= Number(nowMs)) {
      return true;
    }
  }

  const lateRegLevels = Number(tournament.late_reg_levels ?? tournament.settings?.late_reg_levels ?? 0);
  const currentLevel = Number(tournament.current_level ?? tournament.settings?.clock_state?.current_level ?? 0);
  if (
    ['running', 'paused', 'break'].includes(status)
    && Number.isFinite(lateRegLevels)
    && lateRegLevels > 0
    && Number.isFinite(currentLevel)
    && currentLevel > lateRegLevels
  ) {
    return true;
  }

  return false;
}

/**
 * Validate a new or updated backer staking split against an entry's existing splits.
 *
 * @param {ValidateStakingSubmissionInput} [options]
 * @returns {StakingValidationResult}
 */
export function validateStakingSplitSubmission({
  tournament = null,
  existingSplits = [],
  incomingSplit = {},
  editingSplitId = null,
  nowMs = Date.now(),
} = {}) {
  if (tournament && isRegistrationLocked(tournament, nowMs)) {
    return {
      valid: false,
      code: 'REGISTRATION_CLOSED_LOCK',
      message: 'Tournament Registration Is Closed - Staking Splits Are Permanently Locked',
    };
  }

  const activeExisting = (Array.isArray(existingSplits) ? existingSplits : []).filter(
    (s) => s && s.status !== 'cancelled' && (!editingSplitId || String(s.id) !== String(editingSplitId)),
  );

  if (activeExisting.some((s) => s.status === 'locked' || s.status === 'settled')) {
    return {
      valid: false,
      code: 'SPLITS_ALREADY_LOCKED',
      message: 'Entry Staking Package Is Already Locked Or Settled',
    };
  }

  const shareBps = Number(incomingSplit?.share_bps);
  if (!Number.isInteger(shareBps) || shareBps < 1 || shareBps > TOTAL_STAKING_BPS) {
    return {
      valid: false,
      code: 'INVALID_SHARE_BPS',
      message: 'Backer Share Must Be An Integer Between 1 And 10000 Basis Points',
    };
  }

  const markup = incomingSplit?.markup === undefined || incomingSplit?.markup === null
    ? 1.0
    : Number(incomingSplit.markup);
  if (!Number.isFinite(markup) || markup < MIN_STAKING_MARKUP || markup > MAX_STAKING_MARKUP) {
    return {
      valid: false,
      code: 'INVALID_MARKUP',
      message: `Staking Markup Must Be Between ${MIN_STAKING_MARKUP} And ${MAX_STAKING_MARKUP}`,
    };
  }

  const backerName = String(incomingSplit?.backer_name || '').trim();
  if (!backerName) {
    return {
      valid: false,
      code: 'MISSING_BACKER_NAME',
      message: 'Backer Name Is Required',
    };
  }

  const existingSoldBps = activeExisting.reduce((sum, s) => sum + (Math.trunc(Number(s.share_bps)) || 0), 0);
  const nextTotalSoldBps = existingSoldBps + shareBps;
  if (nextTotalSoldBps > TOTAL_STAKING_BPS) {
    return {
      valid: false,
      code: 'EXCEEDS_100_PERCENT_ACTION',
      message: `Total Sold Action (${nextTotalSoldBps} Bps) Cannot Exceed ${TOTAL_STAKING_BPS} Bps (100%)`,
      existing_sold_bps: existingSoldBps,
      available_bps: Math.max(0, TOTAL_STAKING_BPS - existingSoldBps),
    };
  }

  const tinLast4Raw = incomingSplit?.backer_tin_last4;
  const tinLast4 =
    tinLast4Raw !== undefined && tinLast4Raw !== null && String(tinLast4Raw).trim() !== ''
      ? String(tinLast4Raw).trim()
      : null;
  if (tinLast4 !== null && !/^\d{4}$/.test(tinLast4)) {
    return {
      valid: false,
      code: 'INVALID_TIN_LAST4',
      message: 'backer_tin_last4 Must Be Exactly 4 Digits When Provided',
    };
  }

  return {
    valid: true,
    code: 'VALID',
    share_bps: shareBps,
    markup: Math.round(markup * 1000) / 1000,
    backer_name: backerName.slice(0, 120),
    backer_tin_last4: tinLast4,
    total_sold_bps: nextTotalSoldBps,
    seller_retained_bps: TOTAL_STAKING_BPS - nextTotalSoldBps,
  };
}

/**
 * @param {number} totalCents
 * @param {ReadonlyArray<{ share_bps: number }>} recipients
 * @returns {number[]}
 */
function allocateCentsLargestRemainder(totalCents, recipients) {
  const safeTotal = Math.max(0, Math.round(Number(totalCents) || 0));
  if (safeTotal === 0 || recipients.length === 0) {
    return recipients.map(() => 0);
  }
  const exactShares = recipients.map((r, idx) => {
    const num = BigInt(safeTotal) * BigInt(r.share_bps);
    const flo = Number(num / BigInt(TOTAL_STAKING_BPS));
    const rem = Number(num % BigInt(TOTAL_STAKING_BPS));
    return { idx, flo, rem, share_bps: r.share_bps };
  });

  let distributed = exactShares.reduce((s, x) => s + x.flo, 0);
  let leftover = safeTotal - distributed;

  const ranked = exactShares
    .slice()
    .sort((a, b) => (b.rem - a.rem) || (b.share_bps - a.share_bps) || (a.idx - b.idx));

  for (let i = 0; i < leftover; i += 1) {
    ranked[i % ranked.length].flo += 1;
  }

  const out = new Array(recipients.length).fill(0);
  for (const item of exactShares) {
    out[item.idx] = item.flo;
  }
  return out;
}

/**
 * @param {Record<string, any> | null | undefined} recipient
 * @returns {boolean}
 */
function hasValidRecipientTin(recipient) {
  if (!recipient || typeof recipient !== 'object') return false;
  if (recipient.tin_on_file === true || recipient.has_tin === true) return true;
  if (typeof recipient.tin_last4 === 'string' && /^\d{4}$/.test(recipient.tin_last4.trim())) return true;
  if (typeof recipient.backer_tin_last4 === 'string' && /^\d{4}$/.test(recipient.backer_tin_last4.trim())) return true;
  return false;
}

/**
 * Compute penny-exact Cage & IRS Form 5754 payout split across seller and all backers.
 *
 * @param {TournamentStakingPayoutInput} [options]
 * @returns {TournamentStakingPayoutResult}
 */
export function computeTournamentStakingPayoutSplit({
  grossPayoutCents = 0,
  totalBuyinCents = 0,
  seller = {},
  splits = [],
} = {}) {
  const grossCents = Math.max(0, Math.round(Number(grossPayoutCents) || 0));
  const buyinCents = Math.max(0, Math.round(Number(totalBuyinCents) || 0));

  const activeSplits = (Array.isArray(splits) ? splits : []).filter(
    (s) => s && typeof s === 'object' && s.status !== 'cancelled',
  );

  const totalSoldBps = activeSplits.reduce((sum, s) => sum + Math.max(0, Math.trunc(Number(s.share_bps) || 0)), 0);
  if (totalSoldBps > TOTAL_STAKING_BPS) {
    throw new Error(`Invalid Staking Ledger: Total Sold Action (${totalSoldBps} Bps) Exceeds 10000 Bps`);
  }

  const sellerRetainedBps = TOTAL_STAKING_BPS - totalSoldBps;
  /** @type {StakingRecipientSeed[]} */
  const recipients = [];

  if (sellerRetainedBps > 0) {
    recipients.push({
      recipient_role: 'seller',
      split_id: null,
      member_id: seller?.member_id ?? seller?.seller_member_id ?? null,
      player_id: seller?.player_id ?? seller?.seller_player_id ?? null,
      recipient_name: String(seller?.name || seller?.seller_name || 'Seller').trim(),
      share_bps: sellerRetainedBps,
      markup: 1.0,
      has_tin: hasValidRecipientTin(seller),
      tin_last4: seller?.tin_last4 || null,
    });
  }

  for (const sp of activeSplits) {
    recipients.push({
      recipient_role: 'backer',
      split_id: sp.id || null,
      member_id: sp.backer_member_id || null,
      player_id: sp.backer_player_id || null,
      recipient_name: String(sp.backer_name || 'Backer').trim(),
      share_bps: Math.trunc(Number(sp.share_bps)),
      markup: Number(sp.markup) || 1.0,
      has_tin: hasValidRecipientTin(sp),
      tin_last4: sp.backer_tin_last4 || null,
    });
  }

  const grossAllocations = allocateCentsLargestRemainder(grossCents, recipients);
  const buyinAllocations = allocateCentsLargestRemainder(buyinCents, recipients);

  const requiresForm5754Group = activeSplits.length > 0 && grossCents > 0;
  let totalWithholdingCents = 0;
  let totalNetDisbursedCents = 0;
  let reportableRecipientCount = 0;

  const allocations = recipients.map((rec, idx) => {
    const grossShareCents = grossAllocations[idx];
    const buyinBasisCents = buyinAllocations[idx];
    const recipientNetCents = Math.max(0, grossShareCents - buyinBasisCents);

    // IRS Form 5754 / W-2G poker tournament reportability: net winnings >= $5,000 (500,000 cents)
    const reportable = recipientNetCents >= IRS_FORM_5754_NET_THRESHOLD_CENTS;
    const withholdingApplied = reportable && !rec.has_tin;
    const withholdingCents = withholdingApplied
      ? Math.round((recipientNetCents * FEDERAL_BACKUP_WITHHOLDING_BPS) / TOTAL_STAKING_BPS)
      : 0;
    const netDisbursedCents = Math.max(0, grossShareCents - withholdingCents);

    if (reportable) reportableRecipientCount += 1;
    totalWithholdingCents += withholdingCents;
    totalNetDisbursedCents += netDisbursedCents;

    return {
      ...rec,
      share_percent: Math.round((rec.share_bps / 100) * 100) / 100,
      gross_share_cents: grossShareCents,
      buyin_basis_cents: buyinBasisCents,
      net_winnings_cents: recipientNetCents,
      w2g_reportable: reportable,
      form_5754_schedule_required: requiresForm5754Group && reportable,
      backup_withholding_applied: withholdingApplied,
      withholding_rate_bps: withholdingApplied ? FEDERAL_BACKUP_WITHHOLDING_BPS : 0,
      withholding_cents: withholdingCents,
      net_disbursed_cents: netDisbursedCents,
    };
  });

  const allocatedGrossSum = allocations.reduce((s, a) => s + a.gross_share_cents, 0);

  return {
    gross_payout_cents: grossCents,
    total_buyin_cents: buyinCents,
    total_sold_bps: totalSoldBps,
    seller_retained_bps: sellerRetainedBps,
    penny_exact_conserved: allocatedGrossSum === grossCents,
    form_5754_required: requiresForm5754Group && reportableRecipientCount > 0,
    reportable_recipient_count: reportableRecipientCount,
    total_withholding_cents: totalWithholdingCents,
    total_net_disbursed_cents: totalNetDisbursedCents,
    allocations,
  };
}
