/**
 * The ten-minute Undo after a merge on /commander/waitlist/desk.
 * Shows what was merged, how long Undo stays open, and takes the same
 * supervisor PIN the merge took. The server refuses once anything the merge
 * touched has changed, and says so. Lazy-loaded by the desk.
 */
import { useState } from 'react';
import { Undo2 } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import InlineStyle from '../shared/InlineStyle';
import { isEnterableStaffPin, STAFF_PIN_ENTRY_MAX } from '../../../lib/commander/staffPinRules';

export function undoTimeLeft(undoUntil, nowMs) {
  const left = Date.parse(undoUntil || '') - nowMs;
  if (!Number.isFinite(left) || left <= 0) return '';
  const seconds = Math.ceil(left / 1000);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

export default function UndoMergeBar({ merge, nowMs, onUndo, onDismiss }) {
  const [asking, setAsking] = useState(false);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const left = undoTimeLeft(merge?.undo_until, nowMs);
  if (!merge || !left) return null;
  const submit = async event => {
    event.preventDefault();
    if (busy || !isEnterableStaffPin(pin)) return;
    const signed = pin;
    setBusy(true);
    setError('');
    setPin('');
    try { await onUndo(signed); } catch (err) { setError(err?.message || 'Could Not Undo The Merge. Please Try Again.'); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} data-undo-merge="" style={{ margin: '8px 16px 0', padding: '10px 14px', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px 12px',
      border: '1px solid #8fc0ff', borderRadius: 12, backgroundColor: 'var(--sd-surface, #0a1829)', backgroundImage: 'var(--sd-navy)', boxShadow: 'var(--sd-panel-depth)', color: 'var(--sd-text, #f2f7ff)' }}>
      <strong style={{ fontSize: 15, fontWeight: 800 }}>{merge.merged} Merged Into {merge.kept}</strong>
      <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--sd-silver, #bdd0e2)' }}>Undo Open For {left}</span>
      <span style={{ flex: 1 }} />
      {asking && <>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 800, letterSpacing: '.06em', textTransform: 'uppercase', color: 'var(--sd-silver, #bdd0e2)' }}>Staff PIN
          <SatinInput type="password" inputMode="numeric" autoComplete="off" autoFocus maxLength={STAFF_PIN_ENTRY_MAX} value={pin}
            onChange={event => setPin(event.target.value)} disabled={busy} style={{ width: 140 }} />
        </label>
        <SatinButton type="submit" variant="primary" disabled={busy || !isEnterableStaffPin(pin)}>{busy ? 'Undoing' : 'Confirm Undo'}</SatinButton>
      </>}
      {!asking && <SatinButton variant="primary" onClick={() => setAsking(true)}><Undo2 size={15} /> Undo Merge</SatinButton>}
      <SatinButton disabled={busy} onClick={onDismiss}>Dismiss</SatinButton>
      {error && <p role="alert" className="wl-undo-error">{error}</p>}
      {/* The refusal keeps its approved dark colour; on the light theme's frost bar it takes the light alert ink. */}
      <InlineStyle css={`
        .wl-undo-error { --wun-error-text:#ffd9dd; flex-basis:100%; margin:0; font-size:13px; font-weight:700; color:var(--wun-error-text); }
        @media screen { html[data-sd-theme="light"] .wl-undo-error { --wun-error-text:#7f1d1d; } }
      `} />
    </form>
  );
}
