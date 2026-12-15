/**
 * Membership Plans page: Member Texts (2026-12-14, Phase 5). Room switch,
 * which texts, almost-next-tier gap, quiet hours and cooldown. Reads and
 * writes /api/commander/memberships/member-messages; managers edit.
 */
import { useCallback, useEffect, useState } from 'react';
import { MessageSquare } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson, extractErrorMessage } from '../../../lib/commander/apiShape';
import { DEFAULT_MEMBER_MESSAGE_SETTINGS } from '../../../lib/commander/memberMessageSettings';

const KINDS = [
  ['almost_next_tier', 'Almost Next Tier'],
  ['tier_up', 'Tier Up'],
  ['expiring', 'Membership Expiring'],
];
const SENT_LABELS = {
  tier_up: 'Tier Up', almost_next_tier: 'Almost Next Tier', expiry_7: '7 Days', expiry_3: '3 Days', expiry_1: '1 Day', expiry_grace: 'Grace',
};
const hourLabel = (h) => {
  const n = Number(h);
  const suffix = n < 12 ? 'AM' : 'PM';
  const base = n % 12 === 0 ? 12 : n % 12;
  return `${base} ${suffix}`;
};
const HOURS = Array.from({ length: 24 }, (_, h) => h);

export default function MemberMessagesSettings({ venueId }) {
  const [settings, setSettings] = useState({ ...DEFAULT_MEMBER_MESSAGE_SETTINGS });
  const [counts, setCounts] = useState(null);
  const [canEdit, setCanEdit] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    if (!venueId) return;
    try {
      const res = await commanderFetch(`/api/commander/memberships/member-messages?venue_id=${encodeURIComponent(venueId)}`, {});
      const json = await readJson(res);
      if (!res.ok) throw new Error(extractErrorMessage(json, 'Member Texts Unavailable'));
      const d = apiData(json) || {};
      setSettings({ ...DEFAULT_MEMBER_MESSAGE_SETTINGS, ...(d.settings || {}) });
      setCounts(d.last_7_days || null);
      setCanEdit(d.can_edit === true);
      setDirty(false);
      setError('');
    } catch (e) {
      setError(e.message || 'Member Texts Unavailable');
    }
  }, [venueId]);

  useEffect(() => { load(); }, [load]);

  const update = (patch) => { setSettings((s) => ({ ...s, ...patch })); setDirty(true); setSaved(false); };

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await commanderFetch('/api/commander/memberships/member-messages', {
        method: 'POST', body: JSON.stringify({ venue_id: venueId, settings }),
      });
      const json = await readJson(res);
      if (!res.ok) throw new Error(extractErrorMessage(json, 'Not Saved'));
      await load();
      setSaved(true);
    } catch (e) {
      setError(e.message || 'Not Saved');
    } finally {
      setBusy(false);
    }
  };

  const locked = !canEdit || busy;
  const sentTotal = counts ? Object.values(counts.sent || {}).reduce((n, v) => n + Number(v || 0), 0) : 0;

  return (
    <SatinPanel className="p-4 space-y-3" data-testid="member-messages-settings">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-2 text-base font-bold text-[#F2F7FF]">
          <MessageSquare className="w-4 h-4" aria-hidden="true" /> Member Texts
        </h2>
        <SatinChip
          className="ml-auto min-h-[44px]"
          selected={settings.enabled}
          disabled={locked}
          onClick={() => update({ enabled: !settings.enabled })}
          data-testid="member-messages-enabled"
        >
          {settings.enabled ? 'On' : 'Off'}
        </SatinChip>
      </div>

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Texts To Send">
        {KINDS.map(([k, label]) => (
          <SatinChip key={k} className="min-h-[44px]" selected={settings[k]} disabled={locked} onClick={() => update({ [k]: !settings[k] })}>
            {label}
          </SatinChip>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <label className="text-xs font-semibold text-[#BDD0E2]">Almost Next Tier (Hours)
          <input type="number" min="0.5" max="10" step="0.5" inputMode="decimal" disabled={locked}
            value={settings.near_tier_hours}
            onChange={(e) => update({ near_tier_hours: e.target.value === '' ? '' : Number(e.target.value) })}
            className="mt-1 w-full min-h-[44px] rounded-lg px-3 text-sm text-[#F2F7FF]" />
        </label>
        <label className="text-xs font-semibold text-[#BDD0E2]">Quiet From
          <select disabled={locked} value={settings.quiet_start} onChange={(e) => update({ quiet_start: Number(e.target.value) })}
            className="mt-1 w-full min-h-[44px] rounded-lg px-3 text-sm text-[#F2F7FF]">
            {HOURS.map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold text-[#BDD0E2]">Quiet Until
          <select disabled={locked} value={settings.quiet_end} onChange={(e) => update({ quiet_end: Number(e.target.value) })}
            className="mt-1 w-full min-h-[44px] rounded-lg px-3 text-sm text-[#F2F7FF]">
            {HOURS.map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold text-[#BDD0E2]">One Text Per (Hours)
          <input type="number" min="1" max="168" step="1" inputMode="numeric" disabled={locked}
            value={settings.cooldown_hours}
            onChange={(e) => update({ cooldown_hours: e.target.value === '' ? '' : Number(e.target.value) })}
            className="mt-1 w-full min-h-[44px] rounded-lg px-3 text-sm text-[#F2F7FF]" />
        </label>
      </div>

      {counts && (
        <p className="text-xs text-[#BDD0E2]" data-testid="member-messages-counts">
          Last 7 Days: {sentTotal} Sent
          {sentTotal > 0 ? ` (${Object.entries(counts.sent || {}).filter(([, v]) => v > 0).map(([k, v]) => `${SENT_LABELS[k] || k} ${v}`).join(', ')})` : ''}
          {counts.not_sent > 0 ? ` · ${counts.not_sent} Not Sent` : ''}
        </p>
      )}

      {error && <p role="alert" className="text-xs font-semibold text-[#FCA5A5]">{error}</p>}
      {canEdit && (
        <div className="flex items-center gap-2">
          {saved && !dirty && <span role="status" className="text-xs text-[#BDD0E2]">Saved</span>}
          <SatinButton variant="primary" size="lg" className="ml-auto" disabled={!dirty || busy} onClick={save}>
            Save Member Texts
          </SatinButton>
        </div>
      )}
    </SatinPanel>
  );
}
