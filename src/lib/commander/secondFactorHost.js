/**
 * Mounts the staff two-factor dialog on demand (2026-12-11), outside the page
 * tree, so a refusal from any Commander screen gets the same prompt. Loaded
 * lazily by commanderFetch on the first SECOND_FACTOR_REQUIRED refusal.
 * The body already carries `smarterdesign cmd-sd` (pages/_app.js), so the
 * dialog wears #SmarterDesign here too.
 */
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { supabase } from '../supabase';
import SecondFactorDialog from '../../components/commander/security/SecondFactorDialog';

export async function askForSecondFactor(refusal, deps = {}) {
  if (typeof document === 'undefined') return null;
  const client = deps.supabase || supabase;
  let hasSession = false;
  try {
    const { data } = await client.auth.getSession();
    hasSession = Boolean(data && data.session);
  } catch {
    hasSession = false;
  }
  const notLinked = Boolean(refusal && refusal.requiresEnrollment);
  return new Promise((resolve) => {
    const host = document.createElement('div');
    host.setAttribute('data-second-factor-host', '');
    document.body.appendChild(host);
    const root = createRoot(host);
    const done = (token) => {
      queueMicrotask(() => {
        root.unmount();
        host.remove();
      });
      resolve(token || null);
    };
    root.render(createElement(SecondFactorDialog, {
      mfa: client.auth.mfa,
      purpose: 'step-up',
      hasSession,
      notLinked,
      onDone: done,
    }));
  });
}
