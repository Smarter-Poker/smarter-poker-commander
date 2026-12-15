import { useEffect, useRef, useState } from 'react';
import { CheckCircle } from 'lucide-react';
import { SatinButton } from '../shared/Satin';

export function isMysteryBounty(tournament) {
  return String(tournament?.tournament_type || '').toLowerCase() === 'mystery_bounty';
}

// Ask on every mystery bust. The server decides eligibility against the
// tournament state at the knockout, including if the director just unlocked it.
export default function MysteryKnockoutPicker({
  player, players, tableNumber, tournamentId, busy, onConfirm, onBack,
}) {
  const [choice, setChoice] = useState(null);
  const submitted = useRef(false);
  const table = Number(tableNumber);
  const seat = Number(player.seat_number);
  const entry = player.entry_id;
  const roster = (Array.isArray(players) ? players : []).filter(p =>
    p?.entry_id && (!p.tournament_id || p.tournament_id === tournamentId)
    && (p.table_number == null || Number(p.table_number) === table));
  const current = tournamentId && Number.isInteger(table) && table > 0 && Number.isInteger(seat) && seat > 0 && roster.some(p =>
    p.entry_id === entry && Number(p.seat_number) === seat && ['active', 'seated', 'registered'].includes(p.status));
  const candidates = current ? roster.filter(p =>
    p.entry_id !== entry && Number(p.seat_number) !== seat && Number.isInteger(Number(p.seat_number)) && Number(p.seat_number) > 0
    && ['active', 'seated'].includes(p.status) && !p.absent_marked && !p.incoming_move
  ).sort((a, b) => Number(a.seat_number) - Number(b.seat_number)) : [];
  // Both identity and seat must survive roster updates while the dialog is open.
  const winner = candidates.find(p => p.entry_id === choice?.id && Number(p.seat_number) === choice.seat);
  useEffect(() => {
    if (choice?.id && !winner) setChoice({ stale: true });
  }, [choice, winner]);
  const confirm = () => {
    if (busy || submitted.current || !winner) return;
    submitted.current = true;
    onConfirm({
      entry_id: entry,
      table_number: table,
      seat_number: seat,
      expected_seat: { table, seat },
      eliminated_by_entry_id: winner.entry_id,
      eliminated_by_id: winner.entry_id,
      eliminated_by_seat: Number(winner.seat_number),
    });
  };

  return (
    <div className="space-y-3" data-testid="mystery-knockout-picker">
      <div>
        <p className="text-xs font-bold uppercase tracking-widest text-[#BDD0E2]">Mystery Bounty · Table {table}</p>
        <h3 className="text-lg font-extrabold text-[#F2F7FF]">Who Knocked Out {player.player_name || `Seat ${seat}`}?</h3>
      </div>
      {candidates.length === 0 ? (
        <p role="alert" className="text-sm font-semibold text-[#FCA5A5]">
          {current ? 'No Eligible Winner At This Table. Check The Roster With The Tournament Director.' : 'Seat Changed. Reopen The Player Menu.'}
        </p>
      ) : (
        <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 218px), 1fr))' }}>
          {candidates.map(p => (
            <SatinButton key={p.entry_id} pressed={winner === p} disabled={busy}
              onClick={() => setChoice({ id: p.entry_id, seat: Number(p.seat_number) })}
              style={{ minHeight: 48 }} className="min-w-0 gap-2 px-3 py-2 text-left">
              <span className="shrink-0">Seat {p.seat_number}</span>
              <span className="min-w-0 flex-1 truncate">{p.player_name || 'Player'}</span>
              {winner === p && <CheckCircle size={18} aria-hidden="true" />}
            </SatinButton>
          ))}
        </div>
      )}
      <p aria-live="polite" className="text-sm font-semibold text-[#F2F7FF]">
        {winner ? `Seat ${winner.seat_number} · ${winner.player_name || 'Player'} Knocks Out Seat ${seat}`
          : choice && candidates.length ? 'Roster Changed. Select The Winning Seat Again.' : null}
      </p>
      <div className="flex gap-2">
        <SatinButton disabled={busy} onClick={onBack} style={{ minHeight: 48 }} className="flex-1">Back</SatinButton>
        <SatinButton variant="danger" disabled={busy || !winner} onClick={confirm} style={{ minHeight: 48 }} className="flex-1">
          Confirm Bust
        </SatinButton>
      </div>
    </div>
  );
}
