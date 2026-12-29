/**
 * Member Import near-duplicate finder.
 *
 * The importer already refuses exact duplicates (same email, same 10-digit
 * phone, identical first+last name). This module finds the rows that are very
 * likely the same person anyway: a nickname (Mike / Michael), an accent
 * (Jose / Jos\u00e9), a one-digit phone typo, a mistyped email. It is pure,
 * dependency free and safe in the browser and in Node.
 *
 * Speed comes from blocking: existing members are indexed by last-name sound
 * key, by birth date, by phone with one digit masked (or one adjacent pair
 * swapped) and by email local part, and an incoming row is only compared with
 * the members found in its own buckets.
 */

const RAW_GROUPS = [
  ['michael', 'mike', 'mikey', 'mick', 'mickey'],
  ['william', 'will', 'bill', 'billy', 'willy', 'willie', 'liam'],
  ['robert', 'rob', 'bob', 'bobby', 'robbie', 'bert'],
  ['richard', 'rick', 'rich', 'dick', 'ricky', 'richie'],
  ['jonathan', 'jon', 'john', 'johnny', 'jonny', 'jack'],
  ['james', 'jim', 'jimmy', 'jamie', 'jimbo'],
  ['joseph', 'joe', 'joey'],
  ['thomas', 'tom', 'tommy'],
  ['christopher', 'chris', 'topher', 'kit'],
  ['alexander', 'alex', 'xander', 'sasha', 'alec', 'al'],
  ['alexandra', 'alex', 'sandra', 'sandy', 'lexi', 'alexa'],
  ['elizabeth', 'liz', 'beth', 'betty', 'eliza', 'lizzie', 'libby'],
  ['katherine', 'kathy', 'kate', 'katie', 'catherine', 'cathy', 'kathryn', 'kat', 'kitty'],
  ['margaret', 'maggie', 'meg', 'peggy', 'marge', 'margie', 'greta'],
  ['daniel', 'dan', 'danny'],
  ['david', 'dave', 'davey'],
  ['steven', 'steve', 'stephen', 'stevie'],
  ['edward', 'ed', 'eddie', 'ted', 'teddy', 'ned'],
  ['anthony', 'tony'],
  ['andrew', 'andy', 'drew'],
  ['matthew', 'matt', 'matty'],
  ['nicholas', 'nick', 'nicky', 'nico'],
  ['benjamin', 'ben', 'benny', 'benji'],
  ['samuel', 'sam', 'sammy'],
  ['samantha', 'sam', 'sammie'],
  ['patrick', 'pat', 'paddy'],
  ['patricia', 'pat', 'patty', 'trish', 'tricia'],
  ['charles', 'charlie', 'chuck', 'chas'],
  ['timothy', 'tim', 'timmy'],
  ['gregory', 'greg'],
  ['jeffrey', 'jeff', 'geoffrey'],
  ['kenneth', 'ken', 'kenny'],
  ['ronald', 'ron', 'ronnie'],
  ['donald', 'don', 'donnie'],
  ['lawrence', 'larry', 'laurence'],
  ['raymond', 'ray'],
  ['gerald', 'jerry', 'gerry'],
  ['harold', 'harry', 'hal'],
  ['henry', 'hank', 'harry'],
  ['frederick', 'fred', 'freddie', 'freddy'],
  ['peter', 'pete'],
  ['phillip', 'phil', 'philip'],
  ['zachary', 'zach', 'zack'],
  ['joshua', 'josh'],
  ['nathaniel', 'nate', 'nathan', 'nat'],
  ['jacob', 'jake'],
  ['vincent', 'vince', 'vinny'],
  ['douglas', 'doug'],
  ['eugene', 'gene'],
  ['leonard', 'leo', 'len', 'lenny'],
  ['walter', 'walt', 'wally'],
  ['albert', 'al', 'bert'],
  ['jennifer', 'jen', 'jenn', 'jenny'],
  ['jessica', 'jess', 'jessie'],
  ['rebecca', 'becky', 'becca'],
  ['susan', 'sue', 'susie', 'suzanne'],
  ['deborah', 'debbie', 'deb', 'debra'],
  ['victoria', 'vicky', 'vicki', 'tori'],
  ['jacqueline', 'jackie'],
  ['christina', 'christine', 'tina', 'chris'],
  ['amanda', 'mandy'],
  ['barbara', 'barb', 'barbie'],
  ['dorothy', 'dot', 'dottie'],
  ['abigail', 'abby', 'gail'],
  ['theresa', 'teresa', 'terry', 'tess', 'tessa'],
  ['pamela', 'pam'],
  ['cynthia', 'cindy'],
  ['kimberly', 'kim'],
  ['melissa', 'missy', 'mel'],
  ['stephanie', 'steph'],
  ['francis', 'frank', 'fran'],
  ['jose', 'pepe', 'chepe', 'pepito'],
  ['francisco', 'paco', 'pancho', 'frank', 'fran', 'curro'],
  ['guadalupe', 'lupe', 'lupita'],
  ['jesus', 'chuy', 'chucho'],
  ['ignacio', 'nacho'],
  ['alejandro', 'alex', 'alejo', 'jandro'],
  ['eduardo', 'lalo', 'eddie'],
  ['enrique', 'kike', 'quique'],
  ['manuel', 'manolo', 'manny', 'lolo'],
  ['antonio', 'tono', 'toni', 'tony'],
  ['roberto', 'beto', 'rober'],
  ['alberto', 'beto'],
  ['guillermo', 'memo', 'guille'],
  ['ricardo', 'richi', 'rick'],
  ['fernando', 'nando', 'fer'],
  ['rafael', 'rafa'],
  ['santiago', 'santi', 'chago'],
  ['javier', 'javi'],
  ['luis', 'lucho'],
  ['maria', 'mari', 'marisa'],
  ['dolores', 'lola', 'lolita'],
  ['concepcion', 'concha', 'conchita'],
  ['mercedes', 'meche', 'merche'],
  ['rosario', 'charo', 'chayo'],
  ['consuelo', 'chelo'],
  ['isabel', 'chabela', 'isa', 'bela'],
  ['pedro', 'perico'],
  ['gabriel', 'gabe', 'gabi'],
  ['gabriela', 'gabby', 'gabi'],
  ['juan', 'juanito', 'juancho'],
];

