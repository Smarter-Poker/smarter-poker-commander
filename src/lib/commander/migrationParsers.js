/**
 * 10-Minute Bravo / PokerAtlas / TableCaptain / `.tdt` Switcher Migration Parsers (P2-29)
 *
 * Auto-detects legacy competitor poker room exports:
 *   - Bravo Poker Live CSV (`bravo_csv`)
 *   - PokerAtlas CSV (`pokeratlas_csv`)
 *   - TableCaptain CSV (`tablecaptain_csv`)
 *   - Generic Member CSV (`generic_csv`)
 *   - Tournament Director `.tdt` Structure Files (`tournament_director_tdt` — XML, JSON, or INI)
 *
 * Normalizes phone numbers, dates of birth, member card numbers, comp balances,
 * and blind structure levels, producing a deterministic dry-run reconciliation report:
 *   `{ totalRows, validMembers, duplicatePhones, totalCompBalanceDollars, parsedBlindLevels, ... }`
 */

const BRAVO_SIGNATURE_HEADERS = new Set([
  'bravoid', 'patronfirstname', 'patronlastname', 'smsphone', 'patronemail',
  'patrondob', 'compamt', 'loyaltytier', 'patronstatus', 'cardexpires',
]);

const POKERATLAS_SIGNATURE_HEADERS = new Set([
  'pokeratlasid', 'atlasid', 'playerid', 'playerfirstname', 'playerlastname',
  'phonenumber', 'membershipexpiration', 'pointsbalance', 'playerstatus',
]);

const TABLECAPTAIN_SIGNATURE_HEADERS = new Set([
  'timebankminutes', 'clubcardnumber', 'staffnotes', 'membershiptype', 'mobilephone',
]);

const CASINOTRACK_SIGNATURE_HEADERS = new Set([
  'casinotrackid', 'ctaccountid', 'ctcardid', 'trackcomppts', 'selfexclflag', 'bancode', 'cageaccountno', 'cttiercode',
]);

