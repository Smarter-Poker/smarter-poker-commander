/**
 * Interactive Tournament Series Overlay Risk Simulator Panel (P10 / P50 / P90)
 * Phase 4 Lane C - Item P4-15
 *
 * Mounted via `next/dynamic(..., { ssr: false })` on:
 *   - `pages/commander/tournaments/index.js`
 *   - `pages/commander/tournament-settings.js`
 *
 * Calls `POST /api/commander/tournaments/overlay-simulator` and renders per-event
 * breakeven entries, expected entries, P10 / P50 / P90 overlay exposure, and
 * series-wide net fee margin.
 *
 * Rule 0: Zero em-dashes or en-dashes anywhere.
 */
import { useState, useEffect, useCallback } from 'react';
import {
  TrendingUp,
  ChevronDown,
  ChevronUp,
  Plus,
  Trash2,
  Calculator,
  RefreshCw,
} from 'lucide-react';
import { SatinPanel, SatinButton, SatinBadge } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

function fmtUsdFromCents(cents) {
  const n = asNumber(cents, 0);
  const sign = n < 0 ? '-' : '';
  return `${sign}$${(Math.abs(n) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  })}`;
}

function mapScheduledTournamentsToRows(tournaments = []) {
  const eligible = asArray(tournaments)
    .filter((t) => t && !['completed', 'cancelled'].includes(String(t.status || '').toLowerCase()))
    .slice(0, 12);

  const mapped = eligible.map((t, idx) => {
    const buyinUsd = Math.max(0, Number(t.buyin_amount) || 0);
    const bountyUsd = ['bounty', 'pko', 'mystery_bounty'].includes(String(t.tournament_type || '').toLowerCase())
      ? Math.max(0, Number(t.bounty_amount) || 0)
      : 0;
    const netPoolUsd = Math.max(0, buyinUsd - bountyUsd);
    const feeUsd = Math.max(0, Number(t.buyin_fee) || 0);
    const gtdUsd = Math.max(0, Number(t.guaranteed_pool ?? t.guarantee) || 0);
    return {
      row_id: String(t.id || `sched-${idx + 1}`),
      name: String(t.name || `Event #${idx + 1}`),
      guarantee_usd: String(gtdUsd > 0 ? gtdUsd : Math.max(5000, netPoolUsd * 80)),
      net_pool_usd: String(netPoolUsd > 0 ? netPoolUsd : 200),
      fee_usd: String(feeUsd > 0 ? feeUsd : 35),
      expected_unique_entries: t.max_entries ? String(Math.min(200, Number(t.max_entries) || 85)) : '',
    };
  });

  if (mapped.length > 0) return mapped;
  return [
    {
      row_id: 'default-opener',
      name: 'Series Opener Deepstack',
      guarantee_usd: '50000',
      net_pool_usd: '340',
      fee_usd: '60',
      expected_unique_entries: '130',
    },
    {
      row_id: 'default-main',
      name: 'Championship Main Event',
      guarantee_usd: '150000',
      net_pool_usd: '980',
      fee_usd: '120',
      expected_unique_entries: '140',
    },
  ];
}

