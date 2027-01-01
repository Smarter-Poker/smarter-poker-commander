/**
 * Two-Factor Sign In, in Settings > Security & Approvals (2026-12-11).
 *
 * Shows the signed-in staff member whether two-factor is On for their
 * Smarter.Poker account, whether this sign-in is confirmed (aal2), and whether
 * their role's venue rule requires it (GET /api/commander/staff/second-factor).
 * Setup and confirmation open the same dialog the cage and staff routes use.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '../../../lib/supabase';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { readJson } from '../../../lib/commander/apiShape';
import { findVerifiedTotpFactor, isClubJaqkDemoPromptSession } from '../../../lib/commander/secondFactor';
import SecondFactorDialog from './SecondFactorDialog';
import s from './SecondFactor.module.css';

function createAbortError() {
  const err = new Error('aborted');
  err.name = 'AbortError';
  return err;
}

function defaultLocalStore() {
  try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; }
}

async function readStatus(client, signal = undefined, store = defaultLocalStore()) {
  const { data } = await client.auth.getSession();
  if (signal?.aborted) throw createAbortError();
  const session = data?.session || null;
  const demoLocked = isClubJaqkDemoPromptSession({ store, sessionUser: session?.user || null });
  if (demoLocked) {
    return { hasSession: Boolean(session), on: false, aal: null, required: false, linked: true, demoLocked: true };
  }
  let on = false;
  let aal = null;
  if (session) {
    on = Boolean(await findVerifiedTotpFactor(client.auth.mfa));
    if (signal?.aborted) throw createAbortError();
    const level = await client.auth.mfa.getAuthenticatorAssuranceLevel();
    if (signal?.aborted) throw createAbortError();
    aal = level?.data?.currentLevel || null;
  }
  let rule = { required: null, linked: true };
  try {
    const res = await commanderFetch('/api/commander/staff/second-factor', signal ? { signal } : {});
    const body = await readJson(res);
    if (res.ok && body?.data) rule = body.data;
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    /* shown as Unknown */
  }
  return { hasSession: Boolean(session), on, aal, required: rule.required, linked: rule.linked !== false, demoLocked: false };
}

export default function StaffTwoFactorPanel({ client = supabase, read = readStatus, store = defaultLocalStore() }) {
  const [state, setState] = useState({ kind: 'loading' });
  const [dialog, setDialog] = useState(null);
  const [note, setNote] = useState(null);
  const reqSeqRef = useRef(0);

  const refresh = useCallback(async (signal = undefined) => {
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    const seq = ++reqSeqRef.current;
    const isCurrent = () => !validSignal?.aborted && seq === reqSeqRef.current;
    try {
      const nextStatus = await read(client, validSignal, store);
      if (!isCurrent()) return;
      const demoLocked = Boolean(nextStatus?.demoLocked) || isClubJaqkDemoPromptSession({ store });
      setState({ kind: 'ready', status: { ...nextStatus, demoLocked } });
    } catch (err) {
      if (err?.name === 'AbortError' || !isCurrent()) return;
      setState({ kind: 'failed' });
    }
  }, [client, read, store]);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  const status = state.kind === 'ready' ? state.status : null;
  const done = (token) => {
    const wasEnrol = dialog === 'enrol';
    setDialog(null);
    if (token) {
      setNote(wasEnrol ? 'Two-Factor Is On For Your Account' : 'This Sign In Is Confirmed');
      void refresh();
    }
  };

  return (
    <section className={`cmd-panel sd-panel ${s.panel}`} id="two-factor" aria-labelledby="cmd-two-factor-title">
      <div>
        <h2 id="cmd-two-factor-title" className="sd-section-title">Two-Factor Sign In</h2>
        <p className={s.note}>
          Protects Buy-Ins, Cash-Outs, Markers, Chip Fills And Staff Changes With A Code From An Authenticator App On Your Phone.
        </p>
      </div>
      {state.kind === 'loading' && <p className={s.note} role="status">Checking Two-Factor</p>}
      {state.kind === 'failed' && (
        <div role="alert" className={s.form}>
          <p className={s.refusal}>Two-Factor Status Could Not Load</p>
          <button type="button" className="sd-button" onClick={() => void refresh()}>Try Again</button>
        </div>
      )}
      {status && (
        <>
          <dl className={s.metrics} aria-label="Two-Factor Status">
            <div className={`sd-metric ${s.metric}`}>
              <dt>Two-Factor</dt>
              <dd className={status.on ? s.live : undefined}>{status.on ? 'On' : 'Off'}</dd>
            </div>
            <div className={`sd-metric ${s.metric}`}>
              <dt>This Sign In</dt>
              <dd>{status.aal === 'aal2' ? 'Confirmed' : 'Not Confirmed'}</dd>
            </div>
            <div className={`sd-metric ${s.metric}`}>
              <dt>Venue Rule</dt>
              <dd>{status.required === true ? 'Required' : status.required === false ? 'Not Yet Required' : 'Unknown'}</dd>
            </div>
          </dl>
          {!status.hasSession && (
            <p className={s.note}>Sign In With Your Own Smarter.Poker Account On This Device To Turn On Two-Factor. A PIN Sign In Cannot Hold A Code.</p>
          )}
          {status.hasSession && !status.linked && (
            <p className={s.note}>Your Staff Profile Is Not Linked To A Smarter.Poker Account Yet. Ask The Owner Or A Manager To Link It.</p>
          )}
          {status.demoLocked && (
            <p className={s.note} data-testid="demo-two-factor-disabled-note">
              Two-Factor Enrollment Is Disabled On The Shared Sample Account.
            </p>
          )}
          {!status.demoLocked && status.hasSession && (!status.on || status.aal !== 'aal2') && (
            <div className={s.actions}>
              {!status.on ? (
                <button type="button" className="sd-button sd-primary" onClick={() => { if (!status.demoLocked) setDialog('enrol'); }}>Turn On Two-Factor</button>
              ) : (
                <button type="button" className="sd-button sd-primary" onClick={() => setDialog('step-up')}>Confirm This Sign In</button>
              )}
            </div>
          )}
          {note && <p className={s.note} role="status">{note}</p>}
        </>
      )}
      {dialog && !status?.demoLocked && typeof document !== 'undefined' && createPortal(
        <SecondFactorDialog mfa={client.auth.mfa} purpose={dialog} store={store} onDone={done} />,
        document.body
      )}
    </section>
  );
}
