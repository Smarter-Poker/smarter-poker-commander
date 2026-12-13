import { describe, it, expect } from 'vitest';
import { cashWaitlistProjection, isCashGame, isCashTable } from '../../src/lib/commander/cashWaitlist';
const cash = {id:'cash',table_number:1,mode:'cash',game_type:'NLH',stakes:'100/200'};
const tournament = {id:'tour',table_number:4,mode:'tournament',tournament_id:'event',game_type:'NLH',stakes:'100/200'};
describe('cash waiting-list provenance', () => {
  it('does not classify a game using its stakes or name', () => {
    expect(isCashTable(cash)).toBe(true);
    expect(isCashTable(tournament)).toBe(false);
    expect(isCashGame({game_type:'NLH',stakes:'100/200'},cash)).toBe(true);
    expect(isCashGame({game_type:'NLH',stakes:'1/2'},tournament)).toBe(false);
    expect(isCashGame({table_id:'unresolved',game_type:'NLH',stakes:'1/2'})).toBe(false);
    expect(isCashGame({game_type:'PLO',stakes:'5/10'})).toBe(true);
  });
  it('prunes tournament-only custom/empty groups and preserves unlinked cash interests', () => {
    const result=cashWaitlistProjection({tables:[tournament],gameTypes:['NLH 100/200','PLO 5/10'],waitlist:[{id:'old',game_type:'NLH',stakes:'100/200'},{id:'interest',game_type:'PLO',stakes:'5/10'}]});
    expect(result.tables).toEqual([]);expect(result.gameTypes).toEqual(['PLO 5/10']);expect(result.waitlist.map(w=>w.id)).toEqual(['interest']);
  });
  it('keeps the cash queue with identical stakes but excludes a called tournament table', () => {
    const result=cashWaitlistProjection({tables:[cash,tournament],waitlist:[{id:'cash',game_type:'NLH',stakes:'100/200'},{id:'called-tour',game_type:'NLH',stakes:'100/200',called_table_number:4}]});
    expect(result.waitlist.map(w=>w.id)).toEqual(['cash']);expect(result.excludedGameKeys).toEqual([]);
  });
  it('uses game fallback only for open cash games, never old tournament games', () => {
    const result=cashWaitlistProjection({tables:[{id:'legacy',table_number:2,commander_games:[{id:'live',game_type:'PLO',stakes:'1/2',status:'running'},{id:'closed',game_type:'NLH',stakes:'200/400',status:'closed'}]}]});
    expect(result.tables[0].commander_games.map(g=>g.id)).toEqual(['live']);
  });
  it('prunes immediately when current table mode changes and keeps actual cash games elsewhere', () => {
    const queue=[{id:'q',game_type:'NLH',stakes:'100/200'}];
    expect(cashWaitlistProjection({tables:[cash],waitlist:queue}).waitlist).toHaveLength(1);
    expect(cashWaitlistProjection({tables:[{...cash,mode:'tournament',tournament_id:'new'}],waitlist:queue}).waitlist).toHaveLength(0);
    expect(cashWaitlistProjection({tables:[{...cash,id:'other'},tournament],waitlist:queue}).waitlist).toHaveLength(1);
  });
  it('excludes explicitly linked tournament and unknown game provenance without changing rows', () => {
    const rows=[{id:'linked',game_id:'g',game_type:'NLH',stakes:'100/200'},{id:'unknown',game_id:'missing',game_type:'NLH',stakes:'100/200'}];
    const result=cashWaitlistProjection({tables:[cash,tournament],games:[{id:'g',table_id:'tour',game_type:'NLH',stakes:'100/200'}],waitlist:rows});
    expect(result.waitlist).toEqual([]);expect(rows).toHaveLength(2);
  });
});
