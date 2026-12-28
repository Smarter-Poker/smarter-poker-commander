/**
 * Automated Shift-Handoff Live Hazard & Custody Pre-Fill Checklist (Phase 5 - P5-09)
 *
 * Fetches 5 live outgoing-shift safety & custody feeds in parallel via commanderFetch:
 *  1. Active Silent Duress & Security Floor Calls (/api/commander/floor-calls?status=pending)
 *  2. Active Cashier Financial Holds (/api/commander/cashier/financial-holds?status=active)
 *  3. Sealed Unclaimed Chip Custody Bags (/api/commander/custody/abandoned-chip-bags?status=sealed_in_vault)
 *  4. <10-Day FinCEN SAR Deadlines (/api/commander/compliance/sar-vault - aggregate count only, zero subject PII)
 *  5. <20% Low-Battery Table Tablets (/api/commander/dealer/device-token)
 */
import { useState, useEffect, useCallback } from 'react';
import {
  ShieldAlert,
  Lock,
  Briefcase,
  FileWarning,
  BatteryLow,
  RefreshCw,
  ClipboardPlus,
  Loader2,
} from 'lucide-react';
import { SatinBadge, SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';

function isSecurityOrDuressCall(call) {
  const reason = String(call?.reason || '').toLowerCase();
  const priority = String(call?.priority || '').toLowerCase();
  return (
    priority === 'urgent'
    || reason.includes('duress')
    || reason.includes('security')
    || reason.includes('dispute')
    || reason.includes('emergency')
  );
}

export function formatCustodySummaryLines(snapshot) {
  if (!snapshot) return [];
  const lines = [
    '[Outgoing Shift Safety & Custody Verification]',
    `- Pending Security / Duress Floor Calls: ${snapshot.duressCallsCount} (${snapshot.totalPendingCalls} Total Pending Calls)`,
    `- Active Cashier Financial Holds: ${snapshot.holdsRestricted ? 'Cage Role Restricted' : snapshot.activeHoldsCount}`,
    `- Sealed Unclaimed Chip Custody Bags: ${snapshot.bagsRestricted ? 'Custody Role Restricted' : `${snapshot.sealedBagsCount} ($${(snapshot.sealedBagsCents / 100).toFixed(2)} Held)`}`,
    `- FinCEN Compliance Filing Deadlines (<10d): ${snapshot.sarRestricted ? 'Compliance Officer Vault Restricted' : snapshot.sarDueSoonCount}`,
    `- Low-Battery Table Tablets (<20%): ${snapshot.lowBatteryCount}${snapshot.lowBatteryTables.length > 0 ? ` (Tables ${snapshot.lowBatteryTables.join(', ')})` : ''}`,
  ];
  return lines;
}

export default function ShiftSafetyCustodyChecklist({
  venueId,
  onAppendSummary,
}) {
  const [loading, setLoading] = useState(true);
  const [snapshot, setSnapshot] = useState(null);

  const loadHazards = useCallback(async (signal) => {
    if (!venueId) return;
    setLoading(true);
    const opts = signal instanceof AbortSignal ? { signal } : {};
    const qVenue = encodeURIComponent(venueId);

    const safeRead = async (url) => {
      try {
        const res = await commanderFetch(url, opts);
        const json = await readJson(res);
        return { status: res.status, ok: res.ok && json?.success !== false, data: apiData(json), raw: json };
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        return { status: 0, ok: false, data: null, raw: null };
      }
    };

    try {
      const [callsRes, holdsRes, bagsRes, sarRes, fleetRes] = await Promise.all([
        safeRead(`/api/commander/floor-calls?venue_id=${qVenue}&status=pending`),
        safeRead(`/api/commander/cashier/financial-holds?venue_id=${qVenue}&status=active`),
        safeRead(`/api/commander/custody/abandoned-chip-bags?venue_id=${qVenue}&status=sealed_in_vault`),
        safeRead(`/api/commander/compliance/sar-vault?venue_id=${qVenue}`),
        safeRead(`/api/commander/dealer/device-token?venue_id=${qVenue}`),
      ]);

      if (signal?.aborted) return;

      const callRows = asArray(callsRes.raw?.data ?? callsRes.data);
      const duressCalls = callRows.filter(isSecurityOrDuressCall);

      const holdRows = asArray(holdsRes.data?.holds);
      const activeHoldsCount = holdsRes.ok
        ? Number(holdsRes.data?.active_count ?? holdRows.length)
        : 0;

      const bagRows = asArray(bagsRes.data?.bags);
      const sealedBagsCount = bagsRes.ok
        ? Number(bagsRes.data?.summary?.sealed_in_vault_count ?? bagRows.length)
        : 0;
      const sealedBagsCents = bagsRes.ok
        ? Number(
            bagsRes.data?.summary?.sealed_total_cents
              ?? bagRows.reduce((sum, b) => sum + (Number(b?.amount_cents) || 0), 0),
          )
        : 0;

      const sarCases = asArray(sarRes.data?.cases);
      const sarDueSoonCount = sarRes.ok
        ? sarCases.filter((c) => {
            const st = String(c?.status || '').toLowerCase();
            if (st === 'filed' || st === 'closed_no_sar') return false;
            const days = Number(c?.days_remaining);
            return Boolean(c?.overdue || c?.due_soon || (Number.isFinite(days) && days <= 10));
          }).length
        : 0;

      const devices = asArray(fleetRes.data?.devices);
      const lowBatteryDevices = devices.filter((dev) => {
        const pct = dev?.telemetry?.battery_pct;
        const charging = dev?.telemetry?.battery_charging;
        return Boolean(
          dev?.low_battery === true
          || (typeof pct === 'number' && Number.isFinite(pct) && pct < 20 && charging !== true),
        );
      });
      const lowBatteryTables = [...new Set(
        lowBatteryDevices
          .map((d) => Number(d?.table_number))
          .filter((n) => Number.isInteger(n) && n > 0),
      )].sort((a, b) => a - b);

      setSnapshot({
        duressCallsCount: duressCalls.length,
        totalPendingCalls: callRows.length,
        activeHoldsCount,
        holdsRestricted: holdsRes.status === 403,
        sealedBagsCount,
        sealedBagsCents,
        bagsRestricted: bagsRes.status === 403,
        sarDueSoonCount,
        sarRestricted: sarRes.status === 403,
        lowBatteryCount: lowBatteryDevices.length,
        lowBatteryTables,
      });
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[ShiftSafetyCustodyChecklist] hazard fetch warning:', err?.message || err);
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    loadHazards(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, loadHazards]);

  const handleAppend = () => {
    if (!snapshot) return;
    const summaryText = formatCustodySummaryLines(snapshot).join('\n');
    onAppendSummary?.(summaryText, snapshot);
  };

  const tiles = [
    {
      key: 'duress',
      label: 'Security & Duress Calls',
      value: snapshot ? snapshot.duressCallsCount : '--',
      sub: snapshot ? `${snapshot.totalPendingCalls} Total Pending` : 'Checking...',
      alert: Boolean(snapshot && snapshot.duressCallsCount > 0),
      Icon: ShieldAlert,
    },
    {
      key: 'holds',
      label: 'Active Financial Holds',
      value: snapshot ? (snapshot.holdsRestricted ? 'Cage Only' : snapshot.activeHoldsCount) : '--',
      sub: 'Cashier Marker & NSF Holds',
      alert: Boolean(snapshot && !snapshot.holdsRestricted && snapshot.activeHoldsCount > 0),
      Icon: Lock,
    },
    {
      key: 'bags',
      label: 'Unclaimed Chip Bags',
      value: snapshot ? (snapshot.bagsRestricted ? 'Cage Only' : snapshot.sealedBagsCount) : '--',
      sub: snapshot && !snapshot.bagsRestricted
        ? `$${(snapshot.sealedBagsCents / 100).toFixed(2)} Sealed In Vault`
        : 'Sealed Vault Custody',
      alert: Boolean(snapshot && !snapshot.bagsRestricted && snapshot.sealedBagsCount > 0),
      Icon: Briefcase,
    },
    {
      key: 'sar',
      label: 'FinCEN Deadlines (<10d)',
      value: snapshot ? (snapshot.sarRestricted ? 'Restricted' : snapshot.sarDueSoonCount) : '--',
      sub: '30-Day Statutory Window',
      alert: Boolean(snapshot && !snapshot.sarRestricted && snapshot.sarDueSoonCount > 0),
      Icon: FileWarning,
    },
    {
      key: 'tablets',
      label: 'Low-Battery Tablets (<20%)',
      value: snapshot ? snapshot.lowBatteryCount : '--',
      sub: snapshot && snapshot.lowBatteryTables.length > 0
        ? `Tables ${snapshot.lowBatteryTables.join(', ')}`
        : 'All Paired Tablets Healthy',
      alert: Boolean(snapshot && snapshot.lowBatteryCount > 0),
      Icon: BatteryLow,
    },
  ];

  return (
    <SatinPanel
      as="section"
      depth="raised"
      aria-label="Shift Safety And Custody Checklist"
      data-testid="shift-safety-custody-checklist"
      className="rounded-xl p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <ShieldAlert className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            Outgoing Shift Safety &amp; Custody Verification
          </h3>
          {snapshot && (
            <SatinBadge
              tone={tiles.some((t) => t.alert) ? 'danger' : 'default'}
              className="text-[11px] font-bold px-2.5 py-0.5"
            >
              {tiles.some((t) => t.alert) ? 'Action Items Active' : 'All Clear'}
            </SatinBadge>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={() => loadHazards()}
            aria-label="Refresh Safety And Custody Counts"
            className="min-h-[44px] min-w-[44px] p-2 justify-center"
          >
            {loading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            )}
          </SatinButton>
          <SatinButton
            variant="primary"
            size="sm"
            disabled={loading || !snapshot}
            onClick={handleAppend}
            data-testid="append-custody-summary-btn"
            className="min-h-[44px] px-3 gap-1.5 text-xs font-bold"
          >
            <ClipboardPlus className="w-3.5 h-3.5" aria-hidden="true" />
            Append Custody Summary To Handoff Notes
          </SatinButton>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
        {tiles.map(({ key, label, value, sub, alert, Icon }) => (
          <SatinPanel
            key={key}
            depth="inset"
            data-testid={`shift-custody-tile-${key}`}
            className={`rounded-lg p-3 space-y-1 ${alert ? 'border border-[#EF4444]/60' : ''}`}
          >
            <div className="flex items-center justify-between gap-1.5">
              <span className="text-[11px] font-semibold text-[#BDD0E2]">{label}</span>
              <Icon className={`w-3.5 h-3.5 shrink-0 ${alert ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`} aria-hidden="true" />
            </div>
            <div className={`text-lg font-bold ${alert ? 'text-[#FCA5A5]' : 'text-[#F2F7FF]'}`}>
              {value}
            </div>
            <div className="text-[11px] text-[#9FB3C8] truncate">{sub}</div>
          </SatinPanel>
        ))}
      </div>
    </SatinPanel>
  );
}
