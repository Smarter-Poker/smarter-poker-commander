import { useEffect, useRef, useState } from 'react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { isEnterableStaffPin, STAFF_PIN_ENTRY_MAX } from '../../../lib/commander/staffPinRules';

export default function CloseGameDialog({ game, onDismiss, onSubmit, onMerge }) {
  const [confirmed, setConfirmed] = useState(false);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef(null);
  useEffect(() => { if (confirmed) input.current?.focus(); }, [confirmed]);
  const submit = async event => {
    event.preventDefault();
    if (busy || !isEnterableStaffPin(pin)) return;
    setBusy(true);
    setError('');
    setPin('');
    try {
      await onSubmit(pin);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return <SatinDialog id="waitlist-close-game" labelledBy="wl-close-title" onDismiss={busy ? undefined : onDismiss} disableEscape={busy}>
    <h2 id="wl-close-title">Close Game</h2>
    <p><strong>{game.label.replace('::', ' ')}</strong></p>
    {game.running ? <>
      <p>This Game Is Running. The Dealer Must End It At The Table Tablet Before It Can Leave The Board.</p>
      {onMerge && <p>If Another List On The Board Is This Same Game, Merge Them Into One List Instead.</p>}
      <SatinButton onClick={onDismiss}>Back</SatinButton>
      {onMerge && <>{' '}<SatinButton variant="primary" onClick={onMerge}>Merge With Another Game</SatinButton></>}
    </> : confirmed ? <form onSubmit={submit}>
      <label>Staff PIN <input ref={input} type="password" inputMode="numeric" autoComplete="off" maxLength={STAFF_PIN_ENTRY_MAX}
        value={pin} onChange={event => setPin(event.target.value)} disabled={busy} /></label>
      {error && <p role="alert">{error}</p>}
      <div><SatinButton disabled={busy} onClick={onDismiss}>Cancel</SatinButton>{' '}
        <SatinButton type="submit" disabled={busy || !isEnterableStaffPin(pin)}>Close Game</SatinButton></div>
    </form> : <>
      <p>Are You Sure You Want To Close This Game?</p>
      <p>Anyone Waiting For This Game Will Be Removed From Its List.</p>
      <SatinButton onClick={onDismiss}>Cancel</SatinButton>{' '}
      <SatinButton onClick={() => setConfirmed(true)}>Yes</SatinButton>
    </>}
  </SatinDialog>;
}
