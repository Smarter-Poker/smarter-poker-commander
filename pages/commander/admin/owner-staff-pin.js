import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { isSettableStaffPin } from '../../../src/lib/commander/staffPinRules';

const PATH = '/commander/admin/owner-staff-pin';
const API = '/api/commander/admin/owner-staff-pin';

async function request(options) {
  const res = await commanderFetch(API, options);
  const result = await res.json().catch(() => null);
  if (res.status === 401) {
    window.location.assign(`/commander/admin/pin-entry?next=${encodeURIComponent(PATH)}`);
    return null;
  }
  if (!res.ok || !result?.success) throw new Error(result?.error || 'Staff PIN Setup Could Not Be Confirmed');
  return result.data;
}

export default function OwnerStaffPin() {
  const [club, setClub] = useState(null);
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const flight = useRef(false);

  useEffect(() => {
    let active = true;
    request().then(data => { if (active) setClub(data); }).catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (flight.current || !club?.canEnroll) return;
    if (!isSettableStaffPin(pin) || pin !== confirmPin) {
      setError('Enter The Same 4-Digit PIN In Both Fields');
      return;
    }
    flight.current = true;
    setSaving(true);
    setError('');
    try {
      const data = await request({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId: club.venueId, pin }),
      });
      if (!data) return;
      if (data.venueId !== club.venueId || data.canEnroll !== false) {
        throw new Error('Staff PIN Status Could Not Be Confirmed. Reload To Check Before Trying Again.');
      }
      setClub({ ...club, canEnroll: false });
      setSaved(true);
      setPin('');
      setConfirmPin('');
    } catch (err) {
      setError(err.message);
    } finally {
      flight.current = false;
      setSaving(false);
    }
  }

  return (
    <CommanderLayout title="Set Up Staff PIN | Commander" backHref="/commander/dashboard">
      <section className="sd-panel mx-auto mt-6 w-full max-w-lg space-y-5 p-6">
        <h1 className="text-xl font-semibold">Set Up Your Staff PIN</h1>
        {club && <p>{club.venueName}</p>}
        {!club && !error && <p role="status">Checking Club Access...</p>}
        {error && <p role="alert">{error}</p>}
        {club?.canEnroll && (
          <form className="space-y-4" onSubmit={submit}>
            <p>This PIN unlocks staff tools at this club. Your Commander Admin PIN stays the same.</p>
            <label className="block">
              New Staff PIN
              <input className="mt-2 block w-full rounded-lg border border-[#445E77] bg-[#132A42] p-3 text-white" type="password" inputMode="numeric" autoComplete="new-password" maxLength={4} required
                value={pin} onChange={event => setPin(event.target.value.replace(/\D/g, '').slice(0, 4))} />
            </label>
            <label className="block">
              Confirm Staff PIN
              <input className="mt-2 block w-full rounded-lg border border-[#445E77] bg-[#132A42] p-3 text-white" type="password" inputMode="numeric" autoComplete="new-password" maxLength={4} required
                value={confirmPin} onChange={event => setConfirmPin(event.target.value.replace(/\D/g, '').slice(0, 4))} />
            </label>
            <button className="sd-button sd-primary" type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save Staff PIN'}</button>
          </form>
        )}
        {club && !club.canEnroll && (
          <>
            <p role="status">{saved ? 'Staff PIN Saved' : 'Your Staff PIN Is Already Set'}</p>
            <Link className="sd-button" href="/commander/staff">Open Employee Maintenance</Link>
          </>
        )}
      </section>
    </CommanderLayout>
  );
}
