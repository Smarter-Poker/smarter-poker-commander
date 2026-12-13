/**
 * Lazy-Loaded Must-Move Side Columns for /commander/waitlist/desk
 *
 * Extracted via next/dynamic({ ssr: false }) so rooms without active must-move
 * feeder tables do not pay for this JSX or its icons/SatinButton in First-Load JS.
 */
import { ArrowRight, ArrowRightLeft, Loader2 } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { titleCase } from '../../../lib/commander/formatters';

export default function WaitlistMustMoveColumns({
  mmTables,
  chain,
  custom: c,
  accentText,
  nowMs,
  moveLoading,
  onMoveMustMove,
}) {
  const mmTimeAgo = (dateStr) => {
    if (!dateStr || !nowMs) return '';
    const mins = Math.max(0, Math.floor((nowMs - new Date(dateStr).getTime()) / 60000));
    return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
  };

  return (
    <>
      {mmTables.map((mmGame) => {
        const seats = Array.isArray(mmGame.seats) ? mmGame.seats : [];
        const targetGame = chain.find((g) => String(g.id) === String(mmGame.move_target_game_id)) || chain[0];
        const targetOpenSeats = Array.isArray(targetGame?.open_seats)
          ? targetGame.open_seats.length
          : (targetGame ? Math.max(0, (targetGame.max_seats || 9) - (targetGame.player_count || 0)) : 0);
        const canMove = targetOpenSeats > 0 && seats.length > 0 && targetGame;
        const nextPlayer = seats[0] || null;

        return (
          <div
            key={`mm-${mmGame.id}`}
            style={{
              minWidth: 0,
              border: `3px solid ${c.accentColor}44`,
              borderRadius: '6px',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              background: c.bgColor,
            }}
          >
            <div style={{
              padding: '10px 8px',
              textAlign: 'center',
              background: `linear-gradient(180deg, ${c.accentColor}30 0%, ${c.accentColor}1c 12%, ${c.accentColor}1c 88%, #040c1844 100%)`,
              borderBottom: `2px solid ${c.accentColor}33`,
            }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px', marginBottom: '2px' }}>
                <ArrowRightLeft size={14} color={accentText} />
                <span style={{ fontSize: '12px', fontWeight: 800, color: accentText, letterSpacing: '0.5px', textTransform: 'uppercase' }}>
                  Must-Move List
                </span>
              </div>
              <div style={{ fontSize: '11px', color: `${c.textColor}88`, fontWeight: 700 }}>
                T{mmGame.table_number} → T{targetGame?.table_number ?? '?'}
              </div>
            </div>

            <div style={{ flex: 1, overflow: 'auto' }}>
              {seats.map((seat, idx) => {
                const isNext = idx === 0;
                return (
                  <div
                    key={seat.id}
                    style={{
                      padding: '6px 8px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      borderBottom: `1px solid ${c.bgColor === '#000000' ? '#132A42' : c.borderColor + '22'}`,
                      background: isNext ? `${c.accentColor}14` : 'transparent',
                    }}
                  >
                    <span style={{
                      width: '20px',
                      height: '20px',
                      borderRadius: '4px',
                      flexShrink: 0,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '10px',
                      fontWeight: 800,
                      background: isNext ? c.accentColor : '#132A42',
                      color: isNext ? '#FFFFFF' : '#BDD0E2',
                    }}>
                      {idx + 1}
                    </span>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{
                        fontSize: `${Math.max(13, c.playerFontSize - 10)}px`,
                        fontWeight: isNext ? 700 : 500,
                        color: isNext ? accentText : `${c.textColor}AA`,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        display: 'block',
                      }}>
                        {titleCase(seat.player_name || 'Unknown')}
                      </span>
                      {seat.seated_at && (
                        <span style={{ fontSize: '10px', color: '#9FB3C8' }}>
                          {mmTimeAgo(seat.seated_at)}
                        </span>
                      )}
                    </span>
                    {isNext && (
                      <span style={{
                        padding: '2px 5px',
                        borderRadius: '3px',
                        fontSize: '9px',
                        fontWeight: 800,
                        letterSpacing: '0.4px',
                        flexShrink: 0,
                        background: canMove ? c.accentColor : '#EF4444',
                        color: '#FFFFFF',
                      }}>
                        {canMove ? 'Next' : 'Full'}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            {canMove && nextPlayer && (
              <div style={{ padding: '6px 8px', borderTop: `1px solid ${c.accentColor}22` }}>
                <SatinButton
                  variant="primary"
                  size="sm"
                  type="button"
                  disabled={moveLoading === mmGame.id}
                  onClick={() => onMoveMustMove(mmGame, targetGame)}
                  className="w-full"
                  style={{
                    padding: '8px 6px',
                    fontSize: '11px',
                    fontWeight: 800,
                    letterSpacing: '0.3px',
                    textTransform: 'uppercase',
                    minHeight: 32,
                  }}
                >
                  {moveLoading === mmGame.id ? <Loader2 size={12} className="animate-spin" /> : <ArrowRight size={12} />}
                  Move → T{targetGame?.table_number}
                </SatinButton>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
