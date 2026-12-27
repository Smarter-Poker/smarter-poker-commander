/**
 * 1-Click Competitor Switchover Engine (Phase 3 - Item #1)
 *
 * Pure deterministic schema auto-detection, row normalization, duplicate
 * phone/email reconciliation, comp/time balance opening-entry calculation,
 * blind-structure template extraction, and mandatory active ban / self-exclusion
 * carry-over for PokerAtlas, Bravo Poker Live, CasinoTrack, and Commander CSV/JSON.
 *
 * Safety Invariant:
 *  - Any patron flagged as banned, barred, 86d, trespassed, or self-excluded in a
 *    competitor export MUST NEVER be imported with `membership_status: 'active'`.
 *  - Self-excluded patrons preserve `'self_excluded'` status + emit a structured
 *    `commander_self_exclusions` carry-over record; banned patrons preserve `'banned'`.
 */
import { addDaysToKey, businessDateKey, isDateKey, zonedDayStart } from './businessDate';

export const COMPETITOR_FORMATS = Object.freeze([
  'pokeratlas',
  'bravo',
  'casinotrack',
  'commander_csv',
]);

const BANNED_KEYWORDS = new Set([
  'banned',
  'ban',
  'barred',
  'trespassed',
  'trespass',
  '86d',
  '86ed',
  '86',
  'permanently banned',
  'house ban',
  'venue ban',
  'ejected',
  'blacklisted',
]);

const SELF_EXCLUDED_KEYWORDS = new Set([
  'self_excluded',
  'self excluded',
  'self-excluded',
  'selfexclusion',
  'self exclusion',
  'self-exclusion',
  'responsible gaming exclusion',
  'rg excluded',
  'voluntary exclusion',
  'excluded',
  'dnp',
  'do not play',
]);

const SUSPENDED_KEYWORDS = new Set([
  'suspended',
  'on hold',
  'hold',
  'frozen',
  'paused',
  'disabled',
]);

const EXPIRED_KEYWORDS = new Set([
  'expired',
  'inactive',
  'lapsed',
  'past due',
  'cancelled',
  'canceled',
  'closed',
]);

/**
 * RFC-4180 CSV parser stripping UTF-8 BOM and handling quoted commas/newlines.
 */
export function parseSwitchoverCsv(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const records = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      if (row.some((c) => c !== '')) records.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      if (row.some((c) => c !== '')) records.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c !== '')) records.push(row);

  if (records.length < 1) return { headers: [], rows: [] };
  const headers = records[0];
  const objectRows = records.slice(1).map((cells) => {
    const obj = {};
    for (let c = 0; c < headers.length; c += 1) {
      const key = String(headers[c] || '').trim();
      if (key) obj[key] = cells[c] !== undefined ? cells[c] : '';
    }
    return obj;
  });
  return { headers, rows: objectRows };
}

