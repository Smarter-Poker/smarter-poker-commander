import { useState, useEffect, useRef } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { autoPrintMemberCard } from '../../../lib/commander/memberCardPrint';
import { useQrImage } from '../../../lib/commander/useQrImage';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { t } from '../../../lib/commander/i18n';
import { normalizePlayerLocale } from '@smarter-poker/commander-shared/lib/commander/playerApiContracts';
import { SatinButton } from '../shared/Satin';

export default function KioskSelfSignup({ venueId, staffHeader, venueName, locale = 'en', onClose }) {
  const safeLocale = normalizePlayerLocale(locale);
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
    autoPrintMemberCard(done.member, { venueName, format: '80mm', mode: 'auto', forceDirect: true }).then((result) => {
      if (!cancelled) {
        setPrintStatus(
          result.printed
            ? 'Your Player QR Card Was Sent To The Printer'
            : 'Your Account Was Created. The Card Could Not Print. Please See The Desk.',
        );
      }
    }).catch(() => {
      if (!cancelled) setPrintStatus('Your Account Was Created. The Card Could Not Print. Please See The Desk.');
    });
    return () => { cancelled = true; };
  }, [done, venueName]);

  const set = (key) => (event) =>
    setForm((current) => ({
      ...current,
      [key]: event.target.type === 'checkbox' ? event.target.checked : event.target.value,
    }));

  const submit = async (event) => {
    event.preventDefault();
    if (busyRef.current || done) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await commanderFetch('/api/commander/kiosk/member-signup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(staffHeader ? { 'x-staff-session': staffHeader } : {}),
        },
        body: JSON.stringify({ venue_id: venueId, preferred_locale: safeLocale, ...form }),
      });
      const json = await response.json();
      if (!response.ok || !json.success) {
        throw new Error(
          json.error?.message || (typeof json.error === 'string' ? json.error : 'Could Not Register. Please See The Desk.'),
        );
      }
      setDone(json.data);
      broadcastChange('members');
    } catch (err) {
      setError(err.message || 'Registration Was Not Confirmed. Please See The Desk Before Trying Again.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  if (done) {
    return (
      <section className="kiosk-created kiosk-outcome" aria-label="Account Created">
        <h2 className="reference-title created-companion">{t(safeLocale, 'accountCreated', 'Account Created')}</h2>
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
          {done.membership_payment_required
            ? 'Your Account Has Been Created. Please Complete Your Membership Payment At The Desk To Activate Your Membership.'
            : 'Your Player Account Is Ready To Use.'}
          <small>Player Number: {done.member.member_number}</small>
        </p>
        <SatinButton variant="primary" type="button" className="kiosk-outcome-done companion-face face-done" onClick={onClose}>
          {t(safeLocale, 'done', 'Done')}
        </SatinButton>
      </section>
    );
  }

  const fieldSpecs = [
    { key: 'first_name', label: safeLocale === 'en' ? 'First Name' : t(safeLocale, 'firstName', 'First Name'), placeholder: safeLocale === 'en' ? 'First Name' : t(safeLocale, 'firstName', 'First Name') },
    { key: 'last_name', label: safeLocale === 'en' ? 'Last Name' : t(safeLocale, 'lastName', 'Last Name'), placeholder: safeLocale === 'en' ? 'Last Name' : t(safeLocale, 'lastName', 'Last Name') },
    { key: 'phone', label: safeLocale === 'en' ? 'Mobile Phone' : t(safeLocale, 'mobilePhone', 'Mobile Phone'), placeholder: '555-123-4567' },
    { key: 'email', label: safeLocale === 'en' ? 'Email (Optional)' : t(safeLocale, 'emailOptional', 'Email (Optional)'), placeholder: 'name@email.com' },
  ];

  return (
    <form onSubmit={submit} className="space-y-4">
      <h2 className="reference-title member-title font-bold text-center">{t(safeLocale, 'newMember', 'New Member')}</h2>
      <fieldset disabled={!!done || busy} className="kiosk-signup-fields">
        {fieldSpecs.map((spec) => (
          <label key={spec.key} className="block">
            <span className="block mb-2">{spec.label}</span>
            <input
              placeholder={spec.placeholder}
              value={form[spec.key]}
              type={spec.key === 'email' ? 'email' : spec.key === 'phone' ? 'tel' : 'text'}
              onChange={set(spec.key)}
              required={spec.key !== 'email'}
              autoComplete="off"
              maxLength={spec.key === 'email' ? 200 : spec.key === 'phone' ? 24 : 60}
            />
          </label>
        ))}
        <div className="kiosk-consents">
          <label className="flex gap-3 items-start">
            <input type="checkbox" checked={form.consent} onChange={set('consent')} required />
            <span>{t(safeLocale, 'roomRulesConsent', 'I Agree To The Room Rules And To Be Contacted About My Seat And Account At This Number Or Email.')}</span>
          </label>
          <label className="flex gap-3 items-start">
            <input type="checkbox" checked={form.promotions} onChange={set('promotions')} />
            <span>{t(safeLocale, 'optionalPromotions', 'Send Me Optional Promotions')}</span>
          </label>
        </div>
      </fieldset>
      {error && <p role="alert" className="kiosk-message">{error}</p>}
      <SatinButton variant="primary" type="submit" disabled={!!done || busy || !form.consent} className="w-full py-5 text-xl">
        {busy ? t(safeLocale, 'creatingAccount', 'Creating Account...') : t(safeLocale, 'createAccount', 'Create Account')}
      </SatinButton>
    </form>
  );
}
