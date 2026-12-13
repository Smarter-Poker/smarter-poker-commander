import { useState, useEffect, useRef } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { autoPrintMemberCard } from '../../../lib/commander/memberCardPrint';
import { useQrImage } from '../../../lib/commander/useQrImage';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { SatinButton } from '../shared/Satin';

export default function KioskSelfSignup({ venueId, staffHeader, venueName, onClose }) {
  const [form, setForm] = useState({ first_name: '', last_name: '', phone: '', email: '', consent: false });
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);
  const [printStatus, setPrintStatus] = useState('');
  const printed = useRef(null);
  const cardImage = useQrImage(done?.member?.qr_code || '');

  useEffect(() => {
    if (!done) return undefined;
    const timer = setTimeout(onClose, 30000);
    return () => clearTimeout(timer);
  }, [done, onClose]);
  useEffect(() => {
    if (!done?.member?.qr_code || printed.current === done.member.qr_code) return;
    printed.current = done.member.qr_code;
    let cancelled = false;
    setPrintStatus('Sending Your Player QR Card To The Printer...');
    autoPrintMemberCard(done.member, { venueName, mode: 'auto', forceDirect: true }).then(result => {
      if (!cancelled) setPrintStatus(result.printed ? 'Your Player QR Card Was Sent To The Printer' : 'Your Account Was Created. The Card Could Not Print. Please See The Desk.');
    }).catch(() => { if (!cancelled) setPrintStatus('Your Account Was Created. The Card Could Not Print. Please See The Desk.'); });
    return () => { cancelled = true; };
  }, [done, venueName]);

  const set = key => event => setForm(current => ({ ...current, [key]: key === 'consent' ? event.target.checked : event.target.value }));
  const submit = async event => {
    event.preventDefault();
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const response = await commanderFetch('/api/commander/kiosk/member-signup', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(staffHeader ? { 'x-staff-session': staffHeader } : {}) }, body: JSON.stringify({ venue_id: venueId, ...form }) });
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error(json.error?.message || (typeof json.error === 'string' ? json.error : 'Could Not Register. Please See The Desk.'));
      setDone(json.data); broadcastChange('members');
    } catch (err) { setError(err.message || 'Registration Was Not Confirmed. Please See The Desk Before Trying Again.'); }
    finally { busyRef.current = false; setBusy(false); }
  };
  if (done) return <div className="text-center space-y-4">
    <h2 className="font-bold">Welcome, {done.member.first_name}!</h2>
    <p>You Are Registered At {venueName || 'This Room'}.</p>
    <div className="kiosk-readout"><strong>{done.membership_payment_required ? 'Membership Payment Required' : 'Your Account Is Active'}</strong><p className="mt-3">{done.membership_payment_required ? 'Visit The Desk To Pay And Activate Your Membership. Your QR Card Does Not Activate Membership.' : 'Your Player Account Is Ready To Use.'}</p></div>
    <p>Player Number: {done.member.member_number}</p>
    {cardImage && <img src={cardImage} alt="Your Player Card QR Code" className="w-40 h-40 mx-auto bg-white p-2" />}
    <p role="status" className="kiosk-print-status">{printStatus}</p>
    <p className="text-[#BDD0E2]">This Screen Clears Automatically In 30 Seconds.</p>
    <SatinButton variant="primary" className="w-full py-4" onClick={onClose}>Done</SatinButton>
  </div>;
  return <form onSubmit={submit} className="space-y-4">
    <h2 className="reference-title member-title font-bold text-center">New Member</h2>
    <p className="text-center text-[#BDD0E2]">Create Your Player Account. Clubs Require Membership Payment At The Desk Before Activation.</p>
    {['first_name','last_name','phone','email'].map((key,index) => <label key={key} className="block"><span className="block mb-2">{['First Name','Last Name','Mobile Phone','Email (Optional)'][index]}</span><input placeholder={['First Name','Last Name','555-123-4567','name@email.com'][index]} value={form[key]} type={key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text'} onChange={set(key)} required={key !== 'email'} autoComplete="off" maxLength={key === 'email' ? 200 : key === 'phone' ? 24 : 60} /></label>)}
    <label className="flex gap-3 items-start"><input type="checkbox" checked={form.consent} onChange={set('consent')} required /><span>I Agree To The Room Rules And To Be Contacted About My Seat And Account At This Number Or Email.</span></label>
    {error && <p role="alert" className="kiosk-message">{error}</p>}
    <SatinButton variant="primary" type="submit" disabled={busy || !form.consent} className="w-full py-5 text-xl">{busy ? 'Creating Account...' : 'Create Account'}</SatinButton>
  </form>;
}