/**
 * Common English and Spanish given-name variant groups. The first entry of
 * each group is its canonical root. A name may appear in more than one group
 * (Alex, Frank); two names match when they share any group.
 * @type {ReadonlyArray<ReadonlyArray<string>>}
 */
export const NICKNAME_GROUPS = Object.freeze(RAW_GROUPS.map((g) => Object.freeze(g.slice())));

/** name -> array of group indexes it belongs to */
const GROUP_INDEX = new Map();
NICKNAME_GROUPS.forEach((group, idx) => {
  for (const name of group) {
    const list = GROUP_INDEX.get(name);
    if (list) {
      if (!list.includes(idx)) list.push(idx);
    } else {
      GROUP_INDEX.set(name, [idx]);
    }
  }
});

const DIACRITICS = /[\u0300-\u036f]/g;

/** Lowercase, accents removed, letters only. */
function foldText(value) {
  if (value === null || value === undefined) return '';
  return String(value).normalize('NFD').replace(DIACRITICS, '').toLowerCase().replace(/[^a-z]/g, '');
}

/** First whitespace/hyphen-separated token, folded. */
function firstToken(value) {
  if (value === null || value === undefined) return '';
  const trimmed = String(value).trim();
  if (!trimmed) return '';
  return foldText(trimmed.split(/[\s-]+/)[0]);
}

/**
 * Canonical lowercase key for a given name: the first token, accents removed
 * (NFD), letters only, mapped to the root (first entry) of its first nickname
 * group when it belongs to one.
 * @param {string|null|undefined} name
 * @returns {string} canonical key, '' when the name is empty
 */
export function normalizeGivenName(name) {
  const token = firstToken(name);
  if (!token) return '';
  const groups = GROUP_INDEX.get(token);
  return groups ? NICKNAME_GROUPS[groups[0]][0] : token;
}

const JW_BUF_SIZE = 128;
const JW_BUF_1 = new Uint8Array(JW_BUF_SIZE);
const JW_BUF_2 = new Uint8Array(JW_BUF_SIZE);