const HEADER_TO_FIELD = Object.freeze({
  // First Name
  firstname: 'first_name',
  fname: 'first_name',
  first: 'first_name',
  patronfirstname: 'first_name',
  playerfirstname: 'first_name',
  givenname: 'first_name',
  // Last Name
  lastname: 'last_name',
  lname: 'last_name',
  last: 'last_name',
  patronlastname: 'last_name',
  playerlastname: 'last_name',
  surname: 'last_name',
  // Full Name (split fallback)
  fullname: 'full_name',
  patronname: 'full_name',
  playername: 'full_name',
  membername: 'full_name',
  displayname: 'full_name',
  guestname: 'full_name',
  attendeename: 'full_name',
  name: 'full_name',
  // Phone
  phone: 'phone',
  phonenumber: 'phone',
  mobile: 'phone',
  mobilephone: 'phone',
  cell: 'phone',
  cellphone: 'phone',
  smsphone: 'phone',
  telephone: 'phone',
  primaryphone: 'phone',
  // Email
  email: 'email',
  emailaddress: 'email',
  emailaddr: 'email',
  patronemail: 'email',
  // Member Number
  membernumber: 'member_number',
  memberno: 'member_number',
  memberid: 'member_number',
  bravoid: 'member_number',
  patronnumber: 'member_number',
  pokeratlasid: 'member_number',
  atlasid: 'member_number',
  playerid: 'member_number',
  cardnumber: 'member_number',
  cardid: 'member_number',
  clubcard: 'member_number',
  clubcardnumber: 'member_number',
  loyaltycard: 'member_number',
  playercard: 'member_number',
  casinotrackid: 'member_number',
  ctaccountid: 'member_number',
  ctcardid: 'member_number',
  cageaccountno: 'member_number',
  badgeid: 'member_number',
  ticketnumber: 'member_number',
  // Date Of Birth
  dob: 'date_of_birth',
  dateofbirth: 'date_of_birth',
  birthdate: 'date_of_birth',
  patrondob: 'date_of_birth',
  birthday: 'date_of_birth',
  // Comp Balance ($)
  compbalance: 'comp_balance',
  compamt: 'comp_balance',
  compdollars: 'comp_balance',
  comps: 'comp_balance',
  rewardbalance: 'comp_balance',
  trackcomppts: 'comp_balance',
  comp: 'comp_balance',
  // Time Balance (Minutes)
  timebalance: 'time_balance_minutes',
  timebalanceminutes: 'time_balance_minutes',
  timeminutes: 'time_balance_minutes',
  timebankminutes: 'time_balance_minutes',
  seattime: 'time_balance_minutes',
  seattimeminutes: 'time_balance_minutes',
  // Reward Points
  pointsbalance: 'starting_reward_points',
  loyaltypoints: 'starting_reward_points',
  rewardpoints: 'starting_reward_points',
  rewardspoints: 'starting_reward_points',
  bravopoints: 'starting_reward_points',
  patronpoints: 'starting_reward_points',
  playerpoints: 'starting_reward_points',
  startingrewardpoints: 'starting_reward_points',
  points: 'starting_reward_points',
  // Tier & Expiry & Status
  membershiptier: 'membership_tier',
  membership: 'membership_tier',
  membershiptype: 'membership_tier',
  membershiplevel: 'membership_tier',
  loyaltytier: 'membership_tier',
  playertier: 'membership_tier',
  cttiercode: 'membership_tier',
  tier: 'membership_tier',
  membershipexpires: 'membership_expires',
  membershipexpiration: 'membership_expires',
  cardexpires: 'membership_expires',
  cardexpiration: 'membership_expires',
  expirationdate: 'membership_expires',
  expires: 'membership_expires',
  membershipstatus: 'membership_status',
  patronstatus: 'membership_status',
  playerstatus: 'membership_status',
  accountstatus: 'membership_status',
  cardstatus: 'membership_status',
  selfexclflag: 'membership_status',
  bancode: 'membership_status',
  status: 'membership_status',
  // Notes & Address
  notes: 'notes',
  patronnotes: 'notes',
  staffnotes: 'notes',
  playernotes: 'notes',
  floornotes: 'notes',
  remarks: 'notes',
  comments: 'notes',
  address: 'address',
  streetaddress: 'address',
  addr1: 'address',
  address1: 'address',
  street: 'address',
  city: 'city',
  state: 'state',
  statecode: 'state',
  zip: 'zip',
  zipcode: 'zip',
  postal: 'zip',
  postalcode: 'zip',
});

function cleanInvisibleText(raw) {
  return String(raw ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ');
}

function cleanHeaderKey(raw) {
  return cleanInvisibleText(raw).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function detectCsvDelimiter(text) {
  let inQuotes = false;
  let commas = 0;
  let tabs = 0;
  let semis = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') { i += 1; continue; }
      if (ch === '"') inQuotes = false;
      continue;
    }
    if (ch === '"') { inQuotes = true; continue; }
    if (ch === '\r' || ch === '\n') {
      if (commas > 0 || tabs > 0 || semis > 0) break;
      continue;
    }
    if (ch === ',') commas += 1;
    else if (ch === '\t') tabs += 1;
    else if (ch === ';') semis += 1;
  }
  if (tabs > commas && tabs >= semis) return '\t';
  if (semis > 0 && commas === 0) return ';';
  return ',';
}

export function splitFullNamePair(rawFull) {
  const clean = cleanInvisibleText(rawFull).trim();
  if (!clean) return { first_name: '', last_name: '' };
  if (clean.includes(',')) {
    const [last, ...rest] = clean.split(',');
    return {
      first_name: rest.join(' ').trim(),
      last_name: String(last || '').trim(),
    };
  }
  const parts = clean.split(/\s+/);
  if (parts.length < 2) return { first_name: parts[0] || '', last_name: '' };
  return {
    first_name: parts[0],
    last_name: parts.slice(1).join(' '),
  };
}

