/**
 * Split Table dialog for /commander/waitlist/desk: the reverse of Merge Game.
 *
 * One table of a game that runs on two or more becomes its own game under a
 * name the room can deal. Staff pick the table, then the new game from the
 * room's game list (or type one), and sign with a supervisor PIN. The table's
 * feeder links are removed, the tables that fed it feed the table it fed, and
 * everyone waiting stays with the original game. Lazy-loaded by the desk.
 *
 * Props: game { label, title, tables, waiting?, mainTable? }, venueGameTypes,
 * takenLabels (every game label on the desk, so a name in use is not offered),
 * onDismiss, onSubmit({ table, gameType, stakes, pin }).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Split, Unlink } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import InlineStyle from '../shared/InlineStyle';
import { isEnterableStaffPin, STAFF_PIN_ENTRY_MAX } from '../../../lib/commander/staffPinRules';
import { choiceKey } from '../../../lib/commander/waitlistGameChoices';
import { readGameName, splitChoices } from '../../../lib/commander/waitlistRename';

const tableLine = tables => tables.map(number => 'T' + number).join(' · ');

export default function SplitTableDialog({ game, venueGameTypes, takenLabels, onDismiss, onSubmit }) {
  const tables = useMemo(() => [...(game.tables || [])].sort((a, b) => a - b), [game.tables]);
  const choices = useMemo(() => splitChoices(game, venueGameTypes, takenLabels), [game, venueGameTypes, takenLabels]);
  const [table, setTable] = useState(null);
  const [gameType, setGameType] = useState('');
  const [stakes, setStakes] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pinInput = useRef(null);

  const title = (game.title || game.label).replace('::', ' ').trim();
  const canSplit = tables.length >= 2;
  const name = readGameName(gameType, stakes);
  const typedKey = name ? choiceKey(name.type + '::' + name.stakes) : '';
  const nameInUse = Boolean(name) && [game.label, ...(takenLabels || [])].some(label => choiceKey(label) === typedKey);
  const chosen = name ? choices.find(choice => choiceKey(choice.label) === typedKey) : null;
  const ready = canSplit && table !== null && Boolean(name) && !nameInUse;
  const remaining = tables.filter(number => number !== table);

  useEffect(() => { if (ready && chosen) pinInput.current?.focus(); }, [ready, chosen]);

  const submit = async event => {
    event.preventDefault();
    if (busy || !ready || !isEnterableStaffPin(pin)) return;
    const signed = pin;
    setBusy(true);
    setError('');
    setPin('');
    try {
      await onSubmit({ table, gameType: name.type, stakes: name.stakes, pin: signed });
    } catch (err) {
      setError(err?.message || 'Could Not Confirm. Please Try Again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SatinDialog id="waitlist-split-table" labelledBy="wl-split-title" sheetClassName="wl-split"
      onDismiss={busy ? undefined : onDismiss} disableEscape={busy} style={{ maxWidth: 480 }}>
      <form onSubmit={submit} className="wl-split-form">
        <header className="wl-split-head">
          <span className="wl-split-seal" aria-hidden="true"><Split size={20} /></span>
          <div>
            <h2 id="wl-split-title">Split Table</h2>
            <p className="wl-split-sub">{title} · {tableLine(tables)}</p>
          </div>
        </header>

        {!canSplit && <p className="wl-split-note">This Game Runs On One Table. Rename The Game Instead.</p>}

        {canSplit && (
          <fieldset className="wl-split-group" disabled={busy}>
            <legend>Table To Split Out</legend>
            <div className="wl-split-tables">
              {tables.map(number => (
                <SatinButton key={number} pressed={table === number} className="wl-split-table" onClick={() => setTable(number)}>
                  <b>{`T${number}`}</b>
                  <small>{table === number ? 'New Game' : game.mainTable === number ? 'Main' : 'Stays'}</small>
                </SatinButton>
              ))}
            </div>
          </fieldset>
        )}

        {canSplit && table !== null && (
          <fieldset className="wl-split-group" disabled={busy}>
            <legend>New Game</legend>
            {choices.length > 0 && (
              <div className="wl-split-list">
                {choices.map(choice => (
                  <SatinButton key={choice.label} variant="card" pressed={chosen?.label === choice.label} className="wl-split-choice"
                    onClick={() => { setGameType(choice.gameType); setStakes(choice.stakes); }}>
                    <strong>{choice.title}</strong>
                    <span>{choice.gameType} · {choice.stakes}</span>
                  </SatinButton>
                ))}
              </div>
            )}
            <div className="wl-split-name">
              <label>Game
                <SatinInput value={gameType} maxLength={60} autoComplete="off" autoCapitalize="characters"
                  invalid={nameInUse} onChange={event => setGameType(event.target.value.toUpperCase())} />
              </label>
              <label>Stakes
                <SatinInput value={stakes} maxLength={60} autoComplete="off" inputMode="text"
                  invalid={nameInUse} onChange={event => setStakes(event.target.value)} />
              </label>
            </div>
            {nameInUse && <p role="alert" className="wl-split-error">That Game Is Already On The Board. Split Into A Different Game.</p>}
          </fieldset>
        )}

        {ready && (
          <section className="wl-split-result" aria-live="polite">
            <span className="wl-split-label">Two Games</span>
            <strong>{`T${table}`} · {chosen ? chosen.title : name.type + ' ' + name.stakes}</strong>
            <span>{title} · {tableLine(remaining)}</span>
            <p><Unlink size={14} aria-hidden="true" /> {`T${table} Leaves The Must-Move Chain. Tables That Fed It Feed The Table It Fed. Waiting Players Stay With ${title}.`}</p>
          </section>
        )}

        {ready && (
          <label className="wl-split-pin">Staff PIN
            <SatinInput ref={pinInput} type="password" inputMode="numeric" autoComplete="off" maxLength={STAFF_PIN_ENTRY_MAX}
              value={pin} onChange={event => setPin(event.target.value)} disabled={busy} />
          </label>
        )}
        {error && <p role="alert" className="wl-split-error">{error}</p>}

        <div className="wl-split-actions">
          <SatinButton disabled={busy} onClick={onDismiss}>Cancel</SatinButton>
          <SatinButton type="submit" variant="primary" disabled={busy || !ready || !isEnterableStaffPin(pin)}>
            {busy ? 'Saving' : 'Split Table'}
          </SatinButton>
        </div>
      </form>
      <InlineStyle css={`
        /* The window's own colours: the approved values in dark, the shared tokens in the light theme. */
        .wl-split { --wsp-text:#f2f7ff; --wsp-strong:#d7e6f3; --wsp-well:#040d18; --wsp-well-line:#2f4962; --wsp-error:#3a1620; --wsp-error-line:#a26370; --wsp-error-text:#ffd9dd; }
        @media screen {
          html[data-sd-theme="light"] .wl-split { --wsp-text:var(--sd-text, #0b1c2e); --wsp-strong:var(--sd-text, #0b1c2e);
            --wsp-well:var(--sd-surface-inset, #ffffff); --wsp-well-line:var(--sd-border, #b4c7da); --wsp-error:#fff1f2; --wsp-error-line:#dc2626; --wsp-error-text:#7f1d1d; }
          html[data-sd-theme="light"] .wl-split .wl-split-table.wl-split-table[aria-pressed="true"] { color:#ffffff; }
        }
        .wl-split-form { display:grid; gap:16px; }
        .wl-split-head { display:flex; align-items:center; gap:12px; }
        .wl-split-head h2 { margin:0; font:italic 800 22px/1.1 Arial, sans-serif; letter-spacing:.01em; color:var(--wsp-text); }
        .wl-split-sub { margin:4px 0 0; font-size:13px; font-weight:700; color:var(--sd-silver, #bdd0e2); }
        .wl-split-seal { flex:none; display:grid; place-items:center; width:44px; height:44px; border-radius:50%; color:#f2f7ff;
          border:1px solid #6e93b8; background-color:#0e2236; background-image:var(--sd-cobalt); box-shadow:var(--sd-key-depth), 0 0 18px #1672e655; }
        .wl-split-group { margin:0; padding:0; border:0; min-width:0; display:grid; gap:8px; }
        .wl-split-group legend, .wl-split-label { padding:0; font-size:12px; font-weight:800; letter-spacing:.08em; text-transform:uppercase; color:var(--sd-silver, #bdd0e2); }
        .wl-split-tables { display:grid; grid-template-columns:repeat(auto-fill, minmax(84px, 1fr)); gap:8px; }
        .wl-split-table.wl-split-table { display:grid; gap:0; justify-items:center; height:auto; min-height:58px; padding:6px 8px; }
        .wl-split-table b { font-size:18px; font-weight:800; }
        .wl-split-table small { font-size:11px; font-weight:700; letter-spacing:.04em; text-transform:uppercase; opacity:.85; }
        .wl-split-list { display:grid; gap:8px; max-height:min(30dvh, 224px); overflow-y:auto; padding:2px; }
        .wl-split-choice.wl-split-choice { display:grid; gap:2px; justify-items:start; justify-content:start; text-align:left; width:100%; height:auto; min-height:56px; padding:10px 14px; }
        /* One more class than the light theme's key faces, so the chosen key stays cobalt there too. */
        .wl-split .wl-split-choice.wl-split-choice[aria-pressed="true"], .wl-split .wl-split-table.wl-split-table[aria-pressed="true"] { border-color:#8fc0ff; background-color:#1054ae; background-image:var(--sd-cobalt); box-shadow:var(--sd-key-depth), 0 0 16px #1672e666; }
        .wl-split-choice strong { font-size:17px; font-weight:800; color:var(--wsp-text); overflow-wrap:anywhere; }
        .wl-split-choice[aria-pressed="true"] strong { color:#f2f7ff; }
        .wl-split-choice span { font-size:13px; font-weight:650; color:var(--sd-silver, #bdd0e2); }
        .wl-split-choice[aria-pressed="true"] span { color:#e6f1ff; }
        .wl-split-name { display:grid; grid-template-columns:1.4fr 1fr; gap:10px; }
        .wl-split-name label, .wl-split-pin { display:grid; gap:6px; font-size:13px; font-weight:700; color:var(--sd-silver, #bdd0e2); }
        .wl-split-result { display:grid; gap:2px; padding:12px 14px; border:1px solid var(--wsp-well-line); border-radius:10px; background:var(--wsp-well); box-shadow:var(--sd-field-depth); }
        .wl-split-result strong { font-size:20px; font-weight:800; color:var(--wsp-text); overflow-wrap:anywhere; }
        .wl-split-result span:not(.wl-split-label) { font-size:14px; font-weight:700; color:var(--wsp-strong); }
        .wl-split-result p, .wl-split-note { margin:4px 0 0; font-size:12.5px; line-height:1.4; color:var(--sd-silver, #bdd0e2); }
        .wl-split-result svg { display:inline; vertical-align:-2px; margin-right:4px; }
        .wl-split-error { margin:0; padding:8px 12px; border:1px solid var(--wsp-error-line); border-radius:8px; background:var(--wsp-error); color:var(--wsp-error-text); font-size:13px; font-weight:700; }
        .wl-split-actions { display:grid; grid-template-columns:1fr 1.4fr; gap:10px; }
      `} />
    </SatinDialog>
  );
}
