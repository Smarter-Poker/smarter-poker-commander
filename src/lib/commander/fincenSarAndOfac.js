// @ts-check
/**
 * Confidential FinCEN SAR (Form 111) 30-Day Case Vault ("No-Tipping-Off" Strict Isolation)
 * & OFAC SDN High-Payout Screening Engine (Phase 3 - Item #23)
 *
 * Statutory Mandate:
 *  - 31 U.S.C. 5318(g)(2) ("No-Tipping-Off"): Frontline cage cashiers, floor, brush,
 *    dual-rate, dealers, and security MUST NEVER read, list, or deduce the existence
 *    of a Suspicious Activity Report. Strictly restricted to `owner`, `manager`, `admin`.
 *  - 31 CFR 1021.320: SARs must be e-filed via FinCEN BSA E-Filing within 30 calendar
 *    days after initial detection of facts constituting a basis for filing.
 *  - OFAC High-Payout Screening: Payouts >= $10,000 (1,000,000 cents) run deterministic
 *    token-sort + phonetic Soundex + normalized Levenshtein similarity screening.
 */

/**
 * @typedef {object} OfacSanctionsEntry
 * @property {string} [sdn_id]
 * @property {string} [id]
 * @property {string} [full_name]
 * @property {string} [name]
 * @property {string | null} [dob]
 * @property {string} [program]
 */

/**
 * @typedef {object} OfacMatchedEntry
 * @property {string} [sdn_id]
 * @property {string} [full_name]
 * @property {string | null} [dob]
 * @property {string} [program]
 * @property {string} [reason]
 */

/**
 * @typedef {object} OfacScreeningResult
 * @property {boolean} clear
 * @property {boolean} blocked
 * @property {boolean} requires_compliance_review
 * @property {boolean} threshold_triggered
 * @property {number} amount_cents
 * @property {number} score
 * @property {OfacMatchedEntry | null} matched_entry
 */

/**
 * @typedef {object} SarDeadlineOptions
 * @property {Date | string | number} [now]
 * @property {string} [status]
 */

/**
 * @typedef {object} SarFilingDeadline
 * @property {string} detected_at
 * @property {string} filing_due_at
 * @property {number} days_remaining
 * @property {boolean} due_soon
 * @property {boolean} overdue
 * @property {'resolved' | 'overdue' | 'due_soon' | 'on_track'} urgency
 */

/**
 * @typedef {object} OfacScreenPayeeInput
 * @property {string | null} [fullName]
 * @property {string | null} [dateOfBirth]
 * @property {number} [amountCents]
 * @property {ReadonlyArray<string | OfacSanctionsEntry> | null} [customWatchlist]
 */

/**
 * @typedef {object} RealtimeOfacGateInput
 * @property {number | string | null} [venueId]
 * @property {string | null} [fullName]
 * @property {string | null} [dateOfBirth]
 * @property {number | string} [amountDollars]
 * @property {string | null} [memberId]
 * @property {string | null} [playerId]
 * @property {Record<string, any> | null} [actorStaff]
 * @property {Record<string, any> | null} [reqBody]
 * @property {string} [sourceContext]
 */

/**
 * @typedef {{
 *   allowed: true,
 *   cleared_by_manager?: boolean,
 *   clearance_reason?: string,
 *   status?: number,
 *   body?: { success: false, code: string, error: string },
 *   screening: OfacScreeningResult | null,
 * } | {
 *   allowed: false,
 *   status: number,
 *   body: { success: false, code: string, error: string },
 *   screening: OfacScreeningResult,
 * }} RealtimeOfacGateResult
 */

export const SAR_AUTHORIZED_ROLES = Object.freeze(['owner', 'manager', 'admin']);

export const SAR_ACTIVITY_CATEGORIES = Object.freeze([
  'structuring',
  'chip_dumping',
  'counterfeit_currency',
  'identity_fraud',
  'minimal_play_cashout',
  'third_party_funding',
  'ofac_match',
  'other_suspicious',
]);

export const SAR_CASE_STATUSES = Object.freeze([
  'investigating',
  'ready_to_file',
  'filed',
  'closed_no_sar',
]);