/**
 * RFC-4180 compliant CSV/TSV parser handling UTF-8 BOM, invisible NBSP/ZWSP,
 * auto-detected delimiters (comma, tab, semicolon), quoted delimiters, and CRLF.
 */
export function parseRfc4180Csv(rawText) {
  const text = cleanInvisibleText(rawText);
  const delim = detectCsvDelimiter(text);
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
    } else if (ch === delim) {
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
  if (records.length === 0) return { headers: [], rows: [] };
  return { headers: records[0], rows: records.slice(1) };
}

/**
 * Normalize US/International phone string to canonical 10-digit US (`NXXNXXXXXX`)
 * or `+` digits so duplicate phones across formats (`(512) 555-0199` vs `+1-512-555-0199`)
 * always match accurately.
 */
export function normalizeMigrationPhone(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const digits = s.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length === 11 && digits.startsWith('1')) {
    return digits.slice(1);
  }
  if (digits.length === 10) {
    return digits;
  }
  if (digits.length >= 7 && digits.length <= 15) {
    return s.startsWith('+') ? `+${digits}` : digits;
  }
  return null;
}

/**
 * Normalize YYYY-MM-DD, MM/DD/YYYY, M/D/YY, or ISO timestamp into YYYY-MM-DD.
 */
export function normalizeMigrationDob(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(s);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    if (isValidCalendarYmd(Number(y), Number(m), Number(d))) return `${y}-${m}-${d}`;
    return null;
  }
  const mdy4 = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s);
  if (mdy4) {
    const mm = Number(mdy4[1]);
    const dd = Number(mdy4[2]);
    const yy = Number(mdy4[3]);
    if (isValidCalendarYmd(yy, mm, dd)) {
      return `${String(yy).padStart(4, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
    return null;
  }
  const mdy2 = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2})$/.exec(s);
  if (mdy2) {
    const mm = Number(mdy2[1]);
    const dd = Number(mdy2[2]);
    const twoDigit = Number(mdy2[3]);
    const yy = twoDigit >= 25 ? 1900 + twoDigit : 2000 + twoDigit;
    if (isValidCalendarYmd(yy, mm, dd)) {
      return `${String(yy)}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
  }
  return null;
}

function isValidCalendarYmd(y, m, d) {
  if (!Number.isInteger(y) || y < 1900 || y > 2100) return false;
  if (!Number.isInteger(m) || m < 1 || m > 12) return false;
  if (!Number.isInteger(d) || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function normalizeMigrationCompDollars(raw) {
  if (raw === undefined || raw === null) return 0;
  let text = String(raw).trim();
  if (!text) return 0;
  // Accounting negative format `(12.50)` or `-12.50` clamps to 0 opening comp balance
  if (/^\(.*\)$/.test(text) || text.startsWith('-')) return 0;
  text = text.replace(/^\$\s*/, '').replace(/,/g, '');
  const val = Number(text);
  if (!Number.isFinite(val) || val <= 0) return 0;
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

/**
 * Detect whether raw file text or filename is Bravo CSV, PokerAtlas CSV,
 * TableCaptain CSV, Generic CSV, or Tournament Director `.tdt`.
 */
export function detectMigrationSource(rawText, fileName = '') {
  const cleanName = String(fileName || '').trim().toLowerCase();
  const trimmed = String(rawText || '').replace(/^\uFEFF/, '').trim();

  if (
    cleanName.endsWith('.tdt')
    || /^<\?xml\b/i.test(trimmed)
    || /<(?:Tournament|TournamentDirector|TDTournament|BlindLevels|Levels)\b/i.test(trimmed)
    || /^\[(?:Tournament|Level\s*\d+|Blinds)\]/im.test(trimmed)
  ) {
    return 'tournament_director_tdt';
  }

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && (Array.isArray(parsed.levels) || Array.isArray(parsed.blindLevels) || Array.isArray(parsed.Rounds) || parsed.TournamentName)) {
        return 'tournament_director_tdt';
      }
    } catch {
      // Not JSON .tdt
    }
  }

  const { headers } = parseRfc4180Csv(trimmed.split(/\r?\n/).slice(0, 3).join('\n'));
  const normHeaders = headers.map(cleanHeaderKey);

  let bravoScore = 0;
  let atlasScore = 0;
  let captainScore = 0;
  let casinoTrackScore = 0;

  for (const h of normHeaders) {
    if (BRAVO_SIGNATURE_HEADERS.has(h)) bravoScore += 2;
    if (POKERATLAS_SIGNATURE_HEADERS.has(h)) atlasScore += 2;
    if (TABLECAPTAIN_SIGNATURE_HEADERS.has(h)) captainScore += 2;
    if (CASINOTRACK_SIGNATURE_HEADERS.has(h)) casinoTrackScore += 2;
  }

  const maxScore = Math.max(bravoScore, atlasScore, captainScore, casinoTrackScore);
  if (maxScore >= 2) {
    if (bravoScore === maxScore) return 'bravo_csv';
    if (atlasScore === maxScore) return 'pokeratlas_csv';
    if (captainScore === maxScore) return 'tablecaptain_csv';
    if (casinoTrackScore === maxScore) return 'casinotrack_csv';
  }
  return 'generic_csv';
}

