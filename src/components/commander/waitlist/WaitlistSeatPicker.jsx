import { X } from 'lucide-react';
import { titleCase } from '../../../lib/commander/formatters';
import { normalizeWaitStakes } from '../../../lib/commander/waitEstimate';
import ClubArenaTableFelt, {
  clubArenaRoomStyle, clubArenaDealerPuckStyle, seatScale, seatClass,
  SEAT_BOX_CLASS, SEAT_BOX_STYLE
} from '../shared/ClubArenaTable';

// Seat Player badges scale with the seat box; ~658px is its width in the 700px modal on desktop.
const sp = seatScale(658);

/**
 * Dynamically compute arc-length parameterized ellipse positions for 1 dealer + N seats (2..10-max).
 */
function computeTableSeatPositions(seatCount) {
  const n = Math.min(10, Math.max(2, Number(seatCount) || 9));
  const totalPoints = n + 1;
  const rx = 47;
  const ry = 22;
  const cxE = 50;
  const cyE = 50;
  const STEPS = 360;
  const startAngle = Math.PI / 2;
  const cumArc = [0];
  for (let i = 1; i <= STEPS; i++) {
    const t0 = startAngle + ((i - 1) / STEPS) * 2 * Math.PI;
    const t1 = startAngle + (i / STEPS) * 2 * Math.PI;
    const dx = rx * (Math.cos(t1) - Math.cos(t0));
    const dy = ry * (Math.sin(t1) - Math.sin(t0));
    cumArc.push(cumArc[i - 1] + Math.sqrt(dx * dx + dy * dy));
  }
  const totalArc = cumArc[STEPS];
  const allPos = [];
  for (let p = 0; p < totalPoints; p++) {
    const target = (p / totalPoints) * totalArc;
    let idx = 1;
    while (idx <= STEPS && cumArc[idx] < target) idx++;
    const angle = startAngle + (idx / STEPS) * 2 * Math.PI;
    allPos.push({
      top: `${cyE + ry * Math.sin(angle)}%`,
      left: `${cxE + rx * Math.cos(angle)}%`
    });
  }
  const dealerPos = allPos[0];
  const seatPositions = allPos.slice(1).map(pos => {
    const t = parseFloat(pos.top);
    return t < 30 ? { ...pos, top: '30%' } : pos;
  });
  return { dealerPos, seatPositions };
}