export const OFAC_HIGH_PAYOUT_THRESHOLD_CENTS = 1_000_000; // $10,000.00
export const OFAC_REVIEW_SIMILARITY_THRESHOLD = 0.84;

const SAR_FILING_WINDOW_DAYS = 30;
const SAR_DUE_SOON_DAYS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Built-in baseline OFAC / Gaming Compliance Sanctions Test & Reference Entries
 * (Operators may merge or supply an updated SDN feed via `customWatchlist`).
 */
export const BASELINE_OFAC_SANCTIONS_LIST = Object.freeze([
  { sdn_id: 'OFAC-SDN-10001', full_name: 'NICOLAS MADURO MOROS', dob: '1962-11-23', program: 'VENEZUELA' },
  { sdn_id: 'OFAC-SDN-10002', full_name: 'LAZARUS GROUP CYBER SYNDICATE', dob: null, program: 'DPRK' },
  { sdn_id: 'OFAC-SDN-10003', full_name: 'NEMESIO OSEGUERA CERVANTES', dob: '1966-07-17', program: 'SDNTK' },
  { sdn_id: 'OFAC-SDN-10004', full_name: 'IVAN ARCHIVALDO GUZMAN SALAZAR', dob: '1983-08-15', program: 'SDNTK' },
  { sdn_id: 'OFAC-SDN-10005', full_name: 'VIKTOR ANATOLYEVICH BOUT', dob: '1967-01-13', program: 'TCO' },
  { sdn_id: 'OFAC-SDN-10006', full_name: 'SEMION YUDKOVICH MOGILEVICH', dob: '1946-06-30', program: 'TCO' },
]);

/**
 * Strict 31 U.S.C. 5318(g)(2) role check.
 * Returns `false` for `cashier`, `floor`, `dualrate`, `brush`, `dealer`, `security`, or missing/inactive staff.
 *
 * @param {Record<string, any> | null | undefined} staff
 * @returns {boolean}
 */
export function isSarAuthorizedStaff(staff) {
  if (!staff || typeof staff !== 'object') return false;
  if (staff.is_active === false) return false;
  const role = String(staff.role || '').trim().toLowerCase();
  return SAR_AUTHORIZED_ROLES.includes(role);
}

/**
 * Compute exact +30 calendar-day FinCEN SAR filing deadline (`31 CFR 1021.320`)
 * and urgency indicators (`due_soon` <= 5d, `overdue` < 0).
 *
 * @param {string | number | Date | null | undefined} detectedAtIso
 * @param {SarDeadlineOptions} [options]
 * @returns {SarFilingDeadline}
 */
export function computeSarFilingDeadline(detectedAtIso, { now = new Date(), status = 'investigating' } = {}) {
  const detected = detectedAtIso ? new Date(detectedAtIso) : new Date();
  if (!Number.isFinite(detected.getTime())) {
    throw new Error('Valid detectedAt Timestamp Is Required To Compute 30-Day SAR Deadline');
  }

  const dueMs = detected.getTime() + SAR_FILING_WINDOW_DAYS * DAY_MS;
  const dueDate = new Date(dueMs);
  const nowDate = now instanceof Date ? now : new Date(now);
  const remainingMs = dueMs - nowDate.getTime();
  const daysRemaining = Math.ceil(remainingMs / DAY_MS);

  const isClosedOrFiled = status === 'filed' || status === 'closed_no_sar';
  const overdue = !isClosedOrFiled && remainingMs < 0;
  const dueSoon = !isClosedOrFiled && !overdue && daysRemaining <= SAR_DUE_SOON_DAYS;

  return {
    detected_at: detected.toISOString(),
    filing_due_at: dueDate.toISOString(),
    days_remaining: daysRemaining,
    due_soon: dueSoon,
    overdue,
    urgency: isClosedOrFiled
      ? 'resolved'
      : overdue
        ? 'overdue'
        : dueSoon
          ? 'due_soon'
          : 'on_track',
  };
}

