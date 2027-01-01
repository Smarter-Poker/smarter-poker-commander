/**
 * Staff two-factor dialog (2026-12-11): step-up and enrolment.
 *
 *   - enrolled: ask for the 6 digit code, hand back the aal2 token;
 *   - not enrolled and a gated action asked: say why, then QR code, manual key
 *     and a code that turns the factor on;
 *   - no Smarter.Poker sign-in on this device (a PIN-only terminal), or a staff
 *     profile not linked to an account: say what is needed; nothing to retry.
 * A wrong code shows the refusal and waits; it never hands anything back, so
 * the refused action is never sent again on a bad code. Cancel, the X and
 * Escape hand back null. #SmarterDesign: sd-panel, sd-section-title,
 * sd-button with one lit sd-primary, the dark field well.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CODE_LENGTH,
  findVerifiedTotpFactor,
  groupSecret,
  isClubJaqkDemoPromptSession,
  normalizeCode,
  qrImageSrc,
  startTotpEnrolment,
  verifyTotpCode,
} from '../../../lib/commander/secondFactor';
import { SatinDialog } from '../shared/Satin';
import s from './SecondFactor.module.css';

function defaultLocalStore() {
  try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; }
}

export default function SecondFactorDialog({
  mfa,
  purpose = 'step-up',
  hasSession = true,
  notLinked = false,
  demoLocked = false,
  store = defaultLocalStore(),
  sessionUser = null,
  onDone,
}) {
  const [stage, setStage] = useState({ kind: 'loading' });
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const finished = useRef(false);
  const codeRef = useRef(null);
  const stepUp = purpose === 'step-up';
  const isDemoSession = Boolean(demoLocked) || isClubJaqkDemoPromptSession({ store, sessionUser });

  const finish = useCallback((token) => {
    if (finished.current) return;
    finished.current = true;
    onDone(token);
  }, [onDone]);

  const beginEnrolment = useCallback(async () => {
    if (isDemoSession) {
      setStage({
        kind: 'demo-locked',
        message: 'Two-Factor Enrollment Is Disabled On The Shared Sample Account.',
      });
      return;
    }
    setBusy(true);
    setRefusal(null);
    setCode('');
    try {
      setStage({ kind: 'enrol', enrolment: await startTotpEnrolment(mfa, Date.now, { store, sessionUser }) });
    } catch {
      setStage({ kind: 'failed', message: 'Two-Factor Setup Could Not Start. Try Again.' });
    } finally {
      setBusy(false);
    }
  }, [isDemoSession, mfa, sessionUser, store]);

  const load = useCallback(async () => {
    if (isDemoSession) {
      setStage({
        kind: 'demo-locked',
        message: 'Two-Factor Enrollment Is Disabled On The Shared Sample Account.',
      });
      return;
    }
    if (notLinked) { setStage({ kind: 'not-linked' }); return; }
    if (!hasSession) { setStage({ kind: 'sign-in' }); return; }
    setStage({ kind: 'loading' });
    try {
      const factor = await findVerifiedTotpFactor(mfa);
      if (factor) setStage({ kind: 'verify', factorId: factor.id });
      else if (!stepUp) await beginEnrolment();
      else setStage({ kind: 'offer' });
    } catch {
      setStage({ kind: 'failed', message: 'Could Not Read Your Two-Factor Status. Try Again.' });
    }
  }, [isDemoSession, mfa, stepUp, hasSession, notLinked, beginEnrolment]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) finish(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, finish]);

  useEffect(() => {
    if (stage.kind === 'verify' || stage.kind === 'enrol') codeRef.current?.focus();
  }, [stage.kind]);

  const factorId = stage.kind === 'verify' ? stage.factorId : stage.kind === 'enrol' ? stage.enrolment.factorId : '';

  const submit = async (e) => {
    e?.preventDefault?.();
    if (!factorId || busy) return;
    setBusy(true);
    setRefusal(null);
    const result = await verifyTotpCode(mfa, factorId, code);
    setBusy(false);
    if (result.ok) { finish(result.accessToken); return; }
    setRefusal(result.message);
    setCode('');
    codeRef.current?.focus();
  };

  const title = stage.kind === 'verify' ? 'Confirm It Is You'
    : stage.kind === 'offer' || stage.kind === 'sign-in' || stage.kind === 'not-linked' ? 'Two-Factor Needed'
      : 'Turn On Two-Factor';
  const codeReady = normalizeCode(code).length === CODE_LENGTH;

  let primary = null;
  if (stage.kind === 'verify') primary = { label: busy ? 'Checking' : stepUp ? 'Confirm And Continue' : 'Confirm Code', onClick: submit, disabled: busy || !codeReady };
  else if (stage.kind === 'enrol') primary = { label: busy ? 'Checking' : stepUp ? 'Turn On And Continue' : 'Turn On Two-Factor', onClick: submit, disabled: busy || !codeReady };
  else if (stage.kind === 'offer') primary = { label: busy ? 'Starting' : 'Set Up Two-Factor', onClick: beginEnrolment, disabled: busy };
  else if (stage.kind === 'failed') primary = { label: 'Try Again', onClick: load, disabled: busy };

  return (
    <SatinDialog
      id="security-second-factor"
      open={true}
      onDismiss={() => { if (!busy) finish(null); }}
      disableEscape={busy}
      labelledBy="cmd-second-factor-title"
      className={s.overlay}
      sheetClassName={`sd-panel ${s.dialog}`}
    >
      <div
        aria-busy={busy || stage.kind === 'loading' || undefined}
        data-stage={stage.kind}
        className="grid gap-3"
      >
        <div className={s.head}>
          <h2 id="cmd-second-factor-title" className={`sd-section-title ${s.title}`}>{title}</h2>
          <button type="button" className={`sd-button ${s.close}`} onClick={() => finish(null)} disabled={busy} aria-label="Cancel">
            <span aria-hidden="true">{'×'}</span>
          </button>
        </div>

        {stage.kind === 'loading' && <p className={s.copy} role="status">Checking Your Two-Factor Status</p>}
        {stage.kind === 'demo-locked' && <p className={s.refusal} role="alert">{stage.message}</p>}
        {stage.kind === 'failed' && <p className={s.refusal} role="alert">{stage.message}</p>}
        {stage.kind === 'offer' && (
          <p className={s.copy}>This Cage Or Staff Action Needs Two-Factor. Set It Up Once With Any Authenticator App, Then Your Action Continues.</p>
        )}
        {stage.kind === 'sign-in' && (
          <p className={s.copy}>This Action Needs Your Own Smarter.Poker Sign In With Two-Factor. A PIN Alone Is Not Enough Here. Sign In With Your Account On This Device, Then Try Again.</p>
        )}
        {stage.kind === 'not-linked' && (
          <p className={s.copy}>Your Staff Profile Is Not Linked To A Smarter.Poker Account Yet. Ask The Owner Or A Manager To Link It, Then Turn On Two-Factor.</p>
        )}
        {stage.kind === 'enrol' && (
          <div className={s.enrol}>
            <p className={s.copy}>Scan This Code With Your Authenticator App, Or Type The Key Below.</p>
            {stage.enrolment.qrCode && (
              <img className={s.qr} src={qrImageSrc(stage.enrolment.qrCode)} alt="Two-Factor Setup QR Code" width={176} height={176} />
            )}
            <p className={s.label}>Manual Key</p>
            <code className={s.key} aria-label="Manual Key">{groupSecret(stage.enrolment.secret)}</code>
          </div>
        )}
        {(stage.kind === 'verify' || stage.kind === 'enrol') && (
          <form className={s.form} onSubmit={submit}>
            {stage.kind === 'verify' && (
              <p className={s.copy}>
                {stepUp ? 'Enter The 6 Digit Code From Your Authenticator App To Finish This Action.' : 'Enter The 6 Digit Code From Your Authenticator App.'}
              </p>
            )}
            <label className={s.label} htmlFor="cmd-second-factor-code">6 Digit Code</label>
            <input
              ref={codeRef}
              id="cmd-second-factor-code"
              className={s.code}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]*"
              maxLength={CODE_LENGTH}
              value={code}
              disabled={busy}
              aria-invalid={refusal ? true : undefined}
              aria-describedby={refusal ? 'cmd-second-factor-refusal' : undefined}
              onChange={(e) => setCode(normalizeCode(e.target.value))}
            />
            {refusal && <p id="cmd-second-factor-refusal" className={s.refusal} role="alert">{refusal}</p>}
          </form>
        )}

        <div className={s.actions}>
          <button type="button" className="sd-button" onClick={() => finish(null)} disabled={busy}>
            {primary ? 'Cancel' : 'Close'}
          </button>
          {primary && (
            <button type="button" className="sd-button sd-primary" onClick={() => void primary.onClick()} disabled={primary.disabled}>
              {primary.label}
            </button>
          )}
        </div>
      </div>
    </SatinDialog>
  );
}
