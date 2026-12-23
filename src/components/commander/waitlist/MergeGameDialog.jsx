/**
 * Merge Game / Main Game dialog for /commander/waitlist/desk.
 *
 * mode "merge": one game under two names on the board becomes one list. Staff
 * pick the other column; the game in play keeps its name, everyone waiting is
 * lined up by the time they joined, and when the merged game runs on two or
 * more tables a main table can be chosen in the same step.
 * mode "main": only the main table of a game that already has two or more.
 * Either way every other table becomes a feeder, and its players form the
 * feeder list in the order they sat down. Lazy-loaded by the desk.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRightLeft, Combine, Crown } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import InlineStyle from '../shared/InlineStyle';
import { isEnterableStaffPin, STAFF_PIN_ENTRY_MAX } from '../../../lib/commander/staffPinRules';
import { mergeChoices, mergePreview } from '../../../lib/commander/waitlistMerge';
import { choiceKey } from '../../../lib/commander/waitlistGameChoices';

const tableLine = tables => (tables.length ? tables.map(number => 'T' + number).join(' · ') : 'Interest List');
const waitingLine = count => count + ' Waiting';

export default function MergeGameDialog({ mode = 'merge', game, columns, currentMain = null, initialInto = null, onDismiss, onSubmit }) {
  const merging = mode === 'merge';
  const choices = useMemo(() => (merging ? mergeChoices(game.label, columns) : []), [merging, game.label, columns]);
  const [intoLabel, setIntoLabel] = useState((initialInto && choices.find(choice => choiceKey(choice.label) === choiceKey(initialInto))?.label) || (choices.length === 1 ? choices[0].label : ''));
  const [mainTable, setMainTable] = useState(currentMain ?? undefined);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pinInput = useRef(null);

  const into = choices.find(choice => choice.label === intoLabel) || null;
  const preview = merging ? (into ? mergePreview(game, into) : null) : mergePreview(game, { tables: [], waiting: 0, label: game.label });
  const tables = preview?.tables || [];
  const choosesMain = tables.length >= 2;
  const ready = merging ? Boolean(into) : mainTable !== undefined;
  const title = (game.title || game.label).replace('::', ' ').trim();

  useEffect(() => { if (ready && !choosesMain) pinInput.current?.focus(); }, [ready, choosesMain]);

  const submit = async event => {
    event.preventDefault();
    if (busy || !ready || !isEnterableStaffPin(pin)) return;
    const signed = pin;
    setBusy(true);
    setError('');
    setPin('');
    try {
      await onSubmit({ into, mainTable: choosesMain ? (mainTable ?? null) : null, pin: signed });
    } catch (err) {
      setError(err?.message || 'Could Not Confirm. Please Try Again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SatinDialog id="waitlist-merge-game" labelledBy="wl-merge-title" sheetClassName="wl-merge"
      onDismiss={busy ? undefined : onDismiss} disableEscape={busy} style={{ maxWidth: 480 }}>
      <form onSubmit={submit} className="wl-merge-form">
        <header className="wl-merge-head">
          <span className="wl-merge-seal" aria-hidden="true">{merging ? <Combine size={20} /> : <Crown size={20} />}</span>
          <div>
            <h2 id="wl-merge-title">{merging ? 'Merge Game' : 'Main Game'}</h2>
            <p className="wl-merge-sub">{title} · {tableLine(game.tables)} · {waitingLine(game.waiting)}</p>
          </div>
        </header>

        {merging && (
          <fieldset className="wl-merge-group" disabled={busy}>
            <legend>Merge With</legend>
            {choices.length === 0 && <p className="wl-merge-note">No Other Game Is On The Board.</p>}
            <div className="wl-merge-list">
              {choices.map(choice => (
                <SatinButton key={choice.label} variant="card" pressed={choice.label === intoLabel}
                  className="wl-merge-choice" onClick={() => { setIntoLabel(choice.label); setMainTable(currentMain ?? undefined); }}>
                  <strong>{choice.title}</strong>
                  <span>{tableLine(choice.tables)} · {waitingLine(choice.waiting)}</span>
                </SatinButton>
              ))}
            </div>
          </fieldset>
        )}

        {merging && preview && (
          <section className="wl-merge-result" aria-live="polite">
            <span className="wl-merge-label">One List</span>
            <strong>{preview.keepTitle}</strong>
            <span>{tableLine(tables)} · {waitingLine(preview.waiting)}</span>
            <p>{preview.goneTitle} Leaves The Board. Players Keep Their Place By The Time They Joined.</p>
          </section>
        )}

        {(ready || !merging) && choosesMain && (
          <fieldset className="wl-merge-group" disabled={busy}>
            <legend>Main Game</legend>
            <div className="wl-merge-tables">
              {tables.map(number => (
                <SatinButton key={number} pressed={mainTable === number} className="wl-merge-table"
                  onClick={() => setMainTable(number)}>
                  <b>T{number}</b>
                  <small>{mainTable === number ? 'Main' : mainTable ? 'Feeder' : 'Table'}</small>
                </SatinButton>
              ))}
              <SatinButton pressed={mainTable === null} className="wl-merge-table" onClick={() => setMainTable(null)}>
                <b>None</b>
                <small>No Feeders</small>
              </SatinButton>
            </div>
            <p className="wl-merge-note">
              <ArrowRightLeft size={14} aria-hidden="true" /> Every Other Table Feeds The Main Game. The Feeder List Builds Itself From The Time Each Player Sat Down.
            </p>
          </fieldset>
        )}

        {!merging && !choosesMain && <p className="wl-merge-note">This Game Needs Two Tables Before One Can Be The Main Game.</p>}

        {ready && (merging || choosesMain) && (
          <label className="wl-merge-pin">Staff PIN
            <SatinInput ref={pinInput} type="password" inputMode="numeric" autoComplete="off" maxLength={STAFF_PIN_ENTRY_MAX}
              value={pin} onChange={event => setPin(event.target.value)} disabled={busy} />
          </label>
        )}
        {error && <p role="alert" className="wl-merge-error">{error}</p>}

        <div className="wl-merge-actions">
          <SatinButton disabled={busy} onClick={onDismiss}>Cancel</SatinButton>
          <SatinButton type="submit" variant="primary" disabled={busy || !ready || (!merging && !choosesMain) || !isEnterableStaffPin(pin)}>
            {busy ? 'Saving' : merging ? 'Merge Games' : 'Save Main Game'}
          </SatinButton>
        </div>
      </form>
      <InlineStyle css={`
        /* The window's own colours. Dark is the approved look; the light theme takes the shared tokens
           (styles/commander-light-mode.css) so no dark-only colour is left on a light sheet. */
        .wl-merge { --wlm-text:#f2f7ff; --wlm-strong:#d7e6f3; --wlm-well:#040d18; --wlm-well-line:#2f4962;
          --wlm-error:#3a1620; --wlm-error-line:#a26370; --wlm-error-text:#ffd9dd; }
        @media screen {
          html[data-sd-theme="light"] .wl-merge { --wlm-text:var(--sd-text, #0b1c2e); --wlm-strong:var(--sd-text, #0b1c2e);
            --wlm-well:var(--sd-surface-inset, #ffffff); --wlm-well-line:var(--sd-border, #b4c7da);
            --wlm-error:#fff1f2; --wlm-error-line:#dc2626; --wlm-error-text:#7f1d1d; }
          html[data-sd-theme="light"] .wl-merge .wl-merge-table.wl-merge-table[aria-pressed="true"] { color:#ffffff; }
        }
        .wl-merge-form { display:grid; gap:16px; }
        .wl-merge-head { display:flex; align-items:center; gap:12px; }
        .wl-merge-head h2 { margin:0; font:italic 800 22px/1.1 Arial, sans-serif; letter-spacing:.01em; color:var(--wlm-text); }
        .wl-merge-sub { margin:4px 0 0; font-size:13px; font-weight:700; color:var(--sd-silver, #bdd0e2); }
        .wl-merge-seal { flex:none; display:grid; place-items:center; width:44px; height:44px; border-radius:50%; color:#f2f7ff;
          border:1px solid #6e93b8; background-color:#0e2236; background-image:var(--sd-cobalt); box-shadow:var(--sd-key-depth), 0 0 18px #1672e655; }
        .wl-merge-group { margin:0; padding:0; border:0; min-width:0; display:grid; gap:8px; }
        .wl-merge-group legend, .wl-merge-label { padding:0; font-size:12px; font-weight:800; letter-spacing:.08em; text-transform:uppercase; color:var(--sd-silver, #bdd0e2); }
        .wl-merge-list { display:grid; gap:8px; max-height:min(38dvh, 280px); overflow-y:auto; padding:2px; }
        .wl-merge-choice.wl-merge-choice { display:grid; gap:2px; justify-items:start; justify-content:start; text-align:left; width:100%; height:auto; min-height:60px; padding:10px 14px; }
        /* The chosen key is cobalt with white words in both themes; the extra class outranks the light theme's
           frost face for card keys, which left the choice unmarked. */
        .wl-merge .wl-merge-choice.wl-merge-choice[aria-pressed="true"], .wl-merge .wl-merge-table.wl-merge-table[aria-pressed="true"] { border-color:#8fc0ff; background-color:#1054ae; background-image:var(--sd-cobalt); box-shadow:var(--sd-key-depth), 0 0 16px #1672e666; }
        .wl-merge-choice strong { font-size:17px; font-weight:800; color:var(--wlm-text); overflow-wrap:anywhere; }
        .wl-merge-choice span { font-size:13px; font-weight:650; color:var(--sd-silver, #bdd0e2); }
        .wl-merge-choice[aria-pressed="true"] strong { color:#f2f7ff; }
        .wl-merge-choice[aria-pressed="true"] span { color:#e6f1ff; }
        .wl-merge-result { display:grid; gap:2px; padding:12px 14px; border:1px solid var(--wlm-well-line); border-radius:10px; background:var(--wlm-well); box-shadow:var(--sd-field-depth); }
        .wl-merge-result strong { font-size:20px; font-weight:800; color:var(--wlm-text); overflow-wrap:anywhere; }
        .wl-merge-result span:not(.wl-merge-label) { font-size:14px; font-weight:700; color:var(--wlm-strong); }
        .wl-merge-result p, .wl-merge-note { margin:4px 0 0; font-size:12.5px; line-height:1.4; color:var(--sd-silver, #bdd0e2); }
        .wl-merge-note svg { display:inline; vertical-align:-2px; margin-right:4px; }
        .wl-merge-tables { display:grid; grid-template-columns:repeat(auto-fill, minmax(84px, 1fr)); gap:8px; }
        .wl-merge-table.wl-merge-table { display:grid; gap:0; justify-items:center; height:auto; min-height:58px; padding:6px 8px; }
        .wl-merge-table b { font-size:18px; font-weight:800; }
        .wl-merge-table small { font-size:11px; font-weight:700; letter-spacing:.04em; text-transform:uppercase; opacity:.85; }
        .wl-merge-pin { display:grid; gap:6px; font-size:13px; font-weight:700; color:var(--sd-silver, #bdd0e2); }
        .wl-merge-error { margin:0; padding:8px 12px; border:1px solid var(--wlm-error-line); border-radius:8px; background:var(--wlm-error); color:var(--wlm-error-text); font-size:13px; font-weight:700; }
        .wl-merge-actions { display:grid; grid-template-columns:1fr 1.4fr; gap:10px; }
      `} />
    </SatinDialog>
  );
}