export default function SeriesOverlaySimulatorPanel({
  venueId,
  tournaments = [],
  onNotify,
}) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reentryPct, setReentryPct] = useState('22');
  const [rows, setRows] = useState(() => mapScheduledTournamentsToRows(tournaments));
  const [seededFromVenue, setSeededFromVenue] = useState(false);
  const [simulation, setSimulation] = useState(null);

  const report = useCallback((type, text) => {
    if (typeof onNotify === 'function') onNotify({ type, text });
  }, [onNotify]);

  useEffect(() => {
    if (!seededFromVenue && Array.isArray(tournaments) && tournaments.length > 0) {
      setRows(mapScheduledTournamentsToRows(tournaments));
      setSeededFromVenue(true);
    }
  }, [tournaments, seededFromVenue]);

  const handleLoadScheduledEvents = () => {
    const next = mapScheduledTournamentsToRows(tournaments);
    setRows(next);
    setSimulation(null);
    report('success', `Loaded ${next.length} Series Event Row(s) For Overlay Simulation`);
  };

  const handleAddCustomRow = () => {
    setRows((prev) => [
      ...prev,
      {
        row_id: `custom-${Date.now()}-${prev.length + 1}`,
        name: `Series Event #${prev.length + 1}`,
        guarantee_usd: '25000',
        net_pool_usd: '250',
        fee_usd: '40',
        expected_unique_entries: '',
      },
    ]);
  };

  const handleRemoveRow = (rowId) => {
    setRows((prev) => (prev.length <= 1 ? prev : prev.filter((r) => r.row_id !== rowId)));
  };

  const updateRowField = (rowId, field, value) => {
    setRows((prev) => prev.map((r) => (r.row_id === rowId ? { ...r, [field]: value } : r)));
  };

  const runSimulation = async () => {
    if (!venueId || busy || rows.length === 0) return;
    setBusy(true);
    try {
      const reentryRate = Math.max(0, Math.min(3, (Number(reentryPct) || 0) / 100));
      const eventsPayload = rows.map((r, idx) => ({
        id: r.row_id || `ev-${idx + 1}`,
        name: (r.name || `Event #${idx + 1}`).trim(),
        guarantee_cents: Math.max(0, Math.round((Number(r.guarantee_usd) || 0) * 100)),
        net_pool_per_entry_cents: Math.max(0, Math.round((Number(r.net_pool_usd) || 0) * 100)),
        fee_per_entry_cents: Math.max(0, Math.round((Number(r.fee_usd) || 0) * 100)),
        ...(String(r.expected_unique_entries || '').trim() !== '' && Number(r.expected_unique_entries) > 0
          ? { expected_unique_entries: Math.round(Number(r.expected_unique_entries)) }
          : {}),
      }));

      const res = await commanderFetch('/api/commander/tournaments/overlay-simulator', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: Number(venueId),
          reentry_rate: reentryRate,
          events: eventsPayload,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const errMsg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Could Not Run Series Overlay Simulation');
        report('error', errMsg);
        return;
      }
      setSimulation(asObject(apiData(json)));
    } catch {
      report('error', 'Network Error Running Series Overlay Simulator');
    } finally {
      setBusy(false);
    }
  };

  const totals = asObject(simulation?.series_totals);
  const eventResults = asArray(simulation?.events);

  return (
    <SatinPanel
      depth="raised"
      data-testid="series-overlay-simulator-panel"
      className="p-4 space-y-3 mb-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-[#1054AE]/20 border border-[#1E3A5F] flex items-center justify-center shrink-0">
            <TrendingUp className="w-4 h-4 text-[#F2F7FF]" />
          </div>
          <div>
            <div className="text-sm font-bold text-[#F2F7FF]">
              Series Guarantee &amp; Overlay Risk Simulator (P10 / P50 / P90)
            </div>
            <div className="text-xs text-[#9FB3C8]">
              Models Breakeven Turnout, Historical Tier Priors, P10/P50/P90 Overlay Exposure, And Net House Fee Margin.
            </div>
          </div>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
        >
          {expanded ? 'Hide Overlay Simulator' : 'Simulate Series Overlay Risk'}
          {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </SatinButton>
      </div>

      {expanded && (
        <div className="pt-3 border-t border-[#1E3A5F] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#BDD0E2]">
                <span>Re-Entry Rate (%)</span>
                <input
                  type="number"
                  min="0"
                  max="300"
                  step="1"
                  value={reentryPct}
                  onChange={(e) => setReentryPct(e.target.value)}
                  aria-label="Series Re-Entry Rate Percent"
                  className="w-20 min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs font-bold text-[#F2F7FF] text-center"
                />
              </label>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={handleLoadScheduledEvents}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Load Scheduled Events
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={handleAddCustomRow}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Event Row
              </SatinButton>
            </div>
            <SatinButton
              variant="primary"
              size="sm"
              disabled={busy || !venueId || rows.length === 0}
              onClick={runSimulation}
              data-testid="run-series-overlay-sim-btn"
              className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
            >
              <Calculator className="w-3.5 h-3.5" />
              {busy ? 'Simulating...' : 'Run P10 / P50 / P90 Simulation'}
            </SatinButton>
          </div>

          {/* Editable Event Rows */}
          <div className="space-y-2">
            {rows.map((row) => (
              <SatinPanel key={row.row_id} depth="inset" className="p-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <input
                    type="text"
                    value={row.name}
                    onChange={(e) => updateRowField(row.row_id, 'name', e.target.value)}
                    placeholder="Event Name"
                    aria-label="Simulated Event Name"
                    className="sm:col-span-4 min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <input
                    type="number"
                    min="0"
                    value={row.guarantee_usd}
                    onChange={(e) => updateRowField(row.row_id, 'guarantee_usd', e.target.value)}
                    placeholder="Guarantee ($)"
                    aria-label="Guarantee Dollars"
                    className="sm:col-span-2 min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <input
                    type="number"
                    min="0"
                    value={row.net_pool_usd}
                    onChange={(e) => updateRowField(row.row_id, 'net_pool_usd', e.target.value)}
                    placeholder="Pool / Entry ($)"
                    aria-label="Net Pool Per Entry Dollars"
                    className="sm:col-span-2 min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <input
                    type="number"
                    min="0"
                    value={row.fee_usd}
                    onChange={(e) => updateRowField(row.row_id, 'fee_usd', e.target.value)}
                    placeholder="House Fee ($)"
                    aria-label="House Fee Per Entry Dollars"
                    className="sm:col-span-2 min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <div className="sm:col-span-2 flex items-center gap-1.5">
                    <input
                      type="number"
                      min="0"
                      value={row.expected_unique_entries}
                      onChange={(e) => updateRowField(row.row_id, 'expected_unique_entries', e.target.value)}
                      placeholder="Unique (Auto)"
                      aria-label="Expected Unique Players"
                      className="w-full min-h-[44px] px-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                    />
                    {rows.length > 1 && (
                      <SatinButton
                        variant="ghost"
                        size="sm"
                        onClick={() => handleRemoveRow(row.row_id)}
                        aria-label={`Remove ${row.name || 'Event'}`}
                        className="min-h-[44px] min-w-[44px] px-2 flex items-center justify-center"
                      >
                        <Trash2 className="w-3.5 h-3.5 text-[#EF4444]" />
                      </SatinButton>
                    )}
                  </div>
                </div>
              </SatinPanel>
            ))}
          </div>

          {/* Simulation Results */}
          {simulation && (
            <div className="space-y-3" data-testid="series-overlay-sim-results">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
                <SatinPanel depth="inset" className="p-2.5">
                  <div className="text-[10px] text-[#9FB3C8] uppercase font-bold">Total Guarantees</div>
                  <div className="text-sm font-bold text-[#F2F7FF]">
                    {fmtUsdFromCents(totals.total_guarantee_cents)}
                  </div>
                </SatinPanel>
                <SatinPanel depth="inset" className="p-2.5">
                  <div className="text-[10px] text-[#9FB3C8] uppercase font-bold">P10 Upside Overlay</div>
                  <div className="text-sm font-bold text-[#F2F7FF]">
                    {fmtUsdFromCents(totals.p10_overlay_cents)}
                  </div>
                </SatinPanel>
                <SatinPanel depth="inset" className="p-2.5">
                  <div className="text-[10px] text-[#9FB3C8] uppercase font-bold">P50 Median Overlay</div>
                  <div
                    className={`text-sm font-bold ${
                      asNumber(totals.p50_overlay_cents, 0) > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'
                    }`}
                  >
                    {fmtUsdFromCents(totals.p50_overlay_cents)}
                  </div>
                </SatinPanel>
                <SatinPanel depth="inset" className="p-2.5">
                  <div className="text-[10px] text-[#9FB3C8] uppercase font-bold">P90 Stress Overlay</div>
                  <div
                    className={`text-sm font-bold ${
                      asNumber(totals.p90_overlay_cents, 0) > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'
                    }`}
                  >
                    {fmtUsdFromCents(totals.p90_overlay_cents)}
                  </div>
                </SatinPanel>
                <SatinPanel depth="inset" className="p-2.5">
                  <div className="text-[10px] text-[#9FB3C8] uppercase font-bold">Net Fee Margin (P50)</div>
                  <div
                    className={`text-sm font-bold ${
                      asNumber(totals.net_fee_margin_cents, 0) < 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'
                    }`}
                  >
                    {fmtUsdFromCents(totals.net_fee_margin_cents)}
                  </div>
                </SatinPanel>
              </div>

              <div className="overflow-x-auto rounded-xl border border-[#1E3A5F]">
                <table className="w-full text-xs text-left">
                  <thead>
                    <tr className="bg-[#0D192E] border-b border-[#1E3A5F] text-[#9FB3C8] uppercase">
                      <th className="px-3 py-2">Event</th>
                      <th className="px-3 py-2 text-right">Breakeven</th>
                      <th className="px-3 py-2 text-right">Expected</th>
                      <th className="px-3 py-2 text-right">P10 Overlay</th>
                      <th className="px-3 py-2 text-right">P50 Overlay</th>
                      <th className="px-3 py-2 text-right">P90 Overlay</th>
                      <th className="px-3 py-2 text-right">Net Fee Margin</th>
                      <th className="px-3 py-2 text-right">Risk</th>
                    </tr>
                  </thead>
                  <tbody>
                    {eventResults.map((ev) => {
                      const isDanger = ev.risk_level === 'critical' || ev.risk_level === 'elevated';
                      return (
                        <tr
                          key={ev.event_id}
                          className="border-b border-[#1E3A5F]/60 last:border-0 bg-[#040D18] text-[#F2F7FF]"
                        >
                          <td className="px-3 py-2 font-semibold">{ev.name}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{ev.breakeven_entries}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{ev.expected_entries}</td>
                          <td className="px-3 py-2 text-right tabular-nums">
                            {fmtUsdFromCents(ev.p10_overlay_cents)}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums">
                            {fmtUsdFromCents(ev.p50_overlay_cents)}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums">
                            {fmtUsdFromCents(ev.p90_overlay_cents)}
                          </td>
                          <td
                            className={`px-3 py-2 text-right font-bold tabular-nums ${
                              asNumber(ev.net_fee_margin_cents, 0) < 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'
                            }`}
                          >
                            {fmtUsdFromCents(ev.net_fee_margin_cents)}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <SatinBadge tone={isDanger ? 'danger' : 'default'}>
                              {String(ev.risk_level || 'low').toUpperCase()}
                            </SatinBadge>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </SatinPanel>
  );
}
