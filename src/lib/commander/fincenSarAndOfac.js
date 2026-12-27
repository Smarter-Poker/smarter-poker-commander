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

function tokenSortedName(name) {
  return [...normalizeNameTokens(name)].sort().join(' ');
}

/**
 * American Soundex phonetic code for a single token.
 */
export function soundexToken(word) {
  const clean = String(word || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (!clean) return '';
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

function normalizedSimilarity(a, b) {
  if (!a || !b) return 0;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshteinDistance(a, b) / maxLen;
}

/**
 * Screen a high-payout recipient (`>= $10,000` / `1,000,000` cents) against the
 * OFAC SDN Watchlist using token-sort Levenshtein similarity + Soundex phonetic boost + DOB corroboration.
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
    requires_compliance_review: requiresReview,
    threshold_triggered: true,
    amount_cents: cleanAmount,
    score: bestScore,
    matched_entry: requiresReview ? bestEntry : null,
  };
}
