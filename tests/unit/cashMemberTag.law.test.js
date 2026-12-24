/**
 * ONE MEMBER TAG PATH (2026-12-18)
 *
 * A cage ledger row (commander_cash_transactions) is tied to a venue member by
 * the note tag [MEMBER:<uuid>]. Every writer used to decide and place it on
 * its own: four database functions and league prizes forgot it, and the
 * writers that did remember each had their own check and their own placement.
 *
 * src/lib/commander/cashMemberTag.js is now the only app code that decides
 * (commander_member_cash_tag, the database's one rule) and places the tag.
 * This law pins:
 *   1. the helpers' behaviour;
 *   2. every JS insert/upsert into commander_cash_transactions under pages/
 *      and src/ is in a file that imports cashMemberTag.js, or is on the
 *      reviewed NO_PLAYER_ROWS list with a reason;
 *   3. no other file builds a '[MEMBER:' tag by template or concatenation.
 */
import { describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  MEMBER_TAG_PATTERN, CLASSIFYING_NOTE_PREFIXES, MEMBER_CASH_TAG_RPC,
  normalizeMemberId, memberTagFor, isMemberTag, memberTagOf, stripMemberTags,
  tagGoesLast, noteRoomBesideTag, placeMemberTag, resolveMemberCashTag,
} from '../../src/lib/commander/cashMemberTag';
import * as title31 from '../../pages/api/cashier/title31';
import { recordPromoPayout, isPromoPayout, PROMO_PAYOUT_PREFIX } from '../../src/lib/commander/cageTags';
import { resolveTxType } from '../../src/components/commander/cashier/cashierUtils';

const ROOT = join(__dirname, '..', '..');
const M = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const TAG = `[MEMBER:${M}]`;
const PLAYER = '11111111-2222-4333-8444-555555555555';

describe('1. the helpers', () => {
  it('normalizes ids and builds the read-side tag, refusing anything that is not an id', () => {
    expect(normalizeMemberId(` ${M.toUpperCase()} `)).toBe(M);
    expect(normalizeMemberId('wl-12')).toBeNull();
    expect(normalizeMemberId(42)).toBeNull();
    expect(memberTagFor(M.toUpperCase())).toBe(TAG);
    // An empty or bad id must never become a LIKE pattern that matches everything.
    expect(() => memberTagFor('')).toThrow(TypeError);
    expect(() => memberTagFor('x] [MEMBER:y')).toThrow(TypeError);
  });

  it('reads, recognizes and strips tags', () => {
    expect(isMemberTag(TAG)).toBe(true);
    expect(isMemberTag(`${TAG} x`)).toBe(false);
    expect(isMemberTag('[MEMBER:nope]')).toBe(false);
    expect(memberTagOf(`Rebuy [MEMBER:${M.toUpperCase()}]`)).toBe(M);
    expect(memberTagOf('Rebuy')).toBeNull();
    expect(stripMemberTags(`${TAG} Table 4 [MEMBER:forged]`)).toBe('Table 4');
    expect(stripMemberTags(null)).toBe('');
    expect(MEMBER_TAG_PATTERN.test(TAG)).toBe(true);
  });

  it('title31 re-exports the same helpers, so existing imports keep working', () => {
    expect(title31.normalizeMemberId).toBe(normalizeMemberId);
    expect(title31.memberTagFor).toBe(memberTagFor);
    expect(title31.memberTagOf).toBe(memberTagOf);
    expect(title31.MEMBER_TAG_PATTERN).toBe(MEMBER_TAG_PATTERN);
  });

  it('places the tag first on normal notes, so "(ID: <entry>)" stays the end', () => {
    const note = 'Tournament: Nightly (Buy-In: $100, Fee: $20) (ID: e-1)';
    expect(placeMemberTag(note, TAG)).toBe(`${TAG} ${note}`);
    expect(placeMemberTag(note, TAG).endsWith('(ID: e-1)')).toBe(true);
    expect(placeMemberTag(note, '')).toBe(note);
    expect(placeMemberTag('', TAG)).toBe(TAG);
    expect(placeMemberTag(null, '')).toBe('');
    // Stored lower case (the history read is a case-sensitive LIKE).
    expect(placeMemberTag('x', TAG.toUpperCase())).toBe(`${TAG} x`);
  });

  it('places the tag last after a classifying prefix, and the row still classifies', () => {
    for (const prefix of CLASSIFYING_NOTE_PREFIXES) {
      const placed = placeMemberTag(`${prefix} Label`, TAG);
      expect(placed).toBe(`${prefix} Label ${TAG}`);
      expect(tagGoesLast(placed)).toBe(true);
    }
    const promo = { type: 'cash_out', notes: placeMemberTag(`${PROMO_PAYOUT_PREFIX} High Hand`, TAG) };
    expect(isPromoPayout(promo)).toBe(true);
    expect(resolveTxType(promo)).toBe('promo_payout');
  });

  it('removes a typed tag and never places anything but a confirmed tag', () => {
    expect(placeMemberTag('Walk Up [MEMBER:forged]', TAG)).toBe(`${TAG} Walk Up`);
    expect(placeMemberTag(`Walk Up [MEMBER:${PLAYER}]`, '')).toBe('Walk Up');
    expect(() => placeMemberTag('x', M)).toThrow(TypeError);
    expect(() => placeMemberTag('x', '[MEMBER:x]')).toThrow(TypeError);
    expect(() => placeMemberTag('x', `${TAG} ${TAG}`)).toThrow(TypeError);
  });

  it('a length cap trims the text, never the tag', () => {
    const long = `${PROMO_PAYOUT_PREFIX} ${'a'.repeat(600)}`;
    const placed = placeMemberTag(long, TAG, { maxLength: 500 });
    expect(placed.length).toBeLessThanOrEqual(500);
    expect(placed.endsWith(` ${TAG}`)).toBe(true);
    expect(placed.startsWith(PROMO_PAYOUT_PREFIX)).toBe(true);
    const lead = placeMemberTag('b'.repeat(600), TAG, { maxLength: 500 });
    expect(lead.length).toBe(500);
    expect(lead.startsWith(`${TAG} `)).toBe(true);
    expect(placeMemberTag('c'.repeat(600), '', { maxLength: 500 })).toHaveLength(500);
    expect(noteRoomBesideTag(TAG, 500)).toBe(500 - TAG.length - 1);
    expect(noteRoomBesideTag('', 500)).toBe(500);
  });
});

