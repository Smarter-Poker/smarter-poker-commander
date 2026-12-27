import { expect, it } from 'vitest';
import { dealerStrings } from '../../src/lib/commander/dealerStrings';
import { tournamentRecap } from '../../src/lib/commander/tournamentRecap';
import { coveragePost } from '../../src/lib/commander/tournamentCoverage';

it('splits unconfigured tournament tables every six even after closures', () => {
  const tables = Array.from({length:14},(_,i)=>({table_number:i+1})).filter(t=>t.table_number!==4);
  expect(dealerStrings(tables)).toEqual([[1,2,3,5,6,7],[8,9,10,11,12,13],[14]]);
});
it('counts multi-hop walk-in reentries once as people while counting every entry', () => {
  const rows = [{id:'c',reentry_of:'b',rebuy_count:1},{id:'a'},{id:'b',reentry_of:'a'}];
  expect(tournamentRecap({},rows)).toMatchObject({players:1, entries:4});
});
it('does not claim an official winner with conflicting or absent first place records', () => {
  for(const rows of [[],[{id:'a',finish_position:1},{id:'b',finish_position:1}]]) {
    const post=coveragePost({status:'completed',name:'Test'},rows,[],'event');
    expect(post.content).not.toContain('Official Results');
    expect(post.metadata.champion).toBeNull();
  }
});
it('leads the completed feed with a factual recap before long earlier stories',()=>{
  const post=coveragePost({status:'completed',name:'Test',buyin_amount:100,buyin_fee:20},
    [{id:'a',player_name:'River Fox',finish_position:1,payout_amount:100}],
    [{id:'story',headline:'Long Update',body_markdown:'text '.repeat(200),is_published:true}],'test');
  expect(post.content.slice(0,300)).toContain('Champion: River F. - $100');
  expect(post.content).toContain('Long Update');
});
