/**
 * Manager Fleet Operations & iPadOS Kiosk Setup Modal (Phases 4 & 5)
 * Lazy-loaded via next/dynamic({ ssr: false }) from pages/commander/table-tablets.js.
 *
 * Five focused operational tabs:
 *   1. Morning Roll Call: 1-tap ping matrix, Asset Tags, Sleep/Wake Fleet, Auto-Dim Schedule, Pre-Open Health Digest
 *   2. Pair Entire Pit: Guided walk-around pairing wizard + 1-tap Rotate Table QR
 *   3. Dealer Audit: Time-clock vs. dealer down reconciliation anomalies
 *   4. Recent Activity: Last 20 tablet pairing, takeover, replacement, rotation & fleet events
 *   5. iPad Kiosk Profile: Web Clip (.mobileconfig) + Supervised ABM/MDM Single-App Mode profile
 */
import { copyText } from '../../../lib/commander/copyText';
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Activity,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Loader2,
  Moon,
  Printer,
  QrCode,
  Radio,
  RefreshCw,
  Shield,
  Sun,
  Tablet,
  X,
} from 'lucide-react';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { qrSymbol } from '../../../lib/commander/qrSymbol';
import {
  DEFAULT_DIM_SCHEDULE,
  buildFleetHealthDigest,
  generateIpadKioskMobileConfig,
  generateSupervisedSingleAppProfile,
} from '../../../lib/commander/tabletKioskGuards';

const ACTION_LABELS = {
  tablet_claimed: 'Tablet Claimed',
  tablet_offline_takeover: 'Offline Takeover',
  tablet_active_replaced: 'Active Tablet Replaced',
  tablet_fleet_resynced: 'Fleet Re-Synced',
  tablet_asset_tag_updated: 'Asset Tag Updated',
  tablet_dim_schedule_updated: 'Auto-Dim Schedule Updated',
  tablet_fleet_sleep: 'Fleet Put To Sleep',
  tablet_fleet_wake: 'Fleet Woken Up',
  tablet_qr_rotated: 'Table Pairing QR Rotated',
  tablet_health_digest: 'Pre-Open Health Digest Recorded',
  device_credentials_revoked: 'All Tablets Unpaired',
  device_credential_revoked: 'Tablet Unpaired',
  device_paired_via_qr: 'Paired Via QR Code',
};