function normalizeHeaderToken(header) {
  return String(header || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Deterministically detect export vendor format from CSV headers or JSON envelope.
 * Returns `'pokeratlas' | 'bravo' | 'casinotrack' | 'commander_csv'`.
 */
export function detectCompetitorExportFormat(input) {
  let headers = [];
  if (Array.isArray(input)) {
    if (input.length > 0 && typeof input[0] === 'string') {
      headers = input;
    } else if (input.length > 0 && input[0] && typeof input[0] === 'object') {
      headers = Object.keys(input[0]);
    }
  } else if (input && typeof input === 'object') {
    const explicitVendor = String(input.vendor || input.source || input.format || '').trim().toLowerCase();
    if (explicitVendor.includes('pokeratlas') || explicitVendor.includes('poker_atlas') || explicitVendor === 'tablecaptain') {
      return 'pokeratlas';
    }
    if (explicitVendor.includes('bravo') || explicitVendor.includes('genesis')) {
      return 'bravo';
    }
    if (explicitVendor.includes('casinotrack') || explicitVendor.includes('casino_track')) {
      return 'casinotrack';
    }
    if (Array.isArray(input.headers)) {
      headers = input.headers;
    } else if (Array.isArray(input.members) && input.members[0] && typeof input.members[0] === 'object') {
      headers = Object.keys(input.members[0]);
    } else if (Array.isArray(input.rows) && input.rows[0] && typeof input.rows[0] === 'object') {
      headers = Object.keys(input.rows[0]);
    } else {
      headers = Object.keys(input);
    }
  } else if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return detectCompetitorExportFormat(JSON.parse(trimmed));
      } catch {
        // Fall through to CSV header sniff
      }
    }
    const parsed = parseSwitchoverCsv(trimmed);
    headers = parsed.headers;
  }

  const tokens = new Set(headers.map(normalizeHeaderToken).filter(Boolean));

  // PokerAtlas / TableCaptain signatures
  const pokerAtlasSignals = [
    'pa_player_id',
    'pokeratlas_id',
    'atlas_id',
    'club_expire_date',
    'prepaid_time_minutes',
    'time_bank_minutes',
    'player_card_number',
    'tablecaptain_id',
    'pa_status',
    'comp_dollars',
  ];
  // Bravo Poker Live / Genesis signatures
  const bravoSignals = [
    'bravo_id',
    'patron_id',
    'genesis_card_no',
    'card_no',
    'comp_bucket_cents',
    'comp_bucket',
    'promo_bucks',
    'exclusion_code',
    'bar_flag',
    'bravo_tier',
    'player_rating_id',
  ];
  // CasinoTrack signatures
  const casinoTrackSignals = [
    'casinotrack_id',
    'ct_account_id',
    'ct_card_id',
    'track_comp_pts',
    'self_excl_flag',
    'ban_code',
    'cage_account_no',
    'ct_tier_code',
  ];

  let paScore = 0;
  let bravoScore = 0;
  let ctScore = 0;

  for (const t of tokens) {
    if (pokerAtlasSignals.includes(t) || t.startsWith('pa_') || t.includes('pokeratlas')) paScore += 2;
    if (bravoSignals.includes(t) || t.startsWith('bravo_') || t.startsWith('genesis_')) bravoScore += 2;
    if (casinoTrackSignals.includes(t) || t.startsWith('ct_') || t.includes('casinotrack')) ctScore += 2;
  }

  if (tokens.has('patron_id') && (tokens.has('card_no') || tokens.has('comp_bucket'))) bravoScore += 2;
  if (tokens.has('player_card_number') && tokens.has('time_bank_minutes')) paScore += 2;

  const top = Math.max(paScore, bravoScore, ctScore);
  if (top > 0) {
    if (paScore === top) return 'pokeratlas';
    if (bravoScore === top) return 'bravo';
    if (ctScore === top) return 'casinotrack';
  }
  return 'commander_csv';
}

export function normalizeSwitchoverPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  if (digits.length >= 10) return digits;
  return '';
}

export function normalizeSwitchoverEmail(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return '';
  return s;
}

function normalizeDateField(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s) && isDateKey(s)) return s;
  const mdy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (mdy) {
    const iso = `${mdy[3]}-${mdy[1].padStart(2, '0')}-${mdy[2].padStart(2, '0')}`;
    return isDateKey(iso) ? iso : null;
  }
  const dt = new Date(s);
  if (Number.isFinite(dt.getTime())) {
    return businessDateKey(dt) || null;
  }
  return null;
}

function parseMoneyDollars(raw, { isCents = false } = {}) {
  if (raw === null || raw === undefined || raw === '') return 0;
  const cleaned = String(raw).trim().replace(/[$,\s]/g, '');
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0) return 0;
  const dollars = isCents ? n / 100 : n;
  return Math.round((dollars + Number.EPSILON) * 100) / 100;
}

function parseMinutesValue(raw, { isHours = false } = {}) {
  if (raw === null || raw === undefined || raw === '') return 0;
  const cleaned = String(raw).trim().replace(/[,\s]/g, '');
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(isHours ? n * 60 : n);
}

function pickField(normRow, candidates) {
  for (const key of candidates) {
    if (normRow[key] !== undefined && normRow[key] !== null && String(normRow[key]).trim() !== '') {
      return normRow[key];
    }
  }
  return '';
}

function isTruthyFlag(val) {
  const s = String(val ?? '').trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes' || s === 'y' || s === 'active' || s === 'flagged';
}

