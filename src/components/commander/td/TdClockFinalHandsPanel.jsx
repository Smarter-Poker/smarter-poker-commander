/**
 * TdClockFinalHandsPanel - Lazy-loaded TDA Final Hands Of The Night (3-7)
 * control panel extracted from `pages/commander/td/[tournamentId]/clock.js` (P4-08).
 */
import { Archive, Plus, Shuffle } from 'lucide-react';
import { SatinButton, SatinChip } from '../shared/Satin';

const FINAL_HAND_COUNTS = [3, 4, 5, 6, 7];

export default function TdClockFinalHandsPanel({
  finalHands,
  actionLoading,
  announcing,
  isRunning,
  clockAction,
  broadcastRoomPaClip,
  onGoToBagAndTag,
}) {
  const fh = finalHands || null;
  const fhActive = Boolean(fh?.active);

  return (
    <div
      data-testid="td-final-hands-card"
      className="w-full max-w-lg mt-4 p-4 rounded-2xl bg-[#0A1829] border border-[#1E3A5F] space-y-3"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Shuffle className="w-4 h-4 text-[#F2F7FF]" />
          <div>
            <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
              TDA Final Hands Of The Night (3-7)
            </h3>
            <p className="text-[11px] text-[#9FB3C8]">
              {fhActive
                ? `Final ${fh.total} Hands · Hand ${fh.current} Of ${fh.total}${fh.drawn_randomly ? ' · Random Draw' : ''}${fh.completed ? ' · Complete' : ''}`
                : 'Draw Randomly Or Select 3 To 7 Final Hands Before Bag And Tag'}
            </p>
          </div>
        </div>
        <SatinButton
          variant="primary"
          size="sm"
          disabled={Boolean(actionLoading)}
          data-testid="td-draw-final-hands"
          onClick={async () => {
            const ok = await clockAction('start_final_hands', { draw_random: true });
            if (ok) {
              broadcastRoomPaClip(
                'final_hands',
                'Attention Dealers And Players, Final Hands Of The Night Have Been Drawn.'
              );
            }
          }}
        >
          <Shuffle className="w-3.5 h-3.5" /> Draw 3-7 Hands
        </SatinButton>
      </div>

      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Manual Final Hand Count">
        {FINAL_HAND_COUNTS.map((count) => (
          <SatinChip
            key={count}
            selected={Boolean(fhActive && Number(fh?.total) === count)}
            disabled={Boolean(actionLoading)}
            data-testid={`td-final-hands-count-${count}`}
            onClick={async () => {
              const ok = await clockAction('start_final_hands', { total_hands: count });
              if (ok) {
                broadcastRoomPaClip(
                  'final_hands',
                  `Attention Dealers And Players, We Will Play ${count} Final Hands Tonight.`
                );
              }
            }}
            className="min-h-[44px] px-3 text-xs font-bold"
          >
            {count}
          </SatinChip>
        ))}
      </div>

      {fhActive && (
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#1E3A5F]">
          <SatinButton
            variant="primary"
            size="sm"
            disabled={Boolean(actionLoading) || Boolean(fh?.completed)}
            data-testid="td-advance-final-hand"
            onClick={() => clockAction('advance_final_hand')}
          >
            <Plus className="w-3.5 h-3.5" /> +1 Hand Complete
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(actionLoading) || Boolean(announcing)}
            data-testid="td-go-to-bag-and-tag"
            onClick={() => onGoToBagAndTag(isRunning)}
          >
            <Archive className="w-3.5 h-3.5" /> Go To Bag And Tag
          </SatinButton>
          <SatinButton
            variant="ghost"
            size="sm"
            disabled={Boolean(actionLoading)}
            data-testid="td-clear-final-hands"
            onClick={() => clockAction('clear_final_hands')}
          >
            Clear Final Hands
          </SatinButton>
        </div>
      )}
    </div>
  );
}
