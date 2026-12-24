/**
 * VenueScannerHealthDashboard
 * Venue-Wide Scanner & Station Health Dashboard + Audio Pack / Loud-Room Flash
 * controls + Staff Training Sandbox Scan Drill launcher.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, AlertTriangle, BatteryCharging, CheckCircle2, Radio, RefreshCw, Shield, Volume2 } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import {
  SCAN_AUDIO_PACKS,
  getScanAudioPrefs,
  setScanAudioPrefs,
  playScanTone,
} from '../../../lib/commander/scanFeedback';
import { getActiveDirectSerialScanners } from '../../../lib/commander/hardwareWedge';
import { isSandboxMode, setSandboxMode, SANDBOX_SCAN_FIXTURES } from '../../../lib/commander/sandboxMode';
import { isBleBatterySupported, connectBleScannerBattery } from '../../../lib/commander/bleScannerBattery';

export default function VenueScannerHealthDashboard({ venueId }) {
  const [hours, setHours] = useState(24);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [audioPrefs, setAudioPrefsState] = useState(() => getScanAudioPrefs());
  const [sandboxOn, setSandboxOn] = useState(() => isSandboxMode());
  const [serialScanners, setSerialScanners] = useState([]);
  const [bleBattery, setBleBattery] = useState(null);
  const [bleBusy, setBleBusy] = useState(false);
  const [bleError, setBleError] = useState('');
  const [bleSupported, setBleSupported] = useState(false);
  const bleConnRef = useRef(null);

  useEffect(() => {
    setBleSupported(isBleBatterySupported());
    return () => {
      try { bleConnRef.current?.disconnect?.(); } catch { /* ignore */ }
      bleConnRef.current = null;
    };
  }, []);

  const handleDisconnectBleBattery = () => {
    try { bleConnRef.current?.disconnect?.(); } catch { /* ignore */ }
    bleConnRef.current = null;
    setBleBattery(null);
    setBleError('');
  };

  const handlePairBleBattery = async () => {
    if (!bleSupported || bleBusy) return;
    setBleBusy(true);
    setBleError('');
    try {
      try { bleConnRef.current?.disconnect?.(); } catch { /* ignore */ }
      bleConnRef.current = null;
      const conn = await connectBleScannerBattery({
        onBatteryLevel: (info) => setBleBattery({ ...info, disconnected: false }),
        onDisconnect: () => setBleBattery((prev) => (prev ? { ...prev, disconnected: true } : null)),
      });
      bleConnRef.current = conn;
      if (conn?.batteryPct != null) {
        setBleBattery({ deviceName: conn.deviceName, batteryPct: conn.batteryPct, isLow: conn.isLow, disconnected: false });
      }
    } catch (err) {
      setBleError(err?.message || 'Bluetooth Battery Pairing Cancelled');
    } finally {
      setBleBusy(false);
    }
  };

  const loadHealth = useCallback(async (h = hours) => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({
        hours: String(h),
        ...(venueId ? { venue_id: String(venueId) } : {}),
      });
      const res = await commanderFetch(`/api/commander/reports/scanner-health?${qs.toString()}`);
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Could Not Load Scanner Health');
        setError(msg);
        return;
      }
      setData(json.data || null);
      setSerialScanners(getActiveDirectSerialScanners());
    } catch {
      setError('Network Error Loading Scanner Health');
    } finally {
      setLoading(false);
    }
  }, [hours, venueId]);

  useEffect(() => {
    loadHealth(hours);
  }, [hours, loadHealth]);

  const handlePackChange = (audioPack) => {
    const updated = setScanAudioPrefs({ audioPack });
    setAudioPrefsState(updated);
    playScanTone('success', { audioPack });
  };

  const handleToggleFlash = () => {
    const updated = setScanAudioPrefs({ loudRoomFlash: !audioPrefs.loudRoomFlash });
    setAudioPrefsState(updated);
    if (updated.loudRoomFlash) playScanTone('success');
  };

  const handleToggleSandbox = () => {
    const next = setSandboxMode(!sandboxOn);
    setSandboxOn(next);
  };

  return (
    <div
      data-testid="venue-scanner-health-dashboard"
      className="rounded-2xl border border-[#2A4560] bg-[#0D1E31] p-5 text-[#F2F7FF] space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#1054AE]/25 border border-[#1054AE] flex items-center justify-center">
            <Activity className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div>
            <h3 className="text-base font-bold text-[#F2F7FF]">Venue Scanner &amp; Station Health</h3>
            <p className="text-xs text-[#9FB3C8]">
              Live Per-Station S740 Latency, Reject Rates, Dual-Scanner Web Serial Ports, Audio Packs, And Sandbox Drill.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <select
            aria-label="Scanner Health Window"
            value={hours}
            onChange={(e) => setHours(Number(e.target.value))}
            className="h-9 rounded-lg border border-[#2A4560] bg-[#0A1829] px-3 text-xs font-semibold text-[#F2F7FF]"
          >
            <option value={8}>Last 8 Hours</option>
            <option value={24}>Last 24 Hours</option>
            <option value={72}>Last 72 Hours</option>
          </select>
          <SatinButton type="button" variant="secondary" size="sm" onClick={() => loadHealth(hours)} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 mr-1 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </SatinButton>
          {bleSupported && (
            <>
              <SatinButton
                type="button"
                variant={bleBattery?.isLow && !bleBattery?.disconnected ? 'danger' : 'secondary'}
                size="sm"
                onClick={handlePairBleBattery}
                disabled={bleBusy}
                data-testid="pair-ble-scanner-battery-btn"
              >
                <BatteryCharging className="w-3.5 h-3.5 mr-1" />
                {bleBattery
                  ? (bleBattery.disconnected
                    ? `${bleBattery.deviceName}: Disconnected (Re-Pair)`
                    : `${bleBattery.deviceName}: ${bleBattery.batteryPct}%${bleBattery.isLow ? ' (Low!)' : ''}`)
                  : 'Pair S740 Battery'}
              </SatinButton>
              {bleBattery && !bleBattery.disconnected && (
                <SatinButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={handleDisconnectBleBattery}
                  data-testid="disconnect-ble-scanner-battery-btn"
                >
                  Disconnect
                </SatinButton>
              )}
            </>
          )}
        </div>
      </div>

      {bleError && (
        <div role="status" className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#F2F7FF]">
          {bleError}
        </div>
      )}
      {bleBattery?.isLow && !bleBattery?.disconnected && (
        <div role="alert" className="rounded-xl border border-[#EF4444]/60 bg-[#EF4444]/15 px-3 py-2 text-xs font-bold text-[#F2F7FF] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-[#EF4444]" />
          <span>Low Scanner Battery: {bleBattery.deviceName} Is At {bleBattery.batteryPct}% - Dock S740 On Charger Soon.</span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="rounded-xl border border-[#2A4560] bg-[#0A1829] p-3">
          <div className="flex items-center gap-1.5 text-xs font-bold text-[#BDD0E2] mb-2">
            <Volume2 className="w-3.5 h-3.5 text-[#F2F7FF]" />
            Role Audio Pack
          </div>
          <select
            aria-label="Role Audio Pack"
            value={audioPrefs.audioPack || 'default'}
            onChange={(e) => handlePackChange(e.target.value)}
            className="w-full h-9 rounded-lg border border-[#2A4560] bg-[#0D1E31] px-2.5 text-xs font-semibold text-[#F2F7FF]"
          >
            {Object.values(SCAN_AUDIO_PACKS).map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </div>

        <div className="rounded-xl border border-[#2A4560] bg-[#0A1829] p-3 flex items-center justify-between gap-2">
          <div>
            <p className="text-xs font-bold text-[#BDD0E2]">Loud-Room Visual Flash</p>
            <p className="text-[11px] text-[#9FB3C8]">Screen-Edge Color Flash On Scan</p>
          </div>
          <SatinButton
            type="button"
            size="sm"
            variant={audioPrefs.loudRoomFlash ? 'primary' : 'secondary'}
            onClick={handleToggleFlash}
          >
            {audioPrefs.loudRoomFlash ? 'Enabled' : 'Off'}
          </SatinButton>
        </div>

        <div className="rounded-xl border border-[#2A4560] bg-[#0A1829] p-3 flex items-center justify-between gap-2">
          <div>
            <p className="text-xs font-bold text-[#BDD0E2] flex items-center gap-1">
              <Shield className="w-3.5 h-3.5 text-[#F2F7FF]" />
              Sandbox Scan Drill
            </p>
            <p className="text-[11px] text-[#9FB3C8]">
              {sandboxOn ? `${Object.keys(SANDBOX_SCAN_FIXTURES).length} Synthetic Test Cards Active` : 'Zero-Write Staff Scan Training'}
            </p>
          </div>
          <SatinButton
            type="button"
            size="sm"
            variant={sandboxOn ? 'primary' : 'secondary'}
            onClick={handleToggleSandbox}
            data-testid="toggle-sandbox-scan-mode"
          >
            {sandboxOn ? 'Active' : 'Start Drill'}
          </SatinButton>
        </div>
      </div>

      {serialScanners.length > 0 && (
        <div className="rounded-xl border border-[#1054AE]/50 bg-[#0A1829] p-3 flex flex-wrap items-center gap-3 text-xs">
          <span className="inline-flex items-center gap-1.5 font-bold text-[#F2F7FF]">
            <Radio className="w-3.5 h-3.5" />
            Direct Web Serial Scanners ({serialScanners.length}):
          </span>
          {serialScanners.map((sc) => (
            <span key={sc.scannerId} className="px-2 py-0.5 rounded-full bg-[#132A42] border border-[#2A4560] font-mono text-[11px]">
              {sc.scannerId} ({sc.scanCount} Scans)
            </span>
          ))}
        </div>
      )}

      {error && (
        <p className="rounded-lg border border-[#EF4444]/50 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#EF4444]">{error}</p>
      )}

      {data && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="rounded-xl border border-[#2A4560] bg-[#0A1829] p-3">
              <p className="text-[11px] text-[#9FB3C8]">Active Stations</p>
              <p className="text-xl font-extrabold">{data.totals?.stations ?? 0}</p>
            </div>
            <div className="rounded-xl border border-[#2A4560] bg-[#0A1829] p-3">
              <p className="text-[11px] text-[#9FB3C8]">Healthy</p>
              <p className="text-xl font-extrabold text-[#F2F7FF]">{data.totals?.healthy ?? 0}</p>
            </div>
            <div className="rounded-xl border border-[#2A4560] bg-[#0A1829] p-3">
              <p className="text-[11px] text-[#9FB3C8]">Degraded</p>
              <p className="text-xl font-extrabold text-[#EF4444]">{data.totals?.degraded ?? 0}</p>
            </div>
            <div className="rounded-xl border border-[#2A4560] bg-[#0A1829] p-3">
              <p className="text-[11px] text-[#9FB3C8]">Total Scans</p>
              <p className="text-xl font-extrabold">{data.totals?.total_scans ?? 0}</p>
            </div>
          </div>

          <div
            tabIndex={0}
            role="region"
            aria-label="Scanner Station Health Table"
            className="overflow-x-auto rounded-xl border border-[#2A4560] focus:outline-none focus:ring-2 focus:ring-[#1054AE]"
          >
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0A1829] text-[#9FB3C8] border-b border-[#2A4560]">
                <tr>
                  <th className="px-3 py-2">Station</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Scans</th>
                  <th className="px-3 py-2">Avg HID Latency</th>
                  <th className="px-3 py-2">Reject Rate</th>
                  <th className="px-3 py-2">Diagnostics</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2A4560]">
                {(data.stations || []).length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-4 text-center text-[#9FB3C8]">
                      No Station Scan Telemetry Recorded In The Last {hours} Hours.
                    </td>
                  </tr>
                ) : (
                  (data.stations || []).map((st) => (
                    <tr key={st.station_id} className="bg-[#0D1E31]">
                      <td className="px-3 py-2 font-semibold">{st.label}</td>
                      <td className="px-3 py-2">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${
                          st.health === 'healthy'
                            ? 'bg-[#1054AE]/25 text-[#F2F7FF]'
                            : st.health === 'degraded'
                              ? 'bg-[#EF4444]/20 text-[#EF4444]'
                              : 'bg-[#132A42] text-[#BDD0E2]'
                        }`}>
                          {st.health === 'healthy' ? <CheckCircle2 className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
                          {st.health}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-mono">{st.total_scans}</td>
                      <td className="px-3 py-2 font-mono">{st.avg_inter_key_ms != null ? `${st.avg_inter_key_ms}ms` : '-'}</td>
                      <td className="px-3 py-2 font-mono">{st.reject_rate_pct}%</td>
                      <td className="px-3 py-2 text-[#BDD0E2]">{st.warnings?.length ? st.warnings.join('; ') : 'Optimal'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <CashierFailures cashier={data.cashier} hours={hours} />
        </div>
      )}
    </div>
  );
}

/** Cage requests the server turned away: what failed (ours to fix) first, then what a rule refused. */
export function CashierFailures({ cashier, hours }) {
  return (
    <SatinPanel as="section" depth="inset" className="p-4 space-y-3" aria-label="Cashier Failures" data-testid="cashier-failures">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-bold">Cashier Failures</h4>
        {cashier && <p className="text-xs text-[#BDD0E2]">{cashier.failed} Failed · {cashier.refused} Refused{cashier.truncated ? ' (Latest 1,000)' : ''}</p>}
      </div>
      {!cashier
        ? <p role="alert" className="text-xs text-[#EF4444]">Cashier Failures Could Not Be Read. Refresh To Try Again.</p>
        : cashier.reasons.length === 0
          ? <p className="text-xs text-[#BDD0E2]">No Cashier Request Was Turned Away In The Last {hours} Hours.</p>
          : (
            <ul className="space-y-2 m-0 p-0 list-none">
              {cashier.reasons.slice(0, 12).map((r) => (
                <SatinPanel as="li" depth="row" key={`${r.action}-${r.code}-${r.kind}`} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                  <span className="min-w-0">
                    <strong className="block">{r.label}</strong>
                    <span className="block font-mono text-[#BDD0E2] break-words" translate="no">{r.code}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <strong className={r.kind === 'failed' ? 'text-[#EF4444]' : ''}>{r.kind === 'failed' ? 'Failed' : 'Refused'} {r.count}</strong>
                    <span className="block text-[#BDD0E2]">{new Date(r.last_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
                  </span>
                </SatinPanel>
              ))}
            </ul>
          )}
    </SatinPanel>
  );
}