const SOURCE_LABELS = Object.freeze({
  bravo_csv: 'Bravo Poker Live CSV',
  pokeratlas_csv: 'PokerAtlas CSV',
  tablecaptain_csv: 'TableCaptain CSV',
  casinotrack_csv: 'CasinoTrack CSV',
  generic_csv: 'Standard Member CSV',
  tournament_director_tdt: 'Tournament Director (.tdt)',
});

/**
 * Parse Tournament Director `.tdt` files (XML, JSON, or INI section format)
 * into Commander `blind_structure` array (`{ level, small_blind, big_blind, ante, duration_minutes, is_break, break_label }`).
 */
export function parseTournamentDirectorTdt(rawText) {
  const trimmed = String(rawText || '').replace(/^\uFEFF/, '').trim();
  const blindStructure = [];
  let tournamentName = 'Imported Tournament Structure';
  let startingChips = null;

  if (!trimmed) {
    return { tournamentName, startingChips, blindStructure };
  }

  // 1. JSON-encoded .tdt (TD v3.7+ export)
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed);
      tournamentName = String(obj.TournamentName || obj.name || obj.title || tournamentName).trim();
      if (Number(obj.StartingChips || obj.starting_chips) > 0) {
        startingChips = Math.round(Number(obj.StartingChips || obj.starting_chips));
      }
      const rawLevels = obj.Rounds || obj.Levels || obj.levels || obj.blindLevels || [];
      let playLevel = 0;
      for (const item of Array.isArray(rawLevels) ? rawLevels : []) {
        const isBreak = Boolean(item.IsBreak || item.is_break || item.break || String(item.Type || '').toLowerCase() === 'break');
        const duration = Math.max(1, Math.round(Number(item.Minutes ?? item.DurationMinutes ?? item.duration_minutes ?? item.Length ?? 20) || 20));
        if (isBreak) {
          blindStructure.push({
            level: playLevel,
            is_break: true,
            break_label: String(item.BreakName || item.Label || item.label || 'Break').trim(),
            duration_minutes: duration,
            small_blind: 0,
            big_blind: 0,
            ante: 0,
          });
        } else {
          playLevel += 1;
          blindStructure.push({
            level: playLevel,
            is_break: false,
            small_blind: Math.max(0, Math.round(Number(item.SmallBlind ?? item.small_blind ?? item.SB ?? 0) || 0)),
            big_blind: Math.max(0, Math.round(Number(item.BigBlind ?? item.big_blind ?? item.BB ?? 0) || 0)),
            ante: Math.max(0, Math.round(Number(item.Ante ?? item.ante ?? item.BigBlindAnte ?? 0) || 0)),
            duration_minutes: duration,
          });
        }
      }
      return { tournamentName, startingChips, blindStructure };
    } catch {
      // Fall through to XML/INI parser
    }
  }

  // 2. XML-encoded .tdt (`<Level .../>`, `<Round ...>`, or `<Break .../>`)
  if (trimmed.includes('<')) {
    const nameMatch = /<(?:TournamentName|Name|Title)>([^<]+)<\//i.exec(trimmed)
      || /\bTournamentName\s*=\s*"([^"]+)"/i.exec(trimmed);
    if (nameMatch?.[1]) tournamentName = nameMatch[1].trim();
    const chipsMatch = /<(?:StartingChips|BuyinChips|StartStack)>(\d+)<\//i.exec(trimmed)
      || /\bStartingChips\s*=\s*"(\d+)"/i.exec(trimmed);
    if (chipsMatch?.[1]) startingChips = Number(chipsMatch[1]);

    const readAttrOrChild = (tagAttrs, innerBody, names) => {
      for (const n of names) {
        const attrRe = new RegExp(`\\b${n}\\s*=\\s*"([^"]*)"`, 'i');
        const am = attrRe.exec(tagAttrs);
        if (am) return am[1].trim();
        if (innerBody) {
          const childRe = new RegExp(`<${n}>([^<]*)</${n}>`, 'i');
          const cm = childRe.exec(innerBody);
          if (cm) return cm[1].trim();
        }
      }
      return null;
    };

    const nodeRe = /<(Level|Round|BlindLevel|Break)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/gi;
    let playLevel = 0;
    for (const m of trimmed.matchAll(nodeRe)) {
      const tagName = m[1].toLowerCase();
      const attrs = m[2] || '';
      const inner = m[3] || '';
      const isBreakAttr = readAttrOrChild(attrs, inner, ['IsBreak', 'Break', 'Type']);
      const isBreak = tagName === 'break'
        || /^(true|1|yes|break)$/i.test(String(isBreakAttr || ''));
      const duration = Math.max(
        1,
        Math.round(Number(readAttrOrChild(attrs, inner, ['Minutes', 'Duration', 'Length', 'Time', 'DurationMinutes']) || 20) || 20)
      );

      if (isBreak) {
        blindStructure.push({
          level: playLevel,
          is_break: true,
          break_label: readAttrOrChild(attrs, inner, ['Name', 'Label', 'Description']) || 'Break',
          duration_minutes: duration,
          small_blind: 0,
          big_blind: 0,
          ante: 0,
        });
      } else {
        const sb = Math.max(0, Math.round(Number(readAttrOrChild(attrs, inner, ['SmallBlind', 'SB', 'Small']) || 0) || 0));
        const bb = Math.max(0, Math.round(Number(readAttrOrChild(attrs, inner, ['BigBlind', 'BB', 'Big']) || 0) || 0));
        const ante = Math.max(0, Math.round(Number(readAttrOrChild(attrs, inner, ['Ante', 'BigBlindAnte', 'BBA']) || 0) || 0));
        if (sb > 0 || bb > 0) {
          playLevel += 1;
          blindStructure.push({
            level: playLevel,
            is_break: false,
            small_blind: sb,
            big_blind: bb,
            ante,
            duration_minutes: duration,
          });
        }
      }
    }
    return { tournamentName, startingChips, blindStructure };
  }

  // 3. INI / Key-Value .tdt (`[Tournament]`, `[Level 1]`, `[Break]`)
  const sections = trimmed.split(/(?=^\[[^\]]+\])/m);
  let playLevel = 0;
  for (const sec of sections) {
    const headerMatch = /^\[([^\]]+)\]/.exec(sec.trim());
    if (!headerMatch) continue;
    const secName = headerMatch[1].trim();
    const kv = {};
    for (const line of sec.split(/\r?\n/).slice(1)) {
      const eq = line.indexOf('=');
      if (eq > 0) {
        kv[cleanHeaderKey(line.slice(0, eq))] = line.slice(eq + 1).trim();
      }
    }
    if (/^tournament$/i.test(secName)) {
      if (kv.name || kv.tournamentname) tournamentName = kv.name || kv.tournamentname;
      if (Number(kv.startingchips) > 0) startingChips = Math.round(Number(kv.startingchips));
    } else if (/^break/i.test(secName) || /^(true|1)$/i.test(kv.isbreak || '')) {
      blindStructure.push({
        level: playLevel,
        is_break: true,
        break_label: kv.label || kv.name || 'Break',
        duration_minutes: Math.max(1, Math.round(Number(kv.minutes || kv.duration || 15) || 15)),
        small_blind: 0,
        big_blind: 0,
        ante: 0,
      });
    } else if (/^(level|round)/i.test(secName)) {
      const sb = Math.max(0, Math.round(Number(kv.smallblind || kv.sb || 0) || 0));
      const bb = Math.max(0, Math.round(Number(kv.bigblind || kv.bb || 0) || 0));
      const ante = Math.max(0, Math.round(Number(kv.ante || kv.bba || 0) || 0));
      if (sb > 0 || bb > 0) {
        playLevel += 1;
        blindStructure.push({
          level: playLevel,
          is_break: false,
          small_blind: sb,
          big_blind: bb,
          ante,
          duration_minutes: Math.max(1, Math.round(Number(kv.minutes || kv.duration || 20) || 20)),
        });
      }
    }
  }

  return { tournamentName, startingChips, blindStructure };
}

