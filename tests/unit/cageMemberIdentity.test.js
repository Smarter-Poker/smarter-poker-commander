/**
 * Whose marker, whose box (2026-12-17).
 *
 * Vault markers and safe-deposit boxes were matched to people by display
 * name: the drawer decided the member id of a new marker by comparing names,
 * the route attributed a name-only marker to whichever same-name member
 * sorted first, a scanned member was handed a namesake's box, and a deposit
 * could overwrite or clear the member of an existing box.
 *
 * Now: a record belongs to a member only by a verified id; a name-only record
 * is reported apart as unconfirmed; money against a name-only record needs
 * the cashier's identity confirmation, enforced by the route.
 * Real handlers, real auth.js, in-memory database.
 */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { installDeskPatch } from './helpers/cmdRpcHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: boxesHandler } = await import('../../pages/api/cashier/player-boxes.js');
const { default: markersHandler } = await import('../../pages/api/cashier/vault-markers.js');
const { clearVenueTimeZoneCache } = await import('../../src/lib/commander/venueTimeZone.js');
const {
  UNCONFIRMED_SAME_NAME, boxForMember, cageMemberId, isNameOnlyRecord, markerExposure,
} = await import('../../src/components/commander/cashier/cageMemberIdentity.js');

const VENUE_ID = 42;
const CASHIER = staffRow('cashier-id', VENUE_ID, 'cashier', { display_name: 'Casey Cashier', pin: '1111' });
const JOHN_A = '11111111-1111-4111-8111-111111111111';
const JOHN_B = '22222222-2222-4222-8222-222222222222';
const ELSEWHERE = '33333333-3333-4333-8333-333333333333';
const BOX_LINKED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOX_NAMED = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const member = (id, venue = VENUE_ID) => ({
  id, venue_id: venue, first_name: 'John', last_name: 'Smith', phone: null, email: null,
  membership_status: 'active', membership_active: true, notes: '',
});

function seedRoom(tcConfig = {}) {
  clearVenueTimeZoneCache();
  const db = resetWithExtras({
    commander_staff: [CASHIER],
    poker_venues: [{ id: VENUE_ID, name: 'Identity Club', timezone: 'America/Chicago', state: 'TX' }],
    commander_venue_settings: [{
      venue_id: VENUE_ID, room_open: true, updated_at: '2026-12-12T18:00:00.000Z',
      desk_customization: { tc_config: { ...tcConfig } },
    }],
    commander_day_closes: [],
    commander_player_boxes: [],
    commander_floor_calls: [],
    commander_activity_log: [],
    commander_audit_logs: [],
    commander_cash_transactions: [],
    commander_table_sessions: [],
    commander_member_comp_log: [],
    commander_members: [member(JOHN_A), member(JOHN_B), member(ELSEWHERE, 77)],
    commander_self_exclusions: [],
    commander_subscriptions: [],
  });
  db.uniqueKeys = { commander_venue_settings: ['venue_id'] };
  installPinLimiter(db);
  installDeskPatch(db);
  return db;
}

const post = async (handler, body) => call(handler, {
  method: 'POST', headers: await staffHeader(CASHIER), body: { venue_id: VENUE_ID, idempotency_key: randomUUID(), ...body },
});

