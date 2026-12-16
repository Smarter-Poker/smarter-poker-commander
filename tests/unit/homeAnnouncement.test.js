import { it, expect, vi, beforeEach } from 'vitest';
import handler from '../../pages/api/home-games/groups/[id]/broadcast';

const rpc = vi.fn();
vi.mock('../../src/lib/supabaseServerClient', () => ({createClient: () => ({rpc})}));
vi.mock('../../src/lib/commander/auth', () => ({guardUser: async () => ({id:'host'})}));
vi.mock('../../src/lib/apiRateLimit', () => ({applyRateLimit: () => true, LIMITS:{write:{}}}));
vi.mock('../../src/lib/apiErrorHandler', () => ({reportApiError:vi.fn()}));

const counts = {success:true, members_notified:2, followers_notified:1, total:3};
beforeEach(() => {
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','unit');
  rpc.mockReset().mockResolvedValue({data:counts});
});
async function submit(body, key='idem_12345678') {
  const res = { setHeader(){}, status(code){this.code=code;return this;}, json(data){this.data=data;} };
  await handler({method:'POST',query:{id:'11111111-1111-4111-8111-111111111111'},headers:{'x-idempotency-key':key},body},res);
  return res;
}
it('accepts both Hub composers and returns both count shapes',async()=>{
  const res=await submit({message_text:' Tonight '});
  expect(res.code).toBe(200);
  expect(res.data).toEqual({...counts,result:counts});
  expect(rpc).toHaveBeenCalledWith('commander_home_announce',expect.objectContaining({
    p_request_key:'idem_12345678',p_body:'Tonight',p_caller_user_id:'host',p_push:false
  }));
});
it('honors explicit audiences and push',async()=>{
  await submit({body:'Tonight',title:'Game',include_followers:false,push:true});
  expect(rpc.mock.calls[0][1]).toMatchObject({p_include_members:true,p_include_followers:false,p_push:true});
});
it('rejects empty audience, invalid keys and malformed receipts',async()=>{
  expect((await submit({message_text:'No',include_followers:false,include_members:false})).code).toBe(400);
  expect((await submit({message_text:'No'},'x')).code).toBe(400);
  expect(rpc).not.toHaveBeenCalled();
  rpc.mockResolvedValue({data:{...counts,total:4}});
  expect((await submit({message_text:'No'})).code).toBe(502);
});
it.each([['REQUEST_CONFLICT',409],['RATE_LIMIT_EXCEEDED',429],['NOT_GROUP_STAFF',403]])('maps %s',async(error,code)=>{
  rpc.mockResolvedValue({data:{success:false,error}});
  expect((await submit({message_text:'Hello'})).code).toBe(code);
});
