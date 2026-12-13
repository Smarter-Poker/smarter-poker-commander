import { beforeEach, expect, it, vi } from 'vitest';
import { call, harness } from './helpers/w2cHarness';
import { resetCmdg } from './helpers/cmdgHarness';
vi.mock('../../src/lib/supabaseServerClient',()=>({createClient:()=>harness.client()}));
vi.mock('@supabase/supabase-js',()=>({createClient:()=>harness.client()}));
vi.mock('../../src/lib/apiRateLimit',()=>({applyRateLimit:()=>true,LIMITS:{read:{}}}));
vi.mock('../../src/lib/apiErrorHandler',()=>({reportApiError:vi.fn()}));
vi.mock('@supabase/auth-helpers-nextjs',()=>({createPagesServerClient:()=>({auth:{getUser:async()=>({data:{user:null}})}})}));
import handler from '../../pages/api/displays/room-board';
import { signDeviceCredential } from '../../src/lib/commander/deviceCredential';

beforeEach(()=>resetCmdg({
 commander_venue_settings:[42,43].map(venue_id=>({venue_id,desk_customization:{tc_config:{device_credential_version:2}}})),
 poker_venues:[{id:42,name:'Charity Room',logo_url:'https://example.com/official.png',private_key:'private-venue'},{id:43,name:'Other Room',logo_url:'https://example.com/other.png'}],
}));
it('returns only the verified TV room public logo and never another room or private fields',async()=>{
 const read=venue=>call(handler,{method:'GET',query:{venue_id:'42',section:'waitlist-settings'},headers:{'x-device-credential':signDeviceCredential({kind:'kiosk',venue_id:venue,version:2,pairing_id:'branding-tv'})}});
 const result=await read(42);
 expect(result.statusCode).toBe(200);
 expect(result.body.data.venue_profile).toMatchObject({id:42,name:'Charity Room',logo_url:'https://example.com/official.png'});
 expect(JSON.stringify(result.body)).not.toContain('private-venue');
 expect(JSON.stringify(result.body)).not.toContain('other.png');
 expect((await read(43)).statusCode).toBe(403);
 expect(harness.db.writes).toEqual([]);
});
