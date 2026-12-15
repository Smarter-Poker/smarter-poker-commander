/**
 * Host Alerts bar (Phase 4, 2026-12-14). Mounted beside the global Floor Call
 * bar in CommanderLayout and on the Waitlist Desk. Shows today's open VIP
 * arrival and tier-up alerts to Floor, Brush and Host staff with the player's
 * name, tier and the perks that apply; Acknowledge clears it in every screen.
 *
 * Refreshes when members change (a check-in writes the member row) and every
 * 20 seconds while the page is visible. Renders nothing for other roles,
 * when there is nothing open, or when the room has no rewards program.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Crown, Check } from 'lucide-react';
import { getStaffData } from '../../../lib/commander/clientAuth';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useCommanderSync, broadcastChange } from '../../../lib/commander/useCommanderSync';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { SatinButton, SatinPanel } from './Satin';
import EarnedTierBadge from './EarnedTierBadge';

const HOST_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor', 'brush'];
const POLL_MS = 20000;
const SHOWN = 3;

export function hostAlertHeadline(alert) {
  const tier = alert?.tier_label || alert?.tier || 'VIP';
  return alert?.kind === 'tier_up' ? `Reached ${tier}` : `${tier} Arrival`;
}

export default function HostAlertsBar({ venueId: propVenueId = null }) {
  const [staff, setStaff] = useState(null);
  const [alerts, setAlerts] = useState([]);
  const [busyId, setBusyId] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const stopped = useRef(false);

  useEffect(() => { setStaff(getStaffData()); }, []);
  const role = String(staff?.role || '').toLowerCase();
  const venueId = propVenueId || staff?.venue_id || null;
  const allowed = Boolean(venueId) && HOST_ROLES.includes(role);

  const load = useCallback(async () => {
    if (!allowed || stopped.current) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    try {
      const res = await commanderFetch(`/api/commander/members/host-alerts?venue_id=${encodeURIComponent(venueId)}`);
      if (res?.status === 403) { stopped.current = true; setAlerts([]); return; }
      if (!res?.ok) return;
      const data = apiData(await readJson(res));
      setAlerts(Array.isArray(data?.alerts) ? data.alerts : []);
    } catch { /* keep the last list until the next refresh */ }
  }, [allowed, venueId]);

  useCommanderSync(allowed ? venueId : null, load, { entities: ['members'] });

  useEffect(() => {
    if (!allowed) return undefined;
    load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [allowed, load]);

  const acknowledge = async (alert) => {
    if (busyId) return;
    setBusyId(alert.id);
    try {
      const res = await commanderFetch('/api/commander/members/host-alerts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, id: alert.id }),
      });
      if (res?.ok) {
        setAlerts((prev) => prev.filter((a) => a.id !== alert.id));
        broadcastChange('members');
      }
    } catch { /* the next refresh shows the true state */ } finally {
      setBusyId(null);
    }
  };

  if (!allowed || alerts.length === 0) return null;
  const visible = showAll ? alerts : alerts.slice(0, SHOWN);

  return (
    <SatinPanel
      as="section"
      depth="raised"
      role="status"
      aria-live="polite"
      aria-label="Host Alerts"
      data-host-alerts="true"
      className="no-print"
      style={{ margin: '8px auto', maxWidth: 1600, width: 'calc(100% - 16px)', padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}
    >
      {visible.map((alert) => {
        const badge = { tier: alert.tier, label: alert.tier_label || alert.tier, color: alert.tier_color, sister: Boolean(alert.sister_venue_id) };
        const perks = Array.isArray(alert.perks) ? alert.perks : [];
        return (
          <SatinPanel
            key={alert.id}
            as="div"
            depth="row"
            data-host-alert-kind={alert.kind}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, padding: '6px 8px' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0, flex: '1 1 220px' }}>
              <Crown size={18} color="#F2F7FF" aria-hidden="true" />
              <strong style={{ color: '#F2F7FF', fontSize: 15 }}>{alert.member_name || 'Member'}</strong>
              <EarnedTierBadge badge={badge} fontSize={11} maxWidth={140} />
              <span style={{ color: '#BDD0E2', fontSize: 13, fontWeight: 700 }}>{hostAlertHeadline(alert)}</span>
              {perks.length > 0 && (
                <span style={{ color: '#F2F7FF', fontSize: 13 }}>{perks.join(' · ')}</span>
              )}
            </div>
            <SatinButton
              size="lg"
              variant="secondary"
              disabled={busyId === alert.id}
              onClick={() => acknowledge(alert)}
              aria-label={`Acknowledge Host Alert For ${alert.member_name || 'Member'}`}
              style={{ gap: 6, padding: '0 14px', fontWeight: 800 }}
            >
              <Check size={16} aria-hidden="true" />
              {busyId === alert.id ? 'Saving...' : 'Acknowledge'}
            </SatinButton>
          </SatinPanel>
        );
      })}
      {alerts.length > SHOWN && (
        <SatinButton size="lg" variant="ghost" onClick={() => setShowAll((v) => !v)} style={{ alignSelf: 'flex-start', padding: '0 14px' }}>
          {showAll ? 'Show Fewer' : `Show ${alerts.length - SHOWN} More`}
        </SatinButton>
      )}
    </SatinPanel>
  );
}
