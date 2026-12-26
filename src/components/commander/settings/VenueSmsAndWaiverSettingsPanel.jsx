/**
 * Venue Club Code, Twilio Number & Kiosk Waiver Bylaws Governance Panel (Phase 2 — Item #3)
 *
 * Lazy-loaded inside `pages/commander/settings.js` using SatinPanel / SatinButton only.
 * Persists `club_code`, `twilio_phone_number`, `required_waiver_version`, and
 * `club_bylaws_text` via `PUT /api/commander/settings`.
 */
import { useState, useEffect } from 'react';
import { FileText, Check, Loader2 } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';

export default function VenueSmsAndWaiverSettingsPanel({
  initialData = null,
  controlsDisabled = false,
  onLocalSave = null,
}) {
  const [clubCode, setClubCode] = useState('');
  const [twilioPhone, setTwilioPhone] = useState('');
  const [waiverVersion, setWaiverVersion] = useState('');
  const [bylawsText, setBylawsText] = useState('');
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!initialData || typeof initialData !== 'object') return;
    setClubCode(initialData.club_code || '');
    setTwilioPhone(initialData.twilio_phone_number || '');
    setWaiverVersion(initialData.required_waiver_version || '');
    setBylawsText(initialData.club_bylaws_text || '');
  }, [
    initialData?.club_code,
    initialData?.twilio_phone_number,
    initialData?.required_waiver_version,
    initialData?.club_bylaws_text,
  ]);

  const handleSave = async () => {
    if (controlsDisabled || saving) return;
    setSaving(true);
    setStatusMsg('');
    setErrorMsg('');
    try {
      onLocalSave?.();
      const res = await commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          club_code: clubCode.trim() ? clubCode.trim().toUpperCase() : null,
          twilio_phone_number: twilioPhone.trim() || null,
          required_waiver_version: waiverVersion.trim() || null,
          club_bylaws_text: bylawsText.trim() ? bylawsText : null,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Club Code & Waiver Settings'));
        return;
      }
      const saved = apiData(json);
      setClubCode(saved.club_code || '');
      setTwilioPhone(saved.twilio_phone_number || '');
      setWaiverVersion(saved.required_waiver_version || '');
      setBylawsText(saved.club_bylaws_text || '');
      broadcastChange('settings');
      setStatusMsg('Club Code, Dedicated SMS Number, And Waiver Governance Saved.');
    } catch {
      setErrorMsg('Network Error Saving Waiver & SMS Settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SatinPanel
      as="section"
      depth="raised"
      data-testid="venue-sms-waiver-settings-panel"
      className="p-4 space-y-4"
    >
      <div className="flex items-start justify-between gap-3 border-b border-[#1E3A5F] pb-3">
        <div>
          <h2 className="font-semibold text-[#F2F7FF] flex items-center gap-2">
            <FileText className="w-4 h-4 text-[#0C55C0]" />
            Club Code, Dedicated SMS &amp; Kiosk Waiver Governance
          </h2>
          <p className="text-xs text-[#BDD0E2]">
            Increment Required Waiver Version Whenever Club Bylaws Change To Prompt Automatic Kiosk Re-Signing.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label htmlFor="settings-club-code" className="block text-xs text-[#BDD0E2] mb-1">
            Club Code (2-16 Uppercase Chars)
          </label>
          <input
            id="settings-club-code"
            type="text"
            maxLength={16}
            value={clubCode}
            disabled={controlsDisabled}
            onChange={(e) => setClubCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16))}
            placeholder="LODGEATX"
            className="cmd-input w-full text-sm font-mono uppercase disabled:opacity-50"
          />
        </div>
        <div>
          <label htmlFor="settings-twilio-phone" className="block text-xs text-[#BDD0E2] mb-1">
            Dedicated Twilio SMS Number
          </label>
          <input
            id="settings-twilio-phone"
            type="tel"
            maxLength={20}
            value={twilioPhone}
            disabled={controlsDisabled}
            onChange={(e) => setTwilioPhone(e.target.value)}
            placeholder="+15125550199"
            className="cmd-input w-full text-sm font-mono disabled:opacity-50"
          />
        </div>
        <div>
          <label htmlFor="settings-waiver-version" className="block text-xs text-[#BDD0E2] mb-1">
            Required Waiver Version
          </label>
          <input
            id="settings-waiver-version"
            type="text"
            maxLength={32}
            value={waiverVersion}
            disabled={controlsDisabled}
            onChange={(e) => setWaiverVersion(e.target.value.slice(0, 32))}
            placeholder="v2.0"
            className="cmd-input w-full text-sm font-mono disabled:opacity-50"
          />
        </div>
      </div>

      <div>
        <label htmlFor="settings-club-bylaws-text" className="block text-xs text-[#BDD0E2] mb-1">
          Club Bylaws &amp; Member Waiver Text ({bylawsText.length.toLocaleString('en-US')} / 20,000)
        </label>
        <textarea
          id="settings-club-bylaws-text"
          rows={5}
          maxLength={20000}
          value={bylawsText}
          disabled={controlsDisabled}
          onChange={(e) => setBylawsText(e.target.value.slice(0, 20000))}
          placeholder="Enter Official Club Membership Bylaws, House Liability Release, And Conduct Agreement..."
          className="cmd-input w-full text-sm disabled:opacity-50"
        />
      </div>

      {errorMsg && (
        <p role="alert" className="text-xs font-semibold text-[#EF4444]">
          {errorMsg}
        </p>
      )}
      {statusMsg && (
        <p role="status" className="text-xs font-semibold text-[#F2F7FF]">
          {statusMsg}
        </p>
      )}

      <div className="flex justify-end">
        <SatinButton
          variant="primary"
          size="sm"
          disabled={controlsDisabled || saving}
          onClick={handleSave}
          className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
          {saving ? 'Saving Waiver Settings...' : 'Save SMS & Waiver Governance'}
        </SatinButton>
      </div>
    </SatinPanel>
  );
}