function rpcClient(answer) {
  const calls = [];
  return {
    calls,
    rpc: async (name, args) => { calls.push([name, args]); return typeof answer === 'function' ? answer(args) : answer; },
  };
}

describe('1b. resolveMemberCashTag asks the database rule', () => {
  it('makes no call when there is no id to resolve', async () => {
    const sb = rpcClient({ data: TAG, error: null });
    expect(await resolveMemberCashTag(sb, 7, {})).toBe('');
    expect(await resolveMemberCashTag(sb, 7, { memberId: '  ', playerId: 'not-a-uuid' })).toBe('');
    expect(sb.calls).toEqual([]);
  });

  it('passes the venue, the member id and the player account to the one rule', async () => {
    const sb = rpcClient({ data: TAG.toUpperCase(), error: null });
    expect(await resolveMemberCashTag(sb, '7', { memberId: ` ${M} `, playerId: PLAYER.toUpperCase() })).toBe(TAG);
    expect(sb.calls).toEqual([[MEMBER_CASH_TAG_RPC, { p_venue_id: 7, p_member_id: M, p_player_id: PLAYER }]]);
    const byPlayer = rpcClient({ data: TAG, error: null });
    await resolveMemberCashTag(byPlayer, 7, { playerId: PLAYER });
    expect(byPlayer.calls[0][1]).toEqual({ p_venue_id: 7, p_member_id: null, p_player_id: PLAYER });
  });

  it('returns "" when the rule finds no member, and never trusts a malformed answer', async () => {
    expect(await resolveMemberCashTag(rpcClient({ data: '', error: null }), 7, { memberId: M })).toBe('');
    expect(await resolveMemberCashTag(rpcClient({ data: null, error: null }), 7, { memberId: M })).toBe('');
    expect(await resolveMemberCashTag(rpcClient({ data: `${TAG} extra`, error: null }), 7, { memberId: M })).toBe('');
  });

  it('throws on an RPC error and on a missing venue: the caller writes nothing', async () => {
    const err = { message: 'statement timeout' };
    await expect(resolveMemberCashTag(rpcClient({ data: null, error: err }), 7, { memberId: M })).rejects.toBe(err);
    await expect(resolveMemberCashTag(rpcClient({ data: TAG, error: null }), null, { memberId: M })).rejects.toThrow(TypeError);
  });
});

