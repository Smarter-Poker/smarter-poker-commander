import { useState, useEffect, useRef } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { autoPrintMemberCard } from '../../../lib/commander/memberCardPrint';
import { useQrImage } from '../../../lib/commander/useQrImage';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { SatinButton } from '../shared/Satin';

export default function KioskSelfSignup({ venueId, staffHeader, venueName, onClose }) {
  const [form, setForm] = useState({ first_name: '', last_name: '', phone: '', email: '', consent: false, promotions: false });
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
    autoPrintMemberCard(done.member, { venueName, format: '80mm', mode: 'auto', forceDirect: true }).then(result => {
      if (!cancelled) setPrintStatus(result.printed ? 'Your Player QR Card Was Sent To The Printer' : 'Your Account Was Created. The Card Could Not Print. Please See The Desk.');
    }).catch(() => { if (!cancelled) setPrintStatus('Your Account Was Created. The Card Could Not Print. Please See The Desk.'); });
    return () => { cancelled = true; };
  }, [done, venueName]);

  const set = key => event => setForm(current => ({ ...current, [key]: event.target.type === 'checkbox' ? event.target.checked : event.target.value }));
  const submit = async event => {
    event.preventDefault();
    if (busyRef.current || done) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const response = await commanderFetch('/api/commander/kiosk/member-signup', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(staffHeader ? { 'x-staff-session': staffHeader } : {}) }, body: JSON.stringify({ venue_id: venueId, ...form }) });
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error(json.error?.message || (typeof json.error === 'string' ? json.error : 'Could Not Register. Please See The Desk.'));
      setDone(json.data); broadcastChange('members');
    } catch (err) { setError(err.message || 'Registration Was Not Confirmed. Please See The Desk Before Trying Again.'); }
    finally { busyRef.current = false; setBusy(false); }
  };
  if (done) return <section className="kiosk-created kiosk-outcome" aria-label="Account Created">
    <h2 className="reference-title created-companion">Account Created</h2>
    <div className="kiosk-outcome-strip kiosk-created-strip">
      <div className="kiosk-outcome-item kiosk-activation-state">
        <span aria-hidden="true" className="kiosk-outcome-icon kiosk-activation-icon" />
        <strong>{done.membership_payment_required ? 'Membership Payment Required' : 'Your Account Is Active'}</strong>
      </div>
      <div className="kiosk-outcome-item kiosk-print-state">
        <span aria-hidden="true" className="kiosk-outcome-icon kiosk-printer-icon" />
        <span role="status">{printStatus}</span>
        {cardImage && <img src={cardImage} alt="Your Player Card QR Code" />}
      </div>
    </div>
    <p className="kiosk-outcome-caption">
      {done.membership_payment_required ? 'Your Account Has Been Created. Please Complete Your Membership Payment At The Desk To Activate Your Membership.' : 'Your Player Account Is Ready To Use.'}
      <small>Player Number: {done.member.member_number}</small>
    </p>
    <SatinButton variant="primary" type="button" className="kiosk-outcome-done companion-face face-done" onClick={onClose}>Done</SatinButton>
  </section>;
  return <form onSubmit={submit} className="space-y-4">
    <h2 className="reference-title member-title font-bold text-center">New Member</h2>
    <fieldset disabled={!!done || busy} className="kiosk-signup-fields">
    {['first_name','last_name','phone','email'].map((key,index) => <label key={key} className="block"><span className="block mb-2">{['First Name','Last Name','Mobile Phone','Email (Optional)'][index]}</span><input placeholder={['First Name','Last Name','555-123-4567','name@email.com'][index]} value={form[key]} type={key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text'} onChange={set(key)} required={key !== 'email'} autoComplete="off" maxLength={key === 'email' ? 200 : key === 'phone' ? 24 : 60} /></label>)}
    <div className="kiosk-consents"><label className="flex gap-3 items-start"><input type="checkbox" checked={form.consent} onChange={set('consent')} required /><span>I Agree To The Room Rules And To Be Contacted About My Seat And Account At This Number Or Email.</span></label><label className="flex gap-3 items-start"><input type="checkbox" checked={form.promotions} onChange={set('promotions')} /><span>Send Me Optional Promotions</span></label></div>
    </fieldset>
    {error && <p role="alert" className="kiosk-message">{error}</p>}
    <SatinButton variant="primary" type="submit" disabled={!!done || busy || !form.consent} className="w-full py-5 text-xl">{busy ? 'Creating Account...' : 'Create Account'}</SatinButton>
  </form>;
}
