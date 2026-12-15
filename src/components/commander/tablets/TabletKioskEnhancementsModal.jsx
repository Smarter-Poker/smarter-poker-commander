/**
 * Manager Fleet Operations & iPadOS Kiosk Setup Modal (Phase 4)
 * Lazy-loaded via next/dynamic({ ssr: false }) from pages/commander/table-tablets.js.
 *
 * Three focused operational tabs:
 *   1. Morning Roll Call: 1-tap ping across all paired tablets + pass/fail matrix
 *   2. Recent Activity: Last 20 tablet pairing, takeover, replacement & resync events
 *   3. iPad Kiosk Profile: 1-tap Apple .mobileconfig Web Clip download + Guided Access guide
 */
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Activity,
  CheckCircle2,
  Download,
  Loader2,
  Radio,
  RefreshCw,
  Shield,
  Tablet,
  X,
} from 'lucide-react';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { generateIpadKioskMobileConfig } from '../../../lib/commander/tabletKioskGuards';

const ACTION_LABELS = {
  tablet_claimed: 'Tablet Claimed',
  tablet_offline_takeover: 'Offline Takeover',
  tablet_active_replaced: 'Active Tablet Replaced',
  tablet_fleet_resynced: 'Fleet Re-Synced',
  device_credentials_revoked: 'All Tablets Unpaired',
  device_credential_revoked: 'Tablet Unpaired',
  device_paired_via_qr: 'Paired Via QR Code',
};

export default function TabletKioskEnhancementsModal({
  open = false,
  initialTab = 'roll_call', // 'roll_call' | 'activity' | 'ipad_kiosk'
  venueId = null,
  venueName = '',
  tables = [],
  displayStatus = null,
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

  useEffect(() => {
    if (open) {
      setTab(initialTab || 'roll_call');
      setDownloadedProfile(false);
    }
  }, [open, initialTab]);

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

  useEffect(() => {
    if (open && tab === 'activity') {
      fetchActivityLog();
    }
  }, [open, tab, fetchActivityLog]);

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
      return {
        tNum,
        paired,
        online,
        batteryPct,
        charging,
        camera,
        version,
        versionMatch,
      };
    });
  }, [tables, displayStatus, liveAppVersion]);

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

  const handleDownloadMobileConfig = () => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const origin = window.location?.origin || 'https://smarter.poker';
    const targetUrl = `${origin}/commander/table-tablets`;
    const xml = generateIpadKioskMobileConfig({ venueName, url: targetUrl });
    const blob = new Blob([xml], { type: 'application/x-apple-aspen-config' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'club-commander-table-tablets.mobileconfig';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setDownloadedProfile(true);
  };

  return (
    <SatinDialog
      id="tablet-kiosk-enhancements-modal"
      open={open}
      onDismiss={() => onClose?.()}
      label="Tablet Fleet Tools"
      style={{ maxWidth: 860, width: '100%', maxHeight: '90dvh', overflowY: 'auto', padding: 20 }}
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
              Morning Roll Call, Recent Pairing Activity, And iPadOS Full-Screen Kiosk Profile.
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

      {/* Tab 1: Morning Roll Call */}
      {tab === 'roll_call' && (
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

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 8 }}>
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
                  <span style={{ fontWeight: 800, color: '#F2F7FF' }}>Table {row.tNum}</span>
                  <span style={{ fontSize: 11, fontWeight: 800, color: !row.paired ? '#9FB3C8' : row.online ? '#F2F7FF' : '#FCA5A5' }}>
                    {!row.paired ? 'Open' : row.online ? 'Online' : 'Offline'}
                  </span>
                </div>
                {row.paired && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 11, color: '#BDD0E2' }}>
                    <span>{row.batteryPct !== null ? `${row.batteryPct}%${row.charging ? ' AC' : ''}` : 'Battery N/A'}</span>
                    <span>· Cam: {row.camera}</span>
                    {!row.versionMatch && <span style={{ color: '#FCA5A5', fontWeight: 700 }}>· Update Needed</span>}
                  </div>
                )}
              </div>
            ))}
          </div>
        </SatinPanel>
      )}

      {/* Tab 2: Recent Activity */}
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

      {/* Tab 3: iPadOS Kiosk Profile */}
      {tab === 'ipad_kiosk' && (
        <SatinPanel depth="inset" style={{ padding: 16 }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: '#F2F7FF', marginBottom: 6 }}>
            iPadOS Full-Screen Web Clip &amp; Guided Access Setup
          </div>
          <p style={{ margin: '0 0 12px', fontSize: 12, color: '#BDD0E2', lineHeight: 1.5 }}>
            Install This Profile On Each Room iPad To Create A Dedicated Full-Screen Home Screen App With Zero Safari URL Bar. Pair With Apple Guided Access To Lock Out The Home Swipe Gesture.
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
            {downloadedProfile && (
              <span data-testid="ipad-profile-downloaded-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}>
                <CheckCircle2 size={14} aria-hidden="true" /> Profile Downloaded
              </span>
            )}
          </div>
          <ol style={{ margin: 0, paddingLeft: 20, fontSize: 12, color: '#BDD0E2', lineHeight: 1.7 }}>
            <li>Open Settings On The iPad → General → VPN &amp; Device Management → Install Club Commander Kiosk Profile.</li>
            <li>Open Settings → Accessibility → Guided Access → Turn On And Set A Room Passcode.</li>
            <li>Launch Club Commander Tablets From The Home Screen, Claim The Table, And Triple-Click The Top Button To Start Guided Access.</li>
          </ol>
        </SatinPanel>
      )}
    </SatinDialog>
  );
}
