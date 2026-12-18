/**
 * One live tournament entry per person (2026-12-17).
 *
 * The reviewed (pending) migration supabase/migrations/20261218023535_commander_tournament_entry_live_identity.sql adds
 * two partial unique indexes. These tests run the REAL handlers over the
 * in-memory database with that constraint standing in (same predicate, same
 * 23505 text the database sends), and prove:
 *
 *   - two cashiers registering the same player at the same moment end as one
 *     entry, one buy-in and one clean ALREADY_REGISTERED, never a 500;
 *   - the same key sent twice still replays;
 *   - re-entry, name-only walk-ups and seeded qualifier entries are untouched;
 *   - undoing a bust while the player's re-entry is live is refused by name.
 *
 * The law block keeps the JS lists equal to the migration's predicates.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call } from './helpers/w2cHarness';
import {
  LIVE_IDENTITY_STATUSES,
  LIVE_MEMBER_ENTRY_INDEX,
  LIVE_PLAYER_ENTRY_INDEX,
  SEEDED_ENTRY_MARKERS,
  isLiveEntryIdentityConflict,
  liveIdentityKeys,
} from '../../src/lib/commander/liveEntryIdentity';
import { LIVE_ENTRY_STATUSES } from '../../src/lib/commander/tournamentEntryStatus';

const venue = 41;
const eventId = '00aaaaaa-1111-4111-8111-111111111111';
const staff = { id: '00bbbbbb-2222-4222-8222-222222222222', role: 'manager', venue_id: venue };
const playerId = '00cccccc-3333-4333-8333-333333333333';
const memberId = '00dddddd-4444-4444-8444-444444444444';
const bustedId = '00eeeeee-5555-4555-8555-555555555555';
const ENTRIES = 'commander_tournament_entries';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async () => staff, guardWriteStaff: async () => staff, guardManager: async () => staff,
  verifyStaffSession: async () => staff, getUser: async () => null, guardUser: async () => null,
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {}, read: {} } }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn() }));

const { default: register } = await import('../../pages/api/tournaments/[id]/register');
const { default: restore } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/restore');

const entries = () => harness.db.tables[ENTRIES] || [];
const cash = () => harness.db.tables.commander_cash_transactions || [];
const live = () => entries().filter((e) => LIVE_IDENTITY_STATUSES.includes(e.status));
const submit = (body) => call(register, { method: 'POST', query: { id: eventId }, body: { payment_method: 'cash', ...body } });

/**
 * The two partial unique indexes, enforced the way PostgreSQL enforces them:
 * the write is applied, checked, and undone as a whole when a second row
 * would land in either index. Reads are passed through untouched.
 */
function installLiveIdentityConstraint(db) {
  const baseFrom = db.client.from;
  const firstViolation = (rows) => {
    const seen = new Set();
    for (const row of rows) {
      for (const [index, key] of liveIdentityKeys(row)) {
        const slot = `${index}|${key}`;
        if (seen.has(slot)) return index;
        seen.add(slot);
      }
    }
    return null;
  };
  db.client.from = (name) => {
    const builder = baseFrom(name);
    if (name !== ENTRIES) return builder;
    let write = false;
    for (const op of ['insert', 'update', 'upsert']) {
      const original = builder[op];
      builder[op] = (...args) => { write = true; return original(...args); };
    }
    const exec = (start, ok, bad) => {
      if (!write) return start().then(ok, bad);
      const rows = (db.tables[name] = db.tables[name] || []);
      const before = rows.map((r) => ({ ...r }));
      const writesBefore = db.writes.length;
      const settled = start().then((r) => r); // the memory DB runs the statement here, synchronously
      const index = firstViolation(db.tables[name]);
      if (!index) return settled.then(ok, bad);
      db.tables[name].splice(0, db.tables[name].length, ...before);
      db.writes.length = writesBefore;
      return Promise.resolve({
        data: null,
        error: { code: '23505', message: `duplicate key value violates unique constraint "${index}"` },
      }).then(ok, bad);
    };
    const baseThen = builder.then;
    const baseMaybeSingle = builder.maybeSingle;
    const baseSingle = builder.single;
    builder.then = (ok, bad) => exec(() => ({ then: baseThen }), ok, bad);
    builder.maybeSingle = () => ({ then: (ok, bad) => exec(() => baseMaybeSingle(), ok, bad) });
    builder.single = () => ({ then: (ok, bad) => exec(() => baseSingle(), ok, bad) });
    return builder;
  };
}