export default function WaitlistSeatPicker({
  entry, seatPreferences, clubName, activeTables, tableRoles, otherEntries, removeOtherIds, onKeepChange,
  errorMessage, blockedSeat, busy, custom: c, onSeat, onClose,
}) {
  const seatGameType = (entry.game_type || '').toUpperCase();
  const seatStakesRaw = (entry.stakes || '').trim();
  const seatStakesNorm = normalizeWaitStakes(seatStakesRaw);
  const preferredSeats = Array.isArray(seatPreferences?.preferred_seats)
    ? seatPreferences.preferred_seats.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 1 && n <= 10)
    : [];
  const preferredSeatSet = new Set(preferredSeats);
  const prefBadges = [];
  if (preferredSeats.length > 0) prefBadges.push(`Preferred Seats: ${preferredSeats.map((n) => `#${n}`).join(', ')}`);
  if (seatPreferences?.left_handed) prefBadges.push('Left-Handed');
  if (seatPreferences?.near_tv) prefBadges.push('Near TV');
  if (seatPreferences?.away_from_tv) prefBadges.push('Quiet Seat');
  if (seatPreferences?.table_position === 'end') prefBadges.push('End Seat');
  else if (seatPreferences?.table_position === 'middle') prefBadges.push('Middle Seat');
  const prefNotes = typeof seatPreferences?.notes === 'string' ? seatPreferences.notes.trim() : '';

  // Only show tables that have an active cash game so seating never triggers 400 NO_MATCHING_GAME
  const playableTables = activeTables.filter(t => {
    const games = Array.isArray(t.commander_games) ? t.commander_games : [];
    const hasActiveGame = Boolean(t.current_game_id || games.some(g => g && g.status !== 'closed'));
    return hasActiveGame && t.mode !== 'tournament' && t.table_purpose !== 'tournament' && !t.tournament_id;
  });

  const matchingTables = playableTables.filter(t => {
    const games = Array.isArray(t.commander_games) ? t.commander_games : [];
    const activeGame = games.find(g => g && g.status !== 'closed') || games[0];
    const tGame = (t.game_type || t.current_game_type || activeGame?.game_type || '').toUpperCase();
    const tStakes = normalizeWaitStakes(t.stakes || t.current_stakes || activeGame?.stakes || '');
    return tGame === seatGameType && tStakes === seatStakesNorm;
  });
  const tablesToShow = matchingTables.length > 0 ? matchingTables : playableTables;
  const occupiedSeats = table => {
    const occupied = Array.isArray(table.seats) ? table.seats.filter(seat => seat.status === 'occupied') : [];
    // A conflict is authoritative even if the table readback is offline.
    // The next successful table snapshot takes over, including a newly freed seat.
    if (blockedSeat && blockedSeat.tableNumber === table.table_number &&
        blockedSeat.seatNumber && !occupied.some(seat => Number(seat.seat_number) === blockedSeat.seatNumber)) {
      return [...occupied, { seat_number: blockedSeat.seatNumber, status: 'occupied' }];
    }
    return occupied;
  };
  const tablesWithOpen = tablesToShow.filter(table => occupiedSeats(table).length < (table.max_seats || 9));

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Seat Player" style={{ ...modalStyle(c), maxWidth: '700px', padding: '20px' }} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
          <div>
            <h3 style={{ fontSize: '18px', fontWeight: 700, color: c.accentColor, margin: 0 }}>Seat Player</h3>
            {clubName && <p className="normal-case">{clubName}</p>}
            <p style={{ fontSize: '14px', color: `${c.textColor}99`, margin: '2px 0 0' }}>
              {titleCase(entry.player_name)} - {seatStakesRaw} {seatGameType}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close Seat Modal" style={modalCloseStyle(c)}><X size={14} /></button>
        </div>
        <div style={{ maxHeight: '70vh', overflowY: 'auto' }}>
          {errorMessage && <p role="alert" style={{ margin: '0 0 12px', color: c.textColor }}>{errorMessage}</p>}
          {(prefBadges.length > 0 || prefNotes) && (
            <div
              data-testid="waitlist-seat-pref-badges"
              style={{
                margin: '0 0 12px',
                padding: '10px 12px',
                borderRadius: 8,
                background: '#132A42',
                border: '1px solid #1054AE',
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 700, color: '#9FB3C8', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6 }}>
                Patron Seat Preferences
              </div>
              {prefBadges.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {prefBadges.map((label) => (
                    <span
                      key={label}
                      style={{
                        padding: '4px 10px',
                        borderRadius: 999,
                        fontSize: 12,
                        fontWeight: 700,
                        background: '#1054AE',
                        color: '#FFFFFF',
                      }}
                    >
                      {label}
                    </span>
                  ))}
                </div>
              )}
              {prefNotes && (
                <p style={{ margin: prefBadges.length > 0 ? '6px 0 0' : 0, fontSize: 12, color: '#BDD0E2' }}>
                  Note: {prefNotes}
                </p>
              )}
            </div>
          )}
          {otherEntries.length > 0 && (
            <fieldset style={{ margin: '0 0 12px', padding: '8px 12px', border: `1px solid ${c.borderColor}`, borderRadius: 8 }} disabled={busy}>
              <legend>Keep Other Waitlist Spots</legend>
              <p style={{ margin: '0 0 6px', fontSize: 12 }}>Unchecked Spots Will Be Removed When Seated.</p>
              {otherEntries.map(row => (
                <label key={row.id} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 36 }}>
                  <input type="checkbox" aria-label={`Keep ${row.label}`} checked={!removeOtherIds.includes(row.id)}
                    onChange={e => {
                      const keep = e.currentTarget.checked;
                      onKeepChange(row.id, keep);
                    }} />
                  {row.label}
                  {row.status === 'called' ? ' · Called' : row.place_in_line != null ? ` · #${row.place_in_line}` : ''}
                </label>
              ))}
            </fieldset>
          )}
          {tablesWithOpen.length === 0 ? (
            <p style={{ color: `${c.textColor}88`, textAlign: 'center', padding: '24px', fontSize: '14px' }}>
              No Active Tables With Open Seats For {seatStakesRaw} {seatGameType}
            </p>
          ) : tablesWithOpen.map((table) => {
            const maxSeats = table.max_seats || 9;
            const seats = occupiedSeats(table);
            const tableRole = tableRoles.get(String(table.table_number));
            const games = Array.isArray(table.commander_games) ? table.commander_games : [];
            const activeGame = games.find(g => g && g.status !== 'closed') || games[0];
            const tGame = (table.game_type || table.current_game_type || activeGame?.game_type || '').toUpperCase();
            const tStakes = (table.stakes || table.current_stakes || activeGame?.stakes || '').trim();
            const occupiedCount = seats.length;
            const openCount = maxSeats - occupiedCount;
            const seatArr = Array.from({ length: maxSeats }, (_, i) => {
              const taken = seats.find(s => Number(s.seat_number) === i + 1);
              return { number: i + 1, taken };
            });
            const { dealerPos, seatPositions } = computeTableSeatPositions(seatArr.length);

            return (
              <div key={table.id || table.table_number} role="group" aria-label={`Table ${table.table_number}`} style={{ background: '#0A1829', borderRadius: '12px', border: `1px solid ${c.borderColor}`, marginBottom: '12px', overflow: 'hidden' }}>
                <div style={{ padding: '10px 16px', background: 'var(--sd-cobalt, #1054AE)', color: '#FFFFFF', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <div style={{ fontSize: '15px', fontWeight: 800 }}>Table {table.table_number}</div>
                    <div style={{ fontSize: '12px', opacity: 0.92 }}>{tGame} · {tStakes} · {maxSeats}-Max</div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    {tableRole && <span style={{ padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 700, background: 'rgba(255,255,255,0.25)', marginRight: 6 }}>{tableRole}</span>}
                    <div style={{ fontSize: 11, marginTop: 4, opacity: 0.9 }}>
                      {occupiedCount}/{maxSeats} Seated
                      {openCount > 0 && <span style={{ color: '#F2F7FF', marginLeft: 4 }}>({openCount} Open)</span>}
                    </div>
                  </div>
                </div>

                <div style={clubArenaRoomStyle({ position: 'relative', width: '100%', paddingBottom: '60%', overflow: 'hidden' })}>
                  <div className={SEAT_BOX_CLASS} style={{ ...SEAT_BOX_STYLE, position: 'absolute', top: 0, left: 0, right: 0, aspectRatio: '1 / 1', marginTop: '-20%' }}>
                    <ClubArenaTableFelt />

                    <div className="ca-seat-center" style={{ position: 'absolute', top: '48%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 5, textAlign: 'center' }}>
                      <div style={{ fontSize: sp(12, 9), fontWeight: 600, color: 'rgba(255,255,255,0.5)', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 4 }}>
                        Table {table.table_number}
                      </div>
                      <div style={{ fontSize: sp(18, 12), fontWeight: 800, color: 'rgba(255,255,255,0.9)', textTransform: 'uppercase', letterSpacing: 1 }}>
                        {tStakes} {tGame}
                      </div>
                      <div style={{ fontSize: sp(12, 9), color: '#F2F7FF', marginTop: 6, fontWeight: 700 }}>
                        Tap An Open Seat To Assign
                      </div>
                    </div>

                    <div className={seatClass(50, 'ca-seat--dealer')} style={{ position: 'absolute', top: dealerPos.top, left: dealerPos.left, transform: 'translate(-50%, -50%)', textAlign: 'center', width: sp(70, 30), zIndex: 3, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                      <div className="ca-seat__avatar" style={clubArenaDealerPuckStyle(sp(44, 20), { margin: '0 auto 2px' })}>D</div>
                    </div>

                    {seatArr.map((seat, idx) => {
                      const pos = seatPositions[idx];
                      const isOccupied = !!seat.taken;
                      const firstName = seat.taken?.player_name?.split(' ')[0] || '';
                      const initial = firstName ? firstName[0].toUpperCase() : '';
                      const leftPct = parseFloat(pos.left);
                      const isLeftSide = leftPct < 25;
                      const isRightSide = leftPct > 75;
                      const badgeTransform = isLeftSide
                        ? `translate(calc(-1 * ${sp(14)}), -50%)`
                        : isRightSide
                          ? `translate(calc(-100% + ${sp(14)}), -50%)`
                          : 'translate(-50%, -50%)';
                      const badgeDirection = isRightSide ? 'row-reverse' : 'row';

                      if (isOccupied) {
                        return (
                          <div key={seat.number} className={seatClass(leftPct)} style={{
                            position: 'absolute', top: pos.top, left: pos.left,
                            transform: badgeTransform, zIndex: 2,
                            display: 'flex', flexDirection: badgeDirection, alignItems: 'center', gap: sp(6, 2),
                            background: 'rgba(10,24,41,0.92)', borderRadius: sp(12, 6),
                            padding: `${sp(4, 2)} ${sp(10, 4)} ${sp(4, 2)} ${sp(4, 2)}`,
                            border: '2px solid rgba(16, 84, 174,0.55)',
                            backdropFilter: 'blur(6px)', minWidth: sp(60, 30)
                          }}>
                            <div className="ca-seat__avatar" style={{
                              width: sp(44, 20), height: sp(44, 20), borderRadius: '50%', flexShrink: 0,
                              background: 'var(--sd-cobalt, #1054AE)',
                              border: '2px solid rgba(16, 84, 174,0.6)',
                              display: 'flex', alignItems: 'center', justifyContent: 'center',
                              fontSize: sp(18, 9), fontWeight: 800, color: '#FFFFFF'
                            }}>{initial}</div>
                            <div className="ca-seat__name" style={{ fontSize: sp(11, 9), fontWeight: 600, color: '#F2F7FF', maxWidth: sp(70, 30), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {firstName || `Seat ${seat.number} Taken`}
                            </div>
                          </div>
                        );
                      }

                      const isPreferredSeat = preferredSeatSet.has(seat.number);
                      return (
                        <button
                          key={seat.number}
                          type="button"
                          className={seatClass(leftPct)}
                          disabled={busy}
                          data-preferred-seat={isPreferredSeat ? 'true' : undefined}
                          onClick={() => onSeat(table, seat.number)}
                          style={{
                            position: 'absolute', top: pos.top, left: pos.left,
                            transform: badgeTransform, zIndex: 2,
                            display: 'flex', flexDirection: badgeDirection, alignItems: 'center', gap: sp(6, 2),
                            background: isPreferredSeat ? 'rgba(16, 84, 174, 0.92)' : 'rgba(10,24,41,0.8)', borderRadius: sp(12, 6),
                            padding: `${sp(4, 2)} ${sp(10, 4)} ${sp(4, 2)} ${sp(4, 2)}`,
                            border: isPreferredSeat ? '2px solid #F2F7FF' : '2px solid rgba(16, 84, 174,0.55)',
                            backdropFilter: 'blur(6px)', minWidth: sp(60, 30),
                            cursor: 'pointer', transition: 'all 0.2s'
                          }}
                        >
                          <div className="ca-seat__avatar" style={{
                            width: sp(44, 20), height: sp(44, 20), borderRadius: '50%', flexShrink: 0,
                            background: isPreferredSeat ? '#1054AE' : 'rgba(16, 84, 174,0.18)',
                            border: isPreferredSeat ? '2px solid #FFFFFF' : '2px solid rgba(16, 84, 174,0.5)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            fontSize: sp(16, 8), fontWeight: 800, color: '#F2F7FF'
                          }}>{seat.number}</div>
                          <div className="ca-seat__name" style={{ fontSize: sp(10, 8), fontWeight: 700, color: '#F2F7FF', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                            {isPreferredSeat ? 'Preferred' : 'Open'}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const overlayStyle = {
  position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(4,13,24,0.85)',
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px'
};

function modalStyle(c) {
  return {
    background: '#0A1829', border: `1px solid ${c.borderColor}`, borderRadius: '10px',
    width: '100%', maxWidth: '420px', padding: '20px'
  };
}

function modalCloseStyle(c) {
  return {
    width: '30px', height: '30px', borderRadius: '6px', background: '#132A42',
    border: `1px solid ${c.borderColor}`, display: 'flex', alignItems: 'center',
    justifyContent: 'center', cursor: 'pointer', color: '#BDD0E2'
  };
}
