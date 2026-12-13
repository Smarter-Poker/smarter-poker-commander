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
import {
  DEVICE_CREDENTIAL_HEADER,
  deviceCredentialHeaders,
  getTvCredential,
} from '../../../lib/commander/deviceCredentialClient';
import { apiData, asArray } from '../../../lib/commander/apiShape';

export default function RoomBoardTickerStrip({ venueId, displayedHighHand = false, displayedJackpot = null, className }) {
  const [board, setBoard] = useState(null);

  const load = useCallback(async () => {
    if (!venueId) return;
    try {
      const tvCred = getTvCredential(null);
      const roomHeaders = deviceCredentialHeaders(venueId, null);
      const headers = tvCred?.token && (!tvCred.venue_id || String(tvCred.venue_id) === String(venueId))
        ? { [DEVICE_CREDENTIAL_HEADER]: tvCred.token }
        : roomHeaders;
      const section = headers[DEVICE_CREDENTIAL_HEADER] ? '&section=supplement' : '';
      const res = await commanderFetch(`/api/commander/displays/room-board?venue_id=${encodeURIComponent(venueId)}${section}`, { headers });
      const json = await res.json().catch(() => null);
      if ([401, 403].includes(res.status)) setBoard(null);
      if (res.ok && json?.success) {
        const payload = apiData(json);
        if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
          setBoard(payload);
        } else {
          setBoard(null);
        }
      }
    } catch { /* display poll non-fatal */ }
  }, [venueId]);

  useEffect(() => {
    load();
    const id = setInterval(load, 20000);
    return () => clearInterval(id);
  }, [load]);

  if (!board) return null;
  const jackpots = asArray(board.jackpots).filter(jp => !displayedJackpot ||
    (jp?.name || 'Bad Beat Jackpot') !== displayedJackpot.name ||
    Number(jp?.current_amount) !== Number(displayedJackpot.prize_value));
  const mustMoveChains = asArray(board.must_move_chains);
  const tableTags = asArray(board.table_tags);
  const hasJackpots = jackpots.length > 0;
  const hasMustMove = mustMoveChains.length > 0;
  const hasTags = tableTags.length > 0;
  const hasHighHand = !displayedHighHand && Boolean(board.high_hand_leader && typeof board.high_hand_leader === 'object');

  if (!hasJackpots && !hasMustMove && !hasTags && !hasHighHand) return null;

  return (
    <div
      aria-label="Room Jackpot Must-Move And Rule Tags Ticker"
      className={className || "w-full px-4 py-2 bg-[#111318] border-b border-[#2A2E39] flex flex-wrap items-center gap-3 text-xs"}
    >
      {hasJackpots && (
        <div className="flex items-center gap-2">
          {jackpots.slice(0, 2).map((jp, idx) => (
            <span
              key={jp?.id || idx}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#1054AE]/20 border border-[#1054AE]/60 text-[#F2F7FF] font-extrabold tracking-wide"
            >
              <Flame className="w-3.5 h-3.5 text-[#F2F7FF]" />
              {jp?.name || 'Jackpot'}: ${Number(jp?.current_amount || 0).toLocaleString()}
            </span>
          ))}
        </div>
      )}

      {hasHighHand && (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#0C55C0]/15 border border-[#1054AE]/50 text-[#F2F7FF] font-bold">
          <Trophy className="w-3.5 h-3.5 text-[#F2F7FF]" />
          High Hand: {board.high_hand_leader.hand_label || board.high_hand_leader.hand_rank || 'Active'}
          {board.high_hand_leader.prize_amount ? ` ($${Number(board.high_hand_leader.prize_amount).toLocaleString()})` : ''}
          {board.high_hand_leader.player_display ? ` - ${board.high_hand_leader.player_display}` : ''}
        </span>
      )}

      {hasMustMove && (
        <div className="flex items-center gap-1.5">
          {mustMoveChains.slice(0, 3).map((mm, idx) => (
            <span
              key={mm?.feeder_game_id || idx}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/50 text-[#F2F7FF] font-semibold"
            >
              <ArrowRightLeft className="w-3 h-3 text-[#F2F7FF]" />
              MUST-MOVE: T{mm?.feeder_table_number ?? '?'} → T{mm?.main_table_number ?? '?'} ({mm?.stakes || ''} {mm?.game_type || ''})
            </span>
          ))}
        </div>
      )}

      {hasTags && (
        <div className="flex flex-wrap items-center gap-1.5">
          {tableTags.slice(0, 4).map((tb, idx) => (
            <span
              key={tb?.table_id || idx}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/50 text-[#BDD0E2] font-semibold"
            >
              <Tag className="w-3 h-3 text-[#F2F7FF]" />
              T{tb?.table_number ?? '?'}: {asArray(tb?.tags).slice(0, 3).map((t) => t?.shortLabel || t?.label || '').filter(Boolean).join(' • ')}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
