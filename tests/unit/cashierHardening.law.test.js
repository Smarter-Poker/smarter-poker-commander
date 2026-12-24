/**
 * CASHIER HARDENING LAW: THE CLASSES, NOT THE INSTANCES (2026-12-17)
 *
 * The 2026-12-17 Cashier repair fixed some thirty defects. Each has its own
 * test. This file guards the CLASS of mistake behind them across the whole
 * cashier surface, so the next instance of a class fails here even though no
 * test was ever written for it. Root causes, one entry per defect:
 * docs/postmortems/2026-12-17-cashier-repair.md.
 *
 * How to read a failure:
 *  - "not on the list": new code repeats a class of mistake. Fix the code.
 *    Only add a list entry for a site that was reviewed and cannot be done
 *    another way, with the reason.
 *  - "stale entry": a listed site is gone. Delete the entry. The lists only
 *    shrink (each has a ceiling that must be lowered with it).
 *
 * Every detector below is first run against a hand-written bad pattern
 * ("the detector sees the mistake") so it cannot rot into a test that passes
 * whatever the source says.
 *
 * Module-level halves (truncation, field contracts) are in
 * cashierHardeningContracts.law.test.js.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readCashierWindow } from './helpers/cashierSource.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

function files(dir, exts = /\.(js|jsx|ts|tsx)$/) {
  const out = [];
  for (const name of readdirSync(join(ROOT, dir))) {
    if (name === 'node_modules') continue;
    const p = `${dir}/${name}`;
    if (statSync(join(ROOT, p)).isDirectory()) out.push(...files(p, exts));
    else if (exts.test(name)) out.push(p);
  }
  return out;
}

/** Comments blanked (same length, newlines kept) so line numbers survive. */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (c, pre) => pre + ' '.repeat(c.length - pre.length));
}

const lineOf = (src, index) => src.slice(0, index).split('\n').length;

const CASHIER_PAGE = 'pages/commander/cashier.js';
const CASHIER_MESSAGES = 'src/components/commander/cashier/CashierMessages.jsx';
const CASHIER_COMPONENTS = files('src/components/commander/cashier', /\.(js|jsx)$/);
// The flow module and the dialog rules split out of it (cashierDialogRules.js) are both scanned.
const CASHIER_CLIENT = [CASHIER_PAGE, 'src/lib/commander/cashierFlow.js', 'src/lib/commander/cashierFlowDeferred.js', 'src/lib/commander/cashierDialogRules.js', ...CASHIER_COMPONENTS];
const CASHIER_API = [
  'pages/api/cashier.js',
  ...files('pages/api/cashier', /\.js$/),
  'pages/api/tournaments/index.js',
  'pages/api/tournaments/[id]/register.js',
  'pages/api/tournaments/player-entries.js',
  // Pure rules moved out of the routes above (2026-12-18); the same reviews apply.
  'src/lib/commander/cageTitle31.js', 'src/lib/commander/markerRules.js', 'src/lib/commander/chipPreorderRules.js', 'src/lib/commander/chipFillRules.js',
];

/**
 * The ratchet. `found` is what a detector saw: [{ file, line, text }].
 * `allow` is the reviewed list: [{ file, has, count, why }] where `has` is a
 * fragment of the offending line and `count` how many lines in that file may
 * carry it. Returns what is wrong, as readable strings.
 */
function ratchet(found, allow) {
  const used = allow.map(() => 0);
  const problems = [];
  for (const hit of found) {
    const at = allow.findIndex((entry) => entry.file === hit.file && hit.text.includes(entry.has));
    if (at === -1) problems.push(`not on the list: ${hit.file}:${hit.line}: ${hit.text.trim().slice(0, 140)}`);
    else used[at] += 1;
  }
  allow.forEach((entry, at) => {
    if (used[at] === 0) problems.push(`stale entry (delete it, the list only shrinks): ${entry.file} :: ${entry.has}`);
    else if (used[at] > entry.count) problems.push(`more sites than reviewed (${used[at]} > ${entry.count}): ${entry.file} :: ${entry.has}`);
    if (typeof entry.why !== 'string' || entry.why.trim().length < 20) problems.push(`entry without a reason: ${entry.file} :: ${entry.has}`);
  });
  return problems;
}

describe('the ratchet itself', () => {
  const allow = [{ file: 'a.js', has: 'sameName(', count: 1, why: 'a reviewed site with a real reason' }];
  it('passes a listed site, refuses an unlisted one, a second copy, a stale entry and a missing reason', () => {
    expect(ratchet([{ file: 'a.js', line: 1, text: 'x = sameName(a, b)' }], allow)).toEqual([]);
    expect(ratchet([{ file: 'b.js', line: 1, text: 'x = sameName(a, b)' }], allow).join('\n')).toMatch(/not on the list: b\.js:1/);
    expect(ratchet([
      { file: 'a.js', line: 1, text: 'x = sameName(a, b)' },
      { file: 'a.js', line: 9, text: 'y = sameName(c, d)' },
    ], allow).join('\n')).toMatch(/more sites than reviewed \(2 > 1\)/);
    expect(ratchet([], allow).join('\n')).toMatch(/stale entry/);
    expect(ratchet([{ file: 'a.js', line: 1, text: 'sameName(' }], [{ ...allow[0], why: 'ok' }]).join('\n')).toMatch(/without a reason/);
  });
});

/* ====================================================================== */
/* 1. A NAME IS NOT AN IDENTITY                                           */
/* ====================================================================== */