/**
 * @param {string | null | undefined} name
 * @returns {string[]}
 */
function normalizeNameTokens(name) {
  const cleaned = String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .trim();
  if (!cleaned) return [];
  return cleaned.split(/\s+/).filter(Boolean);
}

/**
 * @param {string | null | undefined} name
 * @returns {string}
 */
function tokenSortedName(name) {
  return [...normalizeNameTokens(name)].sort().join(' ');
}

/**
 * American Soundex phonetic code for a single token.
 *
 * @param {string | null | undefined} word
 * @returns {string}
 */
export function soundexToken(word) {
  const clean = String(word || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (!clean) return '';
  /** @type {Record<string, string>} */
  const map = {
    B: '1', F: '1', P: '1', V: '1',
    C: '2', G: '2', J: '2', K: '2', Q: '2', S: '2', X: '2', Z: '2',
    D: '3', T: '3',
    L: '4',
    M: '5', N: '5',
    R: '6',
  };
  const first = clean[0];
  let out = first;
  let prev = map[first] || '';
  for (let i = 1; i < clean.length && out.length < 4; i += 1) {
    const ch = clean[i];
    const code = map[ch] || '';
    if (code && code !== prev) {
      out += code;
    }
    prev = code || ('AEIOUYHW'.includes(ch) ? '' : prev);
  }
  return out.padEnd(4, '0');
}

/**
 * @param {string | null | undefined} a
 * @param {string | null | undefined} b
 * @returns {number}
 */
export function levenshteinDistance(a, b) {
  const s = String(a || '');
  const t = String(b || '');
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;

  const prev = new Array(t.length + 1);
  const curr = new Array(t.length + 1);
  for (let j = 0; j <= t.length; j += 1) prev[j] = j;

  for (let i = 1; i <= s.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= t.length; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        curr[j - 1] + 1,
        prev[j] + 1,
        prev[j - 1] + cost
      );
    }
    for (let j = 0; j <= t.length; j += 1) prev[j] = curr[j];
  }
  return prev[t.length];
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function normalizedSimilarity(a, b) {
  if (!a || !b) return 0;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshteinDistance(a, b) / maxLen;
}

/**
 * Screen a high-payout recipient (`>= $10,000` / `1,000,000` cents) against the
 * OFAC SDN Watchlist using token-sort Levenshtein similarity + Soundex phonetic boost + DOB corroboration.
 *
 * @param {OfacScreenPayeeInput} [options]
 * @returns {OfacScreeningResult}
 */