/**
 * Jaro-Winkler similarity (prefix scale 0.1, prefix up to 4 characters).
 * @param {string} a
 * @param {string} b
 * @returns {number} similarity in 0..1 (1 = identical)
 */
export function jaroWinkler(a, b) {
  const s1 = a === null || a === undefined ? '' : String(a);
  const s2 = b === null || b === undefined ? '' : String(b);
  if (s1 === s2) return 1;
  const len1 = s1.length;
  const len2 = s2.length;
  if (!len1 || !len2) return 0;
  const window = Math.max(0, Math.floor(Math.max(len1, len2) / 2) - 1);
  let m1;
  let m2;
  if (len1 <= JW_BUF_SIZE && len2 <= JW_BUF_SIZE) {
    m1 = JW_BUF_1;
    m2 = JW_BUF_2;
    m1.fill(0, 0, len1);
    m2.fill(0, 0, len2);
  } else {
    m1 = new Uint8Array(len1);
    m2 = new Uint8Array(len2);
  }
  let matches = 0;
  for (let i = 0; i < len1; i += 1) {
    const lo = Math.max(0, i - window);
    const hi = Math.min(len2 - 1, i + window);
    for (let j = lo; j <= hi; j += 1) {
      if (!m2[j] && s1.charCodeAt(i) === s2.charCodeAt(j)) {
        m1[i] = 1;
        m2[j] = 1;
        matches += 1;
        break;
      }
    }
  }
  if (!matches) return 0;
  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < len1; i += 1) {
    if (!m1[i]) continue;
    while (!m2[k]) k += 1;
    if (s1.charCodeAt(i) !== s2.charCodeAt(k)) transpositions += 1;
    k += 1;
  }
  const t = transpositions / 2;
  const jaro = (matches / len1 + matches / len2 + (matches - t) / matches) / 3;
  let prefix = 0;
  const maxPrefix = Math.min(4, len1, len2);
  while (prefix < maxPrefix && s1.charCodeAt(prefix) === s2.charCodeAt(prefix)) prefix += 1;
  return Math.min(1, jaro + prefix * 0.1 * (1 - jaro));
}

/**
 * Digits of a phone number. US 10-digit and 1+10-digit numbers reduce to 10
 * digits; international E.164 numbers (11-15 digits starting with '+' or a
 * non-'1' country code) keep their full digit string (up to 15 digits).
 * @param {string|number|null|undefined} raw
 * @returns {string} normalized digits, or '' when fewer than 10 digits are present
 */
export function phoneDigits(raw) {
  if (raw === null || raw === undefined) return '';
  const text = String(raw).trim();
  const digits = text.replace(/\D/g, '');
  if (digits.length < 10) return '';
  if (digits.length === 10) return digits;
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  if (digits.length <= 15) return digits;
  return text.startsWith('+') ? digits.slice(0, 15) : digits.slice(-10);
}

/**
 * True when both phones have the same normalized length (10-15 digits) and
 * differ by exactly one substituted digit or by one swap of two adjacent
 * digits. Equal phones return false.
 * @param {string|number|null|undefined} a
 * @param {string|number|null|undefined} b
 * @returns {boolean}
 */
export function phonesNearlyEqual(a, b) {
  const p = phoneDigits(a);
  const q = phoneDigits(b);
  return nearPhone(p, q);
}

const SOUNDEX_CODES = {
  b: '1', f: '1', p: '1', v: '1',
  c: '2', g: '2', j: '2', k: '2', q: '2', s: '2', x: '2', z: '2',
  d: '3', t: '3',
  l: '4',
  m: '5', n: '5',
  r: '6',
};

/** American Soundex of an already folded (a-z only) string. */
function soundex(folded) {
  if (!folded) return '';
  let out = folded[0];
  let last = SOUNDEX_CODES[folded[0]] || '';
  for (let i = 1; i < folded.length && out.length < 4; i += 1) {
    const ch = folded[i];
    const code = SOUNDEX_CODES[ch] || '';
    if (code && code !== last) out += code;
    if (ch !== 'h' && ch !== 'w') last = code;
  }
  return out.padEnd(4, '0');
}

function normEmail(value) {
  if (value === null || value === undefined) return '';
  const e = String(value).trim().toLowerCase();
  return e.includes('@') ? e : '';
}