/**
 * Resolve patron compliance status ensuring active bans or self-exclusions
 * NEVER degrade to `'active'`.
 */
export function resolvePatronComplianceStatus(normRow) {
  const rawStatus = String(
    pickField(normRow, [
      'membership_status',
      'account_status',
      'status',
      'pa_status',
      'patron_status',
      'member_status',
    ])
  )
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');

  const exclusionCode = String(
    pickField(normRow, [
      'exclusion_code',
      'exclusion_type',
      'self_exclusion',
      'self_excluded',
      'self_excl_flag',
      'rg_exclusion',
    ])
  )
    .trim()
    .toLowerCase();

  const banFlag = pickField(normRow, [
    'is_banned',
    'banned',
    'bar_flag',
    'ban_code',
    'trespassed',
    'barred',
  ]);

  const rawReason = String(
    pickField(normRow, [
      'exclusion_reason',
      'ban_reason',
      'restriction_reason',
      'compliance_note',
      'notes',
      'comments',
    ])
  ).trim();

  const expiresRaw = pickField(normRow, [
    'exclusion_expires',
    'exclusion_expires_at',
    'ban_expires_at',
    'restriction_until',
  ]);
  const exclusionExpires = normalizeDateField(expiresRaw);

  const notesLower = rawReason.toLowerCase();

  const hasSelfExclFlag =
    isTruthyFlag(exclusionCode) ||
    SELF_EXCLUDED_KEYWORDS.has(exclusionCode.replace(/[_-]+/g, ' ')) ||
    SELF_EXCLUDED_KEYWORDS.has(rawStatus) ||
    /\[self_exclusion:/i.test(rawReason) ||
    /\bself[-\s]?exclu(?:ded|sion)\b/i.test(notesLower);

  const hasBanFlag =
    isTruthyFlag(banFlag) ||
    BANNED_KEYWORDS.has(String(banFlag).trim().toLowerCase().replace(/[_-]+/g, ' ')) ||
    BANNED_KEYWORDS.has(rawStatus) ||
    /\b(?:permanently\s+banned|86'?d|trespassed|house\s+ban)\b/i.test(notesLower);

  const exclusionExpiresIso = exclusionExpires
    ? (zonedDayStart(addDaysToKey(exclusionExpires, 1))?.toISOString() || null)
    : null;

  // If BOTH are flagged, banned or self_excluded are both terminal non-active blocks;
  // self_excluded carries statutory responsible-gaming record requirements.
  if (hasSelfExclFlag) {
    return {
      membership_status: 'self_excluded',
      is_restricted: true,
      restriction_kind: 'self_exclusion',
      exclusion_type: exclusionExpires ? 'temporary' : 'self_exclusion',
      exclusion_expires_at: exclusionExpiresIso,
      reason: rawReason || 'Carried Over From Competitor Switchover Self-Exclusion List',
    };
  }

  if (hasBanFlag) {
    return {
      membership_status: 'banned',
      is_restricted: true,
      restriction_kind: 'venue_ban',
      exclusion_type: 'permanent',
      exclusion_expires_at: exclusionExpiresIso,
      reason: rawReason || 'Carried Over From Competitor Switchover Ban List',
    };
  }

  if (SUSPENDED_KEYWORDS.has(rawStatus)) {
    return {
      membership_status: 'suspended',
      is_restricted: false,
      restriction_kind: null,
      exclusion_type: null,
      exclusion_expires_at: null,
      reason: rawReason || '',
    };
  }

  if (EXPIRED_KEYWORDS.has(rawStatus)) {
    return {
      membership_status: 'expired',
      is_restricted: false,
      restriction_kind: null,
      exclusion_type: null,
      exclusion_expires_at: null,
      reason: rawReason || '',
    };
  }

  return {
    membership_status: 'active',
    is_restricted: false,
    restriction_kind: null,
    exclusion_type: null,
    exclusion_expires_at: null,
    reason: rawReason || '',
  };
}

function splitFullName(full) {
  const clean = String(full || '').trim();
  if (!clean) return { first_name: '', last_name: '' };
  if (clean.includes(',')) {
    const [last, ...rest] = clean.split(',');
    return {
      first_name: rest.join(' ').trim(),
      last_name: String(last || '').trim(),
    };
  }
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return { first_name: parts[0], last_name: 'Member' };
  return {
    first_name: parts[0],
    last_name: parts.slice(1).join(' '),
  };
}

function normalizeBlindLevels(rawLevels) {
  if (!Array.isArray(rawLevels)) return [];
  return rawLevels
    .map((lvl, idx) => {
      if (!lvl || typeof lvl !== 'object') return null;
      const sb = Math.max(0, Math.trunc(Number(lvl.small_blind ?? lvl.sb ?? lvl.smallBlind ?? 0) || 0));
      const bb = Math.max(0, Math.trunc(Number(lvl.big_blind ?? lvl.bb ?? lvl.bigBlind ?? 0) || 0));
      const ante = Math.max(0, Math.trunc(Number(lvl.ante ?? lvl.bb_ante ?? lvl.bigBlindAnte ?? 0) || 0));
      const duration = Math.max(1, Math.trunc(Number(lvl.duration_minutes ?? lvl.duration ?? lvl.minutes ?? 20) || 20));
      if (sb <= 0 && bb <= 0 && !lvl.is_break) return null;
      return {
        level: Math.trunc(Number(lvl.level) || idx + 1),
        small_blind: sb,
        big_blind: bb,
        ante,
        duration_minutes: duration,
        ...(lvl.is_break ? { is_break: true } : {}),
      };
    })
    .filter(Boolean);
}

/**
 * Extract normalized `commander_tournament_templates` payloads from a competitor
 * JSON bundle (or `tournaments` / `blind_structures` array).
 */
export function extractSwitchoverBlindTemplates(rawTemplates = [], detectedFormat = 'commander_csv') {
  if (!Array.isArray(rawTemplates)) return [];
  const out = [];
  for (let i = 0; i < rawTemplates.length; i += 1) {
    const item = rawTemplates[i];
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || item.title || item.template_name || item.event_name || '').trim().slice(0, 140);
    if (!name) continue;
    const levels = normalizeBlindLevels(
      item.blind_structure || item.levels || item.blinds || item.rounds || []
    );
    const buyinAmount = Math.max(0, Math.round(Number(item.buyin_amount ?? item.buy_in ?? item.buyIn ?? 0) || 0));
    const buyinFee = Math.max(0, Math.round(Number(item.buyin_fee ?? item.house_fee ?? item.entry_fee ?? 0) || 0));
    const startingChips = Math.max(500, Math.round(Number(item.starting_chips ?? item.starting_stack ?? item.chips ?? 15000) || 15000));
    const rawGame = String(item.tournament_type || item.game_type || 'nlh').trim().toLowerCase();
    const tournamentType = ['nlh', 'plo', 'plo8', 'mixed', 'limit_holdem', 'omaha', 'stud'].includes(rawGame)
      ? rawGame
      : 'nlh';

    out.push({
      name,
      tournament_type: tournamentType,
      buyin_amount: buyinAmount,
      buyin_fee: buyinFee,
      starting_chips: startingChips,
      blind_structure: levels,
      allows_rebuys: Boolean(item.allows_rebuys ?? item.rebuys),
      allows_addon: Boolean(item.allows_addon ?? item.addon),
      settings: {
        imported_from: detectedFormat,
        level_count: levels.length,
      },
    });
  }
  return out;
}

/**
 * Parse and reconcile a full competitor switchover payload (CSV string, JSON string,
 * or structured object `{ csv, rows, members, blind_structures, existing_members }`).
 */
export function parseCompetitorSwitchoverPayload(payload, options = {}) {
  let rawRows = [];
  let rawHeaders = [];
  let rawTemplates = [];

  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const parsedJson = JSON.parse(trimmed);
      return parseCompetitorSwitchoverPayload(parsedJson, options);
    }
    const parsedCsv = parseSwitchoverCsv(trimmed);
    rawHeaders = parsedCsv.headers;
    rawRows = parsedCsv.rows;
  } else if (Array.isArray(payload)) {
    rawRows = payload;
    rawHeaders = payload[0] && typeof payload[0] === 'object' ? Object.keys(payload[0]) : [];
  } else if (payload && typeof payload === 'object') {
    if (typeof payload.csv === 'string' && payload.csv.trim()) {
      const parsedCsv = parseSwitchoverCsv(payload.csv);
      rawHeaders = parsedCsv.headers;
      rawRows = parsedCsv.rows;
    } else if (Array.isArray(payload.members)) {
      rawRows = payload.members;
      rawHeaders = rawRows[0] && typeof rawRows[0] === 'object' ? Object.keys(rawRows[0]) : [];
    } else if (Array.isArray(payload.rows)) {
      rawRows = payload.rows;
      rawHeaders = rawRows[0] && typeof rawRows[0] === 'object' ? Object.keys(rawRows[0]) : [];
    }
    rawTemplates = payload.blind_structures || payload.tournament_templates || payload.tournaments || [];
  }

  const detectedFormat = options.forceFormat && COMPETITOR_FORMATS.includes(options.forceFormat)
    ? options.forceFormat
    : detectCompetitorExportFormat(
        payload && typeof payload === 'object' && !Array.isArray(payload)
          ? { ...payload, headers: rawHeaders.length ? rawHeaders : undefined }
          : rawHeaders.length
            ? rawHeaders
            : payload
      );

  const existingMembers = Array.isArray(options.existingMembers) ? options.existingMembers : [];
  const existingByPhone = new Map();
  const existingByEmail = new Map();
  const existingByMemberNumber = new Map();

  for (const ex of existingMembers) {
    if (!ex || typeof ex !== 'object') continue;
    const ph = normalizeSwitchoverPhone(ex.phone);
    const em = normalizeSwitchoverEmail(ex.email);
    const mn = String(ex.member_number || '').trim().toUpperCase();
    if (ph && !existingByPhone.has(ph)) existingByPhone.set(ph, ex);
    if (em && !existingByEmail.has(em)) existingByEmail.set(em, ex);
    if (mn && !existingByMemberNumber.has(mn)) existingByMemberNumber.set(mn, ex);
  }

  const seenBatchPhones = new Map();
  const seenBatchEmails = new Map();
  const seenBatchNumbers = new Map();

  const normalizedMembers = [];
  const selfExclusionRecords = [];
  const compOpeningEntries = [];
  const duplicates = [];
  const rejectedRows = [];

  let totalOpeningCompDollars = 0;
  let totalOpeningTimeMinutes = 0;
  let activePatronCount = 0;
  let bannedPatronCount = 0;
  let selfExcludedPatronCount = 0;

  for (let idx = 0; idx < rawRows.length; idx += 1) {
    const src = rawRows[idx];
    if (!src || typeof src !== 'object') continue;

    const norm = {};
    for (const [k, v] of Object.entries(src)) {
      norm[normalizeHeaderToken(k)] = v;
    }

    let firstName = String(
      pickField(norm, ['first_name', 'firstname', 'fname', 'given_name', 'player_first_name', 'patron_first'])
    ).trim();
    let lastName = String(
      pickField(norm, ['last_name', 'lastname', 'lname', 'surname', 'player_last_name', 'patron_last'])
    ).trim();

    if (!firstName || !lastName) {
      const fullName = pickField(norm, ['full_name', 'name', 'player_name', 'patron_name', 'display_name']);
      if (fullName) {
        const split = splitFullName(fullName);
        if (!firstName) firstName = split.first_name;
        if (!lastName) lastName = split.last_name;
      }
    }

    if (!firstName || !lastName) {
      rejectedRows.push({
        row_number: idx + 1,
        reason: 'Missing First Or Last Name',
      });
      continue;
    }

    const phone = normalizeSwitchoverPhone(
      pickField(norm, ['phone', 'mobile', 'cell', 'phone_number', 'cell_phone', 'mobile_phone'])
    );
    const email = normalizeSwitchoverEmail(
      pickField(norm, ['email', 'email_address', 'e_mail', 'patron_email'])
    );

    const rawCardNo = String(
      pickField(norm, [
        'member_number',
        'player_card_number',
        'card_no',
        'genesis_card_no',
        'ct_card_id',
        'pa_player_id',
        'bravo_id',
        'patron_id',
        'casinotrack_id',
        'card_number',
      ])
    )
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '');

    const memberNumber = rawCardNo || `SW-${detectedFormat.slice(0, 2).toUpperCase()}-${String(idx + 1).padStart(5, '0')}`;

    const compliance = resolvePatronComplianceStatus(norm);

    // Check intra-file duplicates (merge or flag; preserve stricter restriction!)
    const batchDupIdx =
      (phone && seenBatchPhones.has(phone) ? seenBatchPhones.get(phone) : undefined) ??
      (email && seenBatchEmails.has(email) ? seenBatchEmails.get(email) : undefined) ??
      (rawCardNo && seenBatchNumbers.has(rawCardNo) ? seenBatchNumbers.get(rawCardNo) : undefined);

    if (batchDupIdx !== undefined) {
      const prior = normalizedMembers[batchDupIdx];
      duplicates.push({
        row_number: idx + 1,
        scope: 'within_export',
        matched_key: phone || email || rawCardNo,
        name: `${firstName} ${lastName}`,
      });
      // Safety escalate: if duplicate row is banned or self_excluded, escalate the kept record!
      if (compliance.is_restricted && prior && prior.membership_status === 'active') {
        activePatronCount = Math.max(0, activePatronCount - 1);
        prior.membership_status = compliance.membership_status;
        prior.membership_active = false;
        if (compliance.membership_status === 'self_excluded') {
          selfExcludedPatronCount += 1;
          selfExclusionRecords.push({
            member_number: prior.member_number,
            patron_name: `${prior.first_name} ${prior.last_name}`,
            exclusion_type: compliance.exclusion_type,
            scope: 'venue',
            reason: compliance.reason,
            expires_at: compliance.exclusion_expires_at,
          });
        } else if (compliance.membership_status === 'banned') {
          bannedPatronCount += 1;
        }
      }
      continue;
    }

    const existingMatch =
      (rawCardNo && existingByMemberNumber.get(rawCardNo)) ||
      (phone && existingByPhone.get(phone)) ||
      (email && existingByEmail.get(email)) ||
      null;

    // Never allow a switchover update to re-activate an already banned or self-excluded DB member!
    let effectiveStatus = compliance.membership_status;
    if (existingMatch) {
      const exStatus = String(existingMatch.membership_status || '').toLowerCase();
      if ((exStatus === 'self_excluded' || exStatus === 'banned') && effectiveStatus === 'active') {
        effectiveStatus = exStatus;
      }
      duplicates.push({
        row_number: idx + 1,
        scope: 'existing_roster',
        existing_member_id: existingMatch.id || null,
        matched_key: rawCardNo || phone || email,
        name: `${firstName} ${lastName}`,
      });
    }

    // Comp & time opening balances
    const hasCentsField = norm.comp_bucket_cents !== undefined && String(norm.comp_bucket_cents).trim() !== '';
    const compBalance = hasCentsField
      ? parseMoneyDollars(norm.comp_bucket_cents, { isCents: true })
      : parseMoneyDollars(
          pickField(norm, [
            'comp_balance',
            'comp_dollars',
            'comp_bucket',
            'promo_bucks',
            'comps',
            'track_comp_pts',
          ])
        );

    const hasHoursField =
      norm.prepaid_hours !== undefined && String(norm.prepaid_hours).trim() !== '' && !norm.time_balance_minutes;
    const timeMinutes = hasHoursField
      ? parseMinutesValue(norm.prepaid_hours, { isHours: true })
      : parseMinutesValue(
          pickField(norm, [
            'time_balance_minutes',
            'prepaid_time_minutes',
            'time_bank_minutes',
            'time_minutes',
            'minutes_remaining',
          ])
        );

    const rawTier = String(
      pickField(norm, ['membership_tier', 'tier', 'bravo_tier', 'ct_tier_code', 'plan', 'member_level']) || 'standard'
    )
      .trim()
      .toLowerCase()
      .slice(0, 40);

    const dob = normalizeDateField(pickField(norm, ['date_of_birth', 'dob', 'birthdate', 'birth_date']));
    const expires = normalizeDateField(
      pickField(norm, ['membership_expires', 'club_expire_date', 'expires_at', 'expiration_date', 'expiry'])
    );

    const baseNotes = String(pickField(norm, ['notes', 'comments', 'patron_notes']) || '').trim();
    const noteParts = [baseNotes];
    if (effectiveStatus === 'self_excluded') {
      noteParts.push(`[SELF_EXCLUSION:switchover:${compliance.reason.slice(0, 120)}]`);
    } else if (effectiveStatus === 'banned') {
      noteParts.push(`[SWITCHOVER_BAN:${compliance.reason.slice(0, 120)}]`);
    }
    const cleanNotes = noteParts.filter(Boolean).join(' ').slice(0, 1000);

    const memberRecord = {
      source_row: idx + 1,
      existing_member_id: existingMatch?.id || null,
      first_name: firstName.slice(0, 80),
      last_name: lastName.slice(0, 80),
      phone: phone || null,
      email: email || null,
      member_number: memberNumber.slice(0, 64),
      qr_code: `CMD-${memberNumber.slice(0, 56)}`,
      membership_tier: rawTier || 'standard',
      membership_status: effectiveStatus,
      membership_active: effectiveStatus === 'active',
      date_of_birth: dob,
      membership_expires: expires ? (zonedDayStart(addDaysToKey(expires, 1))?.toISOString() || null) : null,
      comp_balance: compBalance,
      time_balance_minutes: timeMinutes,
      notes: cleanNotes,
    };

    const keptIndex = normalizedMembers.length;
    normalizedMembers.push(memberRecord);
    if (phone) seenBatchPhones.set(phone, keptIndex);
    if (email) seenBatchEmails.set(email, keptIndex);
    if (rawCardNo) seenBatchNumbers.set(rawCardNo, keptIndex);

    totalOpeningCompDollars = Math.round(((totalOpeningCompDollars + compBalance) + Number.EPSILON) * 100) / 100;
    totalOpeningTimeMinutes += timeMinutes;

    if (effectiveStatus === 'self_excluded') {
      selfExcludedPatronCount += 1;
      selfExclusionRecords.push({
        member_number: memberRecord.member_number,
        existing_member_id: existingMatch?.id || null,
        patron_name: `${memberRecord.first_name} ${memberRecord.last_name}`,
        exclusion_type: compliance.exclusion_type || 'self_exclusion',
        scope: 'venue',
        reason: compliance.reason,
        expires_at: compliance.exclusion_expires_at,
      });
    } else if (effectiveStatus === 'banned') {
      bannedPatronCount += 1;
    } else if (effectiveStatus === 'active') {
      activePatronCount += 1;
    }

    if (compBalance > 0) {
      compOpeningEntries.push({
        member_number: memberRecord.member_number,
        patron_name: `${memberRecord.first_name} ${memberRecord.last_name}`,
        amount: compBalance,
        transaction_type: 'adjust',
        description: `Switchover Opening Comp Balance (${detectedFormat})`,
      });
    }
  }

  const blindTemplates = extractSwitchoverBlindTemplates(rawTemplates, detectedFormat);

  return {
    detected_format: detectedFormat,
    summary: {
      total_input_rows: rawRows.length,
      valid_members: normalizedMembers.length,
      new_members: normalizedMembers.filter((m) => !m.existing_member_id).length,
      existing_matches: normalizedMembers.filter((m) => Boolean(m.existing_member_id)).length,
      active_patrons: activePatronCount,
      banned_patrons_preserved: bannedPatronCount,
      self_excluded_patrons_preserved: selfExcludedPatronCount,
      restricted_patrons_total: bannedPatronCount + selfExcludedPatronCount,
      duplicate_rows_reconciled: duplicates.length,
      rejected_rows: rejectedRows.length,
      opening_comp_total_dollars: totalOpeningCompDollars,
      opening_time_total_minutes: totalOpeningTimeMinutes,
      blind_templates_detected: blindTemplates.length,
    },
    members: normalizedMembers,
    self_exclusions: selfExclusionRecords,
    comp_opening_entries: compOpeningEntries,
    blind_templates: blindTemplates,
    duplicates,
    rejected_rows: rejectedRows,
  };
}
