/**
 * The table view of a running game on /commander/waitlist/desk.
 *
 * Tapping a game that has a table opens this instead of an edit form: every
 * table running the game, who is dealing, every player with seat and time
 * seated, and the open seats. A supervisor can move any seated player to an
 * open seat at another table of the game (one atomic transfer, signed by PIN),
 * and the next waiting player can be seated from here. Lazy-loaded by the desk.
 */
import { useState } from 'react';
import { ArrowRightLeft, Armchair, Combine, Crown, LayoutGrid, PencilLine, Split, Trash, UserRound } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import InlineStyle from '../shared/InlineStyle';
import { titleCase } from '../../../lib/commander/formatters';
import { isEnterableStaffPin, STAFF_PIN_ENTRY_MAX } from '../../../lib/commander/staffPinRules';
import { moveTargets, sinceLabel } from '../../../lib/commander/waitlistTableView';

const SEAT_STATUS = { away: 'Away', reserved: 'Reserved' };

export default function RunningGameSheet({
  game, tables, waiting, nextWaiting, nowMs, canMerge,
  onDismiss, onMove, onSeatNext, onMerge, onMain, onRemove, onRename, onSplit, onBreakFeeder,
}) {
  const [move, setMove] = useState(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const title = String(game.title || game.label).replace('::', ' ').trim();
  const targets = move ? moveTargets(tables, move.source.id) : [];
  const target = move ? targets.find(table => String(table.id) === String(move.targetId)) || null : null;
  const ready = Boolean(move && target && target.open_seats.includes(move.targetSeat));

  const begin = (source, seat) => {
    const options = moveTargets(tables, source.id);
    setError('');
    setPin('');
    setMove({ source, seat, targetId: options.length === 1 ? options[0].id : null, targetSeat: null });
  };
  const submit = async event => {
    event.preventDefault();
    if (busy || !ready || !isEnterableStaffPin(pin)) return;
    const signed = pin;
    setBusy(true);
    setError('');
    setPin('');
    try {
      await onMove({ source: move.source, seat: move.seat, target, targetSeat: move.targetSeat, pin: signed });
      setMove(null);
    } catch (err) {
      setError(err?.message || 'Could Not Confirm The Move. Please Try Again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SatinDialog id="waitlist-running-game" labelledBy="wl-table-view-title" sheetClassName="wl-tv"
      onDismiss={busy ? undefined : onDismiss} disableEscape={busy} style={{ maxWidth: 980 }}>
      <header className="wl-tv-head">
        <span className="wl-tv-seal" aria-hidden="true"><LayoutGrid size={20} /></span>
        <div className="wl-tv-id">
          <h2 id="wl-table-view-title">{title}</h2>
          <p>{tables.map(table => 'T' + table.table_number).join(' · ')} · {waiting} Waiting</p>
        </div>
        <SatinButton onClick={onDismiss} disabled={busy}>Close</SatinButton>
      </header>

      <div className="wl-tv-keys">
        {canMerge && <SatinButton onClick={onMerge} disabled={busy}><Combine size={15} /> Merge Game</SatinButton>}
        {tables.length > 1 && <SatinButton onClick={onMain} disabled={busy}><Crown size={15} /> Main Game</SatinButton>}
        {onRename && <SatinButton onClick={onRename} disabled={busy}><PencilLine size={15} /> Rename Game</SatinButton>}
        {onSplit && tables.length > 1 && <SatinButton onClick={onSplit} disabled={busy}><Split size={15} /> Split A Table Out</SatinButton>}
        <SatinButton variant="danger" onClick={onRemove} disabled={busy}><Trash size={15} /> Remove This Game</SatinButton>
      </div>

      {move && (
        <form className="wl-tv-move" onSubmit={submit} aria-label="Move Player">
          <div className="wl-tv-move-who">
            <ArrowRightLeft size={16} aria-hidden="true" />
            <strong>Move {titleCase(move.seat.player_name || 'Player')}</strong>
            <span>From T{move.source.table_number} Seat {move.seat.seat_number}</span>
          </div>
          {targets.length === 0 ? <p className="wl-tv-note">No Other Table Of This Game Has An Open Seat.</p> : <>
            <fieldset disabled={busy}>
              <legend>To Table</legend>
              <div className="wl-tv-row">
                {targets.map(table => (
                  <SatinButton key={table.id} pressed={String(table.id) === String(move.targetId)} className="wl-tv-pick"
                    onClick={() => setMove(current => ({ ...current, targetId: table.id, targetSeat: null }))}>
                    <b>T{table.table_number}</b><small>{table.open_seats.length} Open</small>
                  </SatinButton>
                ))}
              </div>
            </fieldset>
            {target && (
              <fieldset disabled={busy}>
                <legend>To Seat</legend>
                <div className="wl-tv-row">
                  {target.open_seats.map(number => (
                    <SatinButton key={number} pressed={move.targetSeat === number} className="wl-tv-pick"
                      onClick={() => setMove(current => ({ ...current, targetSeat: number }))}>
                      <b>{number}</b><small>Seat</small>
                    </SatinButton>
                  ))}
                </div>
              </fieldset>
            )}
            {ready && (
              <label className="wl-tv-pin">Staff PIN
                <SatinInput type="password" inputMode="numeric" autoComplete="off" autoFocus maxLength={STAFF_PIN_ENTRY_MAX}
                  value={pin} onChange={event => setPin(event.target.value)} disabled={busy} />
              </label>
            )}
          </>}
          {error && <p role="alert" className="wl-tv-error">{error}</p>}
          <div className="wl-tv-move-keys">
            <SatinButton disabled={busy} onClick={() => setMove(null)}>Cancel Move</SatinButton>
            <SatinButton type="submit" variant="primary" disabled={busy || !ready || !isEnterableStaffPin(pin)}>
              {busy ? 'Moving' : ready ? `Move To T${target.table_number} Seat ${move.targetSeat}` : 'Move Player'}
            </SatinButton>
          </div>
        </form>
      )}

      <div className="wl-tv-tables">
        {tables.map(table => {
          const seated = table.seats.length;
          const canMoveFrom = moveTargets(tables, table.id).length > 0;
          const dealerSince = table.dealer?.since ? sinceLabel(table.dealer.since, nowMs) : '';
          return (
            <section key={table.id} className="wl-tv-table" aria-label={`Table ${table.table_number}`} data-role={table.role || 'table'}>
              <header>
                <div className="wl-tv-table-name">
                  <b>T{table.table_number}</b>
                  {table.role && <span className="wl-tv-role" data-role={table.role}>{table.role === 'Feeder' ? `Feeder To T${table.feeds}` : 'Main Game'}</span>}
                </div>
                <span className="wl-tv-count">{seated} Seated · {table.open_seats.length} Open</span>
              </header>
              <p className="wl-tv-dealer">
                <UserRound size={14} aria-hidden="true" />
                {table.dealer?.name ? <>Dealer · <strong>{titleCase(table.dealer.name)}</strong>{dealerSince && <> · {dealerSince} In The Box</>}</> : 'No Dealer Assigned'}
              </p>
              <ul>
                {table.seats.map(seat => {
                  const picked = move && String(move.seat.id) === String(seat.id);
                  return (
                    <li key={seat.id} data-picked={picked || undefined}>
                      <span className="wl-tv-seatno">{seat.seat_number}</span>
                      <span className="wl-tv-player">
                        <strong>{titleCase(seat.player_name || 'Unknown')}</strong>
                        <small>{[seat.seated_at ? 'Seated ' + sinceLabel(seat.seated_at, nowMs) : '', SEAT_STATUS[seat.status] || ''].filter(Boolean).join(' · ')}</small>
                      </span>
                      {seat.movable && canMoveFrom
                        ? <SatinButton size="sm" pressed={Boolean(picked)} disabled={busy} aria-label={`Move ${titleCase(seat.player_name || 'Player')}`}
                            onClick={() => (picked ? setMove(null) : begin(table, seat))}>Move</SatinButton>
                        : <span className="wl-tv-held">{seat.movable ? 'No Open Seat Elsewhere' : (SEAT_STATUS[seat.status] || 'Held')}</span>}
                    </li>
                  );
                })}
                {seated === 0 && <li className="wl-tv-empty">No Players Seated Yet</li>}
              </ul>
              {table.role === 'Feeder' && onBreakFeeder && (
                <footer>
                  <span>Short Table?</span>
                  <SatinButton size="sm" disabled={busy} onClick={() => onBreakFeeder(table)}>Break Into T{table.feeds}</SatinButton>
                </footer>
              )}
              {table.open_seats.length > 0 && (
                <footer>
                  <span>Open Seats · {table.open_seats.join(', ')}</span>
                  {nextWaiting && (
                    <SatinButton size="sm" variant="primary" disabled={busy} onClick={() => onSeatNext(nextWaiting)}>
                      <Armchair size={14} /> Seat {titleCase(nextWaiting.player_name || 'Next Player')}
                    </SatinButton>
                  )}
                </footer>
              )}
            </section>
          );
        })}
      </div>
      <InlineStyle css={`
        /* The view's own colours. Dark is the approved look; the light theme takes the shared tokens
           (styles/commander-light-mode.css) so no dark-only colour is left on a light sheet. */
        .wl-tv { --wtv-text:#f2f7ff; --wtv-soft:#bdd0e2; --wtv-well:#040d18; --wtv-line:#2f4962; --wtv-row-line:#1d3550; --wtv-edge:#46627d;
          --wtv-chip:#132a42; --wtv-chip-text:#f2f7ff; --wtv-picked:#1054ae33; --wtv-role:#04142a88; --wtv-error:#3a1620; --wtv-error-line:#a26370; --wtv-error-text:#ffd9dd; }
        @media screen {
          html[data-sd-theme="light"] .wl-tv { --wtv-text:var(--sd-text, #0b1c2e); --wtv-soft:var(--sd-silver, #334d68); --wtv-well:var(--sd-surface-inset, #ffffff);
            --wtv-line:var(--sd-border, #b4c7da); --wtv-row-line:var(--sd-border, #b4c7da); --wtv-edge:var(--sd-line, #8ea7c0);
            --wtv-chip:#e6eff8; --wtv-chip-text:var(--sd-text, #0b1c2e); --wtv-picked:#1054ae1f; --wtv-role:#04142acc; --wtv-error:#fff1f2; --wtv-error-line:#dc2626; --wtv-error-text:#7f1d1d; }
          html[data-sd-theme="light"] .wl-tv .wl-tv-pick.wl-tv-pick[aria-pressed="true"] { color:#ffffff; }
        }
        .wl-tv.wl-tv { display:grid; gap:14px; }
        .wl-tv-head { display:flex; align-items:center; gap:12px; }
        .wl-tv-id { flex:1; min-width:0; }
        .wl-tv-head h2 { margin:0; font:italic 800 24px/1.1 Arial, sans-serif; color:var(--sd-text, #f2f7ff); overflow-wrap:anywhere; }
        .wl-tv-head p { margin:4px 0 0; font-size:13px; font-weight:700; color:var(--sd-silver, #bdd0e2); }
        .wl-tv-seal { flex:none; display:grid; place-items:center; width:44px; height:44px; border-radius:50%; color:#f2f7ff;
          border:1px solid #6e93b8; background-color:#0e2236; background-image:var(--sd-cobalt); box-shadow:var(--sd-key-depth), 0 0 18px #1672e655; }
        .wl-tv-keys, .wl-tv-row, .wl-tv-move-keys { display:flex; flex-wrap:wrap; gap:8px; }
        .wl-tv-tables { display:grid; grid-template-columns:repeat(auto-fit, minmax(min(100%, 270px), 1fr)); gap:12px; align-items:start; }
        .wl-tv-table { min-width:0; border:1px solid var(--wtv-edge); border-radius:12px; overflow:hidden; background-color:var(--sd-surface, #0a1829); background-image:var(--sd-navy); box-shadow:var(--sd-panel-depth); }
        .wl-tv-table[data-role="Main"] { border-color:#8fc0ff; box-shadow:var(--sd-panel-depth), 0 0 18px #1672e644; }
        .wl-tv-table > header { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:10px 12px; background-image:var(--sd-cobalt); background-color:#1054ae; border-bottom:1px solid #46627d; }
        .wl-tv-table-name { display:flex; align-items:center; gap:8px; min-width:0; }
        .wl-tv-table-name b { font-size:22px; font-weight:800; color:#fff; }
        .wl-tv-role { padding:2px 8px; border:1px solid #cfe3ff66; border-radius:999px; font-size:11px; font-weight:800; letter-spacing:.05em; text-transform:uppercase; color:#fff; background:var(--wtv-role); box-shadow:var(--sd-row-depth); }
        .wl-tv-count { font-size:12px; font-weight:800; color:#e6f1ff; white-space:nowrap; }
        .wl-tv-dealer { display:flex; align-items:center; gap:6px; margin:0; padding:8px 12px; font-size:13px; color:var(--sd-silver, #bdd0e2); border-bottom:1px solid var(--wtv-line); }
        .wl-tv-dealer strong { color:var(--sd-text, #f2f7ff); }
        .wl-tv-table ul { list-style:none; margin:0; padding:0; }
        .wl-tv-table li { display:flex; align-items:center; gap:10px; padding:7px 12px; border-bottom:1px solid var(--wtv-row-line); box-shadow:var(--sd-row-depth); }
        .wl-tv-table li[data-picked] { background:var(--wtv-picked); }
        .wl-tv-seatno { flex:none; display:grid; place-items:center; width:28px; height:28px; border-radius:7px; font-size:13px; font-weight:800; color:var(--wtv-chip-text); background:var(--wtv-chip); border:1px solid var(--wtv-edge); box-shadow:var(--sd-key-depth); }
        .wl-tv-player { flex:1; min-width:0; display:grid; }
        .wl-tv-player strong { font-size:16px; font-weight:800; color:var(--sd-text, #f2f7ff); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .wl-tv-player small, .wl-tv-held, .wl-tv-empty, .wl-tv-note { font-size:12px; font-weight:650; color:var(--sd-silver, #9fb3c8); }
        .wl-tv-empty { justify-content:center; }
        .wl-tv-table > footer { border-top:1px solid var(--wtv-row-line); display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; padding:8px 12px; font-size:12px; font-weight:800; color:var(--sd-silver, #bdd0e2); }
        .wl-tv-move { display:grid; gap:10px; padding:12px 14px; border:1px solid #8fc0ff; border-radius:12px; background:var(--wtv-well); box-shadow:var(--sd-field-depth); }
        .wl-tv-move fieldset { margin:0; padding:0; border:0; min-width:0; display:grid; gap:6px; }
        .wl-tv-move legend, .wl-tv-pin { padding:0; font-size:12px; font-weight:800; letter-spacing:.08em; text-transform:uppercase; color:var(--sd-silver, #bdd0e2); }
        .wl-tv-move-who { display:flex; align-items:center; flex-wrap:wrap; gap:8px; color:var(--wtv-text); }
        .wl-tv-move-who strong { font-size:18px; font-weight:800; }
        .wl-tv-move-who span { font-size:13px; font-weight:700; color:var(--wtv-soft); }
        .wl-tv-pick.wl-tv-pick { display:grid; justify-items:center; gap:0; min-width:64px; height:auto; min-height:52px; padding:5px 10px; }
        .wl-tv-pick b { font-size:18px; font-weight:800; }
        .wl-tv-pick small { font-size:10px; font-weight:800; letter-spacing:.05em; text-transform:uppercase; opacity:.85; }
        /* One more class than the light theme's key face, so the chosen key stays cobalt there too. */
        .wl-tv .wl-tv-pick.wl-tv-pick[aria-pressed="true"] { border-color:#8fc0ff; background-color:#1054ae; background-image:var(--sd-cobalt); box-shadow:var(--sd-key-depth), 0 0 14px #1672e666; }
        .wl-tv-pin { display:grid; gap:6px; max-width:260px; }
        .wl-tv-error { margin:0; padding:8px 12px; border:1px solid var(--wtv-error-line); border-radius:8px; background:var(--wtv-error); color:var(--wtv-error-text); font-size:13px; font-weight:700; }
        .wl-tv-move-keys { justify-content:flex-end; }
      `} />
    </SatinDialog>
  );
}
