/**
 * Outstanding Cage Marker / Credit-Line Cash-Out Intercept Banner (P4-11)
 *
 * Lazy-loaded inside `/commander/cashier` whenever a patron is selected.
 * Alerts the cashier before chip redemption if the patron holds open or overdue
 * house markers and provides a 1-tap jump to settle in `Vault & Markers`.
 */
import { useEffect, useState } from 'react';
import { AlertTriangle, Vault } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

function formatUsd(amount) {
  const n = asNumber(amount, 0);
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function MarkerCashoutInterceptBanner({
  venueId,
  selectedPlayer,
  onOpenVaultMarkers,
}) {
  const [intercept, setIntercept] = useState(null);

  const memberId = selectedPlayer?.member_id || selectedPlayer?.id || '';
  const playerName = selectedPlayer?.player_name || selectedPlayer?.name || '';

  useEffect(() => {
    if (!venueId || String(venueId) === 'practice' || (!memberId && !playerName)) {
      setIntercept(null);
      return undefined;
    }

    let cancelled = false;
    const ctrl = new AbortController();
    const qs = new URLSearchParams({ venue_id: String(venueId) });
    if (memberId) qs.set('member_id', String(memberId));
    if (playerName) qs.set('player_name', String(playerName));

    commanderFetch(`/api/commander/cashier/marker-intercept-check?${qs.toString()}`, {
      signal: ctrl.signal,
    })
      .then((res) => (res.ok ? readJson(res) : null))
      .then((json) => {
        if (cancelled || !json?.success) return;
        const payload = asObject(apiData(json));
        if (asNumber(payload.outstanding_usd, 0) > 0) {
          setIntercept(payload);
        } else {
          setIntercept(null);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [venueId, memberId, playerName]);

  if (!intercept || asNumber(intercept.outstanding_usd, 0) <= 0) {
    return null;
  }

  const openCount = asNumber(intercept.open_markers_count, 0);
  const overdueCount = asNumber(intercept.overdue_markers_count, 0);
  const outstandingUsd = asNumber(intercept.outstanding_usd, 0);

  return (
    <SatinPanel
      depth="inset"
      role="alert"
      data-testid="marker-cashout-intercept-banner"
      className="mt-3 p-3.5 border border-[#EF4444] flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex items-start gap-2.5 text-xs min-w-0">
        <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-0.5 min-w-0">
          <div className="font-bold text-[#F2F7FF]">
            Open House Marker Intercept · {formatUsd(outstandingUsd)} Outstanding
          </div>
          <div className="text-[#BDD0E2]">
            {openCount} Open Marker{openCount === 1 ? '' : 's'}
            {overdueCount > 0 ? ` (${overdueCount} Overdue)` : ''}
            {' · '}Chip Cash-Out Requires Marker Offset Or Verified Manager Override
          </div>
        </div>
      </div>

      {typeof onOpenVaultMarkers === 'function' && (
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={onOpenVaultMarkers}
          data-testid="marker-intercept-open-vault-btn"
          className="min-h-[44px] px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
        >
          <Vault className="w-4 h-4" aria-hidden="true" />
          Settle In Vault &amp; Markers
        </SatinButton>
      )}
    </SatinPanel>
  );
}
