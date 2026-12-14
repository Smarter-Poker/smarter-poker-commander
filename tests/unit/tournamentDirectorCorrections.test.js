import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PostgrestClient } from '@supabase/postgrest-js';
import { harness, call } from './helpers/w2cHarness';

// Both adapters run the same actual handlers. The optional integration run
// points ONLY at the disposable loopback database prepared for the rehearsal.
const real = process.env.DIRECTOR_LOCAL_DB === '1';
const client = real ? new PostgrestClient('http://127.0.0.1:56393') : harness.client();
const eventId = '00111111-1111-4111-8111-111111111111';
const staffId = '00222222-2222-4222-8222-222222222222';
const ticket = 'aabbee11-2222-4444-8888-333333333333';
const floor = { id:staffId, role:'floor', venue_id:12 };
vi.mock('../../src/lib/supabaseServerClient', () => ({createClient: () => client}));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async req => req.headers.staff || floor, guardWriteStaff: async req => req.headers.staff || floor
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write:{} } }));
vi.mock('../../src/lib/commander/audit', () => ({logAction: vi.fn()}));

const {default: move} = await import('../../pages/api/tournaments/[id]/move-player');
const {default: assign} = await import('../../pages/api/tournaments/[id]/entries/[entryId]/seat');
const {default: chips} = await import('../../pages/api/tournaments/[id]/entries/[entryId]/chips');
const {default: rename} = await import('../../pages/api/tournaments/[id]/entries/[entryId]/ticket');
const {default: register} = await import('../../pages/api/tournaments/[id]/register');

async function stored(name) {
  const {data,error} = await client.from(name).select('*').eq('tournament_id',eventId);
  if(error) throw error;
  return data;
}
async function seed() {
  const {error} = await client.from('commander_tournament_entries').insert({id:ticket,tournament_id:eventId,player_id:null,player_name:'Sam Flooor',status:'active',current_chips:25000,table_number:1,seat_number:4,metadata:null});
  if(error) throw error;
}
beforeEach(async () => {
  if(real) {
    for(const table of ['commander_cash_transactions','commander_tournament_entries']) {
      const {error} = await client.from(table).delete().eq('tournament_id',eventId);
      if(error) throw error;
    }
  } else {
    harness.reset({commander_staff:[floor],commander_tournaments:[{id:eventId,venue_id:12,status:'registration',buyin_amount:20,buyin_fee:5}]});
    harness.db.uniqueKeys = {commander_tournament_entries:['id']};
  }
});
const change = (table, seat, old={table:1,seat:4}) => call(move,{method:'POST',query:{id:eventId},body:{entry_id:ticket,to_table:table,to_seat:seat,expected_seat:old}});
const edit = (name, previous='Sam Flooor', staff=floor) => call(rename,{method:'PUT',query:{id:eventId,entryId:ticket},body:{ticket_name:name,expected_name:previous},headers:{staff}});

describe('tournament Director corrections and registration', () => {
  it('limits exact assignments to directors and preserves the authorized tablet roles on moves and chip counts', async () => {
    await seed();
    for (const role of ['dealer','brush','cashier','security']) {
      const staff = { ...floor, role };
      const exact = await call(assign,{method:'PUT',query:{id:eventId,entryId:ticket},body:{table_number:2,seat_number:5},headers:{staff}});
      expect(exact.statusCode).toBe(403);
      const chip = await call(chips,{method:'PUT',query:{id:eventId,entryId:ticket},body:{chips:21000},headers:{staff}});
      const moveResult = await call(move,{method:'POST',query:{id:eventId},body:{entry_id:ticket,to_table:role === 'brush' ? 4 : 3,to_seat:4},headers:{staff}});
      if (role === 'cashier' || role === 'security') {
        expect(chip.statusCode).toBe(403);
        expect(moveResult.statusCode).toBe(403);
      } else {
        expect(chip.statusCode).toBe(200);
        expect(moveResult.statusCode).toBe(200);
      }
    }
  });
  it('concurrent moves from one chair commit exactly once', async () => {
    await seed();
    const results = await Promise.all([change(2,1),change(3,2)]);
    expect(results.map(r=>r.statusCode).sort()).toEqual([200,409]);
    const winner = results.find(r=>r.statusCode===200).body.data.move;
    const [entry] = await stored('commander_tournament_entries');
    expect([entry.table_number,entry.seat_number]).toEqual([winner.to_table,winner.to_seat]);
    const stale = await call(assign,{method:'PUT',query:{id:eventId,entryId:ticket},body:{table_number:4,seat_number:2,expected_seat:{table:1,seat:4}}});
    expect(stale.statusCode).toBe(409);
    expect(stale.body.error.code).toBe('ENTRY_CHANGED');
  });
  it('retains the corrected ticket and accepts only one change to the observed stack', async () => {
    await seed();
    await edit('Sam Floor');
    const update = value => call(chips,{method:'PUT',query:{id:eventId,entryId:ticket},body:{chips:value,expected_chips:25000}});
    const results = await Promise.all([update(24000),update(26000)]);
    expect(results.map(r=>r.statusCode).sort()).toEqual([200,409]);
    const [entry] = await stored('commander_tournament_entries');
    expect(entry.metadata.ticket_name).toBe('Sam Floor');
    expect(entry.metadata.chip_corrections).toHaveLength(1);
    expect(entry.metadata.chip_corrections[0]).toMatchObject({from:25000,to:entry.current_chips});
  });
  it('renames only the printed walk-in ticket and rejects stale, unauthorized and cross-venue edits', async () => {
    await seed();
    expect((await edit('Sam Floor','Sam Flooor',{...floor,role:'dealer'})).statusCode).toBe(403);
    expect((await edit('Sam Floor','Sam Flooor',{...floor,venue_id:98})).statusCode).toBe(403);
    expect((await edit('Sam Floor')).statusCode).toBe(200);
    expect((await edit('Samuel Floor')).statusCode).toBe(409);
    const [entry] = await stored('commander_tournament_entries');
    expect(entry.player_name).toBe('Sam Flooor');
    expect(entry.metadata).toMatchObject({ticket_name:'Sam Floor',last_ticket_correction:{from:'Sam Flooor',to:'Sam Floor',by:staffId}});
  });
  it('two concurrent registrations create exactly one walk-in ticket and one buy-in', async () => {
    expect((await call(register,{method:'POST',query:{id:eventId},body:{player_name:'Walk In'}})).statusCode).toBe(403);
    const submit = () => call(register,{method:'POST',headers:{staff:{...floor,role:'cashier'}},query:{id:eventId},body:{player_name:'Walk In',registration_id:ticket,payment_method:'cash'}});
    const results = await Promise.all([submit(),submit()]);
    expect(results.map(r=>r.statusCode).sort()).toEqual([201,409]);
    expect(results.find(r=>r.statusCode===409).body.error.code).toBe('TICKET_ALREADY_SUBMITTED');
    const replay = await submit();
    expect(replay.statusCode).toBe(409);
    expect(replay.body.error.message).toContain('Cage Payment');
    expect((await stored('commander_tournament_entries')).map(r=>r.id)).toEqual([ticket]);
    const recorded = await stored('commander_cash_transactions');
    expect(recorded.map(r=>Number(r.amount))).toEqual([25]);
    expect(recorded[0].notes).toContain(`(ID: ${ticket})`);
  });
});
