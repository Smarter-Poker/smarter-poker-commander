/**
 * Cashier FinCEN Title 31 Radar Banner (Phase 2 — Item #2)
 *
 * Lightweight post-mount banner inside `/commander/cashier` displaying active
 * 24-hour CTR ($10,000+) and Structuring ($8,000+) alert counts with a 1-tap
 * link to `/commander/reports/loss-prevention`.
 */
import { useState, useEffect } from 'react';
import { useRouter } from 'next/router';
import { ShieldAlert, ArrowRight } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { hasRole, MANAGER_ROLES } from '../../../lib/commander/roleGuard';
import { getStaffData } from '../../../lib/commander/clientAuth';

export default function CashierTitle31RadarBanner({ venueId, fallbackAlertCount = 0 }) {
  const router = useRouter();
  const [counts, setCounts] = useState({ ctr: 0, structuring: 0, loaded: false });

  useEffect(() => {
    if (!venueId || String(venueId) === 'practice') return undefined;
    const staff = getStaffData();
    if (!hasRole(staff, MANAGER_ROLES)) return undefined;

    let cancelled = false;
    const ctrl = new AbortController();
    commanderFetch(`/api/commander/reports/loss-prevention?venue_id=${encodeURIComponent(venueId)}&days=1&format=json`, {
      signal: ctrl.signal,
    })
      .then((res) => (res.ok ? readJson(res) : null))
      .then((json) => {
        if (cancelled || !json?.success) return;
        const fincen = asObject(apiData(json).fincen_title31);
        setCounts({
          ctr: asNumber(fincen.ctr_required_count, 0),
          structuring: asNumber(fincen.structuring_watch_count, 0),
          loaded: true,
        });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [venueId]);

  const totalAlerts = counts.loaded ? (counts.ctr + counts.structuring) : asNumber(fallbackAlertCount, 0);
  if (totalAlerts <= 0 && !counts.loaded) return null;

  return (
    <SatinPanel
      depth="inset"
      data-testid="cashier-title31-radar-banner"
      className="mt-3 p-3 flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex items-center gap-2.5 text-xs">
        <ShieldAlert className={`w-4 h-4 shrink-0 ${totalAlerts > 0 ? 'text-[#EF4444]' : 'text-[#0C55C0]'}`} />
        <div>
          <span className="font-bold text-[#F2F7FF]">FinCEN Title 31 Radar</span>
          <span className="text-[#BDD0E2] ml-2">
            {counts.loaded
              ? `${counts.ctr} CTR Required · ${counts.structuring} Structuring Watch`
              : `${totalAlerts} Compliance Alert(s)`}
          </span>
        </div>
      </div>
      <SatinButton
        variant="secondary"
        size="sm"
        onClick={() => {
          if (!window.__cashierPractice?.outside()) {
            router.push('/commander/reports/loss-prevention');
          }
        }}
        className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
      >
        Open Loss-Prevention Radar
        <ArrowRight className="w-3.5 h-3.5" />
      </SatinButton>
    </SatinPanel>
  );
}