describe('cageMemberIdentity: a record belongs to a member by id only', () => {
  const markers = [
    { id: 'm1', member_id: JOHN_A, player_name: 'John Smith', status: 'active', remaining_usd: 500 },
    { id: 'm2', member_id: JOHN_B, player_name: 'John Smith', status: 'active', remaining_usd: 900 },
    { id: 'm3', member_id: null, player_name: 'john  smith', status: 'active', remaining_usd: 200 },
    { id: 'm4', member_id: JOHN_A, player_name: 'John Smith', status: 'paid', remaining_usd: 0 },
    { id: 'm5', member_id: null, player_name: 'Jane Doe', status: 'active', remaining_usd: 50 },
  ];

  it('a selected member: own markers by id, same-name markers with no member apart, the namesake never', () => {
    expect(markerExposure(markers, { memberId: JOHN_A, playerName: 'John Smith' }))
      .toEqual({ confirmedUsd: 500, unconfirmedUsd: 200, totalUsd: 700 });
    // The defect: by name John A was shown 1600 (his namesake's 900 included).
    expect(markerExposure(markers, { memberId: JOHN_B, playerName: 'John Smith' }).confirmedUsd).toBe(900);
  });

  it('a typed name with no member: everything under the name, all of it unconfirmed', () => {
    expect(markerExposure(markers, { memberId: '', playerName: 'John Smith' }))
      .toEqual({ confirmedUsd: 0, unconfirmedUsd: 1600, totalUsd: 1600 });
    expect(markerExposure(markers, { memberId: '', playerName: '' }).totalUsd).toBe(0);
    expect(markerExposure(null, { memberId: JOHN_A }).totalUsd).toBe(0);
  });

  it('a scanned member gets their own box by id; a same-name box with no member is unconfirmed; a namesake box is never offered', () => {
    const own = { id: 'b1', box_number: '7', status: 'active', member_id: JOHN_A, player_name: 'John Smith' };
    const other = { id: 'b2', box_number: '8', status: 'active', member_id: JOHN_B, player_name: 'John Smith' };
    const named = { id: 'b3', box_number: '9', status: 'active', member_id: null, player_name: 'John Smith' };
    const closed = { id: 'b4', box_number: '10', status: 'closed', member_id: JOHN_A, player_name: 'John Smith' };
    expect(boxForMember([other, named, own], { memberId: JOHN_A, playerName: 'John Smith' })).toEqual({ box: own, confirmed: true });
    expect(boxForMember([other, named], { memberId: JOHN_A, playerName: 'John Smith' })).toEqual({ box: named, confirmed: false });
    // The defect: by name John A was handed John B's box number.
    expect(boxForMember([other], { memberId: JOHN_A, playerName: 'John Smith' })).toBeNull();
    expect(boxForMember([closed], { memberId: JOHN_A, playerName: 'John Smith' })).toBeNull();
  });

  it('helpers', () => {
    expect(UNCONFIRMED_SAME_NAME).toBe('Unconfirmed: Same Name');
    expect(isNameOnlyRecord({ member_id: null })).toBe(true);
    expect(isNameOnlyRecord({ member_id: '  ' })).toBe(true);
    expect(isNameOnlyRecord({ member_id: JOHN_A })).toBe(false);
    expect(cageMemberId({ id: JOHN_A })).toBe(JOHN_A);
    expect(cageMemberId({ id: 'wl-12', player_name: 'John Smith' })).toBe('');
    expect(cageMemberId(null)).toBe('');
  });
});

