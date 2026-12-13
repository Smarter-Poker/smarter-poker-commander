/**
 * The window records whether a W-2G winner furnished a taxpayer ID, and that
 * answer decides backup withholding (2026-12-11). Real route, in-memory
 * database: commander_tax_events.tin_status 'on_file' | 'refused' | null.
 */
import { describe, expect, it, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import taxW2g from '../../pages/api/tax/w2g';
import { assessW2G, lastTinStatus, tinStatusToHasTin, TIN_ON_FILE_SUPPORTED } from '../../src/lib/commander/taxEvents';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));

const owner = staffRow('tin-owner', 71, 'owner');
const floor = staffRow('tin-floor', 71, 'floor');
const event = (id, extra = {}) => ({
  id, venue_id: 71, player_id: null, event_type: 'tournament_win', event_date: '2026-06-01',
  gross_amount: 25000, buy_in: 550, net_amount: 24450, withholding_required: false, withholding_amount: 0,
  withholding_rate: null, tin_status: null, tin_status_at: null, tin_status_by: null,
  w2g_generated: false, player_acknowledged: false, notes: `[Player: Winner ${id}]`, created_at: '2026-06-01T00:00:00Z', ...extra,
});
const rowOf = (id) => harness.db.tables.commander_tax_events.find((r) => r.id === id);
const patch = async (who, body) => call(taxW2g, { method: 'PATCH', headers: await staffHeader(who), body });

beforeEach(() => {
  harness.reset({
    commander_staff: [owner, floor],
    poker_venues: [{ id: 71, name: 'Test Room', timezone: 'UTC' }],
    commander_venue_settings: [{ venue_id: 71, desk_customization: { tax_payer: { payer_name: 'Test Room LLC', payer_ein: '12-3456789', payer_address: '1 Main St' } } }],
    commander_tax_events: [event('a'), event('b', { event_type: 'high_hand', gross_amount: 2500, buy_in: 0, net_amount: 2500 }), event('g', { w2g_generated: true, tin_status: 'on_file' })],
    profiles: [],
  });
});

describe('recording the taxpayer ID answer', () => {
  it('a refusal applies 24% backup withholding on the full tournament winnings', async () => {
    const res = await patch(owner, { tax_event_id: 'a', tin_status: 'refused' });
    expect(res.statusCode).toBe(200);
    const row = rowOf('a');
    expect(row.tin_status).toBe('refused');
    expect(row.tin_status_by).toBe('tin-owner');
    expect(row.tin_status_at).toBeTruthy();
    expect(row.withholding_required).toBe(true);
    expect(Number(row.withholding_amount)).toBe(6000);
  });

  it('a promotion refusal withholds on the net', async () => {
    await patch(owner, { tax_event_id: 'b', tin_status: 'refused' });
    expect(Number(rowOf('b').withholding_amount)).toBe(600);
  });

  it('furnished clears withholding, and clearing the answer returns to unrecorded', async () => {
    await patch(owner, { tax_event_id: 'a', tin_status: 'refused' });
    await patch(owner, { tax_event_id: 'a', tin_status: 'on_file' });
    expect(rowOf('a')).toMatchObject({ tin_status: 'on_file', withholding_required: false, withholding_amount: 0 });
    await patch(owner, { tax_event_id: 'a', tin_status: null });
    expect(rowOf('a').tin_status).toBeNull();
  });

  it('refuses an unknown answer, a generated form, and a floor session', async () => {
    expect((await patch(owner, { tax_event_id: 'a', tin_status: 'maybe' })).statusCode).toBe(400);
    expect((await patch(owner, { tax_event_id: 'g', tin_status: 'refused' })).statusCode).toBe(409);
    expect(rowOf('g').tin_status).toBe('on_file');
    const floorRes = await patch(floor, { tax_event_id: 'a', tin_status: 'refused' });
    expect(floorRes.statusCode).toBeGreaterThanOrEqual(401);
    expect(rowOf('a').tin_status).toBeNull();
  });
});

