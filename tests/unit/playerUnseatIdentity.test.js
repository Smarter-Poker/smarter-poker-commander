import {describe,it,expect} from 'vitest';
import {playerUnseatIdentity} from '../../src/lib/commander/playerUnseatIdentity';
import {seatOnlyPlayers} from '../../src/lib/commander/tableSeatMirror';
describe('selected occupant removal identity',()=>{
 it('uses the actual timed session, never a physical seat row id',()=>{
  expect(playerUnseatIdentity({session_id:'real-session',member_id:'a'})).toEqual({session_id:'real-session'});
  expect(playerUnseatIdentity({id:'physical-seat-row',player_name:'Ann',seated_at:'time'})).toEqual({expected_occupancy:{member_id:null,player_name:'Ann',seated_at:'time'}});
 });
 it('carries the original raw seat identity despite display fallbacks',()=>{
  const [player]=seatOnlyPlayers([],[{seat_number:2,member_id:'a',player_name:null,seated_at:'2026-12-13T02:00:00Z'}],1);
  expect(player.player_name).toBe('Seated Player');
  expect(playerUnseatIdentity(player)).toEqual({expected_occupancy:{member_id:'a',player_name:null,seated_at:'2026-12-13T02:00:00Z'}});
 });
});