describe('vault markers: attribution by verified member id', () => {
  beforeEach(() => { seedRoom({ marker_config: { default_member_limit_usd: 5000, max_member_limit_usd: 10000 }, player_markers: [] }); });
  const issue = (body) => post(markersHandler, { action: 'issue_marker', member_limit_usd: 5000, requested_amount_usd: 300, ...body });

  it('a typed name shared by two members attributes the marker to neither', async () => {
    const res = await issue({ player_name: 'John Smith' });
    expect(res.statusCode).toBe(200);
    // The defect: member_id was whichever John Smith sorted first.
    expect(res.body.data.marker.member_id).toBeNull();
    expect(res.body.data.marker.member_link).toBe('name_only');
    expect(res.body.data.marker.player_name).toBe('John Smith');
  });

  it('a selected member is attributed by id, and a member of another venue is refused', async () => {
    const res = await issue({ member_id: JOHN_B, player_name: 'John Smith' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.marker.member_id).toBe(JOHN_B);
    expect(res.body.data.marker.member_link).toBe('member_id');
    const cross = await issue({ member_id: ELSEWHERE, player_name: 'John Smith' });
    expect(cross.statusCode).toBe(404);
    expect(cross.body.code).toBe('MEMBER_NOT_FOUND');
  });

  it('the credit gate still holds a name-only marker against the name (it only refuses, never attributes)', async () => {
    await issue({ player_name: 'John Smith', requested_amount_usd: 300 });
    const next = await issue({ member_id: JOHN_A, player_name: 'John Smith', requested_amount_usd: 100 });
    expect(next.statusCode).toBe(200);
    expect(next.body.data.evaluation.currentOutstandingUsd).toBe(300);
  });

  it('a repayment against a name-only marker needs the identity confirmation; a linked marker does not', async () => {
    const named = (await issue({ player_name: 'John Smith' })).body.data.marker;
    const refused = await post(markersHandler, { action: 'repay_marker', marker_id: named.id, amount_usd: 100 });
    expect(refused.statusCode).toBe(409);
    expect(refused.body.code).toBe('IDENTITY_CONFIRMATION_REQUIRED');
    // A truthy string is not a confirmation.
    expect((await post(markersHandler, { action: 'repay_marker', marker_id: named.id, amount_usd: 100, identity_confirmed: 'true' })).statusCode).toBe(409);
    const ok = await post(markersHandler, { action: 'repay_marker', marker_id: named.id, amount_usd: 100, identity_confirmed: true });
    expect(ok.statusCode).toBe(200);
    expect(ok.body.data.marker.remaining_usd).toBe(200);
    expect(ok.body.data.repayment.identity_confirmed_by).toBe('Casey Cashier');

    const linked = (await issue({ member_id: JOHN_A, player_name: 'John Smith' })).body.data.marker;
    const plain = await post(markersHandler, { action: 'repay_marker', marker_id: linked.id, amount_usd: 100 });
    expect(plain.statusCode).toBe(200);
    expect(plain.body.data.repayment).not.toHaveProperty('identity_confirmed_by');
  });
});

describe('safe-deposit boxes: the member of a box is written once, from a verified id', () => {
  const box = (id, number, memberId) => ({
    id, box_number: number, player_name: 'John Smith', member_id: memberId, balance: 1000, status: 'active',
    opened_at: '2026-12-12T10:00:00.000Z', updated_at: '2026-12-12T18:00:00.000Z', history: [],
  });
  const row = (id, number, memberId) => ({
    id, venue_id: VENUE_ID, member_id: memberId, box_number: number, holder_name: 'John Smith',
    deposit_balance_cents: 100000, status: 'active', opened_at: '2026-12-12T10:00:00.000Z', updated_at: '2026-12-12T18:00:00.000Z',
  });

  beforeEach(() => {
    seedRoom({ player_boxes: [box(BOX_LINKED, '7', JOHN_A), box(BOX_NAMED, '9', null)] });
    harness.db.tables.commander_player_boxes.push(row(BOX_LINKED, '7', JOHN_A), row(BOX_NAMED, '9', null));
  });

  it('a deposit for another member into a member box is refused, and one with no member leaves the owner in place', async () => {
    const wrong = await post(boxesHandler, { action: 'deposit', box_number: '7', player_name: 'John Smith', member_id: JOHN_B, amount: 50 });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.body.code).toBe('BOX_BELONGS_TO_ANOTHER_MEMBER');
    // The defect: member_id: null in the request cleared the owner of the box.
    const blank = await post(boxesHandler, { action: 'deposit', box_number: '7', player_name: 'Someone Else', member_id: null, amount: 50 });
    expect(blank.statusCode).toBe(200);
    expect(blank.body.data.box.member_id).toBe(JOHN_A);
    expect(blank.body.data.box.player_name).toBe('John Smith');
    expect(blank.body.data.box.balance).toBe(1050);
  });

  it('a member id that is not a member of this venue opens or links nothing', async () => {
    const cross = await post(boxesHandler, { action: 'deposit', box_number: '21', player_name: 'John Smith', member_id: ELSEWHERE, amount: 50 });
    expect(cross.statusCode).toBe(404);
    expect(cross.body.code).toBe('MEMBER_NOT_FOUND');
    const junk = await post(boxesHandler, { action: 'deposit', box_number: '21', player_name: 'John Smith', member_id: 'John Smith', amount: 50 });
    expect(junk.statusCode).toBe(400);
    const good = await post(boxesHandler, { action: 'deposit', box_number: '21', player_name: 'John Smith', member_id: JOHN_B, amount: 50 });
    expect(good.statusCode).toBe(200);
    expect(good.body.data.box.member_id).toBe(JOHN_B);
  });

  it('a name-only box: a member is attached, and money leaves, only with the identity confirmation', async () => {
    const attach = await post(boxesHandler, { action: 'deposit', box_number: '9', player_name: 'John Smith', member_id: JOHN_A, amount: 50 });
    expect(attach.statusCode).toBe(409);
    expect(attach.body.code).toBe('IDENTITY_CONFIRMATION_REQUIRED');
    // Money in, with no member claimed, needs nothing.
    const plain = await post(boxesHandler, { action: 'deposit', box_number: '9', player_name: 'John Smith', amount: 50 });
    expect(plain.statusCode).toBe(200);
    expect(plain.body.data.box.member_id).toBeNull();

    const out = await post(boxesHandler, { action: 'withdraw', box_id: BOX_NAMED, box_number: '9', amount: 100 });
    expect(out.statusCode).toBe(409);
    expect(out.body.code).toBe('IDENTITY_CONFIRMATION_REQUIRED');
    const shut = await post(boxesHandler, { action: 'close', box_id: BOX_NAMED, box_number: '9' });
    expect(shut.statusCode).toBe(409);

    const confirmed = await post(boxesHandler, { action: 'withdraw', box_id: BOX_NAMED, box_number: '9', amount: 100, identity_confirmed: true });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.body.data.box.balance).toBe(950);
    expect(confirmed.body.data.box.history.at(-1).identity_confirmed_by).toBe('Casey Cashier');
  });

  it('a member box is withdrawn from as before, with no confirmation asked', async () => {
    const out = await post(boxesHandler, { action: 'withdraw', box_id: BOX_LINKED, box_number: '7', amount: 100 });
    expect(out.statusCode).toBe(200);
    expect(out.body.data.box.balance).toBe(900);
    expect(out.body.data.box.history.at(-1)).not.toHaveProperty('identity_confirmed_by');
  });
});
