/**
 * "Protect Your Club: Turn On Two-Factor" (2026-12-11, security wave 2).
 *
 * A Commander owner, manager or cashier signed in with their own Smarter.Poker
 * account and holding no verified authenticator factor sees this once per day
 * (America/Chicago day, per account, on this device) when they open Commander.
 * It never blocks the page: a thin #SmarterDesign panel (sd-panel,
 * sd-section-title, sd-button with one lit sd-primary) pinned above the
 * bottom edge, with Turn On, Later and No. Later keeps the daily reminder;
 * No saves a permanent, account-wide dismissal in Supabase Auth user metadata.
 * This is a presentation preference only, never an MFA policy or assurance flag.
 * Turn On opens the same enrolment dialog
 * the cage and Settings > Security & Approvals use (SecondFactorDialog).
 *
 * Role: GET /api/commander/staff/second-factor (the caller's own role only).
 * Factor: the browser's own Supabase session (findVerifiedTotpFactor).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '../../../lib/supabase';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asObject } from '../../../lib/commander/apiShape';
import { findVerifiedTotpFactor } from '../../../lib/commander/secondFactor';
import SecondFactorDialog from './SecondFactorDialog';
import s from './SecondFactor.module.css';

export const PROMPTED_ROLES = Object.freeze(['owner', 'manager', 'admin', 'cashier']);
export const PROMPT_KEY_PREFIX = 'cmd.staffTwoFactorPrompt.';
export const DECLINED_METADATA_KEY = 'commander_two_factor_prompt_declined';
/** How long a page is open before the prompt's checks start. */
export const PROMPT_DELAY_MS = 10000;

const JAQK_DEMO_VENUE_ID = 1996;
const JAQK_DEMO_EMAIL = 'demo@clubjaqk.com';
const JAQK_REAL_OWNER_EMAIL = 'daniel@bekavactrading.com';

/**
 * Suppresses the automatic 2FA onboarding reminder ONLY for the shared public
 * Club JAQK 24/7 test account (`demo@clubjaqk.com`), while keeping the 2FA
 * reminder 100% active for all real Club Commander accounts (including the
 * real Club JAQK owner `daniel@bekavactrading.com`).
 */
export function isClubJaqkDemoPromptSession({ store = null, sessionUser = null, freshUser = null } = {}) {
  const sessionEmail = String(sessionUser?.email || '').trim().toLowerCase();
  const freshEmail = String(freshUser?.email || '').trim().toLowerCase();
  if (sessionEmail === JAQK_REAL_OWNER_EMAIL || freshEmail === JAQK_REAL_OWNER_EMAIL) {
    return false;
  }
  if (sessionEmail === JAQK_DEMO_EMAIL || freshEmail === JAQK_DEMO_EMAIL) {
    return true;
  }
  if (sessionUser?.user_metadata?.is_demo_sandbox === true || freshUser?.user_metadata?.is_demo_sandbox === true) {
    return true;
  }
  try {
    const rawStaff = store?.getItem?.('commander_staff');
    if (rawStaff) {
      const parsed = JSON.parse(rawStaff);
      const staffEmail = String(parsed?.email || '').trim().toLowerCase();
      const staffRole = String(parsed?.role || '').trim().toLowerCase();
      if (staffEmail === JAQK_REAL_OWNER_EMAIL) return false;
      if (staffRole === 'owner' && parsed?.is_demo !== true) return false;
      if (
        Number(parsed?.venue_id) === JAQK_DEMO_VENUE_ID
        && (
          parsed?.is_demo === true
          || staffEmail === JAQK_DEMO_EMAIL
          || store?.getItem?.('commander_demo_mode') === 'jaqk'
        )
      ) {
        return true;
      }
    }
  } catch {
    /* unreadable cache falls through to normal checks */
  }
  return false;
}

/** Pages where a staff member is not "in" their staff area: sign-in, install, screens on the wall. */
const NOT_STAFF_AREA = /^\/commander\/(?:login|install)(?:\/|$)|^\/(?:display|displays-live|kiosk|tablet)(?:\/|$)/;
export function isPromptPage(pathname) {
  return !NOT_STAFF_AREA.test(String(pathname || ''));
}

/** The calendar day in Chicago, YYYY-MM-DD. */
export function promptDay(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

function localStore() {
  try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; }
}

function cachedStaffRole() {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem('commander_staff') : null;
    return raw ? String(JSON.parse(raw)?.role || '').toLowerCase() : '';
  } catch { return ''; }
}

async function readRole() {
  // The signed-in staff row this device already holds answers for a role that
  // is never prompted (a dealer), with no request.
  const cached = cachedStaffRole();
  if (cached && !PROMPTED_ROLES.includes(cached)) return cached;
  const res = await commanderFetch('/api/commander/staff/second-factor');
  const body = await res.json().catch(() => ({}));
  return res.ok ? String(apiData(body).role || '').toLowerCase() : '';
}

/**
 * Should the prompt show now? Each step is skipped when an earlier one says
 * no, so a player or an already-enrolled account costs one local read.
 */