export function screenPayeeAgainstOfacWatchlist({
  fullName,
  dateOfBirth = null,
  amountCents = 0,
  customWatchlist = null,
} = {}) {
  const cleanAmount = Math.max(0, Math.round(Number(amountCents) || 0));
  const cleanName = String(fullName || '').trim();
  const tokens = normalizeNameTokens(cleanName);

  if (cleanAmount < OFAC_HIGH_PAYOUT_THRESHOLD_CENTS) {
    return {
      clear: true,
      blocked: false,
      requires_compliance_review: false,
      threshold_triggered: false,
      amount_cents: cleanAmount,
      score: 0,
      matched_entry: null,
    };
  }

  if (tokens.length === 0) {
    return {
      clear: false,
      blocked: true,
      requires_compliance_review: true,
      threshold_triggered: true,
      amount_cents: cleanAmount,
      score: 1,
      matched_entry: { reason: 'MISSING_PAYEE_NAME_AT_10K_THRESHOLD' },
    };
  }

  const watchlist = Array.isArray(customWatchlist) && customWatchlist.length > 0
    ? customWatchlist
    : BASELINE_OFAC_SANCTIONS_LIST;

  const querySorted = tokenSortedName(cleanName);
  const queryDirect = tokens.join(' ');
  const querySoundex = [...tokens].map(soundexToken).sort().join('-');
  const queryDob = dateOfBirth ? String(dateOfBirth).trim().slice(0, 10) : '';

  let bestScore = 0;
  /** @type {OfacMatchedEntry | null} */
  let bestEntry = null;

  for (const rawEntry of watchlist) {
    if (!rawEntry) continue;
    const entryName = typeof rawEntry === 'string'
      ? rawEntry
      : String(rawEntry.full_name || rawEntry.name || '');
    const entryTokens = normalizeNameTokens(entryName);
    if (entryTokens.length === 0) continue;

    const entrySorted = [...entryTokens].sort().join(' ');
    const entryDirect = entryTokens.join(' ');
    const entrySoundex = [...entryTokens].map(soundexToken).sort().join('-');

    const directSim = normalizedSimilarity(queryDirect, entryDirect);
    const sortedSim = normalizedSimilarity(querySorted, entrySorted);

    // Subset match when SDN lists middle names (e.g. "NICOLAS MADURO" vs "NICOLAS MADURO MOROS")
    let subsetSim = 0;
    if (tokens.length >= 2 && entryTokens.length > tokens.length) {
      let sumBest = 0;
      for (const qt of tokens) {
        let bestTok = 0;
        for (const et of entryTokens) {
          const s = normalizedSimilarity(qt, et);
          if (s > bestTok) bestTok = s;
        }
        sumBest += bestTok;
      }
      subsetSim = (sumBest / tokens.length) * 0.94;
    }

    let score = Math.max(directSim, sortedSim, subsetSim);

    if (querySoundex && querySoundex === entrySoundex && score >= 0.72) {
      score = Math.min(1, score + 0.08);
    }

    const entryDob = typeof rawEntry === 'object' && rawEntry.dob ? String(rawEntry.dob).trim().slice(0, 10) : '';
    if (queryDob && entryDob) {
      if (queryDob === entryDob && score >= 0.75) {
        score = Math.min(1, score + 0.12);
      } else if (queryDob !== entryDob && score < 0.97) {
        score = Math.max(0, score - 0.08);
      }
    }

    const roundedScore = Math.round(score * 1000) / 1000;
    if (roundedScore > bestScore) {
      bestScore = roundedScore;
      bestEntry = typeof rawEntry === 'string'
        ? { sdn_id: 'CUSTOM', full_name: entryName, dob: null, program: 'CUSTOM' }
        : {
            sdn_id: rawEntry.sdn_id || rawEntry.id || 'SDN',
            full_name: entryName,
            dob: entryDob || null,
            program: rawEntry.program || 'OFAC_SDN',
          };
    }
  }

  const requiresReview = bestScore >= OFAC_REVIEW_SIMILARITY_THRESHOLD;
  return {
    clear: !requiresReview,
    blocked: requiresReview,
    requires_compliance_review: requiresReview,
    threshold_triggered: true,
    amount_cents: cleanAmount,
    score: bestScore,
    matched_entry: requiresReview ? bestEntry : null,
  };
}

const OFAC_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Real-time >= $10,000 Cashier Cash-Out & W-2G OFAC SDN Gate + Confidential SAR Auto-Staging.
 *
 * Statutory Mandate (31 U.S.C. 5318(g)(2) No-Tipping-Off):
 *  - NEVER writes to `commander_activity_log`.
 *  - Auto-stages an idempotent `investigating` dossier in `commander_fincen_sar_cases`
 *    (`activity_category: 'identity_fraud'`) when a high-similarity OFAC match is detected
 *    without an authorized manager clearance (`ofac_cleared_by_manager === true` +
 *    manager role + `ofac_clearance_reason` >= 8 chars).
 *
 * @param {any} supabase
 * @param {RealtimeOfacGateInput} [options]
 * @returns {Promise<RealtimeOfacGateResult>}
 */
