/**
 * Wave 4 Festival Master Hub, Table-Capacity Conflict Guard, Sandboxed Training Drill,
 * Jurisdiction Regulatory Compliance Presets & Cross-Venue Satellite Voucher Issuer.
 * Loaded lazily via next/dynamic({ ssr: false }) to keep route bundles lean.
 */
import { useState, useMemo, useEffect } from 'react';
import {
  Layers,
  AlertTriangle,
  Printer,
  Play,
  ShieldCheck,
  Ticket,
  X,
  CheckCircle2,
  Loader2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { openPrintReport } from '../../../lib/commander/reportExport';
import { openPrintableSeriesSchedule, printSatelliteVoucher } from '../../../lib/commander/printStructureSheet';
import {
  summarizeFestivalSeries,
  detectFestivalTableCapacityConflicts,
  generateCrossVenueSatelliteVoucher,
  verifyCrossVenueSatelliteVoucher,
  JURISDICTION_COMPLIANCE_PRESETS,
  applyJurisdictionCompliancePreset,
  generateSandboxTrainingDrillFixture,
  formatTournamentCurrency,
} from '../../../lib/commander/tournamentAnalytics';

const PRESET_SHORT_BADGES = {
  texas_social: 'TX Social Club',
  florida_dbpr: 'FL DBPR',
  nevada_ngc: 'NV NGC',
  new_jersey_dge: 'NJ DGE',
  tribal_nigc: 'Tribal NIGC',
};

function extractErr(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

function formatConflictHour(iso, timeZone) {
  if (!iso) return 'Scheduled Window';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  try {
    return d.toLocaleString('en-US', {
      ...(timeZone ? { timeZone } : {}),
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
}

export function FestivalMasterHubSection({
  tournaments = [],
  venueId = null,
  venueName = 'Club Commander',
  venueTz = 'UTC',
  onDrillLaunched,
  onToast,
}) {
  const [expanded, setExpanded] = useState(false);
  const [totalRoomTables, setTotalRoomTables] = useState(20);
  const [reservedCashTables, setReservedCashTables] = useState(6);
  const [launchingDrill, setLaunchingDrill] = useState(false);

  const activeAndUpcoming = useMemo(
    () => (Array.isArray(tournaments) ? tournaments : []).filter((t) => t && String(t.status || '').toLowerCase() !== 'cancelled'),
    [tournaments]
  );

  const festivalSummary = useMemo(
    () => summarizeFestivalSeries(activeAndUpcoming, { festivalName: `${venueName || 'Club Commander'} Series` }),
    [activeAndUpcoming, venueName]
  );

  const capacityReport = useMemo(
    () => detectFestivalTableCapacityConflicts({
      events: activeAndUpcoming,
      totalRoomTables,
      reservedCashTables,
      defaultTableMax: 9,
    }),
    [activeAndUpcoming, totalRoomTables, reservedCashTables]
  );

  const drillPreview = useMemo(
    () => generateSandboxTrainingDrillFixture({ venueId, playerCount: 27, tableMax: 9 }),
    [venueId]
  );

  const handlePrintPocketGuide = () => {
    const scheduleRows = [...activeAndUpcoming]
      .filter((e) => e.scheduled_start)
      .sort((a, b) => (Date.parse(a.scheduled_start) || 0) - (Date.parse(b.scheduled_start) || 0))
      .slice(0, 40);

    const printed = openPrintReport({
      title: `Pocket Festival Guide · ${venueName || 'Club Commander'}`,
      subtitle: `${festivalSummary.eventCount} Events · ${festivalSummary.totalEntries.toLocaleString()} Total Entries · $${festivalSummary.totalCollectedPool.toLocaleString()} Collected Pool`,
      venueName: venueName || 'Club Commander',
      summaryPairs: [
        { label: 'Events', value: String(festivalSummary.eventCount) },
        { label: 'Total Entries', value: festivalSummary.totalEntries.toLocaleString() },
        { label: 'Total Guarantee', value: `$${festivalSummary.totalGuarantee.toLocaleString()}` },
        { label: 'GTD Coverage', value: `${festivalSummary.guaranteeCoveragePct}%` },
      ],
      sections: [
        {
          title: 'Official Pocket Festival Schedule',
          headers: ['Start', 'Event', 'Format', 'Buy-In + Fee', 'Guarantee', 'Start Stack', 'Late Reg'],
          rows: scheduleRows.map((ev) => [
            formatConflictHour(ev.scheduled_start, venueTz),
            `${ev.name || 'Tournament'}${ev.flight_label ? ` (${ev.flight_label})` : ''}`,
            String(ev.tournament_type || 'freezeout').replace(/_/g, ' ').toUpperCase(),
            `$${Number(ev.buyin_amount || 0).toLocaleString()} + $${Number(ev.buyin_fee || 0).toLocaleString()}`,
            Number(ev.guaranteed_pool ?? ev.guarantee) > 0
              ? `$${Number(ev.guaranteed_pool ?? ev.guarantee).toLocaleString()}`
              : '-',
            Number(ev.starting_chips || 0).toLocaleString(),
            ev.late_registration_levels ? `Thru L${ev.late_registration_levels}` : 'At Start',
          ]),
        },
      ],
      notice: 'Pocket Festival Player & Floor Reference Guide · Subject To House & TDA Tournament Rules.',
    });

    if (!printed) {
      const fallbackOk = openPrintableSeriesSchedule(
        `${venueName || 'Club Commander'} Pocket Festival Guide`,
        scheduleRows,
        { venueName: venueName || 'Club Commander' }
      );
      if (!fallbackOk) {
        onToast?.({ type: 'error', text: 'Allow Pop-Ups To Print The Pocket Festival Guide.' });
      }
    }
  };

  const handleLaunchSandboxDrill = async () => {
    if (!venueId || launchingDrill) return;
    setLaunchingDrill(true);
    try {
      const res = await commanderFetch('/api/commander/tournaments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'launch_sandbox_drill',
          venue_id: venueId,
          player_count: 27,
          table_max: 9,
          is_test_data: true,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Launch Sandboxed Training Drill.') });
        return;
      }
      const d = apiData(json);
      const created = d.tournament || d;
      onToast?.({
        type: 'success',
        text: d.message || `Launched Sandboxed 27-Player (${drillPreview.tablesNeeded}-Table) Training Drill (Test Data Isolated).`,
      });
      onDrillLaunched?.(created, d);
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Launch Sandboxed Training Drill.' });
    } finally {
      setLaunchingDrill(false);
    }
  };

  return (
    <section
      aria-label="Festival Master Hub And Table-Capacity Conflict Guard"
      className="rounded-xl p-3.5 mb-3.5 space-y-3"
      style={{
        background: '#0D192E',
        border: `1px solid ${capacityReport.hasConflicts ? '#EF4444' : '#1E3A5F'}`,
      }}
    >
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0">
          <Layers className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                Festival Master Hub &amp; Table-Capacity Guard
              </strong>
              <span
                className="px-2 py-0.5 rounded-full text-[11px] font-bold"
                style={{
                  background: capacityReport.hasConflicts ? '#EF4444' : '#0D192E',
                  color: '#F2F7FF',
                  border: '1px solid #1E3A5F',
                }}
              >
                {capacityReport.hasConflicts
                  ? `${capacityReport.conflictCount} Table Shortage Window${capacityReport.conflictCount === 1 ? '' : 's'}`
                  : `Peak ${capacityReport.peakTablesRequested}/${capacityReport.availableTournamentTables} Tourney Tables`}
              </span>
            </div>
            <p className="text-xs text-[#A9BDD1] mt-0.5">
              {festivalSummary.eventCount} Events · {festivalSummary.totalEntries.toLocaleString()} Entries · Pool ${festivalSummary.totalCollectedPool.toLocaleString()}
              {festivalSummary.totalGuarantee > 0
                ? ` / $${festivalSummary.totalGuarantee.toLocaleString()} GTD (${festivalSummary.guaranteeCoveragePct}% Covered)`
                : ' · 100% GTD Covered'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <SatinButton
            size="sm"
            variant="secondary"
            onClick={handlePrintPocketGuide}
            disabled={activeAndUpcoming.length === 0}
            className="px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
          >
            <Printer className="w-3.5 h-3.5" /> Pocket Festival Guide
          </SatinButton>

          <div className="inline-flex items-center gap-1.5">
            <SatinButton
              size="sm"
              variant="primary"
              onClick={handleLaunchSandboxDrill}
              disabled={!venueId || launchingDrill}
              data-testid="launch-sandbox-training-drill-btn"
              className="px-3 py-1.5 text-xs font-bold flex items-center gap-1.5"
            >
              {launchingDrill ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              {launchingDrill ? 'Launching Drill...' : 'Launch Sandboxed Training Drill'}
            </SatinButton>
            <span
              className="px-2 py-1 rounded text-[10px] font-bold uppercase tracking-wider"
              style={{ background: '#0D192E', border: '1px solid #445E77', color: '#F2F7FF' }}
            >
              Test Data Isolated
            </span>
          </div>

          <SatinButton
            size="sm"
            variant="secondary"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="px-2.5 py-1.5 text-xs font-semibold flex items-center gap-1"
          >
            {expanded ? <><ChevronUp className="w-3.5 h-3.5" /> Hide Details</> : <><ChevronDown className="w-3.5 h-3.5" /> Capacity &amp; KPIs</>}
          </SatinButton>
        </div>
      </div>

      {capacityReport.hasConflicts && (
        <div
          className="rounded-lg p-2.5 space-y-1.5"
          style={{ background: '#0A1829', border: '1px solid #EF4444' }}
        >
          <div className="flex items-center gap-2 text-xs font-bold text-[#EF4444]">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
            <span>
              Hourly Table-Capacity Conflict Warning: Peak {capacityReport.peakTablesRequested} Tables Requested Vs {capacityReport.availableTournamentTables} Available Tournament Tables
            </span>
          </div>
          <div className="space-y-1">
            {capacityReport.conflicts.slice(0, 4).map((c) => (
              <div key={c.hourIso} className="text-xs text-[#F2F7FF] flex items-center justify-between gap-2 flex-wrap">
                <span>
                  <strong>{formatConflictHour(c.hourIso, venueTz)}:</strong>{' '}
                  {c.overlappingEvents.map((ev) => `${ev.name} (${ev.tablesNeeded}T)`).join(' + ')}
                </span>
                <span className="font-mono font-bold text-[#EF4444]">
                  Short {c.shortageTables} Table{c.shortageTables === 1 ? '' : 's'} ({c.tablesRequested}/{c.availableTournamentTables})
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {expanded && (
        <div className="space-y-3 pt-2 border-t border-[#1E3A5F]">
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            <div className="rounded-lg p-2.5 bg-[#0A1829] border border-[#1E3A5F]">
              <div className="text-[10px] uppercase text-[#A9BDD1]">Rolled-Up Entries</div>
              <div className="text-sm font-bold text-[#F2F7FF]">{festivalSummary.totalEntries.toLocaleString()}</div>
            </div>
            <div className="rounded-lg p-2.5 bg-[#0A1829] border border-[#1E3A5F]">
              <div className="text-[10px] uppercase text-[#A9BDD1]">Collected Pool</div>
              <div className="text-sm font-bold text-[#F2F7FF]">${festivalSummary.totalCollectedPool.toLocaleString()}</div>
            </div>
            <div className="rounded-lg p-2.5 bg-[#0A1829] border border-[#1E3A5F]">
              <div className="text-[10px] uppercase text-[#A9BDD1]">GTD Coverage</div>
              <div className="text-sm font-bold text-[#F2F7FF]">{festivalSummary.guaranteeCoveragePct}%</div>
            </div>
            <div className="rounded-lg p-2.5 bg-[#0A1829] border border-[#1E3A5F]">
              <div className="text-[10px] uppercase text-[#A9BDD1]">Overlay Exposure</div>
              <div className="text-sm font-bold" style={{ color: festivalSummary.seriesOverlayExposure > 0 ? '#EF4444' : '#F2F7FF' }}>
                ${festivalSummary.seriesOverlayExposure.toLocaleString()}
              </div>
            </div>
            <div className="rounded-lg p-2.5 bg-[#0A1829] border border-[#1E3A5F]">
              <div className="text-[10px] uppercase text-[#A9BDD1]">House Fees</div>
              <div className="text-sm font-bold text-[#F2F7FF]">${festivalSummary.totalHouseFees.toLocaleString()}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
            <label className="block">
              <span className="block text-[11px] font-semibold uppercase text-[#A9BDD1] mb-1">Total Physical Room Tables</span>
              <input
                type="number"
                min="1"
                max="200"
                value={totalRoomTables}
                onChange={(e) => setTotalRoomTables(Math.max(1, parseInt(e.target.value, 10) || 1))}
                className="w-full px-3 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
            </label>
            <label className="block">
              <span className="block text-[11px] font-semibold uppercase text-[#A9BDD1] mb-1">Reserved Cash Game Tables</span>
              <input
                type="number"
                min="0"
                max="150"
                value={reservedCashTables}
                onChange={(e) => setReservedCashTables(Math.max(0, parseInt(e.target.value, 10) || 0))}
                className="w-full px-3 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
            </label>
            <div className="rounded-lg p-2 bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#A9BDD1]">
              Drill Spec: <strong className="text-[#F2F7FF]">27 Seated Players · {drillPreview.tablesNeeded} Tables</strong> (Test Data Isolated)
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export function JurisdictionCompliancePresetsDialog({
  open = false,
  onClose,
  selectedPresetId = 'nevada_ngc',
  onApplyPreset,
}) {
  const [chosenId, setChosenId] = useState(selectedPresetId || 'nevada_ngc');

  useEffect(() => {
    if (selectedPresetId) {
      setChosenId(selectedPresetId);
    }
  }, [selectedPresetId, open]);

  const activePreset = useMemo(
    () => JURISDICTION_COMPLIANCE_PRESETS.find((p) => p.id === chosenId) || JURISDICTION_COMPLIANCE_PRESETS[0],
    [chosenId]
  );

  const patchedPreview = useMemo(
    () => applyJurisdictionCompliancePreset(activePreset?.id, {}),
    [activePreset]
  );

  return (
    <SatinDialog
      id="tournament-jurisdiction-presets"
      open={open}
      onDismiss={onClose}
      labelledBy="jurisdiction-presets-title"
      sheetClassName="w-full max-w-3xl max-h-[90vh] overflow-y-auto p-5 space-y-4 border border-[#1E3A5F]"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-[#F2F7FF]" />
          <h2 id="jurisdiction-presets-title" className="text-base font-bold text-[#F2F7FF]">
            Jurisdiction Regulatory Compliance Presets
          </h2>
        </div>
        <SatinButton variant="secondary" size="sm" onClick={onClose} aria-label="Close Jurisdiction Presets">
          <X className="w-4 h-4" />
        </SatinButton>
      </div>

      <p className="text-xs text-[#A9BDD1]">
        Configure State Or Tribal Gaming Commission Rules For Fee Terminology, House Rake Restrictions, IRS W-2G Thresholds, And Mandatory Receipt Disclosures.
      </p>

      <div className="flex flex-wrap gap-2">
        {JURISDICTION_COMPLIANCE_PRESETS.map((preset) => (
          <SatinChip
            key={preset.id}
            selected={chosenId === preset.id}
            onClick={() => setChosenId(preset.id)}
            className="px-3 py-1.5 text-xs font-semibold"
          >
            {PRESET_SHORT_BADGES[preset.id] || preset.jurisdiction}
          </SatinChip>
        ))}
      </div>

      {activePreset && (
        <div className="rounded-xl p-4 bg-[#0D192E] border border-[#1E3A5F] space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h3 className="text-sm font-bold text-[#F2F7FF]">{activePreset.name}</h3>
              <p className="text-xs text-[#A9BDD1]">
                Profile Code: {activePreset.jurisdiction}
              </p>
            </div>
            <span className="px-2.5 py-1 rounded bg-[#0D192E] border border-[#445E77] text-xs font-bold text-[#F2F7FF]">
              {PRESET_SHORT_BADGES[activePreset.id] || activePreset.jurisdiction}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
              <div className="text-[10px] uppercase text-[#A9BDD1]">Receipt Fee Label</div>
              <div className="text-xs font-bold text-[#F2F7FF] mt-0.5">{activePreset.feeLabel}</div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
              <div className="text-[10px] uppercase text-[#A9BDD1]">House Rake Policy</div>
              <div className="text-xs font-bold text-[#F2F7FF] mt-0.5">
                {activePreset.allowsHouseRakePct ? 'Percentage Rake Permitted' : '0% Rake (Separate Access Fee Only)'}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
              <div className="text-[10px] uppercase text-[#A9BDD1]">IRS W-2G Net Threshold</div>
              <div className="text-xs font-bold text-[#F2F7FF] mt-0.5">
                ${Number(activePreset.w2gNetThreshold || 5000).toLocaleString()} Net Win
              </div>
            </div>
          </div>

          <div className="p-3 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
            <div className="text-[10px] uppercase font-bold text-[#A9BDD1] mb-1">Mandatory Receipt &amp; Structure Sheet Disclosure</div>
            <p className="text-xs text-[#F2F7FF] leading-relaxed">{activePreset.receiptDisclosure}</p>
          </div>
        </div>
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        <SatinButton variant="secondary" onClick={onClose} className="px-4 py-2 text-xs font-semibold">
          Cancel
        </SatinButton>
        <SatinButton
          variant="primary"
          onClick={() => {
            if (activePreset) {
              onApplyPreset?.(activePreset, patchedPreview);
            }
          }}
          className="px-4 py-2 text-xs font-bold flex items-center gap-1.5"
        >
          <CheckCircle2 className="w-4 h-4" /> Apply {PRESET_SHORT_BADGES[activePreset?.id] || 'Jurisdiction'} Preset
        </SatinButton>
      </div>
    </SatinDialog>
  );
}

export function CrossVenueSatelliteVoucherDialog({
  open = false,
  onClose,
  venueId = null,
  venueName = 'Club Commander',
  parentEvents = [],
  onToast,
}) {
  const [playerName, setPlayerName] = useState('');
  const [targetVenueId, setTargetVenueId] = useState(venueId ? String(venueId) : '');
  const [targetEventName, setTargetEventName] = useState('Championship Main Event');
  const [seatValue, setSeatValue] = useState('1100');
  const [sourceTournamentId, setSourceTournamentId] = useState('');
  const [issuing, setIssuing] = useState(false);
  const [issuedVoucher, setIssuedVoucher] = useState(null);

  useEffect(() => {
    if (venueId && !targetVenueId) {
      setTargetVenueId(String(venueId));
    }
  }, [venueId, targetVenueId]);

  const effectiveTargetVenue = targetVenueId.trim() || String(venueId || '');

  const previewVoucher = useMemo(
    () => generateCrossVenueSatelliteVoucher({
      sourceVenueId: venueId || '0',
      targetVenueId: effectiveTargetVenue || String(venueId || '0'),
      sourceTournamentId: sourceTournamentId || null,
      targetEventName: targetEventName.trim() || 'Championship Main Event',
      playerName: playerName.trim() || 'Qualifier Winner',
      seatValue: Number(seatValue) || 1100,
    }),
    [venueId, effectiveTargetVenue, sourceTournamentId, targetEventName, playerName, seatValue]
  );

  const verificationCheck = useMemo(
    () => verifyCrossVenueSatelliteVoucher(issuedVoucher || previewVoucher, effectiveTargetVenue || String(venueId || '0')),
    [issuedVoucher, previewVoucher, effectiveTargetVenue, venueId]
  );

  const handleIssueVoucher = async () => {
    if (!venueId || issuing) return;
    if (!playerName.trim()) {
      onToast?.({ type: 'error', text: 'Enter The Winning Player Name First.' });
      return;
    }
    setIssuing(true);
    try {
      const freshVoucher = generateCrossVenueSatelliteVoucher({
        sourceVenueId: venueId,
        targetVenueId: effectiveTargetVenue || String(venueId),
        sourceTournamentId: sourceTournamentId || null,
        targetEventName: targetEventName.trim() || 'Championship Main Event',
        playerName: playerName.trim(),
        seatValue: Number(seatValue) || 1100,
        issuedAt: new Date().toISOString(),
      });
      const res = await commanderFetch('/api/commander/tournaments/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'issue_cross_venue_voucher',
          venue_id: venueId,
          source_venue_id: venueId,
          target_venue_id: effectiveTargetVenue || String(venueId),
          source_tournament_id: sourceTournamentId || null,
          target_event_name: targetEventName.trim() || 'Championship Main Event',
          player_name: playerName.trim(),
          seat_value: Number(seatValue) || 1100,
          voucher: freshVoucher,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Could Not Issue Cross-Venue Satellite Voucher.') });
        return;
      }
      const d = apiData(json);
      const saved = d.voucher || freshVoucher;
      setIssuedVoucher(saved);
      onToast?.({
        type: 'success',
        text: `Issued Voucher ${saved.voucher_code} (${formatTournamentCurrency(saved.seat_value, 'USD')}).`,
      });
    } catch {
      onToast?.({ type: 'error', text: 'Could Not Issue Cross-Venue Satellite Voucher.' });
    } finally {
      setIssuing(false);
    }
  };

  const handlePrintVoucher = () => {
    const target = issuedVoucher || previewVoucher;
    const ok = printSatelliteVoucher(
      { name: target.target_event_name || 'Satellite Qualifier' },
      target,
      { venueName: venueName || 'Club Commander' }
    );
    if (!ok) {
      onToast?.({ type: 'error', text: 'Allow Pop-Ups To Print Satellite Voucher.' });
    }
  };

  return (
    <SatinDialog
      id="tournament-cross-venue-voucher"
      open={open}
      onDismiss={onClose}
      labelledBy="cross-venue-voucher-title"
      sheetClassName="w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 space-y-4 border border-[#1E3A5F]"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Ticket className="w-5 h-5 text-[#F2F7FF]" />
          <h2 id="cross-venue-voucher-title" className="text-base font-bold text-[#F2F7FF]">
            Cross-Venue Satellite Seat Voucher Issuer
          </h2>
        </div>
        <SatinButton variant="secondary" size="sm" onClick={onClose} aria-label="Close Voucher Issuer">
          <X className="w-4 h-4" />
        </SatinButton>
      </div>

      <p className="text-xs text-[#A9BDD1]">
        Issue Tamper-Evident Checksummed Satellite Seat Vouchers Redeemable At Sister Properties With Automatic Inter-Venue Escrow Settlement Tracking.
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="block space-y-1">
          <span className="block text-[11px] font-semibold uppercase text-[#A9BDD1]">Winner Player Name *</span>
          <input
            type="text"
            value={playerName}
            onChange={(e) => { setPlayerName(e.target.value); setIssuedVoucher(null); }}
            placeholder="Player Full Name"
            className="w-full px-3 py-2 rounded-lg bg-[#0D192E] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
          />
        </label>
        <label className="block space-y-1">
          <span className="block text-[11px] font-semibold uppercase text-[#A9BDD1]">Seat Value ($)</span>
          <input
            type="number"
            min="1"
            value={seatValue}
            onChange={(e) => { setSeatValue(e.target.value); setIssuedVoucher(null); }}
            className="w-full px-3 py-2 rounded-lg bg-[#0D192E] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
          />
        </label>
        <label className="block space-y-1">
          <span className="block text-[11px] font-semibold uppercase text-[#A9BDD1]">Target Event Name</span>
          <input
            type="text"
            value={targetEventName}
            onChange={(e) => { setTargetEventName(e.target.value); setIssuedVoucher(null); }}
            placeholder="Championship Main Event"
            className="w-full px-3 py-2 rounded-lg bg-[#0D192E] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
          />
        </label>
        <label className="block space-y-1">
          <span className="block text-[11px] font-semibold uppercase text-[#A9BDD1]">Target Redeeming Venue ID</span>
          <input
            type="text"
            value={targetVenueId}
            onChange={(e) => { setTargetVenueId(e.target.value); setIssuedVoucher(null); }}
            placeholder={String(venueId || 'Sister Venue ID')}
            className="w-full px-3 py-2 rounded-lg bg-[#0D192E] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
          />
        </label>
      </div>

      {Array.isArray(parentEvents) && parentEvents.length > 0 && (
        <label className="block space-y-1">
          <span className="block text-[11px] font-semibold uppercase text-[#A9BDD1]">Source Satellite Event (Optional)</span>
          <select
            value={sourceTournamentId}
            onChange={(e) => { setSourceTournamentId(e.target.value); setIssuedVoucher(null); }}
            className="w-full px-3 py-2 rounded-lg bg-[#0D192E] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
          >
            <option value="">Standalone Satellite Award</option>
            {parentEvents.map((ev) => (
              <option key={ev.id} value={ev.id}>{ev.name}</option>
            ))}
          </select>
        </label>
      )}

      <div className="rounded-xl p-3.5 bg-[#0D192E] border border-[#1E3A5F] space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-xs font-bold uppercase tracking-wider text-[#A9BDD1]">
            {issuedVoucher ? 'Issued Official Voucher' : 'Live Checksum Preview'}
          </span>
          <span className="px-2 py-0.5 rounded bg-[#0D192E] border border-[#445E77] text-[11px] font-bold text-[#F2F7FF]">
            {verificationCheck.valid ? 'Checksum Verified' : 'Pending Verification'}
          </span>
        </div>
        <div className="font-mono text-sm font-bold text-[#F2F7FF] break-all">
          {(issuedVoucher || previewVoucher).voucher_code}
        </div>
        <div className="flex items-center justify-between text-xs text-[#A9BDD1] flex-wrap gap-2">
          <span>Source Venue: {String(venueId || '-')} -&gt; Target Venue: {effectiveTargetVenue || String(venueId || '-')}</span>
          <span className="font-semibold text-[#F2F7FF]">
            Inter-Venue Settlement Payable: ${Number((issuedVoucher || previewVoucher).inter_venue_payable || 0).toLocaleString()}
          </span>
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 flex-wrap pt-1">
        <SatinButton variant="secondary" onClick={handlePrintVoucher} className="px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5">
          <Printer className="w-3.5 h-3.5" /> Print Voucher Slip
        </SatinButton>
        <SatinButton
          variant="primary"
          disabled={issuing || !venueId}
          onClick={handleIssueVoucher}
          className="px-4 py-2 text-xs font-bold flex items-center gap-1.5"
        >
          {issuing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Ticket className="w-3.5 h-3.5" />}
          {issuing ? 'Issuing Voucher...' : 'Issue Cross-Venue Voucher'}
        </SatinButton>
      </div>
    </SatinDialog>
  );
}

export default function Wave4FestivalComplianceModals(props) {
  if (props.mode === 'festival-hub') {
    return <FestivalMasterHubSection {...props} />;
  }
  return (
    <>
      <JurisdictionCompliancePresetsDialog
        open={Boolean(props.jurisdictionOpen)}
        onClose={props.onCloseJurisdiction}
        selectedPresetId={props.selectedPresetId}
        onApplyPreset={props.onApplyJurisdictionPreset}
      />
      <CrossVenueSatelliteVoucherDialog
        open={Boolean(props.voucherOpen)}
        onClose={props.onCloseVoucher}
        venueId={props.venueId}
        venueName={props.venueName}
        parentEvents={props.parentEvents}
        onToast={props.onToast}
      />
    </>
  );
}
