/** Add-ons at a glance for the Director: the dealer takes them at the table, this shows which tables are done. */
import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { addOnBoard } from '../../../lib/commander/addOnBoard';

export default function AddOnBoard({ tournament, entries }) {
  const [open, setOpen] = useState(false);
  if (!tournament?.allows_addon || !['running', 'paused'].includes(tournament.status)) return null;
  const board = addOnBoard(entries, tournament.addon_cost ?? tournament.addon_amount);
  if (!board.players) return null;
  return (
    <SatinPanel as="section" depth="raised" className="mx-4 mb-3 p-3" aria-label="Add-Ons" data-testid="td-addon-board">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-bold text-[#F2F7FF]">{`Add-Ons: ${board.taken} Of ${board.players} Players · $${board.total.toLocaleString('en-US')} Sold`}</p>
        <SatinButton size="sm" className="min-h-[44px]" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <ChevronDown className={`w-4 h-4 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" /> {open ? 'Hide Tables' : 'Show Tables'}
        </SatinButton>
      </div>
      {open && (
        <ul className="mt-2 space-y-2">
          {board.tables.map((row) => (
            <li key={row.table ?? 'none'} className="text-sm text-[#BDD0E2]">
              <strong className="text-[#F2F7FF]">{`${row.table ? `Table ${row.table}` : 'No Table Yet'}: ${row.taken} Of ${row.players}`}</strong>
              {row.waiting.length > 0
                ? <span className="block">{`Not Taken: ${row.waiting.map((p) => (p.seat ? `${p.name} (Seat ${p.seat})` : p.name)).join(', ')}`}</span>
                : <span className="block">Everyone Has Taken It</span>}
            </li>
          ))}
        </ul>
      )}
    </SatinPanel>
  );
}