/** Local part with dots and +suffix removed. */
function emailLocal(email) {
  if (!email) return '';
  const at = email.lastIndexOf('@');
  let local = email.slice(0, at);
  const plus = local.indexOf('+');
  if (plus >= 0) local = local.slice(0, plus);
  return local.replace(/\./g, '');
}

function normDob(value) {
  if (value === null || value === undefined) return '';
  const s = String(value).trim();
  if (!s) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : s;
}

function fullNameLower(first, last) {
  const f = first === null || first === undefined ? '' : String(first).trim().toLowerCase();
  const l = last === null || last === undefined ? '' : String(last).trim().toLowerCase();
  return `${f} ${l}`;
}

/** Intern a string to a small integer id for cheap equality and memo keys. */
function internId(map, value) {
  let id = map.get(value);
  if (id === undefined) {
    id = map.size + 1;
    map.set(value, id);
  }
  return id;
}

function features(person, ctx) {
  const firstFold = firstToken(person.first_name);
  const lastFold = foldText(person.last_name);
  const email = normEmail(person.email);
  return {
    firstFold,
    firstId: firstFold ? internId(ctx.firstIds, firstFold) : 0,
    groups: GROUP_INDEX.get(firstFold) || null,
    lastFold,
    lastId: lastFold ? internId(ctx.lastIds, lastFold) : 0,
    lastKey: lastFold ? lastFold[0] + soundex(lastFold) : '',
    fullLower: fullNameLower(person.first_name, person.last_name),
    hasFull: Boolean(String(person.first_name ?? '').trim() && String(person.last_name ?? '').trim()),
    email,
    local: emailLocal(email),
    ...charMasks(emailLocal(email)),
    phone: phoneDigits(person.phone),
    dob: normDob(person.date_of_birth),
  };
}

/** Bucket keys for a normalized phone: one digit masked, or one adjacent pair sorted. */
function phoneKeys(phone) {
  const keys = [];
  if (!phone) return keys;
  const len = phone.length;
  for (let i = 0; i < len; i += 1) {
    keys.push(`m${i}:${phone.slice(0, i)}${phone.slice(i + 1)}`);
  }
  for (let i = 0; i < len - 1; i += 1) {
    const x = phone[i];
    const y = phone[i + 1];
    if (x === y) continue;
    const pair = x < y ? x + y : y + x;
    keys.push(`t${i}:${phone.slice(0, i)}${pair}${phone.slice(i + 2)}`);
  }
  return keys;
}

/** phonesNearlyEqual for two already normalized digit strings (or ''). */
function nearPhone(p, q) {
  if (!p || !q || p === q || p.length !== q.length) return false;
  let d1 = -1;
  let d2 = -1;
  for (let i = 0; i < p.length; i += 1) {
    if (p.charCodeAt(i) !== q.charCodeAt(i)) {
      if (d1 < 0) d1 = i;
      else if (d2 < 0) d2 = i;
      else return false;
    }
  }
  if (d2 < 0) return true;
  return d2 === d1 + 1 && p[d1] === q[d2] && p[d2] === q[d1];
}

function addToBucket(map, key, idx) {
  const list = map.get(key);
  if (list) list.push(idx);
  else map.set(key, [idx]);
}

const ID_SPAN = 2097152;

/** Memoized jaroWinkler >= threshold, keyed by interned ids (symmetric). */
function similarById(memo, idA, idB, a, b, threshold) {
  const key = idA < idB ? idA * ID_SPAN + idB : idB * ID_SPAN + idA;
  let hit = memo.get(key);
  if (hit === undefined) {
    hit = jaroWinkler(a, b) >= threshold;
    memo.set(key, hit);
  }
  return hit;
}

function sharesGroup(a, b) {
  if (!a || !b) return false;
  for (const x of a) if (b.includes(x)) return true;
  return false;
}

const W_LAST_SAME = 0.5;
const W_LAST_SIMILAR = 0.45;
const W_FIRST_SAME = 0.35;
const W_FIRST_NICK = 0.35;
const W_FIRST_SIMILAR = 0.3;
const W_DOB = 0.35;
const W_PHONE = 0.35;
const W_EMAIL = 0.35;
const P_DOB_DIFFERS = 0.7;
const MIN_SCORE = 0.8;
const EPS = 1e-9;