/**
 * Full auto-detecting migration parser & dry-run reconciliation report generator.
 * Accepts raw text (CSV or `.tdt`) OR pre-mapped row objects.
 */
export function parseSwitcherMigrationInput(input, { fileName = '', explicitFormat = null } = {}) {
  // Handle pre-parsed array of member row objects (e.g. from POST /api/members/import)
  if (Array.isArray(input)) {
    return reconcileMemberObjects(input, {
      sourceFormat: explicitFormat || 'generic_csv',
      sourceLabel: SOURCE_LABELS[explicitFormat] || 'Member Batch Import',
    });
  }

  const rawText = String(input || '');
  const detected = explicitFormat || detectMigrationSource(rawText, fileName);

  if (detected === 'tournament_director_tdt') {
    const tdt = parseTournamentDirectorTdt(rawText);
    const playLevels = tdt.blindStructure.filter((l) => !l.is_break).length;
    return {
      sourceFormat: 'tournament_director_tdt',
      sourceLabel: SOURCE_LABELS.tournament_director_tdt,
      totalRows: tdt.blindStructure.length,
      validMembers: 0,
      invalidRows: 0,
      duplicatePhones: 0,
      totalCompBalanceDollars: 0,
      totalTimeBalanceMinutes: 0,
      parsedBlindLevels: playLevels,
      totalStructureItems: tdt.blindStructure.length,
      tournamentName: tdt.tournamentName,
      startingChips: tdt.startingChips,
      blindStructure: tdt.blindStructure,
      normalizedRows: [],
      duplicatePhoneDetails: [],
      warnings: playLevels === 0 ? ['No Valid Blind Levels Found In .tdt Structure File'] : [],
    };
  }

  const { headers, rows } = parseRfc4180Csv(rawText);
  const colToField = {};
  const claimedFields = new Set();
  headers.forEach((h, idx) => {
    const mapped = HEADER_TO_FIELD[cleanHeaderKey(h)];
    if (mapped && !claimedFields.has(mapped)) {
      colToField[idx] = mapped;
      claimedFields.add(mapped);
    }
  });

  const rawObjects = rows.map((cells) => {
    const obj = {};
    Object.entries(colToField).forEach(([colIdx, field]) => {
      const val = cells[Number(colIdx)];
      if (val !== undefined && val !== '') obj[field] = val;
    });
    if ((!obj.first_name || !obj.last_name) && obj.full_name) {
      const split = splitFullNamePair(obj.full_name);
      if (split.first_name && split.last_name) {
        obj.first_name = obj.first_name || split.first_name;
        obj.last_name = obj.last_name || split.last_name;
      }
    }
    return obj;
  });

  return reconcileMemberObjects(rawObjects, {
    sourceFormat: detected,
    sourceLabel: SOURCE_LABELS[detected] || SOURCE_LABELS.generic_csv,
    headers,
    columnMapping: colToField,
  });
}

