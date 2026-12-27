/**
 * Kiosk Bylaws & Waiver Re-Sign Gate Panel (Phase 2 - Item #3 / Phase 4 P4-13)
 *
 * Prompts a patron checking in or joining the waitlist at `/commander/kiosk`
 * to review `club_bylaws_text` and sign whenever the venue's
 * `required_waiver_version` exceeds `member.signed_waiver_version`.
 * Built exclusively with `SatinPanel` and `SatinButton` (zero raw HTML button elements).
 *
 * Rule 0: Zero em-dashes or en-dashes anywhere.
 */
import { useState } from 'react';
import { FileCheck2, AlertTriangle, Loader2 } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { t } from '../../../lib/commander/i18n';
import {
  normalizePlayerLocale,
  tPlayer,
} from '@smarter-poker/commander-shared/lib/commander/playerApiContracts';

export default function KioskWaiverResignPanel({
  venueId,
  staffHeader = '',
  member,
  rawCode = '',
  requiredVersion = 'v1',
  bylawsText = '',
  locale = undefined,
  preferredLocale = 'en',
  onSigned,
  onCancel,
}) {
  const [accepted, setAccepted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const normalizedLocale = normalizePlayerLocale(locale || preferredLocale || 'en');

  const fullName = member?.name || `${member?.first_name || ''} ${member?.last_name || ''}`.trim() || 'Member';

  const handleSign = async () => {
    if (!accepted || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const headers = {
        'Content-Type': 'application/json',
        ...(staffHeader ? { 'x-staff-session': staffHeader } : {}),
      };
      const res = await commanderFetch('/api/commander/kiosk/waiver-sign', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          venue_id: venueId,
          member_id: member?.id || undefined,
          qr_code: rawCode || member?.qr_code || undefined,
          waiver_version: requiredVersion,
          preferred_locale: normalizedLocale,
          accepted: true,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = json?.code === 'PAYMENT_HOLD_ACTIVE'
          ? 'Your Membership Has An Active Payment Hold. Please See The Front Desk.'
          : (typeof json?.error === 'string' ? json.error : (json?.error?.message || 'Could Not Record Waiver Signature.'));
        setError(msg);
        return;
      }
      onSigned?.(apiData(json));
    } catch {
      setError('Network Error While Recording Waiver Signature. Please Try Again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SatinPanel
      depth="raised"
      data-testid="kiosk-waiver-resign-panel"
      className="w-full max-w-lg mx-auto p-5 space-y-4 text-left"
    >
      <div className="flex items-start gap-3">
        <FileCheck2 className="w-7 h-7 text-[#0C55C0] shrink-0 mt-0.5" />
        <div>
          <h2 className="text-xl font-extrabold text-[#F2F7FF]">
            {normalizedLocale === 'en'
              ? 'Updated Club Bylaws & Waiver'
              : tPlayer('waiver_title', normalizedLocale)}
          </h2>
          <p className="text-xs text-[#BDD0E2]">
            {t(normalizedLocale, 'welcome', 'Welcome')}, <strong className="text-[#F2F7FF]">{fullName}</strong>.{' '}
            {tPlayer('waiver_version_label', normalizedLocale)}:{' '}
            <strong className="text-[#F2F7FF] font-mono">{requiredVersion}</strong>
          </p>
        </div>
      </div>

      <SatinPanel
        depth="inset"
        className="p-4 max-h-60 overflow-y-auto text-xs leading-relaxed text-[#F2F7FF] whitespace-pre-wrap"
      >
        {bylawsText && bylawsText.trim()
          ? bylawsText
          : 'By Checking In And Participating At This Private Poker Club, I Agree To Abide By All Posted Club Bylaws, House Rules, Responsible Gaming Policies, And Dispute Resolution Procedures.'}
      </SatinPanel>

      <label className="flex items-start gap-3 p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] cursor-pointer">
        <input
          type="checkbox"
          checked={accepted}
          onChange={(e) => setAccepted(e.target.checked)}
          data-testid="kiosk-waiver-accept-checkbox"
          className="mt-0.5 w-5 h-5 accent-[#0C55C0]"
        />
        <span className="text-xs font-semibold text-[#F2F7FF]">
          {normalizedLocale === 'en'
            ? `I Have Read And Agree To The Club Bylaws & Member Waiver (${requiredVersion}).`
            : `${tPlayer('waiver_accept', normalizedLocale)} (${requiredVersion})`}
        </span>
      </label>

      {error && (
        <div role="alert" className="p-3 rounded-xl bg-[#0D192E] border border-[#EF4444] text-xs font-semibold text-[#EF4444] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex gap-2.5 pt-1">
        <SatinButton
          variant="secondary"
          size="md"
          disabled={submitting}
          onClick={onCancel}
          className="flex-1 min-h-[48px] text-sm font-semibold"
        >
          {t(normalizedLocale, 'cancel', 'Cancel')}
        </SatinButton>
        <SatinButton
          variant="primary"
          size="md"
          disabled={!accepted || submitting}
          onClick={handleSign}
          data-testid="kiosk-waiver-submit-btn"
          className="flex-1 min-h-[48px] text-sm font-bold flex items-center justify-center gap-2"
        >
          {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileCheck2 className="w-4 h-4" />}
          {submitting
            ? t(normalizedLocale, 'calculating', 'Signing...')
            : (normalizedLocale === 'en' ? 'Accept & Continue' : tPlayer('waiver_accept', normalizedLocale))}
        </SatinButton>
      </div>
    </SatinPanel>
  );
}
