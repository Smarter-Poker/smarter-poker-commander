/**
 * LAW (2026-12-22): staff badges, club cards and the dealer rotation agree on
 * who a person is and who is dealing today.
 *
 * Each block names the failure it pins:
 *  1. a club card matched to an employee by name was never remembered;
 *  2. the Dealers page printed badge codes it made up, which no scan accepts;
 *  3. "any staff can deal" put cashiers and security in the push string;
 *  4. the missing-dealer banner used a different match than the scan;
 *  5. nobody could see a bad badge before the floor did;
 *  6. dealer scans, good or refused, left no record;
 *  7. a refusal did not say what to do, and the two screens worded it apart;
 *  8. a dealer at the table could be off the clock.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (rel) => readFileSync(join(process.cwd(), rel), 'utf8');
const VENUE = 1996;
const S = {
  dan: '3e4aad30-66a3-485e-a8b0-674e825084df',
  carl: 'c0000000-0000-4000-8000-000000000001',
  pat: 'a8fca6c0-aaa2-478c-a739-5e56af5d013f',
  mike: 'f22f856c-ff17-43e8-9f73-6fa877fdecdb',
};
const audits = [];

function makeDb(seed) {
  const tables = Object.fromEntries(Object.entries(seed).map(([k, v]) => [k, v.map((r) => ({ ...r }))]));
  const writes = [];
  const reads = [];
  let n = 1;
  const nil = (v) => v === null || v === undefined;
  const like = (p) => new RegExp(`^${String(p).replace(/\\([%_\\])/g, '$1').split('%').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\S]*')}$`, 'i');
  const from = (table) => {
    const st = { op: 'select', payload: null, tests: [], max: Infinity };
    const add = (t) => { st.tests.push(t); return q; };
    const run = () => {
      const rows = tables[table] || (tables[table] = []);
      if (st.op === 'insert') {
        const row = { id: `gen-${n++}`, ...st.payload };
        rows.push(row);
        writes.push({ table, op: 'insert', payload: st.payload });
        return [row];
      }
      const hit = rows.filter((r) => st.tests.every((t) => t(r)));
      if (st.op === 'update') { hit.forEach((r) => Object.assign(r, st.payload)); writes.push({ table, op: 'update', payload: st.payload, count: hit.length }); }
      else if (st.op === 'delete') { tables[table] = rows.filter((r) => !hit.includes(r)); writes.push({ table, op: 'delete', count: hit.length }); }
      else reads.push(table);
      return hit.slice(0, st.max);
    };
    const q = {
      select: () => q,
      insert: (p) => { st.op = 'insert'; st.payload = p; return q; },
      update: (p) => { st.op = 'update'; st.payload = p; return q; },
      delete: () => { st.op = 'delete'; return q; },
      eq: (c, v) => add((r) => !nil(r[c]) && String(r[c]) === String(v)),
      neq: (c, v) => add((r) => String(r[c]) !== String(v)),
      in: (c, vs) => add((r) => vs.map(String).includes(String(r[c]))),
      is: (c, v) => add((r) => (v === null ? nil(r[c]) : r[c] === v)),
      not: (c) => add((r) => !nil(r[c])),
      ilike: (c, p) => { const re = like(p); return add((r) => !nil(r[c]) && re.test(String(r[c]))); },
      overlaps: () => add(() => false),
      or: (expr) => {
        const since = /started_at\.gte\.(\S+)$/.exec(expr)?.[1];
        return add((r) => nil(r.ended_at) || Date.parse(r.started_at) >= Date.parse(since));
      },
      gte: (c, v) => add((r) => String(r[c]) >= String(v)),
      order: () => q,
      limit: (m) => { st.max = m; return q; },
      maybeSingle: async () => ({ data: run()[0] || null, error: null }),
      single: async () => ({ data: run()[0] || null, error: null }),
      then: (ok, bad) => Promise.resolve({ data: run(), error: null }).then(ok, bad),
    };
    return q;
  };
  return { tables, writes, reads, client: { from } };
}

const staffRow = (id, display_name, role, extra = {}) => ({
  id, venue_id: VENUE, user_id: null, linked_user_id: null, member_id: null, display_name, role,
  is_active: true, email: null, phone: null, qr_code: `STAFF-1996-${id.slice(0, 8)}`, photo_url: null, ...extra,
});
const card = (id, first_name, last_name, extra = {}) => ({
  id, venue_id: VENUE, user_id: null, first_name, last_name, member_type: 'player', membership_status: 'active',
  member_number: `CLUB-${id}`, qr_code: `qr-${id}`, email: null, phone: null, notes: null, previous_qr_codes: null, ...extra,
});
const dealer = (id, name, extra = {}) => ({
  id, venue_id: VENUE, user_id: null, name, employee_id: null, is_active: true, current_status: 'available', certified_games: ['nlh'], ...extra,
});

function seed(extra = {}) {
  return {
    commander_tables: [{ id: 'tbl-3', venue_id: VENUE, table_number: 3, status: 'in_use', game_type: 'nlh', stakes: '1/3', mode: 'cash', table_purpose: 'cash', tournament_id: null }],
    commander_staff: [
      staffRow(S.dan, 'DAN BEKAVAC', 'owner'),
      staffRow(S.carl, 'Carl Vega', 'dealer'),
      staffRow(S.pat, 'Pat Cashier', 'cashier'),
    ],
    commander_members: [
      card('m-dan', 'DAN', 'BEKAVAC', { member_number: 'STAFF-MM7LKZLF' }),
      card('m-jake', 'Jake', 'Harper', { member_number: 'STAFF-MM93CV7H' }),
    ],
    commander_dealers: [],
    commander_dealer_rotations: [],
    commander_games: [],
    commander_time_clock: [],
    ...extra,
  };
}

function makeRes() {
  return {
    statusCode: 200, headers: {}, body: null, headersSent: false,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(d) { this.body = d; this.headersSent = true; return this; },
  };
}

let db;
let caller;
let sessionRole;

async function load(rows = seed()) {
  vi.resetModules();
  audits.length = 0;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  db = makeDb(rows);
  caller = { ok: true, venueId: VENUE, access: 'staff', staff: { id: S.dan, venue_id: VENUE, role: 'owner' }, tableNumber: 3 };
  sessionRole = 'owner';
  vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => db.client }));
  vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {}, read: {} } }));
  vi.doMock('../../src/lib/commander/audit', () => ({
    logAction: async (action, params) => { audits.push({ action: action.action, category: action.category, ...params }); },
  }));
  vi.doMock('../../src/lib/commander/tableTabletAuth', () => ({
    resolveTableTabletCaller: async () => caller,
    denyWrongDeviceTable: () => false,
    broadcastTableSync: vi.fn(),
    isTournamentTableRow: () => false,
    extractEntryVerificationFields: () => ({ pending_verification: false }),
  }));
  vi.doMock('../../src/lib/commander/venueTimeZone', () => ({
    fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 6 }),
  }));
  vi.doMock('../../src/lib/commander/auth', () => ({
    guardStaff: async () => ({ id: S.dan, venue_id: VENUE, role: sessionRole }),
  }));
  vi.doMock('../../src/lib/commander/deviceCredential', () => ({
    guardStaffOrTvRead: async () => ({ id: S.dan, venue_id: VENUE, role: sessionRole }),
  }));
}

const PATHS = {
  'dealer/scan-in': '../../pages/api/dealer/scan-in.js',
  'tables/dealer-scan': '../../pages/api/tables/dealer-scan.js',
  'staff/badge-check': '../../pages/api/staff/badge-check.js',
  'dealers/index': '../../pages/api/dealers/index.js',
  'dealers/push-string': '../../pages/api/dealers/push-string.js',
};
async function call(name, { method = 'POST', body = {}, query = {} } = {}) {
  const { default: handler } = await import(PATHS[name]);
  const res = makeRes();
  await handler({ method, headers: {}, socket: {}, query, body: method === 'POST' ? { venue_id: VENUE, table_number: 3, ...body } : undefined }, res);
  return res;
}
const staffIn = (id) => db.tables.commander_staff.find((s) => s.id === id);

beforeEach(async () => { await load(); });

for (const ep of ['dealer/scan-in', 'tables/dealer-scan']) {
  describe(`${ep}`, () => {
    it('1. remembers the club card after a name match, and only then', async () => {
      const res = await call(ep, { body: { qr_code: 'STAFF-MM7LKZLF' } });
      expect(res.statusCode).toBe(200);
      expect(staffIn(S.dan).member_id).toBe('m-dan');
    });

    it('1. never links when two cards share the name, and never overwrites a link', async () => {
      await load(seed({ commander_members: [card('m-dan', 'DAN', 'BEKAVAC', { member_number: 'STAFF-MM7LKZLF' }), card('m-dan2', 'Dan', 'Bekavac')] }));
      expect((await call(ep, { body: { qr_code: 'STAFF-MM7LKZLF' } })).statusCode).toBe(200);
      expect(staffIn(S.dan).member_id).toBeNull();

      const rows = seed();
      rows.commander_staff[0].member_id = 'm-other';
      await load(rows);
      expect((await call(ep, { body: { qr_code: 'STAFF-MM7LKZLF' } })).statusCode).toBe(200);
      expect(staffIn(S.dan).member_id).toBe('m-other');
    });

    it('6. records a good scan and a refused scan, without the full code', async () => {
      await call(ep, { body: { qr_code: 'STAFF-MM7LKZLF', scan_source: 'nfc' } });
      await call(ep, { body: { qr_code: 'STAFF-MM93CV7H' } });
      expect(audits.map((a) => a.action)).toEqual(['dealer_scan_in', 'dealer_scan_refused']);
      const [good, bad] = audits;
      // commander_audit_logs has a CHECK on the category; 'dealer' is not in it.
      expect(good.category).toBe('staff');
      expect(good.metadata).toMatchObject({ dealer_name: 'DAN BEKAVAC', table_number: 3, scan_source: 'nfc', badge_suffix: 'KZLF' });
      expect(bad.metadata).toMatchObject({ reason: 'NOT_STAFF_MEMBER', table_number: 3, badge_suffix: 'CV7H' });
      const wire = JSON.stringify(audits.map((a) => ({ ...a, req: undefined })));
      expect(wire).not.toContain('STAFF-MM7LKZLF');
      expect(wire).not.toContain('STAFF-MM93CV7H');
    });

    it('6. names the dealer who was replaced', async () => {
      const rows = seed();
      rows.commander_dealers = [dealer('dlr-sarah', 'Sarah Chen')];
      rows.commander_dealer_rotations = [{ id: 'r1', venue_id: VENUE, dealer_id: 'dlr-sarah', dealer_name: 'Sarah Chen', table_number: 3, started_at: new Date(Date.now() - 3600e3).toISOString(), ended_at: null }];
      await load(rows);
      await call(ep, { body: { qr_code: 'STAFF-MM7LKZLF' } });
      expect(audits[0].metadata.previous_dealer).toBe('Sarah Chen');
    });

    it('6. a failed or slow record never changes the answer', async () => {
      vi.doMock('../../src/lib/commander/audit', () => ({ logAction: async () => { throw new Error('audit down'); } }));
      const res = await call(ep, { body: { qr_code: 'STAFF-MM7LKZLF' } });
      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it('7. says what to do, and names the person only to a signed-in staff session', async () => {
      const named = await call(ep, { body: { qr_code: 'STAFF-MM93CV7H' } });
      expect(named.body.code).toBe('NOT_STAFF_MEMBER');
      expect(named.body.error).toBe('Jake Harper Has A Player Card But No Staff Account. Add Them Under Staff.');

      caller = { ok: true, venueId: VENUE, access: 'device', staff: null, tableNumber: 3 };
      const tablet = await call(ep, { body: { qr_code: 'STAFF-MM93CV7H' } });
      expect(tablet.body.code).toBe('NOT_STAFF_MEMBER');
      expect(tablet.body.error).not.toContain('Jake');
      expect(tablet.body.error).toContain('Add Them Under Staff');
    });

    it('7. an unknown code gets the same words and a code on both screens', async () => {
      const res = await call(ep, { body: { qr_code: 'NOPE-12345678' } });
      expect(res.statusCode).toBe(404);
      expect(res.body.code).toBeTruthy();
      expect(res.body.error).toBe('This Code Is Not A Staff Badge Or Club Card Here. Print Their Current Badge From Staff.');
    });

    it('8. clocks the dealer in once, and leaves an open shift alone', async () => {
      const first = await call(ep, { body: { qr_code: 'STAFF-1996-c0000000' } });
      expect(first.body.data).toMatchObject({ clocked_in: true, auto_clocked_in: true });
      expect(db.tables.commander_time_clock).toHaveLength(1);
      expect(db.tables.commander_time_clock[0]).toMatchObject({ venue_id: VENUE, staff_id: S.carl });

      db.tables.commander_dealer_rotations.forEach((r) => { r.started_at = new Date(Date.now() - 3600e3).toISOString(); });
      const again = await call(ep, { body: { qr_code: 'STAFF-1996-c0000000' } });
      expect(again.body.data).toMatchObject({ clocked_in: true, auto_clocked_in: false });
      expect(db.tables.commander_time_clock).toHaveLength(1);
    });

    it('8. an offline scan sent later does not clock anyone in', async () => {
      const res = await call(ep, { body: { qr_code: 'STAFF-1996-c0000000', scan_source: 'offline_replay' } });
      expect(res.body.data.auto_clocked_in).toBe(false);
      expect(db.tables.commander_time_clock).toHaveLength(0);
    });
  });
}

describe('8. the clock-in write', () => {
  it('a failed write leaves the old one-tap prompt in charge, and an unknown state writes nothing', async () => {
    const { ensureOpenShift } = await import('../../src/lib/commander/staffShift');
    const chain = (answers) => ({
      from: () => {
        const q = {};
        for (const m of ['select', 'eq', 'is', 'order', 'limit']) q[m] = () => q;
        q.insert = () => { answers.inserted = true; return q; };
        q.maybeSingle = async () => ({ data: null, error: { message: 'no' } });
        q.then = (ok) => Promise.resolve(answers.read).then(ok);
        return q;
      },
    });
    expect(await ensureOpenShift(chain({ read: { data: [], error: null } }), { venueId: 1, staffId: 's' }))
      .toEqual({ clockedIn: false, autoClockedIn: false });
    const down = { read: { data: null, error: { message: 'down' } } };
    expect(await ensureOpenShift(chain(down), { venueId: 1, staffId: 's' })).toEqual({ clockedIn: true, autoClockedIn: false });
    expect(down.inserted).toBeUndefined();
  });

  it('two scans at the same moment leave one shift', async () => {
    const { ensureOpenShift } = await import('../../src/lib/commander/staffShift');
    const at = new Date().toISOString();
    const results = await Promise.all([1, 2].map(() => ensureOpenShift(db.client, { venueId: VENUE, staffId: S.carl, nowIso: at })));
    expect(db.tables.commander_time_clock).toHaveLength(1);
    expect(results.filter((r) => r.autoClockedIn)).toHaveLength(1);
    expect(results.every((r) => r.clockedIn)).toBe(true);
  });

  it('the time clock and the scans share the one write', () => {
    expect(read('pages/api/time-clock.js')).toContain('insertClockIn(');
    expect(read('pages/api/time-clock.js')).not.toMatch(/\.insert\(/);
  });
});

it('a dry run writes nothing at all: no link, no clock-in, no record', async () => {
  const res = await call('dealer/scan-in', { body: { qr_code: 'STAFF-MM7LKZLF', dry_run: true } });
  expect(res.body.data.verified).toBe(true);
  await call('dealer/scan-in', { body: { qr_code: 'STAFF-MM93CV7H', dry_run: true } });
  expect(db.writes).toEqual([]);
  expect(audits).toEqual([]);
});

it('1. a new staff account takes the card a person already has, unless the card is clearly someone else', async () => {
  const { cardFitsNewStaff } = await import('../../pages/api/staff/index.js');
  expect(cardFitsNewStaff({ phone: '(312) 555-0100' }, { phone: '13125550100' })).toBe(true);
  expect(cardFitsNewStaff({}, { email: 'a@b.c' })).toBe(true);
  expect(cardFitsNewStaff({ email: 'x@y.z' }, { email: 'a@b.c' })).toBe(false);
  expect(cardFitsNewStaff({ user_id: 'u1' }, { user_id: 'u2' })).toBe(false);
  expect(cardFitsNewStaff({ phone: '3125550199' }, { phone: '3125550100' })).toBe(false);
});

describe('2. printed dealer badges carry the code that really scans', () => {
  const rows = () => seed({
    commander_staff: [staffRow(S.mike, 'Mike Torres', 'dealer', { qr_code: 'CMD-1996-67de70d6' })],
    commander_dealers: [dealer('dlr-100', 'Mike "The Machine" Torres', { employee_id: 'DLR-100' }), dealer('dlr-101', 'Sarah Chen', { employee_id: 'DLR-101' })],
  });

  it('the roster answers with the staff badge code, or says there is no staff account', async () => {
    await load(rows());
    const { dealers } = (await call('dealers/index', { method: 'GET', query: { venue_id: String(VENUE) } })).body.data;
    expect(dealers.find((d) => d.id === 'dlr-100')).toMatchObject({ badge_code: 'CMD-1996-67de70d6', has_staff_account: true });
    const sarah = dealers.find((d) => d.id === 'dlr-101');
    expect(sarah.has_staff_account).toBe(false);
    expect(sarah.badge_code).toBeUndefined();
  });

  it('a dealer session never receives badge codes', async () => {
    await load(rows());
    sessionRole = 'dealer';
    const res = await call('dealers/index', { method: 'GET', query: {} });
    expect(JSON.stringify(res.body)).not.toContain('CMD-1996-67de70d6');
  });

  it('the page no longer makes a code up, and never guesses a test result', () => {
    const src = read('pages/commander/dealers.js');
    expect(src).not.toContain('`STAFF-${venueId');
    expect(src).toContain('qr_code: d.badge_code');
    expect(src).toContain('A Staff Account Is Needed To Scan In');
    expect(src).not.toContain('idToken');
  });
});

describe('3. the rotation pool', () => {
  const rows = (rotations = []) => seed({
    commander_dealers: [
      dealer('d-hand', 'Sarah Chen', { employee_id: 'DLR-101' }),
      dealer('d-carl', 'Carl Vega', { employee_id: S.carl }),
      dealer('d-pat', 'Pat Cashier', { employee_id: S.pat }),
      dealer('d-dan', 'DAN BEKAVAC', { employee_id: S.dan }),
    ],
    commander_dealer_rotations: rotations,
  });
  const onDeck = async () => (await call('dealers/push-string', { method: 'GET', query: { venue_id: String(VENUE) } })).body.data.on_deck.map((d) => d.id).sort();

  it('leaves out a cashier and an owner who have not scanned in', async () => {
    await load(rows());
    expect(await onDeck()).toEqual(['d-carl', 'd-hand']);
  });

  it('lets them join for the day they deal, and drops them the next day', async () => {
    const row = (started) => ({ id: 'r', venue_id: VENUE, dealer_id: 'd-pat', table_number: 9, started_at: started, ended_at: started });
    await load(rows([row(new Date().toISOString())]));
    expect(await onDeck()).toEqual(['d-carl', 'd-hand', 'd-pat']);
    await load(rows([row(new Date(Date.now() - 3 * 86400e3).toISOString())]));
    expect(await onDeck()).toEqual(['d-carl', 'd-hand']);
  });

  it('the roster still lists everyone, marked', async () => {
    await load(rows());
    const { dealers } = (await call('dealers/index', { method: 'GET', query: {} })).body.data;
    expect(Object.fromEntries(dealers.map((d) => [d.id, d.in_rotation_pool]))).toEqual({ 'd-hand': true, 'd-carl': true, 'd-pat': false, 'd-dan': false });
  });

  it('a failed read keeps the full roster rather than emptying the string', async () => {
    const { dealersInPool } = await import('../../src/lib/commander/dealerPool');
    const list = [dealer('d-pat', 'Pat', { employee_id: S.pat })];
    expect(await dealersInPool({ from: () => { throw new Error('down'); } }, VENUE, list)).toBe(list);
  });

  it('every planner and counter goes through the one helper', () => {
    for (const rel of ['pages/api/dealers/push-string.js', 'pages/api/dealers/rotation.js', 'pages/api/dealers/fairness.js', 'pages/api/ai/game-start.js', 'pages/api/tournaments/[id]/dealers.js']) {
      expect(read(rel), rel).toMatch(/dealersInPool\(/);
    }
    for (const rel of ['pages/commander/dealers.js', 'pages/commander/dealer-rotation.js', 'pages/commander/displays/dealers.js', 'src/components/commander/ops/OpenRoomWizardModal.jsx']) {
      expect(read(rel), rel).toContain('in_rotation_pool');
    }
  });
});

describe('4. the missing-dealer banner', () => {
  it('asks only about dealers and dual rates, and not about one whose badge already finds a row', async () => {
    const { findUnsyncedDealerStaff } = await import('../../src/lib/commander/dealerRosterSync');
    const roster = [dealer('dlr-100', 'Mike "The Machine" Torres', { employee_id: 'DLR-100' })];
    const staff = [
      staffRow(S.mike, 'Mike Torres', 'dealer'),
      staffRow(S.carl, 'Carl Vega', 'dealer'),
      staffRow(S.pat, 'Pat Cashier', 'cashier'),
      staffRow(S.dan, 'DAN BEKAVAC', 'owner'),
    ];
    expect(findUnsyncedDealerStaff(staff, roster).map((s) => s.id)).toEqual([S.carl]);
  });
});

describe('5. Check Every Badge', () => {
  it('reports the badge a table would refuse, with the reason, and changes nothing', async () => {
    const rows = seed();
    rows.commander_staff.push(
      staffRow('d1000000-0000-4000-8000-000000000001', 'No Code Ned', 'floor', { qr_code: null }),
      staffRow('d2000000-0000-4000-8000-000000000002', 'Banned Bo', 'dealer', { member_id: 'm-bo' }),
    );
    rows.commander_members.push(card('m-bo', 'Banned', 'Bo', { membership_status: 'banned' }));
    await load(rows);
    const res = await call('staff/badge-check', { method: 'GET', query: { venue_id: String(VENUE) } });
    expect(res.statusCode).toBe(200);
    const { data } = res.body;
    expect(data).toMatchObject({ checked: 5, passed: 3, failed: 2 });
    const byName = Object.fromEntries(data.employees.map((e) => [e.name, e]));
    expect(byName['DAN BEKAVAC']).toMatchObject({ ok: true, card: { ok: true } });
    expect(byName['No Code Ned'].badge).toMatchObject({ ok: false, reason: 'No Badge Code On File' });
    expect(byName['Banned Bo'].badge).toMatchObject({ ok: false, code: 'MEMBER_BANNED' });
    expect(data.cards_without_staff.map((c) => c.name)).toEqual(['Jake Harper']);
    expect(data.cards_without_staff[0].reason).toContain('Add Them Under Staff');
    expect(db.writes).toEqual([]);
    expect(JSON.stringify(res.body)).not.toMatch(/STAFF-1996|STAFF-MM/);
  });

  it('catches a card that opens as somebody else', async () => {
    const rows = seed();
    rows.commander_staff[1].qr_code = rows.commander_staff[0].qr_code;
    await load(rows);
    const { data } = (await call('staff/badge-check', { method: 'GET', query: {} })).body;
    const carl = data.employees.find((e) => e.name === 'Carl Vega');
    expect(carl.badge).toMatchObject({ ok: false, code: 'OPENS_AS_ANOTHER_PERSON' });
  });

  it('reads the same number of times for 3 employees or 60', async () => {
    await call('staff/badge-check', { method: 'GET', query: {} });
    const few = db.reads.length;
    const rows = seed();
    for (let i = 0; i < 57; i += 1) rows.commander_staff.push(staffRow(`e${String(i).padStart(7, '0')}-0000-4000-8000-000000000000`, `Person N${i}`, 'dealer'));
    await load(rows);
    await call('staff/badge-check', { method: 'GET', query: {} });
    expect(db.reads.length).toBeLessThanOrEqual(few + 1);
  });

  it('is for supervisors, runs the real scan rules, and is on the Staff page', async () => {
    sessionRole = 'dealer';
    expect((await call('staff/badge-check', { method: 'GET', query: {} })).statusCode).toBe(403);
    const src = read('src/lib/commander/badgeCheck.js');
    expect(src).toContain('resolveStaffByQrScan(');
    expect(src).toContain('isDealerEligibleRole(');
    expect(read('pages/commander/staff.js')).toContain('<BadgeCheckPanel venueId={venueId} />');
  });
});