describe('1c. promotion payouts carry the winner (cageTags.recordPromoPayout)', () => {
  function promoClient(tagAnswer) {
    const inserted = [];
    const sb = rpcClient(tagAnswer);
    sb.from = () => ({
      insert: (row) => { inserted.push(row); const done = { data: { id: 'tx-1' }, error: null }; return { select: () => ({ maybeSingle: async () => done }) }; },
    });
    return { sb, inserted };
  }

  it('one winner: the confirmed tag goes after the [PROMO PAYOUT] prefix', async () => {
    const { sb, inserted } = promoClient({ data: TAG, error: null });
    const out = await recordPromoPayout(sb, { venueId: 7, amount: 50, label: 'League Prize', sourceKey: 'k1', memberId: M });
    expect(out.recorded).toBe(true);
    expect(inserted[0].notes).toBe(`${PROMO_PAYOUT_PREFIX} League Prize ${TAG}`);
  });

  it('no winner named: no call, the note as before', async () => {
    const { sb, inserted } = promoClient({ data: TAG, error: null });
    await recordPromoPayout(sb, { venueId: 7, amount: 50, label: 'Bad Beat Jackpot', sourceKey: 'k2' });
    expect(sb.calls).toEqual([]);
    expect(inserted[0].notes).toBe(`${PROMO_PAYOUT_PREFIX} Bad Beat Jackpot`);
  });

  it('a failed lookup writes nothing and reports the error', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { sb, inserted } = promoClient({ data: null, error: { message: 'down' } });
    const out = await recordPromoPayout(sb, { venueId: 7, amount: 50, label: 'x', sourceKey: 'k3', playerId: PLAYER });
    expect(out.recorded).toBe(false);
    expect(out.error).toEqual({ message: 'down' });
    expect(inserted).toEqual([]);
    spy.mockRestore();
  });
});

/* ---------------------------------------------------------------------- */
/* Source laws                                                            */
/* ---------------------------------------------------------------------- */

const HELPER_FILE = 'src/lib/commander/cashMemberTag.js';
const REEXPORT_FILE = 'pages/api/cashier/title31.js';

// Files that insert cage rows with no player on them. Each needs a reason.
// A file that gains a player must import cashMemberTag.js and leave this list.
const NO_PLAYER_ROWS = {
  // Empty today: every writer found on 2026-12-18 has a player and imports the
  // helper (cashier.js, register.js, pay.js, season.js, time-billing payment.js,
  // cageTags.js). Drawer bank, vault moves and chip float are not written by
  // JS inserts into this table.
};

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) { if (name !== 'node_modules') walk(full, out); }
    else if (/\.(m?js|jsx|ts|tsx)$/.test(name)) out.push(relative(ROOT, full).split('\\').join('/'));
  }
  return out;
}

const SOURCES = [...walk(join(ROOT, 'pages')), ...walk(join(ROOT, 'src'))];
const read = (file) => readFileSync(join(ROOT, file), 'utf8');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');