// A token that holds a person's name (not tagName, className, venueName ...).
const PERSON_NAME = /\b[A-Za-z_]*(?:player|member|full|first|last|display|walk_?up|requester|actor|runner|clean|norm|wanted)_?name[A-Za-z_]*\b/i;
const NAME_HELPER_CALL = /\b(?:same|normalize|norm|ledger|match|compare)[A-Za-z]*Name[A-Za-z]*\s*\(|\b[A-Za-z]*[nN]ameKey\s*\(/;
const NAME_HELPER_DEFINITION = /^\s*(?:export\s+)?(?:async\s+)?function\b|^\s*(?:export\s+)?const\s+\w+\s*=\s*(?:async\s*)?\(/;
const NAME_COLUMN_FILTER = /\.(?:eq|neq|ilike|like|in)\(\s*['"`](?:player_name|full_name|display_name|first_name|last_name|name)['"`]/;
const withoutStrings = (line) => line.replace(/'[^'\n]*'|"[^"\n]*"/g, "''");

/** Lines that select or compare by a person's name. */
function nameComparisons(raw) {
  const hits = [];
  stripComments(raw).split('\n').forEach((line, i) => {
    const bare = withoutStrings(line);
    const normalised = PERSON_NAME.test(bare) && /\.toLowerCase\(\)/.test(bare);
    const helper = NAME_HELPER_CALL.test(bare) && !NAME_HELPER_DEFINITION.test(bare);
    const column = NAME_COLUMN_FILTER.test(line);
    const operator = /===|!==/.exec(bare);
    // `typeof player_name === 'string'` and `name !== ''` compare with a
    // literal, not with another name.
    const right = operator ? bare.slice(operator.index + 3) : '';
    const bothSides = Boolean(operator) && !/^\s*(?:''|null\b|undefined\b)/.test(right)
      && PERSON_NAME.test(bare.slice(0, operator.index)) && PERSON_NAME.test(right);
    if (normalised || helper || column || bothSides) hits.push({ line: i + 1, text: line });
  });
  return hits;
}

// Reviewed sites on the cashier screen. Ceiling below; it only goes down.
const NAME_MATCH_CLIENT = [
  { file: 'src/lib/commander/cashierDialogRules.js', has: 'sameName(order.player_name, playerName)', count: 1,
    why: 'Waitlist-only (wl-) player and name-only pre-orders: no member record exists to match by id. The result is always confirmed:false and cannot be dispensed without the cashier confirming identity.' },
  { file: 'src/components/commander/cashier/cashierRegistrationRules.js', has: 'walkup:${String(walkUpName', count: 1,
    why: 'Retry-key scope for a name-only walk-up: the name is the only thing the entrant has. It scopes the idempotency key, it selects no data.' },
  { file: 'src/components/commander/cashier/cageMemberIdentity.js', has: 'const namedAlike = Boolean(wantedName) && spokenName(marker.player_name) === wantedName', count: 1,
    why: 'Marker exposure: markers tied to NO member under the typed name are counted apart (unconfirmedUsd) and shown as "Unconfirmed: Same Name". A member\'s own figure is by member id; a namesake\'s linked markers are never in it.' },
  { file: 'src/components/commander/cashier/cageMemberIdentity.js', has: 'isNameOnlyRecord(box) && spokenName(box.player_name) === wantedName', count: 1,
    why: 'Safe-deposit box of a scanned member: a box tied to NO member under the same name is returned confirmed:false, shown as unconfirmed and never selected. Money leaves it only after an identity confirmation the server also requires.' },
];
const NAME_MATCH_CLIENT_CEILING = 4;

// Reviewed sites in the cashier and tournament-registration routes.
const NAME_MATCH_API = [
  { file: 'pages/api/cashier.js', has: ".ilike('player_name', exactNamePattern(name))", count: 1,
    why: 'Opt-in include_name_matches=1: same-name rows tied to NO member, read with the member record\'s own name and marked matched_by:name. Never merged into the member\'s rows.' },
  { file: 'pages/api/cashier.js', has: 'wantedNames.keys.has(ledgerNameKey(row.player_name))', count: 1,
    why: 'Exact re-check of the opt-in read above (PostgREST treats * in an ilike pattern as a wildcard).' },
  { file: 'pages/api/cashier.js', has: "query.eq('player_name', player_name)", count: 1,
    why: 'History for a waitlist-only (wl-) player, who has no member record. Every row is returned as unconfirmed by the client.' },
  { file: 'pages/api/cashier.js', has: "String(original.player_name || '') === String(player_name || '')", count: 1,
    why: 'Idempotent replay comparison: decides whether a repeated request is the same write, not whose data to show.' },
  { file: 'pages/api/cashier/chip-preorder.js', has: 'wantedNames.keys.has(ledgerNameKey(order.player_name))', count: 1,
    why: 'Opt-in include_name_matches=1 for pre-orders recorded with no member; marked matched_by:name and never dispensable unconfirmed.' },
  { file: 'src/lib/commander/cageTitle31.js', has: 'const key = ledgerNameKey(candidate)', count: 1,
    why: 'Builds the set of names of ONE verified member record for the opt-in below.' },
  { file: 'pages/api/cashier/title31.js', has: 'ownerOf(row) === null && wanted.keys.has(ledgerNameKey(row.player_name))', count: 1,
    why: 'Title 31 must never under-count: rows tied to no member that carry the member record\'s name are reported apart (name_match) and in combined. Rows tied to another member are excluded by id first.' },
  { file: 'pages/api/cashier/fills.js', has: 'requesterName', count: 2,
    why: 'Legacy chip-fill rows carry only the requester\'s name (no requested_by_id). Used only when the id is absent, to refuse the requester approving their own fill.' },
  // The markers route. Since 2026-12-17 a marker is ATTRIBUTED only to the
  // member the cashier selected (verifiedMemberId); nothing below writes a
  // member id. What remains is the credit gate, which matches by name on
  // purpose and only ever refuses or lowers: r6MoneyAuthSecurity pins that
  // leaving the member out, or a shared name, cannot get past a cap, a ban or
  // a self-exclusion. Removing these would weaken that control.
  { file: 'src/lib/commander/markerRules.js', has: 'normalizeLookupName(', count: 3,
    why: 'Credit gate, fail closed: the keys of the by-name outstanding total, and a venue marker-limit policy keyed by name is applied when no member-id key matches. Reviewed: it can also RAISE a namesake\'s cap up to the venue hard maximum; closing that needs the venue policies re-keyed by member id (data, not code).' },
  { file: 'pages/api/cashier/vault-markers.js', has: ".ilike('first_name'", count: 3,
    why: 'Credit gate, fail closed: every member of the venue with the typed name is checked for a ban, suspension or self-exclusion before credit is issued. The result refuses; it never attributes the marker.' },
  { file: 'pages/api/cashier/vault-markers.js', has: ".ilike('last_name'", count: 2,
    why: 'Credit gate, fail closed: last-name half of the same-name candidate read above.' },
  { file: 'pages/api/cashier/vault-markers.js', has: 'normalizeLookupName(full) === targetNorm', count: 1,
    why: 'Credit gate, fail closed: exact re-check of the same-name candidate read (ilike is a pattern match).' },
  { file: 'pages/api/cashier/vault-markers.js', has: 'normalizeLookupName(m.player_name) === targetNorm', count: 1,
    why: 'Credit gate, fail closed: members linked to earlier markers under the typed name join the exclusion and cap checks. They are checked, never written to the new marker.' },
  { file: 'pages/api/cashier/vault-markers.js', has: 'normalizeLookupName(', count: 2,
    why: 'Credit gate, fail closed: the remaining uses of the route\'s name normaliser (keys for the checks listed above and for the by-name outstanding total).' },
  { file: 'pages/api/cashier/vault-markers.js', has: 'rawPlayerName !== playerName ? [rawPlayerName] : []', count: 1,
    why: 'Credit gate, fail closed: the name as typed is a second key to the outstanding total held against the cap, so an alias cannot hide exposure.' },
  { file: 'pages/api/tournaments/[id]/register.js', has: 'text(body?.player_name).toLowerCase()', count: 1,
    why: 'Idempotent replay fingerprint: the name is one of five fields that say whether a retry key is being reused for someone else.' },
  { file: 'pages/api/tournaments/[id]/register.js', has: "dupQuery.eq('player_name', pName)", count: 1,
    why: 'Non-blocking duplicate-seat WARNING for a name-only walk-up, who has no id. It never blocks or selects whose data is shown.' },
];
const NAME_MATCH_API_CEILING = 17;

describe('1. a name is not an identity', () => {
  it('the detector sees the mistake', () => {
    const bad = [
      "const mine = rows.find((r) => String(r.player_name || '').toLowerCase() === normName);",
      'const row = list.find((r) => sameName(r.player_name, player.player_name));',
      "query = query.eq('player_name', name);",
      'if (entry.player_name === selectedPlayer.player_name) use(entry);',
      'const k = ledgerNameKey(row.player_name);',
    ];
    for (const line of bad) expect(nameComparisons(line), line).toHaveLength(1);
    const fine = [
      "const tag = String(e.target?.tagName || '').toLowerCase();",
      "const mine = rows.find((r) => r.member_id === memberId);",
      "if (typeof rawPlayerName === 'string' && rawPlayerName.trim().length > 80) return;",
      "const initial = (selectedPlayer.player_name?.[0] || '?').toUpperCase();",
      '// rows.find((r) => r.player_name.toLowerCase() === normName)',
      'const sameName = (a, b) => {',
      "body: JSON.stringify({ player_name: playerName, member_id: memberId }),",
    ];
    for (const line of fine) expect(nameComparisons(line), line).toEqual([]);
  });

  it('no cashier screen file selects by name outside the reviewed list', () => {
    const found = CASHIER_CLIENT.flatMap((file) => nameComparisons(read(file)).map((hit) => ({ file, ...hit })));
    expect(ratchet(found, NAME_MATCH_CLIENT)).toEqual([]);
    expect(NAME_MATCH_CLIENT.length).toBeLessThanOrEqual(NAME_MATCH_CLIENT_CEILING);
  });

  it('a vault marker or a box is attributed to a member by a verified id, never by a name', () => {
    const markers = stripComments(read('pages/api/cashier/vault-markers.js'));
    // The id stored on a marker is the one the cashier selected, re-read at the venue.
    expect(markers).toMatch(/verifiedMemberId = String\(lookup\.member\.id\);/);
    expect(markers).toMatch(/const linkedMemberId = patronCheck\.verifiedMemberId \|\| null;/);
    expect(markers).toMatch(/member_id: linkedMemberId \? String\(linkedMemberId\) : null,/);
    // The 2026-12-17 defect: the name-resolved candidate was written to the marker.
    expect(markers).not.toMatch(/member_id: memberId \? String\(memberId\) : null/);
    // Money against a name-only marker or box needs the cashier's confirmation, on the server.
    expect(markers).toMatch(/if \(nameOnlyMarker && !identityConfirmed\) \{/);
    const boxes = stripComments(read('pages/api/cashier/player-boxes.js'));
    expect(boxes).toMatch(/if \(nameOnlyBox && \(movesMoneyOut \|\| attachesMember\) && !identityConfirmed\) \{/);
    expect(boxes).toMatch(/member_id: existingMemberId \|\| requestMemberId \|\| null,/);
    // A request can no longer overwrite or clear the member of an existing box.
    expect(boxes).not.toMatch(/member_id: member_id !== undefined \?/);
    // The drawers send the member id they hold; neither decides it by comparing names.
    const markerDrawer = stripComments(readCashierWindow('vault'));
    expect(markerDrawer).toMatch(/member_id: markerMemberId \|\| null,/);
    expect(markerDrawer).toMatch(/setMarkerPlayerName\(e\.target\.value\); setMarkerMemberId\(''\);/);
    const boxDrawer = stripComments(readCashierWindow('compliance'));
    expect(boxDrawer).toMatch(/if \(match\?\.confirmed\) \{\s*setDepositBoxNumber\(/);
  });

  it('no cashier or registration route selects by name outside the reviewed list', () => {
    const found = CASHIER_API.flatMap((file) => nameComparisons(read(file)).map((hit) => ({ file, ...hit })));
    expect(ratchet(found, NAME_MATCH_API)).toEqual([]);
    expect(NAME_MATCH_API.length).toBeLessThanOrEqual(NAME_MATCH_API_CEILING);
  });
});

/* ====================================================================== */
/* 2. NO NAME IN AN ADDRESS                                               */
/* ====================================================================== */

const NAME_PARAM = '(?:member|player|player_name|playerName|name|full_name|member_name|first_name|last_name|display_name)';
const NAME_IN_QUERY_TEXT = new RegExp(`[?&]${NAME_PARAM}=`);
const NAME_IN_PARAMS_SET = new RegExp(`\\.(?:set|append)\\(\\s*['"\`]${NAME_PARAM}['"\`]`);
const NAME_IN_PARAMS_OBJECT = new RegExp(`new URLSearchParams\\(\\s*\\{[^}]*\\b${NAME_PARAM}\\b\\s*[:,}]`, 'g');

/** Places that put a person's name in a query string. */
function namesInAddresses(raw) {
  const src = stripComments(raw);
  const hits = [];
  src.split('\n').forEach((line, i) => {
    if (NAME_IN_QUERY_TEXT.test(line) || NAME_IN_PARAMS_SET.test(line)) hits.push({ line: i + 1, text: line });
  });
  for (const m of src.matchAll(NAME_IN_PARAMS_OBJECT)) {
    const line = lineOf(src, m.index);
    if (!hits.some((hit) => hit.line === line)) hits.push({ line, text: m[0].replace(/\s+/g, ' ') });
  }
  return hits;
}

const NAME_IN_ADDRESS = [
  { file: 'src/components/commander/cashier/usePlayerHistory.js', has: "qs.set('player_name', historyName)", count: 1,
    why: 'Player History for a waitlist-only (wl-) player: there is no member record, so the route can only be asked by name. A member is always asked by member_id.' },
  { file: 'src/components/commander/kiosk/KioskAccountPanel.jsx', has: "if (!member.id && fullName) qs.set('name', fullName);", count: 1,
    why: 'League badges for a player with no member record only (league walk-ins are keyed by name). A member is sent by id and the route reads the name from the member record (2026-12-17).' },
  { file: 'src/components/commander/leagues/MemberLeagueBadges.jsx', has: "if (!memberId && name) qs.set('name', name);", count: 1,
    why: 'Same as above: name only when there is no member id.' },
];
const NAME_IN_ADDRESS_CEILING = 3;

describe('2. no name in an address', () => {
  it('the detector sees the mistake', () => {
    const bad = [
      'router.push(`/commander/cashier?action=buyin&member=${encodeURIComponent(name)}&member_id=${id}`);',
      'commanderFetch(`/api/commander/cashier?venue_id=${v}&player_name=${encodeURIComponent(n)}`);',
      "qs.set('player_name', player.player_name);",
      "params.append('name', fullName);",
      'const qs = new URLSearchParams({ venue_id: String(venueId), player_name: name });',
      'const qs = new URLSearchParams({\n  venue_id: String(venueId),\n  member: memberName,\n});',
    ];
    for (const text of bad) expect(namesInAddresses(text), text).toHaveLength(1);
    const fine = [
      'router.push(`/commander/cashier?action=buyin&member_id=${encodeURIComponent(id)}`);',
      'commanderFetch(`/api/commander/members/search?q=${encodeURIComponent(q)}&venue_id=${v}`);',
      'const qs = new URLSearchParams({ venue_id: String(venueId), member_id: id, include_name_matches: \'1\' });',
      'body: JSON.stringify({ player_name: name }),',
      '// router.push(`/commander/cashier?member=${name}`)',
    ];
    for (const text of fine) expect(namesInAddresses(text), text).toEqual([]);
  });

  it('nothing in pages/ or src/ puts a name in a query string outside the reviewed list', () => {
    const scanned = [...files('pages'), ...files('src')].filter((file) => !file.startsWith('pages/api/'));
    const found = scanned.flatMap((file) => namesInAddresses(read(file)).map((hit) => ({ file, ...hit })));
    expect(ratchet(found, NAME_IN_ADDRESS)).toEqual([]);
    expect(NAME_IN_ADDRESS.length).toBeLessThanOrEqual(NAME_IN_ADDRESS_CEILING);
  });

  it('the cashier page does not read a name from its own address', () => {
    const page = stripComments(readCashierWindow('page'));
    expect(page).not.toMatch(/router\.query\??\.(?:member|player_name|name)\b(?!_)/);
    expect(page).not.toMatch(/query\.(?:member|player_name|name)\b(?!_)/);
  });
});

/* ====================================================================== */
/* 3. STATE WITH ONE WRITER: THE LOOKUP RETURN TARGET                     */
/* ====================================================================== */

/** Every write to a `.current` of the given ref, with what was written. */
function refWrites(raw, refName) {
  const src = stripComments(raw);
  const out = [];
  const re = new RegExp(`\\b${refName}\\.current(?:\\.\\w+)*\\s*=(?!=)\\s*([^;\\n]+)`, 'g');
  for (const m of src.matchAll(re)) out.push({ line: lineOf(src, m.index), target: m[0].split('=')[0].trim(), value: m[1].trim() });
  return out;
}

const LOOKUP_WRITERS = /^(?:startLookup\(|withoutClubOnlyTarget\(|settled\.state\b|IDLE_LOOKUP\b)/;

function lookupStateProblems(raw) {
  const src = stripComments(raw);
  const problems = [];
  const refs = [...src.matchAll(/const\s+(\w+)\s*=\s*useRef\(\s*(?:IDLE_LOOKUP|startLookup\()/g)].map((m) => m[1]);
  if (refs.length !== 1) problems.push(`expected exactly one lookup ref initialised from the flow module, found ${refs.length}`);
  for (const ref of refs) {
    for (const write of refWrites(raw, ref)) {
      if (write.target !== `${ref}.current`) problems.push(`line ${write.line}: the lookup state is mutated in place (${write.target})`);
      else if (!LOOKUP_WRITERS.test(write.value)) problems.push(`line ${write.line}: ${ref}.current = ${write.value.slice(0, 60)}`);
    }
  }
  // A second "where to return" variable would be the same defect under a new name.
  for (const m of src.matchAll(/\b(?:const|let)\s+\[?\s*(\w*(?:returnTo|ReturnTo|returnFlow|ReturnFlow|pendingFlow|PendingFlow|resumeTo|ResumeTo)\w*)\b[^=\n]*=\s*use(?:Ref|State)\(/g)) {
    problems.push(`line ${lineOf(src, m.index)}: a second return-target holder (${m[1]})`);
  }
  if (/\{\s*returnTo\s*:/.test(src)) problems.push('the page builds a lookup state object itself ({ returnTo: ... })');
  if (/\.returnTo\b/.test(src)) problems.push('the page reads .returnTo itself; ask settleLookup() what to resume');
  return problems;
}

describe('3. the lookup return target is written only through cashierFlow', () => {
  it('the detector sees the mistake', () => {
    const good = [
      'const pendingModalRef = useRef(IDLE_LOOKUP);',
      'pendingModalRef.current = startLookup(returnTo);',
      'const settled = settleLookup(pendingModalRef.current, outcome, { showClubFeatures });',
      'pendingModalRef.current = settled.state;',
      'pendingModalRef.current = withoutClubOnlyTarget(pendingModalRef.current);',
    ].join('\n');
    expect(lookupStateProblems(good)).toEqual([]);
    // The 2026-12-17 defect, verbatim from the page before the repair.
    expect(lookupStateProblems(`${good}\nonFindPlayerForAddTime={() => { setShowAddTime(false); pendingModalRef.current = 'addtime'; setShowPlayerSearch(true); }}`).join('\n'))
      .toMatch(/pendingModalRef\.current = 'addtime'/);
    expect(lookupStateProblems(`${good}\npendingModalRef.current = cageOpMode;`)).toHaveLength(1);
    expect(lookupStateProblems(`${good}\npendingModalRef.current = null;`)).toHaveLength(1);
    expect(lookupStateProblems(`${good}\npendingModalRef.current.returnTo = 'buyin';`).join('\n')).toMatch(/mutated in place/);
    expect(lookupStateProblems(`${good}\nconst [returnToFlow, setReturnToFlow] = useState(null);`).join('\n')).toMatch(/second return-target holder/);
    expect(lookupStateProblems(`${good}\npendingModalRef.current = { returnTo: 'buyin' };`).length).toBeGreaterThan(0);
    expect(lookupStateProblems("const pendingModalRef = useRef(null);").join('\n')).toMatch(/found 0/);
  });

  it('the cashier page', () => {
    expect(lookupStateProblems(readCashierWindow('page'))).toEqual([]);
  });

  it('the flow module ends every lookup idle except "card not found"', async () => {
    const { settleLookup, startLookup, IDLE_LOOKUP, LOOKUP_OUTCOMES, CASHIER_FLOWS } = await import('../../src/lib/commander/cashierFlow');
    for (const flow of CASHIER_FLOWS) {
      for (const outcome of LOOKUP_OUTCOMES) {
        const next = settleLookup(startLookup(flow), outcome, { showClubFeatures: true }).state;
        if (outcome === 'card_not_found') expect(next.returnTo).toBe(flow);
        else expect(next, `${flow} / ${outcome}`).toBe(IDLE_LOOKUP);
      }
    }
    // An outcome nobody defined is still an end, never a leftover target.
    expect(settleLookup(startLookup('addtime'), 'something_new', { showClubFeatures: true }).state).toBe(IDLE_LOOKUP);
  });
});

/* ====================================================================== */
/* 4. ONE DIALOG, ONE JOB                                                 */
/* ====================================================================== */

function dialogModeProblems(raw) {
  const src = stripComments(raw);
  const problems = [];
  for (const m of src.matchAll(/\bonChangeMode\(\s*([^)]*)\)/g)) {
    const line = lineOf(src, m.index);
    const arg = m[1].trim();
    if (arg !== "'register_tournament'") { problems.push(`line ${line}: onChangeMode(${arg})`); continue; }
    const before = src.slice(Math.max(0, m.index - 700), m.index);
    const after = src.slice(m.index, m.index + 260);
    if (!/SatelliteVoucher/.test(before) || !/lookupSatelliteVoucher\(/.test(after)) {
      problems.push(`line ${line}: onChangeMode('register_tournament') outside the satellite-voucher path`);
    }
  }
  if (/role=["'{]+\s*tab(?:list)?\b/.test(src)) problems.push('the dialog renders a tab list');
  if (/aria-selected/.test(src)) problems.push('the dialog renders selectable tabs (aria-selected)');
  if (/\bset(?:Mode|ActiveMode|DialogMode)\(/.test(src)) problems.push('the dialog keeps its own mode state');
  return problems;
}

describe('4. the registration dialog never chooses its own job', () => {
  it('the detector sees the mistake', () => {
    // The 2026-12-17 defect, as the dialog had it before the repair.
    const flip = "if (openList.length === 0 && !manualModePickedRef.current && typeof onChangeMode === 'function') {\n  onChangeMode('seat_cash');\n}";
    expect(dialogModeProblems(flip).join('\n')).toMatch(/onChangeMode\('seat_cash'\)/);
    const tabs = '<div className="grid grid-cols-2 gap-2 mb-4" role="tablist" aria-label="Cashier QR Action Mode">';
    expect(dialogModeProblems(tabs).join('\n')).toMatch(/tab list/);
    const quiet = "if (openList.length === 0) {\n  onChangeMode('register_tournament');\n}";
    expect(dialogModeProblems(quiet).join('\n')).toMatch(/outside the satellite-voucher path/);
    expect(dialogModeProblems('onChangeMode(nextMode);').join('\n')).toMatch(/onChangeMode\(nextMode\)/);
    const voucher = "if (extractSatelliteVoucherToken(trimmed)) {\n  if (mode !== 'register_tournament' && typeof onChangeMode === 'function') {\n    onChangeMode('register_tournament');\n  }\n  await lookupSatelliteVoucher(trimmed);\n}";
    expect(dialogModeProblems(voucher)).toEqual([]);
  });

  it('CashierSeatAndTournamentModal', () => {
    expect(dialogModeProblems(readCashierWindow('registration'))).toEqual([]);
  });

  it('the page opens the dialog in a mode it names, and nothing else re-targets an open dialog', () => {
    const page = stripComments(readCashierWindow('page'));
    const values = [...page.matchAll(/\bsetSeatOrTournMode\(\s*([^)]*)\)/g)].map((m) => m[1].trim());
    expect(values.length).toBeGreaterThan(0);
    for (const value of values) {
      expect(["'register_tournament'", "'seat_cash'", 'null', 'target.value'], `setSeatOrTournMode(${value})`).toContain(value);
    }
  });
});

/* ====================================================================== */
/* 5. A FAILED LOAD IS NOT AN EMPTY LIST                                  */
/* ====================================================================== */

// `return { res, json: await readJson(res) }` is the answer handed to
// sendMoneyAttempt (moneyAttempt.js), which decides ok / refused / unknown.
const RESPONSE_CHECK = /return \{ res, json: await readJson\(res\) \}|\.ok\b|\bapiFailed\(|\??\.success\b|\.status\s*(?:===|!==|>=|<)/;

/** The text from `at` to the end of the block that encloses it. */
function restOfBlock(src, at) {
  let depth = 0;
  for (let i = at; i < src.length; i += 1) {
    const c = src[i];
    if (c === '{') depth += 1;
    else if (c === '}') { if (depth === 0) return src.slice(at, i); depth -= 1; }
  }
  return src.slice(at);
}

/** Requests whose answer is used without asking whether the request succeeded. */
function uncheckedRequests(raw) {
  const src = stripComments(raw);
  const hits = [];
  for (const m of src.matchAll(/\b(?:commanderFetch|fetch)\(/g)) {
    if (!RESPONSE_CHECK.test(restOfBlock(src, m.index))) {
      hits.push({ line: lineOf(src, m.index), text: src.slice(m.index, m.index + 200).replace(/\s+/g, ' ') });
    }
  }
  return hits;
}

const UNCHECKED_REQUESTS = [
  { file: 'src/components/commander/cashier/PrintMemberCardModal.jsx', has: "commanderFetch('/api/commander/settings', { method: 'PUT'", count: 2,
    why: 'Fire-and-forget: saves the card theme / copies preference to the venue after the device preference is already applied. Nothing is rendered from the answer.' },
  { file: 'src/components/commander/cashier/PrintMemberCardModal.jsx', has: '/card-actions`, { method: \'POST\'', count: 1,
    why: 'Fire-and-forget: records that a card was printed after the print already happened. Nothing is rendered from the answer (a failure loses the print record silently; reviewed, not a list).' },
];
const UNCHECKED_REQUESTS_CEILING = 2;

describe('5. a failed load is not an empty list', () => {
  it('the detector sees the mistake', () => {
    // Player History and the pre-order queue before the repair, in shape.
    const bad = [
      'const load = async () => {',
      '  try {',
      '    const res = await commanderFetch(`/api/commander/cashier?venue_id=${venueId}`, {});',
      '    const json = await readJson(res);',
      '    setRows(asArray(json?.data));',
      '  } catch {',
      '    setRows([]);',
      '  }',
      '};',
    ].join('\n');
    expect(uncheckedRequests(bad)).toHaveLength(1);
    const chained = "commanderFetch(url, {}).then(readJson).then((json) => { setRows(asArray(json?.data)); }).catch(() => setRows([]));";
    expect(uncheckedRequests(`function load() {\n  ${chained}\n}`)).toHaveLength(1);
    const good = bad.replace('    setRows(asArray(json?.data));', "    if (apiFailed(res, json)) { setError('Could Not Load'); return; }\n    setRows(asArray(json?.data));");
    expect(uncheckedRequests(good)).toEqual([]);
    const okCheck = bad.replace('    const json = await readJson(res);', "    if (!res.ok) { setError('Could Not Load'); return; }\n    const json = await readJson(res);");
    expect(uncheckedRequests(okCheck)).toEqual([]);
    // A check in a DIFFERENT function does not excuse this one.
    expect(uncheckedRequests(`${bad}\nconst other = async () => { const r = await commanderFetch(u); if (!r.ok) return; };`)).toHaveLength(1);
  });

  it('every request on the cashier screen asks whether it succeeded, outside the reviewed list', () => {
    const scanned = [CASHIER_PAGE, ...CASHIER_COMPONENTS];
    const found = scanned.flatMap((file) => uncheckedRequests(read(file)).map((hit) => ({ file, ...hit })));
    expect(ratchet(found, UNCHECKED_REQUESTS)).toEqual([]);
    expect(UNCHECKED_REQUESTS.length).toBeLessThanOrEqual(UNCHECKED_REQUESTS_CEILING);
    // The scan is looking at real code: the screen makes dozens of requests.
    const total = scanned.reduce((n, file) => n + [...stripComments(read(file)).matchAll(/\b(?:commanderFetch|fetch)\(/g)].length, 0);
    expect(total).toBeGreaterThan(40);
  });

  it('the lists that showed "nothing found" on a failed load keep a separate error state', () => {
    const dialog = readCashierWindow('registration');
    expect(dialog).toContain("'Could Not Load Tournaments'");
    const page = readCashierWindow('page');
    expect(page).toContain("'Could Not Load Player History'");
    const queue = read('src/components/commander/cashier/ChipPreorderQueuePanel.jsx');
    expect(queue).toMatch(/apiFailed\(|\.ok\b/);
    // Closed 2026-12-17: the two member searches and the membership quote.
    // A failure sets an error flag in the failure branch AND in the catch, and
    // the "nothing found" line is not rendered while the flag is up.
    expect(page).toMatch(/if \(apiFailed\(res, json\)\) \{\s*setSearchResults\(\[\]\);\s*setSearchError\(true\);/);
    expect(page).toMatch(/\} catch \{\s*if \(seq !== searchSeqRef\.current\) return;\s*setSearchResults\(\[\]\);\s*setSearchError\(true\);/);
    const modals = read('src/components/commander/cashier/CashierSecondaryModals.jsx');
    expect(modals).toContain('Could Not Search Players');
    expect(modals).toMatch(/\{!searchError && searchQuery\.length >= 2 && searchResults\.length === 0 && !searchLoading && \(/);
    const printCard = read('src/components/commander/cashier/PrintMemberCardModal.jsx');
    expect(printCard).toContain('Could Not Search Players');
    expect(printCard).toMatch(/if \(apiFailed\(res, json\)\) \{\s*setSearchResults\(\[\]\);\s*setSearchError\(true\);/);
    expect(printCard).toMatch(/\{!searchError && searchQuery\.length >= 2 && searchResults\.length === 0 && !searchLoading && \(/);
    // The quote: a failed read is an error text, and no sale is sent without a quote for this plan and promo.
    expect(page).toContain("const MEMBERSHIP_QUOTE_FAILED = 'Could Not Load Membership Price';");
    expect(page).toMatch(/if \(apiFailed\(res, json\)\) \{ quoteFailed\(/);
    expect(page).toMatch(/\.catch\(\(\) => quoteFailed\(''\)\)/);
    expect(stripComments(page)).not.toMatch(/quoteUsable \? Number\(membershipQuote\.final_price\) : tierInfo\.price/);
  });
});

/* ====================================================================== */
/* 8. A MESSAGE IS RENDERED ABOVE THE SURFACE THAT RAISED IT              */
/* ====================================================================== */

function cssZIndex(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const values = [...css.matchAll(new RegExp(`(?:^|[\\s,}])${escaped}\\s*\\{([^}]*)\\}`, 'g'))]
    .map((m) => /z-index:\s*(-?\d+)/.exec(m[1]))
    .filter(Boolean)
    .map((m) => Number(m[1]));
  return values.length ? Math.max(...values) : null;
}

/** className of the element carrying data-testid, from JSX source. */
function classNameOfTestId(src, testId) {
  const at = src.indexOf(`data-testid="${testId}"`);
  if (at === -1) return null;
  const open = src.lastIndexOf('<', at);
  const tag = src.slice(open, src.indexOf('>', at) + 1);
  const cls = /className="([^"]*)"/.exec(tag);
  return cls ? cls[1] : null;
}

function toastLayer(className) {
  const z = /(?:^|\s)z-\[(\d+)\]/.exec(className || '');
  return { fixed: /(?:^|\s)fixed(?:\s|$)/.test(className || ''), z: z ? Number(z[1]) : null };
}

describe('8. cashier messages sit above every cashier dialog', () => {
  const scrimZ = cssZIndex(read('styles/commander-satin-primitives.css'), '.cmd-satin-scrim');

  it('the detector sees the mistake', () => {
    // Before the repair the message was an in-flow strip under the dialogs.
    expect(toastLayer('mb-4 flex flex-col gap-2')).toEqual({ fixed: false, z: null });
    expect(toastLayer('fixed top-3 inset-x-4 z-[50]').z).toBeLessThan(scrimZ);
    expect(cssZIndex('.a { z-index: 5; }\n.cmd-satin-scrim {\n  position: fixed;\n  z-index: 120;\n}', '.cmd-satin-scrim')).toBe(120);
    expect(classNameOfTestId('<div className="fixed z-[7]" data-testid="cashier-toast">', 'cashier-toast')).toBe('fixed z-[7]');
  });

  it('the toast stack is fixed and above the Satin scrim', () => {
    expect(Number.isFinite(scrimZ)).toBe(true);
    const layer = toastLayer(classNameOfTestId(read(CASHIER_MESSAGES), 'cashier-toast'));
    expect(layer.fixed).toBe(true);
    expect(layer.z).toBeGreaterThan(scrimZ);
  });

  it('nothing else on the cashier screen is layered above the toast stack', () => {
    const toastZ = toastLayer(classNameOfTestId(read(CASHIER_MESSAGES), 'cashier-toast')).z;
    const above = [];
    for (const file of [CASHIER_PAGE, ...CASHIER_COMPONENTS, 'src/components/commander/cashier/CobaltCashier.module.css']) {
      const src = read(file);
      for (const m of src.matchAll(/z-\[(\d+)\]|zIndex:\s*(\d+)|z-index:\s*(\d+)/g)) {
        const z = Number(m[1] ?? m[2] ?? m[3]);
        if (z > toastZ) above.push(`${file}:${lineOf(src, m.index)} z ${z}`);
      }
    }
    expect(above).toEqual([]);
  });

  it('the stack never takes the pointer from the dialog beneath it', () => {
    expect(classNameOfTestId(read(CASHIER_MESSAGES), 'cashier-toast')).toMatch(/(?:^|\s)pointer-events-none(?:\s|$)/);
  });
});

/* ====================================================================== */
/* 9. A TEARDOWN THAT CAN RACE INPUT RUNS INSIDE THE COMMIT               */
/* ====================================================================== */

function holdTeardownProblems(raw) {
  const src = stripComments(raw);
  const problems = [];
  // The effect that returns `reset` as its cleanup and is keyed on the scope.
  const teardown = [...src.matchAll(/\b(use\w*Effect)\(\s*\(\)\s*=>\s*reset\s*,\s*\[([^\]]*)\]\s*\)/g)];
  if (teardown.length !== 1) problems.push(`expected one scope teardown effect, found ${teardown.length}`);
  for (const m of teardown) {
    if (m[1] === 'useEffect') problems.push('the scope teardown is a passive effect (useEffect)');
    if (!/\bscope\b/.test(m[2])) problems.push('the teardown is not keyed on the scope');
    if (m[1] !== 'useEffect' && m[1] !== 'useLayoutEffect') {
      const alias = new RegExp(`const\\s+${m[1]}\\s*=\\s*typeof window !== 'undefined'\\s*\\?\\s*useLayoutEffect\\s*:\\s*useEffect`);
      if (!alias.test(src)) problems.push(`${m[1]} is not useLayoutEffect in the browser`);
    }
  }
  // No passive effect anywhere in the hook may depend on the scope.
  for (const m of src.matchAll(/\buseEffect\(\s*\(\)\s*=>\s*(?:\{[\s\S]*?\}|[^,]+),\s*\[([^\]]*)\]\s*\)/g)) {
    if (/\bscope\b/.test(m[1])) problems.push('a passive effect depends on the scope');
  }
  return problems;
}

describe('9. the tablet hold is torn down inside the commit', () => {
  it('the detector sees the mistake', () => {
    // The hook before the repair.
    expect(holdTeardownProblems('useEffect(() => reset, [scope, reset]);').join('\n')).toMatch(/passive effect/);
    expect(holdTeardownProblems('useEffect(() => {\n  return () => reset();\n}, [scope, reset]);').join('\n')).toMatch(/found 0|passive effect depends/);
    expect(holdTeardownProblems('const useIsoLayoutEffect = useEffect;\nuseIsoLayoutEffect(() => reset, [scope, reset]);').join('\n')).toMatch(/not useLayoutEffect/);
    expect(holdTeardownProblems('useLayoutEffect(() => reset, [reset]);').join('\n')).toMatch(/not keyed on the scope/);
    expect(holdTeardownProblems('useLayoutEffect(() => reset, [scope, reset]);')).toEqual([]);
  });

  it('useTabletPlayerPress', () => {
    expect(holdTeardownProblems(read('src/hooks/useTabletPlayerPress.js'))).toEqual([]);
  });
});

/* ====================================================================== */
/* 10. A MONEY ROW IS TIED TO THE MEMBER WHEN THE MEMBER IS KNOWN         */
/* ====================================================================== */

const LEDGER_INSERT = /from\(\s*['"`]commander_cash_transactions['"`]\s*\)\s*\.(?:insert|upsert)\(\s*/g;
// What ties a ledger row to a member without a member column: the note tag
// (memberTagFor, which buyInChargeNotes wraps) or the table session.
// 2026-12-18: placeMemberTag (cashMemberTag.js) is the one placement helper.
const MEMBER_LINK = /\bmemberTagFor\(|\bplaceMemberTag\(|\bbuyInChargeNotes\(|\bpayoutNotes\(|\bsession_id\s*[:,]/;
// A note held in a variable: built with the tag, or by one of the two note builders that wrap it.
const MEMBER_NOTE_BUILDER = /\bmemberTagFor\(|\bplaceMemberTag\(|\bbuyInChargeNotes\(|\bpayoutNotes\(/;

/** The argument text of a call that starts at `at` (just after the paren). */
function callArgument(src, at) {
  let depth = 0;
  for (let i = at; i < src.length; i += 1) {
    const c = src[i];
    if (c === '(' || c === '{' || c === '[') depth += 1;
    else if (c === ')' || c === '}' || c === ']') { if (depth === 0) return src.slice(at, i); depth -= 1; }
  }
  return src.slice(at);
}

/** Ledger inserts that carry no member link. */
function untaggedLedgerInserts(raw) {
  const src = stripComments(raw);
  const hits = [];
  for (const m of src.matchAll(LEDGER_INSERT)) {
    const arg = callArgument(src, m.index + m[0].length).trim();
    let row = arg;
    // insert(baseRow) / insert({ ...baseRow, ... }): read what the variable is built from.
    const named = /^(\w+)$/.exec(arg) || /^\{\s*\.\.\.(\w+)\b/.exec(arg);
    if (named) {
      const decl = new RegExp(`\\b(?:const|let)\\s+${named[1]}\\s*=\\s*\\{`).exec(src);
      if (decl) row = `${arg}\n${callArgument(src, decl.index + decl[0].length)}`;
    }
    // Follow one level of `notes: someVariable` / shorthand `notes`.
    const notesVar = /\bnotes\s*:\s*(\w+)\s*[,}\n]/.exec(row) || (/(?:^|[,{\n])\s*notes\s*(?:,|\n|$)/.test(row) ? [null, 'notes'] : null);
    let notesSource = '';
    if (notesVar) {
      const before = src.slice(0, m.index);
      const decl = [...before.matchAll(new RegExp(`\\b(?:const|let)\\s+${notesVar[1]}\\s*=`, 'g'))].pop();
      if (decl) notesSource = src.slice(decl.index, decl.index + 900);
    }
    if (!MEMBER_LINK.test(row) && !MEMBER_NOTE_BUILDER.test(notesSource)) {
      hits.push({ line: lineOf(src, m.index), text: `insert(${arg.replace(/\s+/g, ' ').slice(0, 160)}` });
    }
  }
  return hits;
}

// Empty since 2026-12-18: league dues place the database-confirmed tag
// through cashMemberTag.placeMemberTag like every other writer.
const UNTAGGED_LEDGER_INSERTS = [];
const UNTAGGED_LEDGER_INSERTS_CEILING = 0;

describe('10. a money row is tied to the member when the member is known', () => {
  it('the detector sees the mistake', () => {
    // recordBuyInCharge before the repair: a name and nothing else.
    const bad = [
      "const { error } = await getSupabase().from('commander_cash_transactions').insert({",
      '  venue_id: tournament.venue_id,',
      '  player_name: playerName,',
      "  type: 'buy_in',",
      '  amount: totalAmount,',
      '  notes: `Tournament: ${tournament.name} (ID: ${entry.id})`,',
      '});',
    ].join('\n');
    expect(untaggedLedgerInserts(bad)).toHaveLength(1);
    expect(untaggedLedgerInserts(bad.replace('notes: `Tournament: ${tournament.name} (ID: ${entry.id})`', 'notes: buyInChargeNotes({ tournament, entry, memberId })'))).toEqual([]);
    expect(untaggedLedgerInserts(bad.replace('  player_name: playerName,', '  player_name: playerName,\n  session_id: id,'))).toEqual([]);
    const viaVariable = "const baseRow = {\n  venue_id,\n  player_name,\n  notes: cleanNotes,\n};\nawait sb.from('commander_cash_transactions').insert(baseRow);";
    expect(untaggedLedgerInserts(viaVariable)).toHaveLength(1);
    expect(untaggedLedgerInserts(`const cleanNotes = linked ? \`\${memberTagFor(linked)} \${text}\` : text;\n${viaVariable}`)).toEqual([]);
  });

  it('every JS insert into the cash ledger in pages/api carries a member link, outside the reviewed list', () => {
    const scanned = files('pages/api', /\.js$/);
    const found = scanned.flatMap((file) => untaggedLedgerInserts(read(file)).map((hit) => ({ file, ...hit })));
    expect(ratchet(found, UNTAGGED_LEDGER_INSERTS)).toEqual([]);
    expect(UNTAGGED_LEDGER_INSERTS.length).toBeLessThanOrEqual(UNTAGGED_LEDGER_INSERTS_CEILING);
    // The scan is looking at real code: these writers exist today.
    const writers = scanned.filter((file) => [...stripComments(read(file)).matchAll(LEDGER_INSERT)].length > 0);
    expect(writers).toEqual(expect.arrayContaining([
      'pages/api/cashier.js', 'pages/api/tournaments/[id]/register.js', 'pages/api/time-billing/sessions/[id]/payment.js',
    ]));
  });

  it('the tag is an identity claim: only a verified id is written, and a typed tag is removed', () => {
    const cashier = read('pages/api/cashier.js');
    // 2026-12-18: the database's one rule confirms the member for this room
    // (cashMemberTag.resolveMemberCashTag) and the one helper places the tag.
    expect(cashier).toContain('resolveMemberCashTag(getSupabase(), venue_id, { memberId: linkedMemberId })');
    expect(cashier).toContain('notes = placeMemberTag(notes, tag);');
    const register = read('pages/api/tournaments/[id]/register.js');
    // The register route passes the member it verified, never the request field.
    expect(register).not.toMatch(/buyInChargeNotes\([^)]*body\??\.member_id/);
    expect(register).not.toMatch(/memberId:\s*body\??\.member_id/);
    // The payout row (closed 2026-12-17): the note builder wraps the tag, and
    // the id it is given is the one re-read from the venue's members, never
    // the entry's metadata as stored and never a request field.
    const pay = stripComments(read('pages/api/tournaments/[id]/entries/[entryId]/pay.js'));
    // 2026-12-18: the tag is the database's answer for THIS venue
    // (resolveMemberCashTag), placed by the one helper.
    expect(pay).toMatch(/export function payoutNotes\([\s\S]{0,900}?placeMemberTag\(text, memberTag\)/);
    expect(pay).toMatch(/payoutNotes\(\{[^}]*memberTag: payoutMember\.memberTag \}\)/);
    expect(pay).toMatch(/resolveMemberCashTag\(getSupabase\(\), tournament\.venue_id, \{/);
    expect(pay).not.toMatch(/memberTag:\s*(?:req\.)?body/);
    expect(pay).not.toMatch(/memberId:\s*(?:req\.)?body\??\.member_id/);
    // The stored metadata id reaches the note ONLY through the database check:
    // every `memberId: entry...metadata` sits inside a resolveMemberCashTag call.
    const fromMetadata = [...pay.matchAll(/memberId:\s*entry\??\.metadata\??\.member_id/g)];
    expect(fromMetadata.length).toBeGreaterThan(0);
    for (const m of fromMetadata) {
      expect(pay.slice(Math.max(0, m.index - 160), m.index)).toMatch(/resolveMemberCashTag\(getSupabase\(\), [\w.]+, \{\s*$/);
    }
  });

  it('SQL writers that cannot be scanned here stay on the record', () => {
    // Rows written inside database functions carry no member link and cannot
    // be changed without a migration. The postmortem lists them; this pins the
    // list so a function that gains a link is taken off it there too.
    const postmortem = read('docs/postmortems/2026-12-17-cashier-repair.md');
    for (const fn of ['commander_txn_tournament_rebuy', 'commander_txn_tournament_addon',
      'commander_convert_tournament_preregistration', 'fn_commander_record_tournament_payouts',
      'fn_commander_promo_payout_atomic']) {
      expect(postmortem).toContain(fn);
    }
  });
});
