import {describe,it,expect,vi} from 'vitest';
import {recordPreludeSuppression} from '../../src/lib/commander/preludeSuppression';

describe('original-request Prelude refusal recording',()=>{
  it.each(['opt_out','unknown_recipient','carrier_disconnect'])('records only the true provider reason %s',async reason=>{
    const db={rpc:vi.fn(async()=>({data:{success:true},error:null}))};
    expect(await recordPreludeSuppression(db,'+15125550123',reason,'evt_original')).toEqual({success:true});
    expect(db.rpc).toHaveBeenCalledWith('commander_record_prelude_suppression',{p_phone:'+15125550123',p_reason:reason,p_message:'evt_original'});
  });
  it.each(['carrier_rejected','network','generic','START'])('does not turn %s into global suppression',async reason=>{
    const db={rpc:vi.fn()};
    expect(await recordPreludeSuppression(db,'+15125550123',reason)).toEqual({success:false});
    expect(db.rpc).not.toHaveBeenCalled();
  });
  it('does not claim persistence on missing access, malformed input, RPC error or unknown acknowledgment',async()=>{
    for(const db of [null,{rpc:async()=>({error:{code:'XX000'}})},{rpc:async()=>({data:null})},{rpc:async()=>{throw new Error('Disconnected');}}]) {
      expect(await recordPreludeSuppression(db,'+15125550123','opt_out',null,{env:{}})).toEqual({success:false});
    }
    const db={rpc:vi.fn()};
    expect(await recordPreludeSuppression(db,'bad','opt_out')).toEqual({success:false});expect(db.rpc).not.toHaveBeenCalled();
  });
  it('uses only the canonical service credential for legacy callers without an SDK client',async()=>{
    const env={NEXT_PUBLIC_SUPABASE_URL:'https://fixture.invalid',SUPABASE_SERVICE_ROLE_KEY:'fixture-service-key'};
    const fetchImpl=vi.fn(async()=>({ok:true,json:async()=>({success:true})}));
    expect(await recordPreludeSuppression(null,'+15125550123','opt_out','evt_rest',{env,fetchImpl})).toEqual({success:true});
    expect(fetchImpl).toHaveBeenCalledWith('https://fixture.invalid/rest/v1/rpc/commander_record_prelude_suppression',expect.objectContaining({method:'POST',headers:expect.objectContaining({Authorization:'Bearer fixture-service-key'})}));
    fetchImpl.mockClear();
    expect(await recordPreludeSuppression(null,'+15125550123','opt_out',null,{env:{},fetchImpl})).toEqual({success:false});
    expect(fetchImpl).not.toHaveBeenCalled();
    for(const response of [{ok:false},{ok:true,json:async()=>null},{ok:true,json:async()=>{throw new Error('Unconfirmed');}}]) {
      expect(await recordPreludeSuppression(null,'+15125550123','opt_out',null,{env,fetchImpl:async()=>response})).toEqual({success:false});
    }
  });

});