export async function enforceRealtimeOfacPayoutGate(
  supabase,
  {
    venueId,
    fullName,
    dateOfBirth = null,
    amountDollars = 0,
    memberId = null,
    playerId = null,
    actorStaff = null,
    reqBody = null,
    sourceContext = 'cashier_cash_out',
  } = {}
) {
  const amountCents = Math.max(0, Math.round((Number(amountDollars) || 0) * 100));
  if (amountCents < OFAC_HIGH_PAYOUT_THRESHOLD_CENTS) {
    return { allowed: true, screening: null };
  }

  const screening = screenPayeeAgainstOfacWatchlist({
    fullName,
    dateOfBirth,
    amountCents,
  });

  if (!screening.blocked) {
    return { allowed: true, screening };
  }

  const role = String(actorStaff?.role || '').trim().toLowerCase();
  const isManagerRole = SAR_AUTHORIZED_ROLES.includes(role);
  const clearanceReason = String(reqBody?.ofac_clearance_reason || '').trim();

  if (reqBody?.ofac_cleared_by_manager === true && isManagerRole && clearanceReason.length >= 8) {
    return {
      allowed: true,
      cleared_by_manager: true,
      clearance_reason: clearanceReason,
      screening,
    };
  }

  // Auto-stage idempotent confidential `investigating` dossier in `commander_fincen_sar_cases`
  // ZERO writes to `commander_activity_log` per 31 U.S.C. 5318(g)(2) No-Tipping-Off!
  const numericVenueId = Number(venueId);
  const cleanSubject = String(fullName || 'Unknown High-Payout Recipient').trim().slice(0, 160) || 'Unknown High-Payout Recipient';

  if (supabase && Number.isInteger(numericVenueId) && numericVenueId > 0) {
    try {
      const { data: existingCases, error: lookupErr } = await supabase
        .from('commander_fincen_sar_cases')
        .select('id, case_number, status')
        .eq('venue_id', numericVenueId)
        .eq('activity_category', 'identity_fraud')
        .eq('subject_name', cleanSubject)
        .in('status', ['investigating', 'ready_to_file'])
        .limit(1);

      if (lookupErr) {
        console.warn('[ofac-gate] confidential SAR lookup warning:', lookupErr.message || lookupErr);
      }

      if (!Array.isArray(existingCases) || existingCases.length === 0) {
        const nowIso = new Date().toISOString();
        const deadline = computeSarFilingDeadline(nowIso);
        const sdnRef = screening.matched_entry?.sdn_id || 'SDN-THRESHOLD';
        const sdnName = screening.matched_entry?.full_name || cleanSubject;
        const caseNumber = `SAR-OFAC-${numericVenueId}-${Date.now().toString(36).toUpperCase()}`.slice(0, 48);
        const staffUuid = OFAC_UUID_RE.test(String(actorStaff?.id || ''))
          ? String(actorStaff.id)
          : '00000000-0000-4000-8000-000000000000';
        const actorDisplay = String(actorStaff?.display_name || actorStaff?.name || 'Automated OFAC Gate').slice(0, 120);

        const { error: stageErr } = await supabase
          .from('commander_fincen_sar_cases')
          .insert({
            venue_id: numericVenueId,
            case_number: caseNumber,
            member_id: OFAC_UUID_RE.test(String(memberId || '')) ? String(memberId) : null,
            player_id: OFAC_UUID_RE.test(String(playerId || '')) ? String(playerId) : null,
            subject_name: cleanSubject,
            activity_category: 'identity_fraud',
            suspicious_amount_cents: amountCents,
            detected_at: deadline.detected_at,
            filing_due_at: deadline.filing_due_at,
            status: 'investigating',
            ofac_screening_result: screening,
            nvr_bookmark_ids: [],
            narrative: `Automated Real-Time OFAC Hold (${sourceContext}): High-Similarity Match Score ${screening.score} Against ${sdnRef} (${sdnName}) On $${(amountCents / 100).toFixed(2)} Disbursement.`,
            created_by_staff_id: staffUuid,
            created_by_name: actorDisplay,
          });

        if (stageErr) {
          console.warn('[ofac-gate] confidential SAR stage warning:', stageErr.message || stageErr);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[ofac-gate] confidential SAR auto-stage exception:', msg);
    }
  }

  return {
    allowed: false,
    status: 409,
    body: {
      success: false,
      code: 'OFAC_COMPLIANCE_HOLD_REQUIRED',
      error: 'High-Similarity OFAC Watchlist Match Requires Manager Verification Prior To Disbursement',
    },
    screening,
  };
}