// .from('commander_cash_transactions') followed, in the same chain, by .insert( or .upsert(
const CASH_WRITE = /from\(\s*['"`]commander_cash_transactions['"`]\s*\)((?:(?!\.from\()[\s\S]){0,200}?)\.(insert|upsert)\s*\(/g;
const IMPORTS_HELPER = /from\s+['"][^'"]*\/cashMemberTag(?:\.js)?['"]/;

function cashWriters(src) {
  const hits = [];
  for (const m of stripComments(src).matchAll(CASH_WRITE)) {
    if (/\.(select|update|delete)\s*\(/.test(m[1])) continue;
    hits.push(m.index);
  }
  return hits;
}

// A tag built by template (`[MEMBER:${...}`) or by concatenation ('[MEMBER:' + ...).
const TAG_BUILDERS = [
  /`[^`]*\[MEMBER:\$\{/,
  /['"]\[MEMBER:['"]\s*\+/,
  /\+\s*['"]\[MEMBER:/,
  /\[\s*['"]\[MEMBER:['"]\s*,/,
];

describe('2. every cage writer goes through cashMemberTag.js', () => {
  it('the scanner sees a writer', () => {
    expect(cashWriters("await sb.from('commander_cash_transactions').insert({ notes })")).toHaveLength(1);
    expect(cashWriters("await sb.from('commander_cash_transactions')\n  .upsert(row, { onConflict: 'x' })")).toHaveLength(1);
    expect(cashWriters("await sb.from('commander_cash_transactions').select('id').eq('x', 1)")).toHaveLength(0);
    expect(cashWriters("sb.from('commander_cash_transactions').select('id'); sb.from('x').insert({})")).toHaveLength(0);
    expect(cashWriters("// sb.from('commander_cash_transactions').insert({})")).toHaveLength(0);
  });

  it('a file that writes cage rows imports the helper or is reviewed as having no player', () => {
    const writers = SOURCES.filter((file) => cashWriters(read(file)).length > 0);
    // The scan is looking at real code: these writers exist today.
    expect(writers).toEqual(expect.arrayContaining([
      'pages/api/cashier.js',
      'pages/api/tournaments/[id]/register.js',
      'pages/api/tournaments/[id]/entries/[entryId]/pay.js',
      'pages/api/leagues/[id]/season.js',
      'pages/api/time-billing/sessions/[id]/payment.js',
      'src/lib/commander/cageTags.js',
    ]));
    const problems = writers
      .filter((file) => !IMPORTS_HELPER.test(read(file)) && !NO_PLAYER_ROWS[file])
      .map((file) => `${file}: inserts into commander_cash_transactions without importing ${HELPER_FILE}`);
    expect(problems).toEqual([]);
  });

  it('the no-player list holds only real writers that do not use the helper, each with a reason', () => {
    for (const [file, why] of Object.entries(NO_PLAYER_ROWS)) {
      expect(typeof why === 'string' && why.trim().length >= 20, `${file} needs a reason`).toBe(true);
      expect(SOURCES).toContain(file);
      expect(cashWriters(read(file)).length, `${file} no longer writes cage rows; delete the entry`).toBeGreaterThan(0);
      expect(IMPORTS_HELPER.test(read(file)), `${file} imports the helper; delete the entry`).toBe(false);
    }
  });

  it('a writer that imports the helper uses it to decide or clean the tag', () => {
    for (const file of SOURCES.filter((f) => cashWriters(read(f)).length > 0 && IMPORTS_HELPER.test(read(f)))) {
      expect(read(file), file).toMatch(/\b(resolveMemberCashTag|placeMemberTag|stripMemberTags|attachCompDeductedTag)\(/);
    }
    // The comp writer keeps the tag through attachCompDeductedTag, which is built on the helper.
    const rules = read('src/lib/commander/cashier/cashierSaleRules.js');
    expect(rules.slice(rules.indexOf('export function attachCompDeductedTag'))).toMatch(/stripMemberTags\([\s\S]{0,200}placeMemberTag\(/);
  });
});

describe('2b. league season prizes name their one winner', () => {
  it('actPayPlace passes the winner key to recordPromoPayout', () => {
    const src = stripComments(read('pages/api/leagues/[id]/season.js'));
    const call = src.slice(src.indexOf('const ledger = await recordPromoPayout(sb, {'), src.indexOf('if (ledger.error) throw ledger.error;'));
    expect(call).toContain("memberId: winnerKey.startsWith('m:') ? winnerKey.slice(2) : null,");
    expect(call).toContain("playerId: winnerKey.startsWith('p:') ? winnerKey.slice(2) : null,");
  });
});

describe('3. nobody else builds a member tag', () => {
  it('the detector sees a builder', () => {
    expect(TAG_BUILDERS.some((re) => re.test('const t = `[MEMBER:${id}]`;'))).toBe(true);
    expect(TAG_BUILDERS.some((re) => re.test("const t = '[MEMBER:' + id + ']';"))).toBe(true);
    expect(TAG_BUILDERS.some((re) => re.test('const t = "x" + "[MEMBER:" + id;'))).toBe(true);
    expect(TAG_BUILDERS.some((re) => re.test("const t = ['[MEMBER:', id, ']'].join('');"))).toBe(true);
    expect(TAG_BUILDERS.some((re) => re.test(".like('notes', `%${memberTagFor(id)}%`)"))).toBe(false);
  });

  it('only cashMemberTag.js builds the tag', () => {
    const builders = SOURCES
      .filter((file) => file !== HELPER_FILE)
      .filter((file) => TAG_BUILDERS.some((re) => re.test(stripComments(read(file)))));
    expect(builders).toEqual([]);
    expect(TAG_BUILDERS.some((re) => re.test(read(HELPER_FILE)))).toBe(true);
  });

  it('title31 only re-exports the helpers and defines no tag logic of its own', () => {
    const src = stripComments(read(REEXPORT_FILE));
    expect(src).toContain("from '../../../src/lib/commander/cashMemberTag'");
    expect(src).not.toMatch(/function\s+(normalizeMemberId|memberTagFor|memberTagOf)\b/);
    expect(src).not.toMatch(/const\s+MEMBER_TAG_PATTERN\b/);
  });

  it('memberTagFor (the read-side builder) is not used to write a note', () => {
    // It may build a LIKE filter for a member's history; it may not reach a note.
    const offenders = SOURCES
      .filter((file) => file !== HELPER_FILE)
      .filter((file) => /notes\s*[:=][^;\n]*memberTagFor\(/.test(stripComments(read(file))));
    expect(offenders).toEqual([]);
  });

  it('a reader that tests how a note BEGINS removes the member tag first (2026-12-18)', () => {
    // A regex anchored at ^ on a word (not a classifying "[...]" prefix, which
    // the writers keep first) tested against a note must be given noteBody(...).
    // "/^Tournament Rebuy:/".test(notes) missed every tagged rebuy and the
    // charge replay check answered "Maximum Rebuys Reached" for a paid retry.
    const ANCHORED_ON_NOTES = /\/\^[A-Za-z][^/\n]*\/[a-z]*\.test\(\s*(?!noteBody\()[^)]*notes/;
    const offenders = SOURCES
      .filter((file) => !file.startsWith('tests/'))
      .flatMap((file) => stripComments(read(file)).split('\n')
        .map((line, i) => ({ file, line: i + 1, text: line.trim() }))
        .filter(({ text }) => ANCHORED_ON_NOTES.test(text)))
      .map(({ file, line }) => `${file}:${line}`);
    expect(offenders).toEqual([]);
    expect(ANCHORED_ON_NOTES.test("if (/^Tournament Rebuy/i.test(notes)) kind = 'rebuy';")).toBe(true);
    expect(ANCHORED_ON_NOTES.test("/^Time Purchase:/i.test(existing.notes || '')")).toBe(true);
    expect(ANCHORED_ON_NOTES.test('/^Time Purchase:/i.test(noteBody(existing.notes))')).toBe(false);
  });

  it('noteBody lets the kind readers see a tagged note', async () => {
    const { noteBody } = await import('../../src/lib/commander/cashMemberTag');
    const { isReplayedTournamentCharge } = await import('../../src/lib/commander/tournamentChargeReplay');
    const id = 'aaaaaaaa-0000-4000-8000-000000000001';
    const entry = 'bbbbbbbb-0000-4000-8000-000000000002';
    const tagged = `[MEMBER:${id}] Tournament Rebuy: Ann (ID: ${entry})`;
    expect(noteBody(tagged)).toBe(`Tournament Rebuy: Ann (ID: ${entry})`);
    const row = { id: 'tx', amount: 50, notes: tagged, voided_at: null };
    const q = { select: () => q, eq: () => q, limit: () => q, maybeSingle: async () => ({ data: row, error: null }) };
    const sb = { from: () => q };
    await expect(isReplayedTournamentCharge(sb, { tournamentId: 't', entryId: entry, kind: 'rebuy', idempotencyKey: 'k' })).resolves.toBe(true);
    await expect(isReplayedTournamentCharge(sb, { tournamentId: 't', entryId: entry, kind: 'addon', idempotencyKey: 'k' })).resolves.toBe(false);
  });
});