/** Presence bitmasks of the characters in a string: lo = a-z, hi = 0-9 and everything else. */
function charMasks(text) {
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c >= 97 && c <= 122) lo |= 1 << (c - 97);
    else if (c >= 48 && c <= 57) hi |= 1 << (c - 48);
    else hi |= 1 << (10 + (c % 20));
  }
  return { maskLo: lo, maskHi: hi };
}

function popcount(x) {
  let v = x - ((x >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/**
 * Cheap upper bound test: false when jaroWinkler(a.local, b.local) cannot
 * reach the threshold. Each distinct character of one string that is absent
 * from the other leaves at least one character unmatched.
 */
function emailCouldBeSimilar(a, b, threshold) {
  const l1 = a.local.length;
  const l2 = b.local.length;
  const onlyA = popcount(a.maskLo & ~b.maskLo) + popcount(a.maskHi & ~b.maskHi);
  const onlyB = popcount(b.maskLo & ~a.maskLo) + popcount(b.maskHi & ~a.maskHi);
  const m = Math.min(l1 - onlyA, l2 - onlyB);
  if (m <= 0) return false;
  const jaroMax = (m / l1 + m / l2 + 1) / 3;
  return jaroMax + 0.4 * (1 - jaroMax) >= threshold - EPS;
}

/** Score one pair; returns null when it is an exact duplicate or not likely the same person. */
function scorePair(a, b, ctx) {
  // Exact duplicates are the importer's job.
  if (a.email && a.email === b.email) return null;
  if (a.phone && a.phone === b.phone) return null;
  if (a.hasFull && b.hasFull && a.fullLower === b.fullLower) return null;
  if (!a.lastId || !b.lastId) return null;

  // Last name is mandatory.
  let lastKind = 0;
  if (a.lastId === b.lastId) lastKind = 2;
  else if (similarById(ctx.lastMemo, a.lastId, b.lastId, a.lastFold, b.lastFold, 0.92)) lastKind = 1;
  if (!lastKind) return null;
  let score = lastKind === 2 ? W_LAST_SAME : W_LAST_SIMILAR;

  // Cheap signals first, then an upper bound before the costly name/email work.
  let dobKind = 0;
  if (a.dob && b.dob) dobKind = a.dob === b.dob ? 1 : -1;
  if (dobKind === 1) score += W_DOB;
  else if (dobKind === -1) score -= P_DOB_DIFFERS;
  const phoneNear = nearPhone(a.phone, b.phone);
  if (phoneNear) score += W_PHONE;
  const canFirst = Boolean(a.firstId && b.firstId);
  const canEmail = Boolean(a.local && b.local);
  if (score + (canFirst ? W_FIRST_SAME : 0) + (canEmail ? W_EMAIL : 0) < MIN_SCORE - EPS) return null;

  let firstKind = 0;
  if (canFirst) {
    if (a.firstId === b.firstId) firstKind = 3;
    else if (sharesGroup(a.groups, b.groups)) firstKind = 2;
    else if (similarById(ctx.firstMemo, a.firstId, b.firstId, a.firstFold, b.firstFold, 0.9)) firstKind = 1;
  }
  if (firstKind === 3) score += W_FIRST_SAME;
  else if (firstKind === 2) score += W_FIRST_NICK;
  else if (firstKind === 1) score += W_FIRST_SIMILAR;

  let emailSimilar = false;
  if (canEmail && score + W_EMAIL >= MIN_SCORE - EPS) {
    emailSimilar = a.local === b.local
      || (emailCouldBeSimilar(a, b, 0.93) && jaroWinkler(a.local, b.local) >= 0.93);
    if (emailSimilar) score += W_EMAIL;
  }

  if (!firstKind && dobKind !== 1 && !phoneNear && !emailSimilar) return null;
  score = Math.round(Math.max(0, Math.min(1, score)) * 100) / 100;
  if (score < MIN_SCORE) return null;

  const reasons = [lastKind === 2 ? 'Same Last Name' : 'Similar Last Name'];
  if (firstKind === 3) reasons.push('Same First Name');
  else if (firstKind === 2) reasons.push('Nickname Match');
  else if (firstKind === 1) reasons.push('Similar First Name');
  if (dobKind === 1) reasons.push('Same Birth Date');
  if (phoneNear) reasons.push('Phone Differs By One Digit');
  if (emailSimilar) reasons.push('Similar Email');
  return { score, reasons };
}

/**
 * Find likely-same-person pairs between incoming import rows and existing
 * members. Exact duplicates (same normalized email, same 10-digit phone, or
 * identical lowercase first+last name) are never reported.
 *
 * @param {Array<{row:number, first_name?:string, last_name?:string, email?:string, phone?:string, date_of_birth?:string}>} incoming
 * @param {Array<{id:string|number, first_name?:string, last_name?:string, email?:string, phone?:string, date_of_birth?:string, member_number?:string|number, membership_status?:string}>} existing
 * @param {{maxPerRow?: number, maxTotal?: number}} [options]
 * @returns {Array<{row:number, member_id:string|number, member_name:string, member_number:(string|number|null), score:number, reasons:string[]}>}
 *   sorted by row ascending, then score descending; score in 0.8..1
 */
export function findNearDuplicates(incoming, existing, { maxPerRow = 3, maxTotal = 500 } = {}) {
  if (!Array.isArray(incoming) || !Array.isArray(existing) || !incoming.length || !existing.length) return [];
  const perRow = Math.max(0, Math.floor(Number(maxPerRow) || 0));
  const total = Math.max(0, Math.floor(Number(maxTotal) || 0));
  if (!perRow || !total) return [];

  const ctx = { firstIds: new Map(), lastIds: new Map(), firstMemo: new Map(), lastMemo: new Map() };
  const exFeatures = new Array(existing.length);
  const byLast = new Map();
  const byDob = new Map();
  const byPhone = new Map();
  const byLocal = new Map();
  for (let i = 0; i < existing.length; i += 1) {
    const f = features(existing[i] || {}, ctx);
    exFeatures[i] = f;
    if (!f.lastFold) continue;
    addToBucket(byLast, f.lastKey, i);
    if (f.dob) addToBucket(byDob, f.dob, i);
    for (const key of phoneKeys(f.phone)) addToBucket(byPhone, key, i);
    if (f.local) addToBucket(byLocal, f.local, i);
  }

  const seen = new Int32Array(existing.length).fill(-1);
  const candidates = [];
  const collect = (list, r) => {
    if (!list) return;
    for (let k = 0; k < list.length; k += 1) {
      const idx = list[k];
      if (seen[idx] !== r) {
        seen[idx] = r;
        candidates.push(idx);
      }
    }
  };
  const results = [];
  for (let r = 0; r < incoming.length; r += 1) {
    const row = incoming[r] || {};
    const a = features(row, ctx);
    if (!a.lastFold) continue;
    candidates.length = 0;
    collect(byLast.get(a.lastKey), r);
    if (a.dob) collect(byDob.get(a.dob), r);
    for (const key of phoneKeys(a.phone)) collect(byPhone.get(key), r);
    if (a.local) collect(byLocal.get(a.local), r);

    let rowHits = null;
    for (let k = 0; k < candidates.length; k += 1) {
      const idx = candidates[k];
      const hit = scorePair(a, exFeatures[idx], ctx);
      if (!hit) continue;
      const m = existing[idx];
      if (!rowHits) rowHits = [];
      rowHits.push({
        row: row.row,
        member_id: m.id,
        member_name: `${String(m.first_name ?? '').trim()} ${String(m.last_name ?? '').trim()}`.trim(),
        member_number: m.member_number ?? null,
        score: hit.score,
        reasons: hit.reasons,
      });
    }
    if (!rowHits) continue;
    rowHits.sort((x, y) => y.score - x.score || x.member_name.localeCompare(y.member_name));
    for (let k = 0; k < rowHits.length && k < perRow; k += 1) results.push(rowHits[k]);
  }

  results.sort((x, y) => (Number(x.row) - Number(y.row)) || (y.score - x.score) || x.member_name.localeCompare(y.member_name));
  return results.length > total ? results.slice(0, total) : results;
}
