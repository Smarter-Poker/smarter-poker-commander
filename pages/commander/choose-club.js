import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { supabase } from '../../src/lib/supabase';
import { completeCommanderLogin } from '../../src/lib/commander/staffSession';
import { purgeSensitiveOperatorState } from '../../src/lib/commanderLogout';
import { readDeviceClubPreference, saveDeviceClubPreference } from '../../src/lib/commander/deviceClub';
import CommanderEntryShell from '../../src/components/commander/auth/CommanderEntryShell';
import styles from '../../src/components/commander/auth/CommanderEntryShell.module.css';

export default function ChooseClub() {
  const router = useRouter();
  const settings = router.query.settings === '1';
  const [accounts, setAccounts] = useState(null);
  const [identity, setIdentity] = useState(null);
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!router.isReady) return;
    let active = true;
    async function load() {
      setAccounts(null);
      setError('');
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) { if (active) router.replace('/commander/login'); return; }
        const res = await fetch('/api/commander/my-commander-accounts', {
          headers: { Authorization: 'Bearer ' + session.access_token },
          cache: 'no-store',
        });
        if (!res.ok) throw new Error('Could Not Load Your Clubs.');
        const { clubs, staff_venues } = await res.json();
        if (!Array.isArray(clubs) || !Array.isArray(staff_venues)) throw new Error('Could Not Read The List Of Clubs.');
        const entries = [...clubs, ...staff_venues];
        if (!active) return;
        const pref = readDeviceClubPreference(session.user.id);
        setIdentity(session.user.id);
        setAccounts(entries);
        const hasPreference = pref === 'ask' || entries.some(a => String(a.venue_id) === pref);
        const savedChoice = hasPreference ? pref : '';
        setChoice(settings ? savedChoice : String(entries[0]?.venue_id || ''));
      } catch (e) { if (active) setError(e.message); }
    }
    load();
    return () => { active = false; };
  }, [attempt, router, settings, router.isReady]);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const expectedStoredStaff = localStorage.getItem('commander_staff');
      const { data: { session } } = await supabase.auth.getSession();
      if (!session || session.user.id !== identity) throw new Error('Your Sign-In Changed. Reload Your Clubs.');
      if (settings) {
        saveDeviceClubPreference(identity, choice);
        await router.replace('/commander/dashboard');
      } else {
        await purgeSensitiveOperatorState({ preserveReturnUrl: true });
        const result = await completeCommanderLogin(session.user, session.access_token, {
          preferredVenueId: choice, requirePreferredVenue: true, expectedStoredStaff,
          remember: router.query.remember !== '0',
        });
        if (result !== true) throw new Error(result.error || 'Could Not Open This Club.');
      }
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  return <CommanderEntryShell asMain={false} title={settings ? 'Sign-In Club' : 'Choose A Club'} description={settings ? 'Choose Which Club Opens When You Sign In On This Device.' : 'Choose The Club You Want To Open.'}>
    <main data-club-picker>
    {accounts === null && !error && <p role="status">Loading Clubs…</p>}
    {error && <div role="alert"><p>{error}</p><button type="button" className={styles.secondaryAction} onClick={() => setAttempt(n => n + 1)}>Reload Clubs</button></div>}
    {accounts && (accounts.length || settings ? <form onSubmit={submit} className={styles.form}>
      <label htmlFor="club-choice">{settings ? 'Sign-In Preference' : 'Club'}</label>
      <select id="club-choice" value={choice} onChange={e => setChoice(e.target.value)} disabled={busy} className="bg-[#101820] text-white rounded p-3">
        {settings && <><option value="">Last Active Club</option><option value="ask">Ask Me At Sign-In</option></>}
        {accounts.map(a => <option key={a.venue_id} value={a.venue_id}>{a.venue?.name || String(a.venue_id)}</option>)}
      </select>
      <button type="submit" disabled={busy} className={styles.primaryAction}>{settings ? 'Save Preference' : 'Open Club'}</button>
    </form> : <p>No Active Clubs Are Available To This Account.</p>)}
    {settings && <a href="/commander/dashboard" className={styles.secondaryAction}>Back To Dashboard</a>}
    {!settings && <a href="/commander/login?manual=1" className={styles.secondaryAction}>Back To Sign-In</a>}
    </main>
  </CommanderEntryShell>;
}
