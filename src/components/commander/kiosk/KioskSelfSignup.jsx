/**
 * Kiosk New Member self sign-up form (QA wave 2 A21, 2026-12-07).
 * Creates a player record with no membership through
 * POST /api/commander/kiosk/member-signup. Membership and time stay at the desk.
 */
import { useState, useEffect } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';

const field = {
  width: '100%', padding: '14px 14px', borderRadius: 12, background: '#132A42',
  border: '1px solid #445E77', color: '#F2F7FF', fontSize: 18, marginBottom: 10,
};

export default function KioskSelfSignup({ venueId, staffHeader, venueName, onClose }) {
  const [form, setForm] = useState({ first_name: '', last_name: '', phone: '', email: '', consent: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);

  // A finished sign-up clears itself; a half-typed form does not.
  useEffect(() => {
    if (!done) return undefined;
    const t = setTimeout(onClose, 15000);
    return () => clearTimeout(t);
  }, [done, onClose]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: k === 'consent' ? e.target.checked : e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await commanderFetch('/api/commander/kiosk/member-signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(staffHeader ? { 'x-staff-session': staffHeader } : {}) },
        body: JSON.stringify({ venue_id: venueId, ...form }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success === false) {
        setError(json?.error?.message || (typeof json?.error === 'string' ? json.error : 'Could Not Register. Please See The Front Desk.'));
        return;
      }
      setDone(json.data?.member || {});
    } catch {
      setError('Network Error. Please Try Again.');
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <div>
        <h2 className="text-2xl font-bold text-white mb-3">Welcome, {done.first_name}!</h2>
        <p className="text-lg text-[#F2F7FF] leading-relaxed mb-2">
          You Are Registered At {venueName || 'This Room'}.
        </p>
        {done.member_number && (
          <p className="text-base text-[#86DAFF] font-semibold mb-2">Player Number: {done.member_number}</p>
        )}
        <p className="text-sm text-[#BDD0E2] mb-6">Pick Up Your Player Card And Add A Membership At The Front Desk.</p>
        <button type="button" onClick={onClose}
          className="px-10 py-4 rounded-xl bg-[#1981EC] text-white text-lg font-semibold">
          Done
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} style={{ textAlign: 'left' }}>
      <h2 className="text-2xl font-bold text-white mb-1 text-center">New Player Sign-Up</h2>
      <p className="text-sm text-[#BDD0E2] mb-4 text-center">Register Here. Memberships And Time Are Added At The Desk.</p>
      <label className="sr-only" htmlFor="ksu-first">First Name</label>
      <input id="ksu-first" style={field} placeholder="First Name" autoComplete="given-name" value={form.first_name} onChange={set('first_name')} required />
      <label className="sr-only" htmlFor="ksu-last">Last Name</label>
      <input id="ksu-last" style={field} placeholder="Last Name" autoComplete="family-name" value={form.last_name} onChange={set('last_name')} required />
      <label className="sr-only" htmlFor="ksu-phone">Mobile Phone</label>
      <input id="ksu-phone" style={field} placeholder="Mobile Phone" type="tel" inputMode="tel" autoComplete="tel" value={form.phone} onChange={set('phone')} required />
      <label className="sr-only" htmlFor="ksu-email">Email (Optional)</label>
      <input id="ksu-email" style={field} placeholder="Email (Optional)" type="email" autoComplete="email" value={form.email} onChange={set('email')} />
      <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', color: '#F2F7FF', fontSize: 14, margin: '6px 0 12px' }}>
        <input type="checkbox" checked={form.consent} onChange={set('consent')} style={{ width: 22, height: 22, marginTop: 2 }} />
        <span>I Agree To The Room Rules And To Be Contacted About My Seat And Account At This Number Or Email.</span>
      </label>
      {error && <p role="alert" className="text-sm text-[#F87171] mb-3">{error}</p>}
      <div style={{ display: 'flex', gap: 10 }}>
        <button type="button" onClick={onClose}
          className="flex-1 py-4 rounded-xl bg-[#132A42] border border-[#445E77] text-[#F2F7FF] text-lg font-semibold">
          Cancel
        </button>
        <button type="submit" disabled={busy || !form.consent}
          className="flex-1 py-4 rounded-xl bg-[#1981EC] text-white text-lg font-semibold disabled:opacity-50">
          {busy ? 'Registering' : 'Register'}
        </button>
      </div>
    </form>
  );
}