export default function TabletKioskEnhancementsModal({
  open = false,
  initialTab = 'roll_call', // 'roll_call' | 'pair_pit' | 'dealer_audit' | 'activity' | 'ipad_kiosk'
  venueId = null,
  venueName = '',
  tables = [],
  displayStatus = null,
  fleetAlerts = null,
  assetTags = null,
  dimSchedule = null,
  liveAppVersion = null,
  onPingTable,
  onRefreshStatus,
  onResyncFleet,
  onClose,
}) {
  const [tab, setTab] = useState(initialTab);
  const [rollCallBusy, setRollCallBusy] = useState(false);
  const [rollCallAt, setRollCallAt] = useState(null);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityEvents, setActivityEvents] = useState([]);
  const [downloadedProfile, setDownloadedProfile] = useState(false);
  const [downloadedMdmProfile, setDownloadedMdmProfile] = useState(false);

  // Phase 5: Asset tags, Sleep/Wake, Auto-Dim Schedule, Health Digest
  const [tagDrafts, setTagDrafts] = useState({});
  const [savingTagTable, setSavingTagTable] = useState(null);
  const [powerBusy, setPowerBusy] = useState('');
  const [powerNotice, setPowerNotice] = useState('');
  const [scheduleDraft, setScheduleDraft] = useState({ ...DEFAULT_DIM_SCHEDULE });
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const [digestSaving, setDigestSaving] = useState(false);
  const [digestReport, setDigestReport] = useState(null);

  // Phase 5: Pair Entire Pit Wizard + Signed Pairing Sheet
  const [pitStartTable, setPitStartTable] = useState(1);
  const [pitEndTable, setPitEndTable] = useState(10);
  const [pitIndex, setPitIndex] = useState(0);
  const [pitRotatedQr, setPitRotatedQr] = useState({});
  const [pitSheetMap, setPitSheetMap] = useState({});
  const [pitSheetLoading, setPitSheetLoading] = useState(false);
  const [pitSheetError, setPitSheetError] = useState('');
  const [pitSheetView, setPitSheetView] = useState(false);
  const [rotatingQrTable, setRotatingQrTable] = useState(null);

  // Phase 5: Dealer Down Reconciliation Audit
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditResult, setAuditResult] = useState(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab || 'roll_call');
      setDownloadedProfile(false);
      setDownloadedMdmProfile(false);
      setPowerNotice('');
      setDigestReport(null);
      if (assetTags && typeof assetTags === 'object') {
        setTagDrafts({ ...assetTags });
      }
      if (dimSchedule && typeof dimSchedule === 'object') {
        setScheduleDraft({ ...DEFAULT_DIM_SCHEDULE, ...dimSchedule });
      }
    }
  }, [open, initialTab, assetTags, dimSchedule]);

  const fetchActivityLog = useCallback(async () => {
    if (!venueId) return;
    setActivityLoading(true);
    try {
      const res = await commanderFetch(
        `/api/commander/dealer/device-token?action=audit_log&venue_id=${encodeURIComponent(venueId)}`
      );
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const d = apiData(json);
        setActivityEvents(asArray(d.events));
      }
    } catch {
      // Non-fatal
    } finally {
      setActivityLoading(false);
    }
  }, [venueId]);

  const fetchDealerAudit = useCallback(async () => {
    if (!venueId) return;
    setAuditLoading(true);
    try {
      const res = await commanderFetch(
        `/api/commander/dealer/device-token?action=reconcile_downs&venue_id=${encodeURIComponent(venueId)}`
      );
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        setAuditResult(apiData(json));
      }
    } catch {
      // Non-fatal
    } finally {
      setAuditLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (open && tab === 'activity') fetchActivityLog();
    if (open && tab === 'dealer_audit') fetchDealerAudit();
  }, [open, tab, fetchActivityLog, fetchDealerAudit]);

  const rollCallRows = useMemo(() => {
    const sorted = [...asArray(tables)]
      .filter((t) => t && Number.isInteger(Number(t.table_number ?? t.number)))
      .sort((a, b) => Number(a.table_number ?? a.number) - Number(b.table_number ?? b.number));

    return sorted.map((t) => {
      const tNum = Number(t.table_number ?? t.number);
      const raw = displayStatus && typeof displayStatus === 'object'
        ? (displayStatus[tNum] || displayStatus[String(tNum)] || null)
        : null;
      const entry = Array.isArray(raw) ? (raw[0] || null) : raw;
      const paired = Boolean(entry && (entry.paired || entry.pairing_id || entry.device_id || entry.last_heartbeat));
      const online = Boolean(paired && entry.online !== false && entry.is_online !== false);
      const batteryPct = entry?.telemetry?.battery_pct ?? entry?.battery_pct ?? null;
      const charging = entry?.telemetry?.battery_charging ?? entry?.battery_charging ?? null;
      const camera = entry?.telemetry?.camera_permission || 'unknown';
      const version = String(entry?.telemetry?.app_version || entry?.app_version || '').trim();
      const versionMatch = !liveAppVersion || !version || version === liveAppVersion;
      const savedTag = (assetTags && (assetTags[tNum] || assetTags[String(tNum)])) || entry?.asset_tag || '';
      return {
        tNum,
        paired,
        online,
        batteryPct,
        charging,
        camera,
        version,
        versionMatch,
        savedTag,
      };
    });
  }, [tables, displayStatus, liveAppVersion, assetTags]);

  const healthDigest = useMemo(() => buildFleetHealthDigest({
    alerts: fleetAlerts || {},
    rollCallRows,
    venueName: venueName || 'Poker Room',
  }), [fleetAlerts, rollCallRows, venueName]);

  const pitTables = useMemo(() => {
    const start = Math.max(1, Number(pitStartTable) || 1);
    const end = Math.max(start, Number(pitEndTable) || start);
    const matching = rollCallRows.filter((r) => r.tNum >= start && r.tNum <= end);
    if (matching.length > 0) return matching;
    const synthetic = [];
    for (let n = start; n <= Math.min(end, start + 29); n += 1) {
      synthetic.push({ tNum: n, paired: false, online: false, savedTag: '' });
    }
    return synthetic;
  }, [rollCallRows, pitStartTable, pitEndTable]);

  const activePitRow = pitTables[Math.min(pitIndex, Math.max(0, pitTables.length - 1))] || null;
  const pitTableNumbersKey = useMemo(() => pitTables.map((r) => r.tNum).join(','), [pitTables]);

  const fetchPitPairingSheet = useCallback(async () => {
    if (!venueId || pitTables.length === 0) return;
    const realVenueTables = rollCallRows
      .filter((r) => pitTables.some((p) => p.tNum === r.tNum))
      .map((r) => r.tNum);
    const bodyPayload = {
      action: 'fleet_pairing_sheet',
      venue_id: venueId,
      ...(realVenueTables.length > 0 ? { table_numbers: realVenueTables } : {}),
    };
    setPitSheetLoading(true);
    setPitSheetError('');
    try {
      const res = await commanderFetch('/api/commander/dealer/device-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const d = apiData(json);
        const items = asArray(d.tables || d.items);
        const nextMap = {};
        for (const item of items) {
          const n = Number(item?.table_number);
          if (Number.isInteger(n) && item?.pairing_code) {
            nextMap[n] = {
              pairing_code: item.pairing_code,
              pairing_url: item.pairing_url || item.qr_url || '',
              pairing_label: item.pairing_label || '',
              expires_at: item.expires_at || d.expires_at || '',
            };
          }
        }
        setPitSheetMap((prev) => ({ ...prev, ...nextMap }));
      } else {
        setPitSheetError(json?.error?.message || 'Could Not Mint Signed Pit Pairing Sheet');
      }
    } catch {
      setPitSheetError('Network Error Loading Signed Pit Pairing Sheet');
    } finally {
      setPitSheetLoading(false);
    }
  }, [venueId, pitTables, rollCallRows]);

  useEffect(() => {
    if (open && venueId) {
      fetchPitPairingSheet();
    }
  }, [open, venueId, pitTableNumbersKey, fetchPitPairingSheet]);

  const resolveTablePairingToken = useCallback((tNum) => {
    const rotated = pitRotatedQr[tNum];
    if (rotated) return rotated;
    return pitSheetMap[tNum]?.pairing_code || '';
  }, [pitRotatedQr, pitSheetMap]);

  const resolveTablePairingUrl = useCallback((tNum) => {
    const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://smarter.poker';
    const token = resolveTablePairingToken(tNum);
    if (!token) return '';
    return `${origin}/commander/tablet/${tNum}?venue=${encodeURIComponent(String(venueId || ''))}&pair=${encodeURIComponent(token)}`;
  }, [resolveTablePairingToken, venueId]);

  const activePitPairingCode = activePitRow ? resolveTablePairingToken(activePitRow.tNum) : '';
  const activePitQrPayload = useMemo(() => {
    if (!activePitRow) return '';
    return resolveTablePairingUrl(activePitRow.tNum);
  }, [activePitRow, resolveTablePairingUrl]);
  const activePitQrSvg = useMemo(() => {
    if (!activePitQrPayload) return null;
    try {
      return qrSymbol(activePitQrPayload);
    } catch {
      return null;
    }
  }, [activePitQrPayload]);

  const handleRunRollCall = async () => {
    if (rollCallBusy) return;
    setRollCallBusy(true);
    try {
      const pairedNums = rollCallRows.filter((r) => r.paired).map((r) => r.tNum);
      if (typeof onPingTable === 'function') {
        await Promise.allSettled(pairedNums.slice(0, 30).map((n) => onPingTable(n)));
      }
      await onRefreshStatus?.();
      setRollCallAt(new Date());
    } finally {
      setRollCallBusy(false);
    }
  };

  const handleSaveAssetTag = async (tNum) => {
    setSavingTagTable(tNum);
    try {
      const res = await commanderFetch('/api/commander/dealer/device-token', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set_asset_tag',
          venue_id: venueId,
          table_number: tNum,
          asset_tag: String(tagDrafts[String(tNum)] ?? '').trim(),
        }),
      });
      if (res.ok) {
        setPowerNotice(`Saved Asset Tag For Table ${tNum}`);
        await onRefreshStatus?.();
      }
    } finally {
      setSavingTagTable(null);
    }
  };

  const handleFleetPower = async (action) => {
    setPowerBusy(action);
    setPowerNotice('');
    try {
      const res = await commanderFetch('/api/commander/dealer/device-token', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, venue_id: venueId }),
      });
      if (res.ok) {
        setPowerNotice(action === 'sleep_fleet' ? 'Sleep Command Sent To Idle Tablets' : 'Wake Command Sent To Fleet');
      }
    } finally {
      setPowerBusy('');
    }
  };

  const handleSaveDimSchedule = async () => {
    setScheduleSaving(true);
    setPowerNotice('');
    try {
      const res = await commanderFetch('/api/commander/dealer/device-token', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set_dim_schedule',
          venue_id: venueId,
          schedule: scheduleDraft,
        }),
      });
      if (res.ok) {
        setPowerNotice(scheduleDraft.enabled ? 'Auto-Dim Schedule Pushed To Fleet' : 'Auto-Dim Schedule Disabled');
      }
    } finally {
      setScheduleSaving(false);
    }
  };

  const handleRecordDigest = async () => {
    setDigestSaving(true);
    setDigestReport(null);
    // Start the clipboard request during the gesture. Neither a denied
    // clipboard nor a failed log request invalidates the other result.
    const copy = copyText(healthDigest.summaryText);
    let recorded = false;
    try {
      const res = await commanderFetch('/api/commander/dealer/device-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_health_digest',
          venue_id: venueId,
          summary: healthDigest.summaryText,
          counts: healthDigest.counts,
        }),
      });
      const json = await res.json();
      recorded = res.ok && json?.success === true && json.data?.recorded === true;
    } catch {
      // Without the receipt, even a lost response is unconfirmed.
    } finally {
      setDigestReport({ copied: await copy, recorded });
      setDigestSaving(false);
    }
  };

  const handleRotateTableQr = async (tNum) => {
    setRotatingQrTable(tNum);
    try {
      const res = await commanderFetch('/api/commander/dealer/device-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'rotate_table_qr',
          venue_id: venueId,
          table_number: tNum,
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const d = apiData(json);
        if (d.pairing_code) {
          setPitRotatedQr((prev) => ({ ...prev, [tNum]: d.pairing_code }));
          setPitSheetMap((prev) => ({
            ...prev,
            [tNum]: {
              pairing_code: d.pairing_code,
              pairing_url: d.pairing_url || d.qr_url || '',
              pairing_label: d.pairing_label || '',
              expires_at: d.expires_at || '',
            },
          }));
          setPowerNotice(`Rotated Pairing QR For Table ${tNum}`);
        }
      }
    } finally {
      setRotatingQrTable(null);
    }
  };

  const triggerXmlDownload = (xml, filename) => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const blob = new Blob([xml], { type: 'application/x-apple-aspen-config' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownloadMobileConfig = () => {
    const origin = typeof window !== 'undefined' ? (window.location?.origin || 'https://smarter.poker') : 'https://smarter.poker';
    const xml = generateIpadKioskMobileConfig({ venueName, url: `${origin}/commander/table-tablets` });
    triggerXmlDownload(xml, 'club-commander-table-tablets.mobileconfig');
    setDownloadedProfile(true);
  };

  const handleDownloadSupervisedMdm = () => {
    const origin = typeof window !== 'undefined' ? (window.location?.origin || 'https://smarter.poker') : 'https://smarter.poker';
    const xml = generateSupervisedSingleAppProfile({ venueName, url: `${origin}/commander/table-tablets` });
    triggerXmlDownload(xml, 'club-commander-supervised-mdm.mobileconfig');
    setDownloadedMdmProfile(true);
  };

  const handlePrintPitPairingSheet = () => {
    if (typeof window === 'undefined') return;
    const escapeHtml = (val) => String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
    const cardsHtml = pitTables
      .map((row) => {
        const url = resolveTablePairingUrl(row.tNum);
        const token = resolveTablePairingToken(row.tNum);
        if (!url || !token) return '';
        let svgHtml = '';
        try {
          const sym = qrSymbol(url);
          if (sym) {
            svgHtml = `<svg width="164" height="164" viewBox="-4 -4 ${sym.width} ${sym.width}" shape-rendering="crispEdges"><rect x="-4" y="-4" width="${sym.width}" height="${sym.width}" fill="#FFFFFF"/><path d="${sym.path}" fill="#040D18"/></svg>`;
          }
        } catch {
          svgHtml = '';
        }
        const label = pitSheetMap[row.tNum]?.pairing_label || `Table ${row.tNum}`;
        return `<div class="card">
          <div class="title">Table ${escapeHtml(row.tNum)}</div>
          <div class="sub">${escapeHtml(label)}</div>
          <div class="qr">${svgHtml}</div>
          <div class="hint">Scan With Unauthenticated iPad Camera</div>
        </div>`;
      })
      .filter(Boolean)
      .join('');
    if (!cardsHtml) {
      setPowerNotice('Wait For Signed Pairing Sheet Tokens Before Printing');
      return;
    }
    const win = window.open('', '_blank', 'noopener,noreferrer,width=960,height=780');
    if (!win) {
      setPitSheetView(true);
      setPowerNotice('Switched To Printable Pit Sheet View (Allow Pop-Ups For Direct Print Window)');
      return;
    }
    win.document.write(`<!doctype html><html><head><meta charset="utf-8"/><title>Pit Pairing Sheet - ${escapeHtml(venueName || 'Club Commander')}</title>
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; margin: 20px; color: #0A1829; }
        h1 { font-size: 20px; margin: 0 0 4px; }
        p { font-size: 12px; color: #445E77; margin: 0 0 16px; }
        .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
        .card { border: 1.5px solid #0A1829; border-radius: 12px; padding: 14px; text-align: center; page-break-inside: avoid; }
        .title { font-size: 18px; font-weight: 900; }
        .sub { font-size: 11px; font-family: monospace; color: #445E77; margin-bottom: 8px; }
        .qr { display: flex; justify-content: center; margin: 6px 0; }
        .hint { font-size: 11px; font-weight: 700; margin-top: 6px; }
      </style></head><body>
      <h1>${escapeHtml(venueName || 'Club Commander')} - 1-Click Pit Pairing Sheet</h1>
      <p>Single-Use Signed Pairing Tokens (15-Minute Expiry). Scan Directly On Unpaired Table iPads.</p>
      <div class="grid">${cardsHtml}</div>
      </body></html>`);
    win.document.close();
    setTimeout(() => {
      try {
        win.focus();
        win.print();
      } catch {
        // Print dialog unavailable
      }
    }, 150);
  };

  return (
    <SatinDialog
      id="tablet-kiosk-enhancements-modal"
      open={open}
      onDismiss={() => onClose?.()}
      label="Tablet Fleet Tools"
      style={{ maxWidth: 900, width: '100%', maxHeight: '90dvh', overflowY: 'auto', padding: 20 }}
    >
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{
            width: 40, height: 40, borderRadius: 10,
            background: 'rgba(16, 84, 174, 0.22)', border: '1px solid rgba(16, 84, 174, 0.55)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            <Tablet size={19} color="#F2F7FF" aria-hidden="true" />
          </div>
          <div>
            <h3 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#F2F7FF' }}>
              Tablet Fleet Tools
            </h3>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: '#BDD0E2' }}>
              Roll Call, Pit Pairing, Dealer Audit, Sleep/Wake, And iPadOS MDM Kiosk Profiles.
            </p>
          </div>
        </div>
        <SatinButton
          variant="ghost"
          size="md"
          onClick={() => onClose?.()}
          aria-label="Close Tablet Fleet Tools"
          style={{ minHeight: 44, minWidth: 44, padding: '8px 10px' }}
        >
          <X size={18} aria-hidden="true" />
        </SatinButton>
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
        <SatinButton
          variant={tab === 'roll_call' ? 'primary' : 'secondary'}
          size="sm"
          data-testid="fleet-tools-tab-roll-call"
          onClick={() => setTab('roll_call')}
          style={{ minHeight: 44 }}
        >
          <Radio size={14} aria-hidden="true" /> Morning Roll Call
        </SatinButton>
        <SatinButton
          variant={tab === 'pair_pit' ? 'primary' : 'secondary'}
          size="sm"
          data-testid="fleet-tools-tab-pair-pit"
          onClick={() => { setTab('pair_pit'); setPitIndex(0); }}
          style={{ minHeight: 44 }}
        >
          <QrCode size={14} aria-hidden="true" /> Pair Entire Pit
        </SatinButton>
        <SatinButton
          variant={tab === 'dealer_audit' ? 'primary' : 'secondary'}
          size="sm"
          data-testid="fleet-tools-tab-dealer-audit"
          onClick={() => setTab('dealer_audit')}
          style={{ minHeight: 44 }}
        >
          <ClipboardCheck size={14} aria-hidden="true" /> Dealer Audit
        </SatinButton>
        <SatinButton
          variant={tab === 'activity' ? 'primary' : 'secondary'}
          size="sm"
          data-testid="fleet-tools-tab-activity"
          onClick={() => setTab('activity')}
          style={{ minHeight: 44 }}
        >
          <Activity size={14} aria-hidden="true" /> Recent Activity
        </SatinButton>
        <SatinButton
          variant={tab === 'ipad_kiosk' ? 'primary' : 'secondary'}
          size="sm"
          data-testid="fleet-tools-tab-ipad-kiosk"
          onClick={() => setTab('ipad_kiosk')}
          style={{ minHeight: 44 }}
        >
          <Shield size={14} aria-hidden="true" /> iPad Kiosk Profile
        </SatinButton>
      </div>

      {powerNotice && (
        <div
          data-testid="fleet-tools-notice"
          style={{
            marginBottom: 12,
            padding: '8px 12px',
            borderRadius: 10,
            background: 'rgba(16, 84, 174, 0.22)',
            border: '1px solid #1054AE',
            color: '#F2F7FF',
            fontSize: 12,
            fontWeight: 700,
          }}
        >
          {powerNotice}
        </div>
      )}

      {/* Tab 1: Morning Roll Call + Power + Auto-Dim + Pre-Open Health Digest */}
      {tab === 'roll_call' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <SatinPanel depth="inset" style={{ padding: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}>
                Fleet Status Matrix ({rollCallRows.filter((r) => r.paired).length} Paired)
                {rollCallAt ? ` · Checked ${rollCallAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : ''}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <SatinButton
                  variant="primary"
                  size="sm"
                  disabled={rollCallBusy}
                  data-testid="run-morning-roll-call-btn"
                  onClick={handleRunRollCall}
                  style={{ minHeight: 44 }}
                >
                  {rollCallBusy ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} aria-hidden="true" /> : <Radio size={14} aria-hidden="true" />}
                  {rollCallBusy ? 'Pinging Fleet...' : 'Run Morning Roll Call'}
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={Boolean(powerBusy)}
                  data-testid="sleep-fleet-btn"
                  onClick={() => handleFleetPower('sleep_fleet')}
                  style={{ minHeight: 44 }}
                >
                  <Moon size={14} aria-hidden="true" /> Sleep Fleet
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={Boolean(powerBusy)}
                  data-testid="wake-fleet-btn"
                  onClick={() => handleFleetPower('wake_fleet')}
                  style={{ minHeight: 44 }}
                >
                  <Sun size={14} aria-hidden="true" /> Wake Fleet
                </SatinButton>
                {typeof onResyncFleet === 'function' && (
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    data-testid="reload-idle-tablets-btn"
                    onClick={() => onResyncFleet(null, { reloadIdle: true })}
                    style={{ minHeight: 44 }}
                  >
                    <RefreshCw size={14} aria-hidden="true" /> Update Idle Tablets
                  </SatinButton>
                )}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 225px), 1fr))', gap: 8 }}>
              {rollCallRows.map((row) => (
                <div
                  key={row.tNum}
                  data-testid={`roll-call-row-${row.tNum}`}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: '#0A1829',
                    border: `1px solid ${!row.paired ? '#2A4560' : row.online ? '#1054AE' : 'rgba(239, 68, 68, 0.55)'}`,
                    fontSize: 12,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <span style={{ fontWeight: 800, color: '#F2F7FF' }}>
                      Table {row.tNum}
                      {row.savedTag ? ` (${row.savedTag})` : ''}
                    </span>
                    <span style={{ fontSize: 11, fontWeight: 800, color: !row.paired ? '#9FB3C8' : row.online ? '#F2F7FF' : '#FCA5A5' }}>
                      {!row.paired ? 'Open' : row.online ? 'Online' : 'Offline'}
                    </span>
                  </div>
                  {row.paired && (
                    <>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 11, color: '#BDD0E2', marginBottom: 6 }}>
                        <span>{row.batteryPct !== null ? `${row.batteryPct}%${row.charging ? ' AC' : ''}` : 'Battery N/A'}</span>
                        <span>· Cam: {row.camera}</span>
                        {!row.versionMatch && <span style={{ color: '#FCA5A5', fontWeight: 700 }}>· Update Needed</span>}
                      </div>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input
                          type="text"
                          value={tagDrafts[String(row.tNum)] ?? row.savedTag ?? ''}
                          onChange={(e) => setTagDrafts((prev) => ({ ...prev, [String(row.tNum)]: e.target.value }))}
                          placeholder="Asset Tag (e.g. iPad-04)"
                          aria-label={`Asset Tag For Table ${row.tNum}`}
                          data-testid={`asset-tag-input-${row.tNum}`}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            padding: '5px 8px',
                            borderRadius: 6,
                            border: '1px solid #2A4560',
                            background: '#061220',
                            color: '#F2F7FF',
                            fontSize: 11,
                          }}
                        />
                        <SatinButton
                          variant="ghost"
                          size="sm"
                          disabled={savingTagTable === row.tNum}
                          data-testid={`save-asset-tag-btn-${row.tNum}`}
                          onClick={() => handleSaveAssetTag(row.tNum)}
                          style={{ minHeight: 32, padding: '4px 8px', fontSize: 11 }}
                        >
                          Save
                        </SatinButton>
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
          </SatinPanel>

          {/* Auto-Dim Schedule & Pre-Open Health Digest */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 290px), 1fr))', gap: 12 }}>
            <SatinPanel depth="inset" style={{ padding: 14, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 800, color: '#F2F7FF' }}>Venue Auto-Dim Schedule</span>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#BDD0E2', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(scheduleDraft.enabled)}
                    onChange={(e) => setScheduleDraft((prev) => ({ ...prev, enabled: e.target.checked }))}
                    data-testid="dim-schedule-toggle"
                  />
                  Enabled
                </label>
              </div>
              <div style={{ fontSize: 11, color: '#BDD0E2', lineHeight: 1.6, marginBottom: 10 }}>
                Day ({scheduleDraft.dayStartHour}:00): {scheduleDraft.dayLevel}% · Evening ({scheduleDraft.eveningStartHour}:00): {scheduleDraft.eveningLevel}% · Overnight (0:00): {scheduleDraft.overnightLevel}%
              </div>
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={scheduleSaving}
                data-testid="push-dim-schedule-btn"
                onClick={handleSaveDimSchedule}
                style={{ minHeight: 40 }}
              >
                {scheduleSaving ? 'Pushing Schedule...' : 'Push Schedule To Fleet'}
              </SatinButton>
            </SatinPanel>

            <SatinPanel depth="inset" style={{ padding: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 800, color: '#F2F7FF' }}>Pre-Open Health Digest</span>
                <span style={{ fontSize: 11, fontWeight: 800, color: healthDigest.ready ? '#F2F7FF' : '#FCA5A5' }}>
                  {healthDigest.ready ? 'All Ready' : `${healthDigest.issuesCount} Issues`}
                </span>
              </div>
              <pre
                data-testid="fleet-health-digest-preview"
                style={{
                  margin: '0 0 10px',
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: '#061220',
                  border: '1px solid #2A4560',
                  color: '#BDD0E2',
                  fontSize: 11,
                  whiteSpace: 'pre-wrap',
                  fontFamily: 'monospace',
                }}
              >
                {healthDigest.summaryText}
              </pre>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={digestSaving}
                data-testid="record-health-digest-btn"
                onClick={handleRecordDigest}
                style={{ minHeight: 40 }}
              >
                {digestSaving ? 'Recording...' : 'Record & Copy Digest'}
              </SatinButton>
              {digestReport && (
                <p role="status" className="mt-2 text-sm">
                  {digestReport.recorded ? 'Digest Logged.' : 'Log Entry Not Confirmed. Check The Log Before Retrying.'}{' '}
                  {digestReport.copied ? 'Digest Copied.' : 'Copy Blocked. Select The Digest Above.'}
                </p>
              )}
            </SatinPanel>
          </div>
        </div>
      )}

      {/* Tab 2: Guided Pair Entire Pit Walk-Around Wizard & Printable Pit Pairing Sheet */}
      {tab === 'pair_pit' && (
        <SatinPanel depth="inset" style={{ padding: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
            <div>
              <div style={{ fontSize: 14, fontWeight: 800, color: '#F2F7FF' }}>Pair Entire Pit Walk-Around &amp; Provisioning Sheet</div>
              <div style={{ fontSize: 12, color: '#BDD0E2' }}>
                Signed Single-Use Pairing Tokens For Unauthenticated Table iPads (15-Minute TTL).
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <label style={{ fontSize: 12, color: '#BDD0E2' }}>
                From
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={pitStartTable}
                  onChange={(e) => { setPitStartTable(Number(e.target.value) || 1); setPitIndex(0); }}
                  style={{ width: 58, marginLeft: 6, padding: '4px 6px', borderRadius: 6, border: '1px solid #2A4560', background: '#061220', color: '#F2F7FF' }}
                />
              </label>
              <label style={{ fontSize: 12, color: '#BDD0E2' }}>
                To
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={pitEndTable}
                  onChange={(e) => { setPitEndTable(Number(e.target.value) || 10); setPitIndex(0); }}
                  style={{ width: 58, marginLeft: 6, padding: '4px 6px', borderRadius: 6, border: '1px solid #2A4560', background: '#061220', color: '#F2F7FF' }}
                />
              </label>
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={pitSheetLoading}
                data-testid="refresh-pit-sheet-btn"
                onClick={fetchPitPairingSheet}
                style={{ minHeight: 40 }}
              >
                <RefreshCw size={13} aria-hidden="true" />
                {pitSheetLoading ? 'Minting...' : 'Refresh Tokens'}
              </SatinButton>
              <SatinButton
                variant={pitSheetView ? 'primary' : 'secondary'}
                size="sm"
                data-testid="toggle-pit-sheet-view-btn"
                onClick={() => setPitSheetView((v) => !v)}
                style={{ minHeight: 40 }}
              >
                <QrCode size={13} aria-hidden="true" />
                {pitSheetView ? 'Walk-Around Wizard' : 'Pit Pairing Sheet'}
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={pitSheetLoading}
                data-testid="print-pit-pairing-sheet-btn"
                onClick={handlePrintPitPairingSheet}
                style={{ minHeight: 40 }}
              >
                <Printer size={13} aria-hidden="true" /> Print Pit Sheet
              </SatinButton>
            </div>
          </div>

          {pitSheetError && (
            <div style={{ marginBottom: 12, padding: '8px 12px', borderRadius: 8, background: 'rgba(239, 68, 68, 0.16)', border: '1px solid rgba(239, 68, 68, 0.5)', color: '#FCA5A5', fontSize: 12, fontWeight: 700 }}>
              {pitSheetError}
            </div>
          )}

          {pitSheetView ? (
            <div
              data-testid="pit-pairing-sheet-grid"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(195px, 1fr))',
                gap: 12,
              }}
            >
              {pitTables.map((row) => {
                const url = resolveTablePairingUrl(row.tNum);
                const code = resolveTablePairingToken(row.tNum);
                let sym = null;
                try { sym = url ? qrSymbol(url) : null; } catch { sym = null; }
                return (
                  <div
                    key={row.tNum}
                    data-testid={`pit-sheet-card-${row.tNum}`}
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      background: '#0A1829',
                      border: '1px solid #1054AE',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <div style={{ fontSize: 15, fontWeight: 900, color: '#F2F7FF' }}>Table {row.tNum}</div>
                    {sym ? (
                      <svg
                        aria-label={`Table ${row.tNum} Signed Pairing QR`}
                        width={136}
                        height={136}
                        viewBox={`-4 -4 ${sym.width} ${sym.width}`}
                        shapeRendering="crispEdges"
                        style={{ borderRadius: 8, display: 'block' }}
                      >
                        <rect x="-4" y="-4" width={sym.width} height={sym.width} fill="#FFFFFF" />
                        <path d={sym.path} fill="#040D18" />
                      </svg>
                    ) : (
                      <div style={{ height: 136, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, color: '#9FB3C8', textAlign: 'center' }}>
                        {pitSheetLoading ? 'Minting Signed Token...' : 'Token Pending'}
                      </div>
                    )}
                    <div style={{ fontSize: 11, color: '#BDD0E2', fontFamily: 'monospace' }}>
                      {pitSheetMap[row.tNum]?.pairing_label || (code ? 'Signed Token Active' : 'Pending')}
                    </div>
                    <SatinButton
                      variant="ghost"
                      size="sm"
                      disabled={rotatingQrTable === row.tNum}
                      onClick={() => handleRotateTableQr(row.tNum)}
                      style={{ minHeight: 34, fontSize: 11 }}
                    >
                      {rotatingQrTable === row.tNum ? 'Rotating...' : 'Rotate QR'}
                    </SatinButton>
                  </div>
                );
              })}
            </div>
          ) : activePitRow && (
            <div
              data-testid="pit-wizard-active-card"
              style={{
                padding: 16,
                borderRadius: 12,
                background: '#0A1829',
                border: '1px solid #1054AE',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <div style={{ fontSize: 18, fontWeight: 900, color: '#F2F7FF' }}>
                  Table {activePitRow.tNum} ({pitIndex + 1} Of {pitTables.length})
                </div>
                <span style={{ fontSize: 12, fontWeight: 800, color: activePitRow.paired ? '#F2F7FF' : '#FCA5A5' }}>
                  {activePitRow.paired ? (activePitRow.online ? 'Paired & Online' : 'Paired (Offline)') : 'Open For Pairing'}
                </span>
              </div>
              {activePitQrSvg ? (
                <div style={{ display: 'flex', justifyContent: 'center', padding: '8px 0' }}>
                  <svg
                    data-testid="pit-wizard-qr-svg"
                    aria-label={`Table ${activePitRow.tNum} Pairing QR Code`}
                    width={176}
                    height={176}
                    viewBox={`-4 -4 ${activePitQrSvg.width} ${activePitQrSvg.width}`}
                    shapeRendering="crispEdges"
                    style={{ borderRadius: 10, display: 'block' }}
                  >
                    <rect x="-4" y="-4" width={activePitQrSvg.width} height={activePitQrSvg.width} fill="#FFFFFF" />
                    <path d={activePitQrSvg.path} fill="#040D18" />
                  </svg>
                </div>
              ) : (
                <div style={{ padding: '28px 12px', textAlign: 'center', fontSize: 12, color: '#BDD0E2' }}>
                  {pitSheetLoading ? 'Minting Signed Single-Use Pairing QR...' : 'Tap Refresh Tokens Or Rotate Table QR To Mint A Signed Pairing Token.'}
                </div>
              )}
              <div style={{ fontSize: 12, color: '#BDD0E2', fontFamily: 'monospace', wordBreak: 'break-all' }}>
                Active Signed Pairing Token: {activePitPairingCode || (pitSheetLoading ? 'Minting...' : 'Not Yet Minted')}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={rotatingQrTable === activePitRow.tNum}
                  data-testid="rotate-table-qr-btn"
                  onClick={() => handleRotateTableQr(activePitRow.tNum)}
                  style={{ minHeight: 44 }}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  {rotatingQrTable === activePitRow.tNum ? 'Rotating...' : `Rotate Table ${activePitRow.tNum} QR`}
                </SatinButton>
                <SatinButton
                  variant="ghost"
                  size="sm"
                  disabled={pitIndex <= 0}
                  onClick={() => setPitIndex((i) => Math.max(0, i - 1))}
                  style={{ minHeight: 44 }}
                >
                  Previous Table
                </SatinButton>
                <SatinButton
                  variant="primary"
                  size="sm"
                  disabled={pitIndex >= pitTables.length - 1}
                  data-testid="pit-wizard-next-btn"
                  onClick={() => setPitIndex((i) => Math.min(pitTables.length - 1, i + 1))}
                  style={{ minHeight: 44 }}
                >
                  Next Table
                </SatinButton>
              </div>
            </div>
          )}
        </SatinPanel>
      )}

      {/* Tab 3: Dealer Down vs. Time-Clock Reconciliation Audit */}
      {tab === 'dealer_audit' && (
        <SatinPanel depth="inset" style={{ padding: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <span style={{ fontSize: 13, fontWeight: 800, color: '#F2F7FF' }}>
              Dealer Down &amp; Time-Clock Audit (Last 24h)
            </span>
            <SatinButton variant="ghost" size="sm" onClick={fetchDealerAudit} style={{ minHeight: 40 }}>
              <RefreshCw size={13} aria-hidden="true" /> Refresh Audit
            </SatinButton>
          </div>
          {auditLoading ? (
            <div style={{ padding: 20, textAlign: 'center', color: '#BDD0E2', fontSize: 13 }}>
              Checking Dealer Shifts Against Scanned Downs...
            </div>
          ) : !auditResult || asArray(auditResult.anomalies).length === 0 ? (
            <div data-testid="dealer-audit-clean" style={{ padding: 20, textAlign: 'center', color: '#F2F7FF', fontSize: 13 }}>
              All Dealer Shifts Reconciled Cleanly ({auditResult?.checkedShifts ?? 0} Shifts Checked).
            </div>
          ) : (
            <div data-testid="dealer-audit-anomalies" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {asArray(auditResult.anomalies).map((item, idx) => (
                <div
                  key={`${item.type}-${item.shiftId || idx}`}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: '#0A1829',
                    border: '1px solid rgba(239, 68, 68, 0.55)',
                    color: '#F2F7FF',
                    fontSize: 12,
                    fontWeight: 700,
                  }}
                >
                  {item.message}
                </div>
              ))}
            </div>
          )}
        </SatinPanel>
      )}

      {/* Tab 4: Recent Activity */}
      {tab === 'activity' && (
        <SatinPanel depth="inset" style={{ padding: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <span style={{ fontSize: 13, fontWeight: 800, color: '#F2F7FF' }}>
              Last 20 Tablet Events
            </span>
            <SatinButton variant="ghost" size="sm" onClick={fetchActivityLog} style={{ minHeight: 40 }}>
              <RefreshCw size={13} aria-hidden="true" /> Refresh
            </SatinButton>
          </div>
          {activityLoading ? (
            <div style={{ padding: 20, textAlign: 'center', color: '#BDD0E2', fontSize: 13 }}>
              Loading Tablet Activity...
            </div>
          ) : activityEvents.length === 0 ? (
            <div data-testid="tablet-activity-empty" style={{ padding: 20, textAlign: 'center', color: '#9FB3C8', fontSize: 13 }}>
              No Recent Tablet Events Recorded Yet.
            </div>
          ) : (
            <div data-testid="tablet-activity-list" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {activityEvents.map((ev) => (
                <div
                  key={ev.id}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: '#0A1829',
                    border: '1px solid #2A4560',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#F2F7FF' }}>
                      {ACTION_LABELS[ev.action] || ev.action}
                      {(ev.metadata?.table_number || ev.details?.table_number) ? ` · Table ${ev.metadata?.table_number || ev.details?.table_number}` : ''}
                    </div>
                    <div style={{ fontSize: 11, color: '#9FB3C8' }}>
                      {ev.actor_name || 'Staff'}
                    </div>
                  </div>
                  <span style={{ fontSize: 11, color: '#BDD0E2', fontFamily: 'monospace' }}>
                    {ev.created_at ? new Date(ev.created_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
        </SatinPanel>
      )}

      {/* Tab 5: iPadOS Kiosk Profile + Supervised ABM/MDM Single-App Mode */}
      {tab === 'ipad_kiosk' && (
        <SatinPanel depth="inset" style={{ padding: 16 }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: '#F2F7FF', marginBottom: 6 }}>
            iPadOS Full-Screen Web Clip &amp; Supervised MDM Single-App Mode
          </div>
          <p style={{ margin: '0 0 12px', fontSize: 12, color: '#BDD0E2', lineHeight: 1.5 }}>
            Install The Standard Web Clip Profile With Guided Access For Unmanaged iPads, Or Push The Supervised MDM Single-App Profile Through Apple Business Manager For Zero-Touch Room Deployments.
          </p>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
            <SatinButton
              variant="primary"
              size="md"
              data-testid="download-ipad-mobileconfig-btn"
              onClick={handleDownloadMobileConfig}
              style={{ minHeight: 44 }}
            >
              <Download size={15} aria-hidden="true" /> Download iPad Kiosk Profile (.mobileconfig)
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="md"
              data-testid="download-supervised-mdm-btn"
              onClick={handleDownloadSupervisedMdm}
              style={{ minHeight: 44 }}
            >
              <Shield size={15} aria-hidden="true" /> Download Supervised MDM Profile
            </SatinButton>
            {(downloadedProfile || downloadedMdmProfile) && (
              <span data-testid="ipad-profile-downloaded-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}>
                <CheckCircle2 size={14} aria-hidden="true" /> Profile Downloaded
              </span>
            )}
          </div>
          <ol style={{ margin: 0, paddingLeft: 20, fontSize: 12, color: '#BDD0E2', lineHeight: 1.7 }}>
            <li>Standard iPad: Open Settings → General → VPN &amp; Device Management → Install Club Commander Kiosk Profile, Then Enable Guided Access.</li>
            <li>Supervised Fleet (30+ iPads): Upload The Supervised MDM Profile To Apple Business Manager / Jamf / Mosyle To Enforce Single-App Lock Automatically.</li>
            <li>Launch Club Commander Tablets From The Home Screen And Tap This Device Is Table N To Lock In Full Screen.</li>
          </ol>
        </SatinPanel>
      )}
    </SatinDialog>
  );
}
