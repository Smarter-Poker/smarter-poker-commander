import { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { currentAccessToken, mintStaffSession, readStaffSession } from '../../../lib/commander/staffSession';

export default function AccountSwitcher({ itemClass = 'cmd-menu-item' }) {
  const staff = readStaffSession();
  const [commanderAccounts, setCommanderAccounts] = useState(null);
  const [accountsError, setAccountsError] = useState('');
  const [showAccountSwitcher, setShowAccountSwitcher] = useState(false);
  useEffect(() => {
    if (!showAccountSwitcher || !staff?.user_id) return;
    let active = true;
    setCommanderAccounts(null);
    setAccountsError('');
    async function fetchAccounts() {
      try {
        const res = await commanderFetch('/api/commander/my-commander-accounts');
        if (!res.ok) throw new Error('Could Not Load Accounts. Close And Reopen Change Accounts To Retry.');
        const { clubs, staff_venues } = await res.json();
        const accounts = [...clubs, ...staff_venues].map(account => ({
          venue_id: account.venue_id,
          venue_name: account.venue?.name || 'Venue',
          club_logo: account.logo_url,
        }));
        if (active) setCommanderAccounts(accounts);
      } catch {
        if (active) setAccountsError('Could Not Load Accounts. Close And Reopen Change Accounts To Retry.');
      }
    }
    fetchAccounts();
    return () => { active = false; };
  }, [staff?.user_id, showAccountSwitcher]);

  const [switchingAccount, setSwitchingAccount] = useState(false);
  const [switchNotice, setSwitchNotice] = useState('');
  const switchAccount = async (account) => {
    if (switchingAccount) return;
    setSwitchingAccount(true);
    setSwitchNotice('');
    try {
      // Refreshed on demand - the cached token may be an hour stale.
      const expectedStoredStaff = localStorage.getItem('commander_staff');
      const token = await currentAccessToken();
      const current = readStaffSession() || {};
      const result = await mintStaffSession(token, {
        user: current.user_id ? { id: current.user_id, email: current.email } : undefined,
        preferredVenueId: account.venue_id,
        requirePreferredVenue: true,
        expectedStoredStaff,
      });

      if (!result.ok) {
        console.warn('[Commander] account switch rejected:', result.error);
        setSwitchNotice(result.error || 'Could Not Switch Clubs. Please Sign In To That Club Directly.');
        setSwitchingAccount(false);
        return;
      }

      // Cosmetic fields the server does not know about
      try {
        const venue = JSON.parse(localStorage.getItem('commander_venue') || '{}');
        if (account.club_logo && !(venue.images || []).length) {
          venue.images = [account.club_logo];
          localStorage.setItem('commander_venue', JSON.stringify(venue));
        }
      } catch (_) { /* ignore */ }
      try { localStorage.removeItem('commander_branding'); } catch (_) { /* ignore */ }

      window.location.href = '/commander/dashboard';
    } catch (err) {
      console.warn('[Commander] account switch failed:', err);
      setSwitchNotice('Could Not Change Accounts. Please Try Again.');
      setSwitchingAccount(false);
    }
  };
  if (!staff?.user_id) return null;
  return (
    <>
      <button
        type="button"
        className={itemClass}
        aria-expanded={showAccountSwitcher}
        onClick={() => setShowAccountSwitcher((open) => !open)}
      >
        <Users size={18} /> Change Accounts
      </button>
      {showAccountSwitcher && (accountsError || !commanderAccounts || !commanderAccounts.length) && (
        <div className={itemClass} role="status">
          {accountsError || (commanderAccounts ? 'No Club Accounts Available.' : 'Loading Accounts…')}
        </div>
      )}
      {showAccountSwitcher && commanderAccounts?.map((account) => (
        <button
          type="button"
          className={itemClass}
          key={account.venue_id}
          disabled={switchingAccount || (String(account.venue_id) === String(staff.venue_id) && account.venue_name === staff.venue_name)}
          onClick={() => switchAccount(account)}
        >
          {account.venue_name}{String(account.venue_id) === String(staff.venue_id) ? ' (current)' : ''}
        </button>
      ))}
      {switchNotice && <div className={itemClass} role="status">{switchNotice}</div>}
    </>
  );
}