export async function shouldPrompt({ client, store, now, role, pathname = '' }) {
  if (!isPromptPage(pathname)) return { show: false };
  if (isClubJaqkDemoPromptSession({ store })) return { show: false };
  const { data } = await client.auth.getSession();
  const sessionUser = data?.session?.user;
  const userId = sessionUser?.id;
  if (!userId) return { show: false };
  if (isClubJaqkDemoPromptSession({ store, sessionUser })) return { show: false };
  const day = promptDay(now());
  const key = PROMPT_KEY_PREFIX + userId;
  try { if (store?.getItem(key) === day) return { show: false }; } catch { /* read as not shown */ }
  // getSession() may hold stale metadata from a different browser. The Auth
  // server is authoritative for permanent opt-out. If it cannot be read,
  // suppress this optional prompt rather than nagging an opted-out account.
  const { data: fresh, error } = await client.auth.getUser();
  if (
    error
    || fresh?.user?.id !== userId
    || fresh.user.user_metadata?.[DECLINED_METADATA_KEY] === userId
    || isClubJaqkDemoPromptSession({ store, sessionUser, freshUser: fresh.user })
  ) {
    return { show: false };
  }
  if (await findVerifiedTotpFactor(client.auth.mfa)) return { show: false };
  if (!PROMPTED_ROLES.includes(await role())) return { show: false };
  try { store?.setItem(key, day); } catch { /* private mode */ }
  return { show: true, userId };
}

/** A preference on the authenticated user's own account, not a device flag. */
export async function declinePrompt(client, userId) {
  const { data, error } = await client.auth.getUser();
  if (error || !userId || data?.user?.id !== userId) throw new Error('Account Changed Or Could Not Be Verified');
  if (data.user.user_metadata?.[DECLINED_METADATA_KEY] === userId) return;
  const result = await client.auth.updateUser({ data: { [DECLINED_METADATA_KEY]: userId } });
  const updatedUser = asObject(apiData(result).user);
  if (result?.error || updatedUser.id !== userId || updatedUser.user_metadata?.[DECLINED_METADATA_KEY] !== userId) {
    throw new Error('Two-Factor Reminder Preference Could Not Be Saved');
  }
}

export default function StaffTwoFactorPrompt({
  client = supabase, store = localStore(), now = () => new Date(), role = readRole,
  pathname = typeof window !== 'undefined' ? window.location.pathname : '',
  delayMs = PROMPT_DELAY_MS, openRequest = 0, reminderEnabled = true,
}) {
  const [visible, setVisible] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [note, setNote] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const savingRef = useRef(false);
  const manualOpened = useRef(false);

  useEffect(() => {
    if (!reminderEnabled) return undefined;
    let cancelled = false;
    // Asked only once the page has settled and is being looked at: the
    // page's own reads go first, and a page left within seconds (a tool
    // opened and closed, a redirect) never starts a request it would abort.
    const timer = setTimeout(() => {
      if (cancelled || manualOpened.current || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
      shouldPrompt({ client, store, now, role, pathname })
        .then((r) => { if (!cancelled && r.show && !manualOpened.current) setVisible(r.userId); })
        .catch(() => { /* status unreadable: say nothing; Settings still offers setup */ });
    }, delayMs);
    return () => { cancelled = true; clearTimeout(timer); };
    // Checked once per page open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reminderEnabled]);

  // A manual menu action is always available, regardless of reminder preference.
  useEffect(() => {
    if (!openRequest) return undefined;
    let cancelled = false;
    manualOpened.current = true;
    setVisible(null);
    setSaveError(null);
    client.auth.getSession().then(({ data }) => {
      if (!cancelled) setDialog({ hasSession: Boolean(data?.session?.user?.id) });
    }).catch(() => { if (!cancelled) setDialog({ hasSession: false }); });
    return () => { cancelled = true; };
  }, [openRequest, client]);

  const decline = async () => {
    if (!visible || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      await declinePrompt(client, visible);
      setVisible(null);
    } catch {
      setSaveError('Could Not Save Your Choice. Try Again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const done = useCallback((token) => {
    setDialog(null);
    if (token) setNote('Two-Factor Is On For Your Account');
  }, []);

  return (
    <>
      {visible && (
        <div className={s.promptHost}>
          <aside className={`cmd-panel sd-panel ${s.prompt}`} aria-labelledby="cmd-2fa-prompt-title" data-testid="staff-two-factor-prompt">
            <h2 id="cmd-2fa-prompt-title" className="sd-section-title">Protect Your Club: Turn On Two-Factor</h2>
            <p className={s.note}>
              A Code From An Authenticator App On Your Phone Protects Buy-Ins, Cash-Outs, Markers, Chip Fills And Staff Changes If Your Password Is Ever Stolen.
            </p>
            <div className={s.actions}>
              <button type="button" className="sd-button sd-primary" disabled={saving} onClick={() => { setVisible(null); setDialog({ hasSession: true }); }}>Turn On</button>
              <button type="button" className="sd-button" disabled={saving} onClick={() => setVisible(null)}>Later</button>
              <button type="button" className="sd-button" disabled={saving} onClick={() => void decline()}>No</button>
            </div>
            {saving && <p className={s.note} role="status">Saving Your Choice</p>}
            {saveError && <p className={s.refusal} role="alert">{saveError}</p>}
            <p className={s.note}>Choose No To Stop This Reminder. You Can Turn On Two-Factor From The Menu At Any Time.</p>
          </aside>
        </div>
      )}
      {note && (
        <div className={s.promptHost}>
          <p className={`cmd-panel sd-panel ${s.prompt} ${s.live}`} role="status">{note}</p>
        </div>
      )}
      {dialog && typeof document !== 'undefined' && createPortal(
        <SecondFactorDialog mfa={client.auth.mfa} purpose="enrol" hasSession={dialog.hasSession} onDone={done} />,
        document.body
      )}
    </>
  );
}