describe('generating the W-2G', () => {
  const generate = async (id) => call(taxW2g, {
    method: 'POST', headers: await staffHeader(owner), body: { action: 'generate_w2g', tax_event_id: id },
  });

  it('allows a read-only restricted print request from an authorized manager for a generated event', async () => {
    const read = async (who, id) => call(taxW2g, {
      method: 'POST', headers: await staffHeader(who),
      body: { action: 'read_print_worksheet', tax_event_id: id, taxpayer_tin: '999887766', date_of_birth: '1975-09-18' },
    });
    const before = JSON.stringify(harness.db.tables);
    expect((await read(floor, 'g')).statusCode).toBe(403);
    expect((await read(owner, 'a')).statusCode).toBe(409);
    const response = await read(owner, 'g');
    expect(response.statusCode).toBe(200);
    expect(response.body.data.w2g).toMatchObject({ tin_status: 'on_file', club_name: 'Test Room' });
    expect(JSON.stringify(response.body)).not.toMatch(/999887766|1975-09-18/);
    expect(JSON.stringify(harness.db.tables)).toBe(before);
  });

  it('is refused until the answer is recorded, and writes nothing', async () => {
    const res = await generate('a');
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('TIN_STATUS_REQUIRED');
    expect(rowOf('a').w2g_generated).toBe(false);
  });

  it('puts the backup withholding in box 4 once the winner refused', async () => {
    await patch(owner, { tax_event_id: 'a', tin_status: 'refused' });
    const res = await generate('a');
    expect(res.statusCode).toBe(200);
    expect(res.body.data.w2g.box4_federal_withheld).toBe(6000);
    expect(rowOf('a').w2g_generated).toBe(true);
  });
});

describe('a manual tax event', () => {
  it('takes the answer at entry and derives withholding from it', async () => {
    const res = await call(taxW2g, {
      method: 'POST', headers: await staffHeader(owner),
      body: { action: 'create_event', venue_id: 71, player_name: 'Walk In', event_type: 'bad_beat_jackpot', event_date: '2026-06-02', gross_amount: 4000, buy_in: 0, tin_status: 'refused' },
    });
    expect(res.statusCode).toBe(201);
    const row = harness.db.tables.commander_tax_events.find((r) => r.event_type === 'bad_beat_jackpot');
    expect(row).toMatchObject({ tin_status: 'refused', withholding_required: true });
    expect(Number(row.withholding_amount)).toBe(960);
  });
});

describe('tournament assessment', () => {
  it('uses the answer the player last gave at this venue', async () => {
    expect(TIN_ON_FILE_SUPPORTED).toBe(true);
    harness.db.tables.commander_tax_events.push(
      event('old', { player_id: 'p-1', tin_status: 'refused', tin_status_at: '2026-05-01T00:00:00Z' }),
      event('older', { player_id: 'p-1', tin_status: 'on_file', tin_status_at: '2026-04-01T00:00:00Z' }),
    );
    const status = await lastTinStatus(harness.client(), 71, 'p-1');
    expect(status).toBe('refused');
    expect(await lastTinStatus(harness.client(), 71, 'nobody')).toBeNull();
    const refused = assessW2G({ grossPayout: 25000, totalInvested: 550, hasTin: tinStatusToHasTin(status) });
    expect(refused).toMatchObject({ withholding_required: true, withholding_amount: 6000, tin_status: 'missing' });
    const unknown = assessW2G({ grossPayout: 25000, totalInvested: 550, hasTin: tinStatusToHasTin(null) });
    expect(unknown.withholding_required).toBe(false);
  });
});

describe('the Tax Compliance screen', () => {
  const page = fs.readFileSync('pages/commander/reports/tax-compliance.js', 'utf8');
  it('records the answer instead of a bare withholding switch, and holds the form until it is recorded', () => {
    expect(page).toContain("handlePatchEvent(evt.id, { tin_status: opt.value }, opt.toast)");
    expect(page).not.toContain("{ withholding_required: !evt.withholding_required }");
    expect(page).toContain('disabled={generating === evt.id || !evt.tin_status}');
    expect(page).toContain('tin_status: newEvent.tin_status || null');
  });
});
