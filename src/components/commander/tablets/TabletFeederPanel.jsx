/**
 * The feeder line on a table tablet (dealer tablet and the table's own tablet).
 *
 * A feeder table reads which table it feeds, the one line it shares with the
 * other feeders of that table (time seated, this table's players marked), who
 * is next, and a prominent Move Now alert when a seat is open for one of its
 * players. A table feeders move to reads Main Game, how many are in the line
 * and who is due each open seat. `status` is `feeder_status` from
 * GET /api/commander/dealer/tablet-data (src/lib/commander/feederDisplay.js).
 * Nothing here moves a player: floor staff make every move.
 */
import { useState } from 'react';
import { ArrowRightLeft, ChevronDown, ChevronUp, ListOrdered } from 'lucide-react';
import { SatinBadge, SatinButton, SatinPanel } from '../shared/Satin';
import InlineStyle from '../shared/InlineStyle';
import { feederMoveLine } from '../../../lib/commander/feederDisplay';

const CSS = `
.tfp { display: flex; flex-direction: column; gap: 8px; padding: 8px 12px; color: #F2F7FF; }
.tfp__bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 12px; }
.tfp__role { font-size: 15px; font-weight: 800; letter-spacing: .04em; padding: 0 8px; white-space: nowrap; }
.tfp__fact { font-size: 15px; font-weight: 700; color: #DCE8F5; min-width: 0; }
.tfp__fact b { color: #FFFFFF; font-weight: 800; }
.tfp__spacer { flex: 1 1 0; }
.tfp__alert { display: flex; align-items: center; gap: 12px; padding: 12px 14px; border-radius: 12px;
  border: 1px solid #9CC2FF; color: #FFFFFF;
  background: linear-gradient(180deg, #2B7BF0 0%, #1054AE 46%, #0A3C86 100%);
  box-shadow: inset 0 1px 0 #BFD9FF, inset 0 -2px 0 #06275C, 0 6px 14px #000A; }
.tfp__alert svg { flex: none; }
.tfp__alertLabel { font-size: 13px; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; color: #DCE8F5; }
.tfp__alertLine { font-size: 20px; font-weight: 800; line-height: 1.15; }
.tfp__alertNote { font-size: 13px; font-weight: 700; color: #DCE8F5; }
.tfp__list { list-style: none; margin: 0; padding: 4px; display: grid; gap: 4px; max-height: 38vh; overflow: auto; }
.tfp__row { display: grid; grid-template-columns: 34px minmax(0, 1fr) auto auto; align-items: center; gap: 10px; padding: 8px 10px; font-size: 16px; font-weight: 700; }
.tfp__row[data-here="1"] { box-shadow: inset 3px 0 0 #3C8DFF; }
.tfp__pos { font-variant-numeric: tabular-nums; text-align: center; color: #BDD0E2; font-weight: 800; }
.tfp__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tfp__seat { color: #BDD0E2; font-variant-numeric: tabular-nums; white-space: nowrap; }
`;

const seatOf = row => (row ? `Table ${row.table_number} Seat ${row.seat_number}` : '');

export default function TabletFeederPanel({ status, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen);
  const feeder = status?.feeder || null;
  const main = status?.main || null;
  if (!feeder && !main) return null;
  const alerts = Array.isArray(feeder?.alerts) ? feeder.alerts : [];
  const incoming = Array.isArray(main?.incoming) ? main.incoming : [];
  const line = Array.isArray(feeder?.line) ? feeder.line : [];

  return (
    <section className="tfp" aria-label="Feeder Line" data-testid="tablet-feeder-panel">
      <InlineStyle css={CSS} />
      {alerts.map(move => (
        <div key={`${move.from_seat}-${move.to_table}-${move.to_seat}`} className="tfp__alert" role="alert" data-testid="tablet-feeder-move-alert">
          <ArrowRightLeft size={30} aria-hidden="true" />
          <div style={{ minWidth: 0 }}>
            <div className="tfp__alertLabel">Move To Main Game</div>
            <div className="tfp__alertLine">{feederMoveLine(move)}</div>
            <div className="tfp__alertNote">Call The Floor. Staff Confirm Every Move.</div>
          </div>
        </div>
      ))}
      {feeder && (
        <SatinPanel depth="raised" className="tfp__bar" data-feeder-role="feeder">
          <SatinBadge><span className="tfp__role">Feeder Of T{feeder.target_table}</span></SatinBadge>
          <span className="tfp__fact">Next In Line: <b>{feeder.next ? `${feeder.next.player_name}, ${seatOf(feeder.next)}` : 'Nobody Yet'}</b></span>
          {feeder.next_here && feeder.next_here.position !== feeder.next?.position && (
            <span className="tfp__fact">This Table: <b>{feeder.next_here.player_name}, Seat {feeder.next_here.seat_number}</b> Is #{feeder.next_here.position}</span>
          )}
          <span className="tfp__spacer" />
          <SatinButton variant={open ? 'primary' : 'secondary'} size="lg" pressed={open} onClick={() => setOpen(value => !value)}
            aria-expanded={open} aria-controls="tablet-feeder-order" style={{ minHeight: 44, gap: 8, padding: '0 14px', fontWeight: 800 }}>
            <ListOrdered size={18} aria-hidden="true" />
            Feeder List ({line.length})
            {open ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
          </SatinButton>
        </SatinPanel>
      )}
      {feeder && open && (
        <SatinPanel depth="inset" id="tablet-feeder-order" aria-label={`Feeder List ${feeder.route}`}>
          <div className="tfp__fact" style={{ padding: '8px 10px 2px' }}>Feeder List <b>{feeder.route}</b> By Time Seated</div>
          {line.length === 0 ? <div className="tfp__fact" style={{ padding: '6px 10px 10px' }}>No Players To Move Yet</div> : (
            <ol className="tfp__list">
              {line.map(row => (
                <SatinPanel as="li" depth="row" key={`${row.table_number}-${row.seat_number}`} className="tfp__row" data-here={row.here ? '1' : undefined}>
                  <span className="tfp__pos">{row.position}</span>
                  <span className="tfp__name">{row.player_name}</span>
                  <span className="tfp__seat">T{row.table_number} · Seat {row.seat_number}</span>
                  {row.here ? <SatinBadge>This Table</SatinBadge> : <span />}
                </SatinPanel>
              ))}
            </ol>
          )}
        </SatinPanel>
      )}
      {main && (
        <SatinPanel depth="raised" className="tfp__bar" data-feeder-role={main.is_main ? 'main' : 'target'}>
          <SatinBadge><span className="tfp__role">{main.is_main ? 'Main Game' : `Fed By ${main.feeder_tables.map(n => 'T' + n).join(' · ')}`}</span></SatinBadge>
          <span className="tfp__fact"><b>{main.line_count}</b> In The Feeder Line{main.is_main && main.route ? ` · ${main.route}` : ''}</span>
          {incoming.length > 0
            ? incoming.map(move => (
              <span key={`${move.from_table}-${move.from_seat}`} className="tfp__fact">Seat {move.to_seat} Open: <b>{move.player_name}</b> From Table {move.from_table} Seat {move.from_seat}</span>
            ))
            : main.next && <span className="tfp__fact">Next: <b>{main.next.player_name}, {seatOf(main.next)}</b></span>}
        </SatinPanel>
      )}
    </section>
  );
}
