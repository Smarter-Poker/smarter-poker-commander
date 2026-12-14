import { describe, expect, it } from 'vitest';
import { tournamentCageRows } from '../../src/lib/commander/tournamentCageRows';
import { publicChest } from '../../src/lib/commander/publicChest';
import { floorAnnouncement } from '../../src/lib/commander/floorAnnouncement';
import { bountyAwardFor, collectedPrizePool, collectedBountyPool } from '../../pages/api/tournaments/[id]/payout';

describe('Director floor announcements and verified prizes', () => {
  it('speaks the amounts and duration for both kinds of break', () => {
    expect(floorAnnouncement({sb:150,bb:300,ante:300},2,null,true)).toContain('Small Blind 150. Big Blind 300. Big Blind Ante 300.');
    expect(floorAnnouncement({small_blind:100,big_blind:200,ante:25},1)).toContain('Ante 25.');
    expect(floorAnnouncement({small:25,big:50},1)).toContain('No Ante.');
    expect(floorAnnouncement(null,1)).toBeNull();
    const message = 'Players and dealers, finish up the hand you are on, and then go on a 15 minute break.';
    expect(floorAnnouncement({duration_minutes:15,is_break:true},2)).toBe(message);
    expect(floorAnnouncement({sb:50,bb:100},2,15)).toBe(message);
  });
  it('removes mystery money from the ordinary prize pool without issuing a fixed knockout award', () => {
    const t = {tournament_type:'mystery_bounty',buyin_amount:100,bounty_amount:25,rebuy_amount:60};
    expect(collectedPrizePool(t,{entries:6,rebuys:1})).toBe(485);
    expect(collectedBountyPool(t,{entries:6,rebuys:1})).toBe(175);
    expect(bountyAwardFor(t,25)).toBeNull();
  });
  it('keeps the previous entry’s mystery credit payable after re-entry without paying an active or projected ticket', () => {
    const event = { tournament_type: 'mystery_bounty', buyin_amount: 100 };
    const a = { id:'previous', status:'eliminated', bounty_winnings:50, finish_position:null };
    const rows = tournamentCageRows(event, [a, { ...a, id:'active', status:'active', payout_amount:200 },
      { ...a, id:'winner', status:'winner', finish_position:1, payout_amount:200 }]);
    expect(rows.map(r=>[r.entry_id,r.position,r.amount])).toEqual([['winner',1,250],['previous',null,50]]);
    expect(tournamentCageRows({ tournament_type:'bounty' }, [a])).toHaveLength(0);
  });
  it('seals choices, withholds names, expires disconnected rounds and never pads a depleted pool', () => {
    const now = Date.now();
    const stamp = new Date(now).toISOString();
    const d = {id:'d',table_number:3,seat_number:2,opened_at:stamp,choices:[2,5,8],winner:'private'};
    expect(publicChest(d,now)).toEqual({id:'d',table:3,seat:2,ttl:180000});
    expect(publicChest(d,now+180000)).toBeNull();
    const reveal = {...d,revealed_at:stamp,choices:[30,70,20],picked:3};
    expect(publicChest(reveal,now).amounts).toEqual([30,70,20]);
    expect(publicChest(reveal,now+12000)).toBeNull();
    expect(publicChest({...reveal,choices:[30,70]},now).amounts).toEqual([70,null,30]);
    expect(publicChest({...reveal,choices:[30]},now).amounts).toEqual([null,null,30]);
  });
});
