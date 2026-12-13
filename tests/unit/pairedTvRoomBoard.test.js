import { describe, it, expect, beforeEach, vi } from 'vitest';
import { harness, call } from './helpers/w2cHarness';
import { resetCmdg } from './helpers/cmdgHarness';
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({ createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
import handler from '../../pages/api/displays/room-board';
import { signDeviceCredential } from '../../src/lib/commander/deviceCredential';

const query = section => ({ venue_id: '42', section });
const device = (venue = 42, version = 2) => ({ 'x-device-credential': signDeviceCredential({ kind: 'kiosk', venue_id: venue, version, pairing_id: 'native-wall-tv' }) });

describe('paired TV room-board reads', () => {
  beforeEach(() => resetCmdg({
    commander_venue_settings: [42,43].map(venue_id => ({venue_id,show_player_names_on_display:false,desk_customization:{gameTypes:['NLH 1/2'],tickerMessage:'Room Notice',tax_payer:{secret:'private-tax'},tc_config:{device_credential_version:2}}})),
    poker_venues: [{id:42,name:'Private Room',is_active:true,is_suppressed:true,canonical_venue_id:null}],
    commander_tables: [{id:'table-1',venue_id:42,table_number:1,game_type:'NLH',stakes:'1/2',status:'in_use'}],
    commander_waitlist: [{id:'queue-1',venue_id:42,player_name:'Sophia Zebra',phone:'private-phone',member_id:'private-member',notes:'private-notes',game_type:'NLH',stakes:'1/2',position:1,status:'waiting',signup_method:'walk_in',created_at:new Date().toISOString()}],
    commander_games: [], commander_dealer_rotations: [{venue_id:42,table_id:'table-1',ended_at:null}],
    commander_promotions: [], commander_club_announcements: [],
  }));
  it('serves a same-room paired native TV, including hidden rooms, without staff impersonation or contacts', async () => {
    const result = await call(handler,{method:'GET',query:query('waitlist'),headers:device()});
    expect(result.statusCode).toBe(200);
    expect(result.body.data.waitlist[0]).toMatchObject({id:'queue-1',player_name:'Sophia Z.'});
    expect(result.body.data.tables[0].table_number).toBe(1);
    expect(result.body.data.settings.venue_profile.public_waitlist_available).toBe(false);
    const serialized = JSON.stringify(result.body);
    for (const secret of ['Sophia Zebra','private-phone','private-member','private-notes','private-tax','device_credential_version']) expect(serialized).not.toContain(secret);
    expect(harness.db.writes).toEqual([]);
  });
  it('honors the explicit room name-display policy and returns only display settings', async () => {
    harness.db.tables.commander_venue_settings[0].show_player_names_on_display = true;
    const board = await call(handler,{method:'GET',query:query('waitlist'),headers:device()});
    expect(board.body.data.waitlist[0].player_name).toBe('Sophia Zebra');
    const settings = await call(handler,{method:'GET',query:query('waitlist-settings'),headers:device()});
    expect(settings.statusCode).toBe(200);
    expect(settings.body.data.desk_customization).toEqual({gameTypes:['NLH 1/2'],tickerMessage:'Room Notice'});
  });
  it('preserves table status and game-only labels without exposing table or game internals', async () => {
    harness.db.tables.commander_tables = [{
      id:'game-only-table',venue_id:42,table_number:14,status:'in_use',
      game_type:null,stakes:null,private_table_note:'private-table',
      commander_games:[{id:'game-14',game_type:'PLO',stakes:'5/10',status:'active',settings:{secret:'private-game'}}],
    }, {id:'maintenance-table',venue_id:42,table_number:15,status:'maintenance',commander_games:[]}];
    const result = await call(handler,{method:'GET',query:query('waitlist'),headers:device()});
    expect(result.statusCode).toBe(200);
    expect(result.body.data.tables[0]).toMatchObject({table_number:14,status:'in_use',commander_games:[{game_type:'PLO',stakes:'5/10',status:'active'}]});
    expect(result.body.data.tables[1].status).toBe('maintenance');
    const serialized = JSON.stringify(result.body);
    for (const secret of ['private-table','private-game','game-14']) expect(serialized).not.toContain(secret);
    expect(harness.db.writes).toEqual([]);
  });
  it('cash-only: excludes tournament table/blind groups and linked entries while preserving identical-stakes cash', async () => {
    harness.db.tables.commander_tables = [
      {id:'cash',venue_id:42,table_number:1,mode:'cash',status:'in_use',game_type:'NLH',stakes:'100/200'},
      {id:'tour',venue_id:42,table_number:4,mode:'tournament',tournament_id:'event',status:'in_use',game_type:'NLH',stakes:'100/200'},
      {id:'tour2',venue_id:42,table_number:5,mode:'tournament',tournament_id:'event',status:'in_use',game_type:'PLO',stakes:'200/400'},
    ];
    harness.db.tables.commander_games = [
      {id:'cash-game',venue_id:42,table_id:'cash',status:'running',game_type:'NLH',stakes:'100/200',tournament_id:null},
      {id:'tour-game',venue_id:42,table_id:'tour',status:'running',game_type:'NLH',stakes:'100/200',tournament_id:'event'},
    ];
    const base = harness.db.tables.commander_waitlist[0];
    harness.db.tables.commander_waitlist = [
      {...base,id:'cash-row',game_id:'cash-game',stakes:'100/200'},
      {...base,id:'tour-row',game_id:'tour-game',stakes:'100/200'},
      {...base,id:'old-tour-label',game_type:'PLO',stakes:'200/400'},
    ];
    const result = await call(handler,{method:'GET',query:query('waitlist'),headers:device()});
    expect(result.statusCode).toBe(200);
    expect(result.body.data.tables.map(t=>t.table_number)).toEqual([1]);
    expect(result.body.data.waitlist.map(w=>w.id)).toEqual(['cash-row']);
    expect(harness.db.writes).toEqual([]);
  });
  it('preserves remote arrival deadlines and source labels without exposing private notes', async () => {
    harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.call_in_hold_minutes = 30;
    const row = harness.db.tables.commander_waitlist[0];
    Object.assign(row, {signup_method:null, notes:'[SOURCE:phone] private-notes', created_at:new Date(Date.now()-20*60000).toISOString()});
    const result=await call(handler,{method:'GET',query:query('waitlist'),headers:device()});
    expect(result.statusCode).toBe(200);
    expect(result.body.data.waitlist[0].signup_method).toBe('phone');
    expect(Date.parse(result.body.data.waitlist[0].hold_expires_at)).toBeGreaterThan(Date.now()+9*60000);
    expect(JSON.stringify(result.body)).not.toContain('private-notes');
  });
  it('uses the existing venue-local promotion schedule and projects only display values', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-13T03:45:00Z'));
      harness.db.tables.poker_venues[0].timezone='America/Chicago';
      const promo={venue_id:42,status:'active',is_active:true,promotion_type:'happy_hour',start_date:'2026-12-12',end_date:'2026-12-12',days_of_week:[6],private_configuration:'private-promo'};
      harness.db.tables.commander_promotions=[{...promo,id:'open',name:'Evening',start_time:'20:00',end_time:'23:00'},{...promo,id:'closed',name:'Morning',start_time:'09:00',end_time:'10:00'}];
      const result=await call(handler,{method:'GET',query:query('waitlist'),headers:device()});
      expect(result.statusCode).toBe(200);
      expect(result.body.data.promotions.map(row=>row.id)).toEqual(['open']);
      expect(JSON.stringify(result.body)).not.toContain('private-promo');
      expect(harness.db.writes).toEqual([]);
    } finally {vi.useRealTimers();}
  });
  it('serves floor table numbers to the same-room paired TV', async () => {
    const result = await call(handler,{method:'GET',query:query('floor'),headers:device()});
    expect(result.statusCode).toBe(200);
    expect(result.body.data).toEqual({dealer_rotation_tables:[1],table_breaks:[]});
  });
  it('refuses missing, malformed, revoked and cross-room device credentials', async () => {
    for (const headers of [{}, {'x-device-credential':'invalid'}, device(42,1)]) {
      const result = await call(handler,{method:'GET',query:query('waitlist'),headers});
      expect(result.statusCode).toBe(401);
      expect(JSON.stringify(result.body)).not.toContain('Sophia');
    }
    const cross = await call(handler,{method:'GET',query:query('waitlist'),headers:device(43)});
    expect(cross.statusCode).toBe(403);
  });
  it('does not grant a device the general staff room-board read or any write', async () => {
    const full = await call(handler,{method:'GET',query:{venue_id:'42'},headers:device()});
    expect(full.statusCode).toBe(401);
    const write = await call(handler,{method:'POST',query:query('waitlist'),headers:device()});
    expect(write.statusCode).toBe(405);
    expect(harness.db.writes).toEqual([]);
  });
});
