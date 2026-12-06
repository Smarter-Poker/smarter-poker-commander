/**
 * RoomBoardTickerStrip
 *
 * High-contrast Wall TV overlay strip mounted in `/commander/displays/combined`
 * and `/commander/displays/waitlist`, showing:
 *  - Live Bad Beat / Progressive Jackpot Odometer (`commander_progressive_jackpots`)
 *  - Active Must-Move Feeder -> Main Table Chains (`commander_games`)
 *  - Active Table Rule Tag Pills (Bomb Pot, Double Board, Mississippi Straddle, Stand-Up, etc.)
 */
import { useState, useEffect, useCallback } from 'react';
import { Flame, ArrowRightLeft, Tag, Trophy } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';

export default function RoomBoardTickerStrip({ venueId }) {
  const [board, setBoard] = useState(null);

  const load = useCallback(async () => {
    if (!venueId) return;
    try {
      const res = await commanderFetch(`/api/commander/displays/room-board?venue_id=${encodeURIComponent(venueId)}`);
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        setBoard(json.data);
      }
    } catch { /* display poll non-fatal */ }
  }, [venueId]);

  useEffect(() => {
    load();
    const id = setInterval(load, 20000);
    return () => clearInterval(id);
  }, [load]);

  if (!board) return null;
  const hasJackpots = (board.jackpots || []).length > 0;
  const hasMustMove = (board.must_move_chains || []).length > 0;
  const hasTags = (board.table_tags || []).length > 0;
  const hasHighHand = Boolean(board.high_hand_leader);

  if (!hasJackpots && !hasMustMove && !hasTags && !hasHighHand) return null;

  return (
    <div
      aria-label="Room Jackpot Must-Move And Rule Tags Ticker"
      className="w-full px-4 py-2 bg-[#111318] border-b border-[#2A2E39] flex flex-wrap items-center gap-3 text-xs"
    >
      {hasJackpots && (
        <div className="flex items-center gap-2">
          {board.jackpots.slice(0, 2).map((jp) => (
            <span
              key={jp.id}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#22D3EE]/20 border border-[#22D3EE]/60 text-[#FDE68A] font-extrabold tracking-wide"
            >
              <Flame className="w-3.5 h-3.5 text-[#22D3EE]" />
              {jp.name}: ${Number(jp.current_amount || 0).toLocaleString()}
            </span>
          ))}
        </div>
      )}

      {hasHighHand && (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#10B981]/15 border border-[#10B981]/50 text-[#A7F3D0] font-bold">
          <Trophy className="w-3.5 h-3.5 text-[#10B981]" />
          High Hand: {board.high_hand_leader.hand_rank || 'Active'}
          {board.high_hand_leader.prize_amount ? ` ($${Number(board.high_hand_leader.prize_amount).toLocaleString()})` : ''}
          {board.high_hand_leader.player_display ? ` — ${board.high_hand_leader.player_display}` : ''}
        </span>
      )}

      {hasMustMove && (
        <div className="flex items-center gap-1.5">
          {board.must_move_chains.slice(0, 3).map((mm) => (
            <span
              key={mm.feeder_game_id}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#38BDF8]/15 border border-[#38BDF8]/50 text-[#BAE6FD] font-semibold"
            >
              <ArrowRightLeft className="w-3 h-3 text-[#38BDF8]" />
              MUST-MOVE: T{mm.feeder_table_number ?? '?'} → T{mm.main_table_number ?? '?'} ({mm.stakes} {mm.game_type})
            </span>
          ))}
        </div>
      )}

      {hasTags && (
        <div className="flex flex-wrap items-center gap-1.5">
          {board.table_tags.slice(0, 4).map((tb) => (
            <span
              key={tb.table_id}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#5AA9FF]/15 border border-[#5AA9FF]/50 text-[#DDD6FE] font-semibold"
            >
              <Tag className="w-3 h-3 text-[#93C5FD]" />
              T{tb.table_number}: {tb.tags.slice(0, 3).map((t) => t.shortLabel || t.label).join(' • ')}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