function seed({ constraint = true } = {}) {
  harness.reset({
    commander_staff: [staff],
    commander_tournaments: [{ id: eventId, venue_id: venue, name: 'Nightly', status: 'registration', buyin_amount: 100, buyin_fee: 20 }],
    commander_members: [{ id: memberId, venue_id: venue, user_id: null, phone: null, membership_status: 'active', notes: null }],
    [ENTRIES]: [],
    commander_cash_transactions: [],
  });
  harness.db.uniqueKeys = { [ENTRIES]: ['id'] };
  if (constraint) installLiveIdentityConstraint(harness.db);
}

function expectOneWinnerOneRefusal(results) {
  expect(results.map((r) => r.statusCode).sort()).toEqual([201, 400]);
  const refused = results.find((r) => r.statusCode === 400);
  expect(refused.body).toEqual({ success: false, error: { code: 'ALREADY_REGISTERED', message: 'Already Registered' } });
  expect(live()).toHaveLength(1);
  expect(cash()).toHaveLength(1);
  expect(Number(cash()[0].amount)).toBe(120);
  const winner = results.find((r) => r.statusCode === 201);
  expect(cash()[0].notes).toContain(`(ID: ${winner.body.data.entry.id})`);
}

describe('two cashiers, one player, one moment', () => {
  it('control: without the database constraint both requests pass the check and both are charged', async () => {
    seed({ constraint: false });
    const body = { player_id: playerId, player_name: 'Linked Player' };
    const results = await Promise.all([
      submit({ ...body, idempotency_key: 'cashier_a' }),
      submit({ ...body, idempotency_key: 'cashier_b' }),
    ]);
    expect(results.map((r) => r.statusCode)).toEqual([201, 201]);
    expect(live()).toHaveLength(2);
    expect(cash()).toHaveLength(2);
  });

  beforeEach(() => seed());

  it('a linked player sent with two different keys is one entry, one buy-in and one Already Registered', async () => {
    const body = { player_id: playerId, player_name: 'Linked Player' };
    expectOneWinnerOneRefusal(await Promise.all([
      submit({ ...body, idempotency_key: 'cashier_a' }),
      submit({ ...body, idempotency_key: 'cashier_b' }),
    ]));
  });

  it('a linked player sent twice with no key is one entry, one buy-in and one Already Registered', async () => {
    const body = { player_id: playerId, player_name: 'Linked Player' };
    expectOneWinnerOneRefusal(await Promise.all([submit(body), submit(body)]));
  });

  it('a member card with no account sent with two different keys is one entry and one buy-in', async () => {
    const body = { member_id: memberId, player_name: 'Card Holder' };
    const results = await Promise.all([
      submit({ ...body, idempotency_key: 'cashier_a' }),
      submit({ ...body, idempotency_key: 'cashier_b' }),
    ]);
    expectOneWinnerOneRefusal(results);
    expect(live()[0].metadata.member_id).toBe(memberId);
    expect(live()[0].player_id).toBeNull();
  });

  it('the refused request wrote nothing at all', async () => {
    const body = { player_id: playerId, player_name: 'Linked Player' };
    await Promise.all([submit({ ...body, idempotency_key: 'cashier_a' }), submit({ ...body, idempotency_key: 'cashier_b' })]);
    const inserts = harness.db.writes.filter((w) => w.op === 'insert');
    expect(inserts.filter((w) => w.table === ENTRIES)).toHaveLength(1);
    expect(inserts.filter((w) => w.table === 'commander_cash_transactions')).toHaveLength(1);
  });

  it('one key sent twice at the same moment still replays under the constraint', async () => {
    // The partial unique index on the cash idempotency key, already live.
    harness.db.uniqueKeys.commander_cash_transactions = ['idempotency_key'];
    const body = { player_id: playerId, player_name: 'Linked Player', idempotency_key: 'double_tap' };
    const results = await Promise.all([submit(body), submit(body)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    expect(results.every((r) => r.body.success === true)).toBe(true);
    expect(live()).toHaveLength(1);
    expect(cash()).toHaveLength(1);
  });

  it('a later attempt by another cashier is still refused by the check, as before', async () => {
    const body = { player_id: playerId, player_name: 'Linked Player' };
    expect((await submit({ ...body, idempotency_key: 'cashier_a' })).statusCode).toBe(201);
    const later = await submit({ ...body, idempotency_key: 'cashier_b' });
    expect(later.statusCode).toBe(400);
    expect(later.body.error.code).toBe('ALREADY_REGISTERED');
    expect(cash()).toHaveLength(1);
  });

  it('the online to cage conversion answers Already Registered when the database refuses the paid entry', async () => {
    entries().push({
      id: bustedId, tournament_id: eventId, player_id: playerId, player_name: 'Online Player', status: 'registered',
      payment_method: null, cashier_staff_id: null, metadata: { self_registered_at: '2026-12-17T10:00:00Z' },
    });
    harness.db.rpcHandlers.commander_convert_tournament_preregistration = () => ({
      data: null,
      error: { code: '23505', message: `duplicate key value violates unique constraint "${LIVE_PLAYER_ENTRY_INDEX}"` },
    });
    const res = await submit({ player_id: playerId, player_name: 'Online Player' });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('ALREADY_REGISTERED');
    expect(cash()).toHaveLength(0);
  });
});

describe('flows the constraint must leave alone', () => {
  beforeEach(() => seed());

  it('a busted player re-enters: the eliminated entry is outside the index', async () => {
    entries().push({ id: bustedId, tournament_id: eventId, player_id: playerId, player_name: 'Busted', status: 'eliminated', finish_position: 9, metadata: {} });
    const res = await submit({ player_id: playerId, player_name: 'Busted', reentry_of: bustedId, idempotency_key: 'reentry_1' });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.is_reentry).toBe(true);
    expect(entries()).toHaveLength(2);
    expect(cash()).toHaveLength(1);
  });

  it('two simultaneous re-entries of one bust are one new entry and one buy-in', async () => {
    entries().push({ id: bustedId, tournament_id: eventId, player_id: playerId, player_name: 'Busted', status: 'eliminated', finish_position: 9, metadata: {} });
    const body = { player_id: playerId, player_name: 'Busted', reentry_of: bustedId };
    expectOneWinnerOneRefusal(await Promise.all([
      submit({ ...body, idempotency_key: 'cashier_a' }),
      submit({ ...body, idempotency_key: 'cashier_b' }),
    ]));
    expect(entries()).toHaveLength(2);
  });

  it('name-only walk-ups have no identity and are never refused by it', async () => {
    const results = await Promise.all([
      submit({ player_name: 'John Smith', idempotency_key: 'walk_a' }),
      submit({ player_name: 'John Smith', idempotency_key: 'walk_b' }),
    ]);
    expect(results.map((r) => r.statusCode)).toEqual([201, 201]);
    expect(live()).toHaveLength(2);
  });

  it('a different player and the same player in another tournament are accepted', async () => {
    const other = '00ffffff-6666-4666-8666-666666666666';
    entries().push({ id: bustedId, tournament_id: '00aaaaaa-1111-4111-8111-999999999999', player_id: playerId, status: 'active', metadata: {} });
    expect((await submit({ player_id: playerId, player_name: 'One' })).statusCode).toBe(201);
    expect((await submit({ player_id: other, player_name: 'Two' })).statusCode).toBe(201);
  });
});

describe('undoing a bust while the re-entry is live', () => {
  const reentryId = '00eeeeee-5555-4555-8555-666666666666';
  beforeEach(() => {
    seed();
    harness.db.tables.commander_tournaments[0].status = 'running';
    entries().push(
      { id: bustedId, tournament_id: eventId, player_id: playerId, player_name: 'Busted', status: 'eliminated', finish_position: null, current_chips: 0, metadata: { chips_at_bust: 4000 } },
      { id: reentryId, tournament_id: eventId, player_id: playerId, player_name: 'Busted', status: 'active', current_chips: 20000, metadata: { is_reentry: true, reentry_of: bustedId } },
    );
  });
  const undo = () => call(restore, { method: 'POST', query: { id: eventId, entryId: bustedId }, body: {} });

  it('is refused with the reason, and the busted entry stays busted', async () => {
    const res = await undo();
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('PLAYER_HAS_LIVE_ENTRY');
    expect(res.body.error.message).toMatch(/Re-Entered/);
    expect(entries().find((e) => e.id === bustedId).status).toBe('eliminated');
    expect(live()).toHaveLength(1);
  });

  it('goes through once the re-entry is out of the event', async () => {
    entries().find((e) => e.id === reentryId).status = 'cancelled';
    const res = await undo();
    expect(res.statusCode).toBe(200);
    expect(entries().find((e) => e.id === bustedId).status).toBe('active');
  });
});

describe('isLiveEntryIdentityConflict', () => {
  const dup = (index) => ({ code: '23505', message: `duplicate key value violates unique constraint "${index}"` });
  it('matches only the two identity indexes', () => {
    expect(isLiveEntryIdentityConflict(dup(LIVE_PLAYER_ENTRY_INDEX))).toBe(true);
    expect(isLiveEntryIdentityConflict(dup(LIVE_MEMBER_ENTRY_INDEX))).toBe(true);
    // Raised inside a database function: the SQLSTATE can be lost, the text is not.
    expect(isLiveEntryIdentityConflict({ message: dup(LIVE_MEMBER_ENTRY_INDEX).message })).toBe(true);
    expect(isLiveEntryIdentityConflict(dup('uq_commander_entries_live_seat'))).toBe(false);
    expect(isLiveEntryIdentityConflict(dup('uq_commander_entries_finish_position'))).toBe(false);
    expect(isLiveEntryIdentityConflict(dup('commander_tournament_entries_pkey'))).toBe(false);
    expect(isLiveEntryIdentityConflict({ code: '23503', message: LIVE_PLAYER_ENTRY_INDEX })).toBe(false);
    expect(isLiveEntryIdentityConflict(null)).toBe(false);
  });
});

describe('law: the migration and the JS lists describe the same constraint', () => {
  const root = join(__dirname, '..', '..');
  const read = (p) => readFileSync(join(root, p), 'utf8');
  const sql = read('supabase/migrations/20261218023535_commander_tournament_entry_live_identity.sql');
  const body = sql.replace(/--[^\n]*/g, '');
  const statements = body.split(';').map((s) => s.trim()).filter((s) => /^CREATE UNIQUE INDEX/i.test(s));
  const statusList = (statement) => statement.match(/status IN \(([^)]*)\)/i)[1].split(',').map((s) => s.trim().replace(/'/g, ''));

  it('follows the migration conventions and only adds two indexes', () => {
    expect(sql.split('\n')[0]).toMatch(/^-- @live-proof: \S/);
    expect(body).toMatch(/SET LOCAL lock_timeout = '2s'/);
    expect(statements).toHaveLength(2);
    expect(statements.every((s) => /^CREATE UNIQUE INDEX IF NOT EXISTS/i.test(s))).toBe(true);
    expect(body).not.toMatch(/\b(DROP|ALTER|DELETE|UPDATE|TRUNCATE|CREATE\s+(OR\s+REPLACE\s+)?FUNCTION|CREATE\s+TABLE)\b/i);
  });

  it('both indexes use exactly the live statuses plus alternate, and skip seeded entries', () => {
    expect([...LIVE_IDENTITY_STATUSES].sort()).toEqual([...LIVE_ENTRY_STATUSES, 'alternate'].sort());
    for (const statement of statements) {
      expect(statusList(statement).sort()).toEqual([...LIVE_IDENTITY_STATUSES].sort());
      const markers = statement.match(/\?\|\s*ARRAY\[([^\]]*)\]/i)[1].split(',').map((s) => s.trim().replace(/'/g, ''));
      expect(markers.sort()).toEqual([...SEEDED_ENTRY_MARKERS].sort());
      expect(statement).toMatch(/coalesce\(metadata, '\{\}'::jsonb\)/i);
    }
  });

  it('names the indexes the routes match on, with the identity rule the routes assume', () => {
    const player = statements.find((s) => s.includes(LIVE_PLAYER_ENTRY_INDEX));
    const member = statements.find((s) => s.includes(LIVE_MEMBER_ENTRY_INDEX));
    expect(player).toMatch(/\(tournament_id, player_id\)\s+WHERE player_id IS NOT NULL/);
    expect(member).toMatch(/\(tournament_id, \(metadata->>'member_id'\)\)\s+WHERE player_id IS NULL/);
    expect(member).toMatch(/metadata->>'member_id' IS NOT NULL/);
    expect(member).toMatch(/metadata->>'member_id' <> ''/);
  });

  it('liveIdentityKeys is that predicate', () => {
    const t = eventId;
    const key = (row) => liveIdentityKeys({ tournament_id: t, ...row }).map(([index]) => index);
    for (const status of LIVE_IDENTITY_STATUSES) {
      expect(key({ status, player_id: playerId })).toEqual([LIVE_PLAYER_ENTRY_INDEX]);
      expect(key({ status, player_id: null, metadata: { member_id: memberId } })).toEqual([LIVE_MEMBER_ENTRY_INDEX]);
    }
    for (const status of ['eliminated', 'cashed', 'winner', 'cancelled']) {
      expect(key({ status, player_id: playerId, metadata: { member_id: memberId } })).toEqual([]);
    }
    // A linked player is held by the player index alone.
    expect(key({ status: 'seated', player_id: playerId, metadata: { member_id: memberId } })).toEqual([LIVE_PLAYER_ENTRY_INDEX]);
    expect(key({ status: 'seated', player_id: playerId, metadata: null })).toEqual([LIVE_PLAYER_ENTRY_INDEX]);
    for (const marker of SEEDED_ENTRY_MARKERS) {
      expect(key({ status: 'seated', player_id: playerId, metadata: { [marker]: 'x' } })).toEqual([]);
      expect(key({ status: 'seated', metadata: { member_id: memberId, [marker]: null } })).toEqual([]);
    }
    expect(key({ status: 'registered', metadata: { member_id: null } })).toEqual([]);
    expect(key({ status: 'registered', metadata: { member_id: '' } })).toEqual([]);
    expect(key({ status: 'registered', metadata: {} })).toEqual([]);
  });

  it('every single-row writer that can meet the index answers it by name', () => {
    for (const file of [
      'pages/api/tournaments/[id]/register.js',
      'pages/api/tournaments/[id]/entries.js',
      'pages/api/tournaments/[id]/entries/[entryId]/restore.js',
      'pages/api/tournaments/[id]/combine-flights.js',
      'pages/api/kiosk/tournament-register.js',
      'pages/api/dealer/player-scan-in.js',
    ]) {
      expect(read(file), file).toMatch(/isLiveEntryIdentityConflict\(/);
    }
  });
});
