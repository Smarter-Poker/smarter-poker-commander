import { describe, it, expect } from 'vitest';
import { buildRoomBoardPayload, highHandLabel } from '../../pages/api/displays/room-board';

describe('wall TV high hand leader', () => {
  it('is the strongest hand, not the newest row', () => {
    const payload = buildRoomBoardPayload({
      highHands: [
        { id: 'new', player_name: 'Ava Stone', hand_rank: '7', notes: 'Aces Full', prize_amount: 100 },
        { id: 'best', player_name: 'Vera Verify', hand_rank: '8', notes: 'Quad Nines', prize_amount: 250 },
      ],
    });
    expect(payload.high_hand_leader.id).toBe('best');
    expect(payload.high_hand_leader.hand_label).toBe('Quad Nines');
  });

  it('never prints the rank code', () => {
    expect(highHandLabel({ hand_rank: '8' })).toBe('Four Of A Kind');
    expect(highHandLabel({ hand_rank: 7141300 })).toBe('Full House');
    expect(highHandLabel({ hand_rank: '8', notes: 'Quad Jacks [PAID 12/06]' })).toBe('Quad Jacks');
    expect(highHandLabel({ hand_rank: 'Quad Aces' })).toBe('Quad Aces');
  });

  it('a paid hand no longer leads', () => {
    const payload = buildRoomBoardPayload({
      highHands: [{ id: 'paid', hand_rank: '9', notes: 'Straight Flush [PAID]' }, { id: 'live', hand_rank: '7', notes: 'Kings Full' }],
    });
    expect(payload.high_hand_leader.id).toBe('live');
  });

  it('the route asks only for verified hands of the current business day', async () => {
    const fs = await import('fs');
    const source = fs.readFileSync('pages/api/displays/room-board.js', 'utf8');
    expect(source).toMatch(/\.not\('verified_at', 'is', null\)/);
    expect(source).toMatch(/businessDayStartISO/);
  });
});