function reconcileMemberObjects(rawObjects, { sourceFormat, sourceLabel, headers = [], columnMapping = {} }) {
  const seenPhones = new Map();
  const duplicatePhoneDetails = [];
  const normalizedRows = [];
  const warnings = [];
  let validMembers = 0;
  let invalidRows = 0;
  let duplicatePhones = 0;
  let totalCompCents = 0;
  let totalTimeBalanceMinutes = 0;

  rawObjects.forEach((raw, idx) => {
    const rowNumber = idx + 1;
    const firstName = String(raw?.first_name || '').trim();
    const lastName = String(raw?.last_name || '').trim();
    const normPhone = normalizeMigrationPhone(raw?.phone);
    const normDob = normalizeMigrationDob(raw?.date_of_birth);
    const compDollars = normalizeMigrationCompDollars(raw?.comp_balance);
    const timeMins = Math.max(0, Math.round(Number(String(raw?.time_balance_minutes ?? '0').replace(/,/g, '')) || 0));
    const memberNumber = raw?.member_number ? String(raw.member_number).trim() : '';

    if (normPhone) {
      if (seenPhones.has(normPhone)) {
        duplicatePhones += 1;
        duplicatePhoneDetails.push({
          row: rowNumber,
          firstRow: seenPhones.get(normPhone),
          phone: normPhone,
          name: `${firstName} ${lastName}`.trim() || `Row ${rowNumber}`,
        });
      } else {
        seenPhones.set(normPhone, rowNumber);
      }
    }

    if (!firstName || !lastName) {
      invalidRows += 1;
      return;
    }

    if (raw?.date_of_birth && !normDob) {
      warnings.push(`Row ${rowNumber}: Unrecognized Date Of Birth "${raw.date_of_birth}"`);
    }

    validMembers += 1;
    totalCompCents += Math.round(compDollars * 100);
    totalTimeBalanceMinutes += timeMins;

    normalizedRows.push({
      ...raw,
      first_name: firstName,
      last_name: lastName,
      ...(normPhone ? { phone: normPhone } : {}),
      ...(normDob ? { date_of_birth: normDob } : {}),
      ...(memberNumber ? { member_number: memberNumber } : {}),
      ...(raw?.comp_balance !== undefined && raw?.comp_balance !== '' ? { comp_balance: compDollars } : {}),
      ...(raw?.time_balance_minutes !== undefined && raw?.time_balance_minutes !== '' ? { time_balance_minutes: timeMins } : {}),
    });
  });

  return {
    sourceFormat,
    sourceLabel,
    headers,
    columnMapping,
    totalRows: rawObjects.length,
    validMembers,
    invalidRows,
    duplicatePhones,
    totalCompBalanceDollars: Math.round(totalCompCents) / 100,
    totalTimeBalanceMinutes,
    parsedBlindLevels: 0,
    blindStructure: [],
    normalizedRows,
    duplicatePhoneDetails: duplicatePhoneDetails.slice(0, 50),
    warnings: warnings.slice(0, 50),
  };
}
