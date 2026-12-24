/**
 * TvDiagnosticsDrawer (Dynamically loaded ssr: false on /commander/displays)
 *
 * Remote TV Hardware & Network Diagnostics Inspector:
 *  - Displays on-demand captured native Fire TV Kiosk WebView JPEG frame
 *    (last_proof.thumbnail_data_url) plus structured DOM live proof items
 *  - Shows LAN IP, Wi-Fi RSSI (dBm), HDMI TV power state, Native APK version
 *    (flagging outdated sticks vs PUBLISHED_FIRETV_APK_VERSION), viewport, scale,
 *    fullscreen & wake-lock posture
 *  - Shows 7-day rolling uptime %, disconnect count, FPS, JS heap MB, API p95
 *    latency, WS reconnects, measured clock drift (ms), WebView crash recoveries,
 *    and last feed error
 *  - Provides 1-click Capture Live Proof, Hard Repair Cache, and Replace Stick actions
 */
import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Camera,
  CheckCircle2,
  Cpu,
  HardDrive,
  Monitor,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Wifi,
  Wrench,
  X,
} from 'lucide-react';
import { receiverLabel, receiverReport } from '../../../lib/commander/tvReceiver';
import { SatinButton, SatinDialog } from '../shared/Satin';
import {
  PUBLISHED_FIRETV_APK_VERSION,
  classifyTvHealth,
  isFireTvApkOutdated,
  tvVersionStatus,
} from '../../../lib/commander/displayPrefs';
import { degradedReasonLabel } from '../../../lib/commander/tvLiveProof';
import { deviceZoneOf, tvZoneLabel } from '../../../lib/commander/tvZones';
import { modeLabel } from './TvDeviceControls';

function formatRssiQuality(rssi) {
  if (rssi == null) return 'Not Reported';
  const n = Number(rssi);
  if (!Number.isFinite(n)) return 'N/A';
  if (n >= -55) return `${n} dBm (Strong)`;
  if (n >= -70) return `${n} dBm (Good)`;
  if (n >= -80) return `${n} dBm (Fair)`;
  return `${n} dBm (Weak)`;
}

function formatClockDrift(driftMs) {
  const n = Number(driftMs);
  if (!Number.isFinite(n)) return 'Synced';
  if (Math.abs(n) < 1000) return `${n >= 0 ? '+' : ''}${Math.round(n)} ms`;
  return `${n >= 0 ? '+' : ''}${(n / 1000).toFixed(1)} s`;
}

function DiagnosticReport({ report }) {
  const [feedback, setFeedback] = useState('');
  const copyReport = async () => {
    try {
      await navigator.clipboard.writeText(report);
      setFeedback('Report Copied');
    } catch {
      setFeedback('Select The Report Below And Copy It Manually');
    }
  };
  return (
    <>
      <SatinButton type="button" onClick={copyReport}>Copy Report</SatinButton>
      <span role="status" className="ml-2 text-xs">{feedback}</span>
      <textarea readOnly rows={10} className="w-full p-2 text-xs" aria-label="Diagnostic Report"
        value={report} onFocus={event => event.target.select()} />
    </>
  );
}

export default function TvDiagnosticsDrawer({
  open = false,
  device = null,
  serverVersion = '',
  busy = false,
  capturingProof = false,
  formatSeen,
  onClose,
  onCaptureProof,
  onHardRepair,
  onReplaceStick,
  onRemove,
}) {
  if (!open || !device) return null;

  const cfg = device.config && typeof device.config === 'object' ? device.config : {};
  const tele = cfg.telemetry && typeof cfg.telemetry === 'object' ? cfg.telemetry : {};
  const lastProof = cfg.last_proof && typeof cfg.last_proof === 'object' ? cfg.last_proof : null;
  const thumbUrl = typeof lastProof?.thumbnail_data_url === 'string' && lastProof.thumbnail_data_url.startsWith('data:image/jpeg;base64,')
    ? lastProof.thumbnail_data_url
    : '';
  const health = classifyTvHealth(device);
  const zone = deviceZoneOf(device);
  const reportedSha = String(tele.build_sha || tele.app_version || '').trim();
  const verState = tvVersionStatus(reportedSha, serverVersion);
  const nativeVer = typeof tele.native_app_version === 'string' ? tele.native_app_version.trim() : '';
  const apkOutdated = isFireTvApkOutdated(nativeVer, PUBLISHED_FIRETV_APK_VERSION);
  const hdmiOff = tele.hdmi_connected === false;
  const uptimePct = Number.isFinite(Number(tele.uptime_pct)) ? Number(tele.uptime_pct) : null;
  const disconnects = Number.isFinite(Number(tele.disconnect_count)) ? Number(tele.disconnect_count) : null;
  const degradedReason = degradedReasonLabel(tele.degraded_reason || lastProof?.degraded_reason);
  const name = device.device_name || device.device_id;

  return (
    <SatinDialog
      id="tv-diagnostics-drawer"
      open={open}
      onDismiss={onClose}
      label={`Remote Diagnostics For ${name}`}
      className="max-w-2xl w-full"
    >
      <div
        data-testid={`tv-diagnostics-drawer-${device.device_id}`}
        className="bg-[#0A1829] border border-[#445E77] rounded-2xl overflow-hidden text-[#F2F7FF]"
      >
        {/* Header */}
        <div className="px-5 py-4 bg-[#040D18] border-b border-[#445E77]/70 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Activity className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
              <h3 className="text-base font-bold text-white truncate">
                Remote TV Diagnostics: {name}
              </h3>
              {zone && (
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[#BDD0E2]">
                  {tvZoneLabel(zone)}
                </span>
              )}
            </div>
            <p className="text-xs text-[#9FB3C8] mt-0.5 font-mono">
              {device.device_id} · {device.is_online ? 'Online' : 'Offline'}
              {device.last_heartbeat && typeof formatSeen === 'function' ? ` · Seen ${formatSeen(device.last_heartbeat)}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Remote TV Diagnostics"
            className="p-2 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] hover:text-white min-w-[40px] min-h-[40px] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          {!device.is_online && <section className="space-y-2 text-sm">
            <h3 className="font-bold">Reconnect This TV</h3>
            <ol className="list-decimal space-y-1 pl-5">
              <li>Check TV Power, HDMI Input And Fire Stick Wi-Fi.</li>
              <li>Reopen Commander TV On The Same Stick. Keep Its App Data.</li>
              <li>If A Code Appears, Pair It Here. Replace An Offline TV Only After Checking Its Name And Location.</li>
              <li>Refresh Devices And Check The Reported Screen.</li>
            </ol>
          </section>}
          {/* Active Hardware / Network Warnings */}
          {(hdmiOff || apkOutdated || health.warnings.length > 0 || degradedReason) && (
            <div className="rounded-xl bg-[#2A0A0A] border border-[#EF4444]/60 p-3 space-y-1.5" role="status">
              <p className="text-xs font-bold text-[#EF4444] flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
                Active Hardware &amp; Feed Alerts
              </p>
              <div className="flex flex-wrap gap-1.5">
                {hdmiOff && (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#040D18] border border-[#EF4444]/70 text-[#EF4444]">
                    HDMI Disconnected / TV Off
                  </span>
                )}
                {apkOutdated && (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#040D18] border border-[#1054AE] text-[#F2F7FF]">
                    Fire TV APK Update Available (V{PUBLISHED_FIRETV_APK_VERSION})
                  </span>
                )}
                {degradedReason && (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#040D18] border border-[#EF4444]/70 text-[#EF4444]">
                    {degradedReason}
                  </span>
                )}
                {health.warnings.map((w) => (
                  <span key={w} className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">
                    {w}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Live Captured Frame & DOM Proof */}
          <div className="rounded-xl bg-[#040D18] border border-[#445E77]/70 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2] flex items-center gap-1.5">
                <Camera className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                Live Proof &amp; Captured Frame
              </span>
              {lastProof?.captured_at && typeof formatSeen === 'function' && (
                <span className="text-[11px] text-[#9FB3C8]">
                  Captured {formatSeen(lastProof.captured_at)}
                </span>
              )}
            </div>

            {thumbUrl ? (
              <div className="rounded-lg overflow-hidden border border-[#445E77] bg-[#040D18]" data-testid="tv-diagnostics-thumbnail">
                <img
                  src={thumbUrl}
                  alt={`Captured Live Frame From ${name}`}
                  className="w-full h-auto max-h-48 object-contain block mx-auto"
                />
              </div>
            ) : (
              <p className="text-xs text-[#9FB3C8]">
                {lastProof
                  ? 'DOM Live Proof Captured. Real Frame Thumbnails Capture Automatically On Native Fire TV Kiosk v1.3.0+.'
                  : 'No Live Proof Captured Yet. Click Capture Live Proof Below To Verify What This TV Is Displaying.'}
              </p>
            )}

            {lastProof && (
              <div className="text-xs text-[#BDD0E2] space-y-1">
                <p>
                  <span className="text-[#9FB3C8]">Rendered Title:</span>{' '}
                  <span className="font-semibold text-white">{lastProof.title || lastProof.screen}</span>
                </p>
                {Array.isArray(lastProof.visible_items) && lastProof.visible_items.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {lastProof.visible_items.map((item) => (
                      <span key={item} className="text-[11px] px-2 py-0.5 rounded bg-[#132A42] text-[#F2F7FF]">
                        {item}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Hardware & Network Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-xl bg-[#040D18] border border-[#445E77]/70 p-3.5 space-y-2">
              <p className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2] flex items-center gap-1.5">
                <Wifi className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                Hardware &amp; Network
              </p>
              <dl className="grid grid-cols-2 gap-y-1.5 text-xs">
                <dt className="text-[#9FB3C8]">Receiver</dt>
                <dd className="text-right">{receiverLabel(tele.receiver)}</dd>
                <dt className="text-[#9FB3C8]">Model / OS</dt>
                <dd className="text-right break-words">{[tele.receiver?.model, tele.receiver?.os].filter(Boolean).join(' / ') || 'Not Reported'}</dd>
                <dt className="text-[#9FB3C8]">Site Quota Left</dt>
                <dd className="text-right">{Number.isInteger(tele.receiver?.available) ? tele.receiver.available + ' MB' : 'Not Reported'}</dd>
                <dt className="text-[#9FB3C8]">LAN IP</dt>
                <dd className="font-mono text-right text-white">{tele.lan_ip || 'Not Reported'}</dd>
                <dt className="text-[#9FB3C8]">Wi-Fi Signal</dt>
                <dd className="font-mono text-right text-white">{formatRssiQuality(tele.wifi_rssi)}</dd>
                <dt className="text-[#9FB3C8]">HDMI Output</dt>
                <dd className={`font-semibold text-right ${hdmiOff ? 'text-[#EF4444]' : 'text-white'}`}>
                  {tele.hdmi_connected === false ? 'Disconnected / Off' : (tele.hdmi_connected === true ? 'Connected' : 'Not Reported')}
                </dd>
                <dt className="text-[#9FB3C8]">Kiosk APK</dt>
                <dd className="font-mono text-right text-white">
                  {nativeVer ? `v${nativeVer}` : 'Not Reported'}
                </dd>
                <dt className="text-[#9FB3C8]">Viewport</dt>
                <dd className="font-mono text-right text-white">
                  {tele.viewport || 'Unknown'}{tele.stage_scale ? ` (${Math.round(Number(tele.stage_scale) * 100)}%)` : ''}
                </dd>
                <dt className="text-[#9FB3C8]">Web Build</dt>
                <dd className={`font-mono text-right ${verState === 'outdated' ? 'text-[#EF4444]' : 'text-white'}`}>
                  {reportedSha ? reportedSha.slice(0, 8) : 'Unknown'}
                </dd>
              </dl>
            </div>

            <div className="rounded-xl bg-[#040D18] border border-[#445E77]/70 p-3.5 space-y-2">
              <p className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2] flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                Runtime &amp; Reliability
              </p>
              <dl className="grid grid-cols-2 gap-y-1.5 text-xs">
                <dt className="text-[#9FB3C8]">7-Day Uptime</dt>
                <dd className="font-mono text-right text-white">{uptimePct !== null ? `${uptimePct}%` : 'Collecting'}</dd>
                <dt className="text-[#9FB3C8]">Connection Gaps (7d)</dt>
                <dd className="font-mono text-right text-white">{disconnects !== null ? disconnects : 0}</dd>
                <dt className="text-[#9FB3C8]">Frame Rate / Heap</dt>
                <dd className="font-mono text-right text-white">
                  {Number.isFinite(Number(tele.fps)) ? `${tele.fps} FPS` : 'N/A'} · {Number.isFinite(Number(tele.heap_mb)) ? `${tele.heap_mb} MB` : 'N/A'}
                </dd>
                <dt className="text-[#9FB3C8]">API p95 / WS Drops</dt>
                <dd className="font-mono text-right text-white">
                  {Number.isFinite(Number(tele.api_p95_ms)) ? `${tele.api_p95_ms} ms` : 'N/A'} · {Number.isFinite(Number(tele.ws_reconnects)) ? tele.ws_reconnects : 0}
                </dd>
                <dt className="text-[#9FB3C8]">Clock Drift</dt>
                <dd className="font-mono text-right text-white">{formatClockDrift(tele.clock_drift_ms)}</dd>
                <dt className="text-[#9FB3C8]">Crash Recoveries</dt>
                <dd className="font-mono text-right text-white">{Number.isFinite(Number(tele.render_crashes)) ? Number(tele.render_crashes) : 0}</dd>
              </dl>
            </div>
          </div>

          {Array.isArray(tele.gaps) && tele.gaps.length > 0 && (
            <details className="cmd-hub-group text-sm">
              <summary className="cursor-pointer">Recent Connection Gaps</summary>
              {tele.gaps.map(([start, end]) => (
                <p key={end}>{formatSeen?.(start) || start} To {formatSeen?.(end) || end}</p>
              ))}
            </details>
          )}
          <details className="cmd-hub-group text-sm">
            <summary className="cursor-pointer">Diagnostic Report</summary>
            <p className="text-xs my-2">Profile IDs Reset When App Data Is Cleared. Site Quota Is Browser Storage. HDMI And Startup Support Vary By Device.</p>
            <DiagnosticReport key={device.device_id} report={receiverReport(device, health)} />
          </details>

          {/* Active Screen & Error Summary */}
          <div className="rounded-xl bg-[#040D18] border border-[#445E77]/70 p-3 text-xs flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#BDD0E2] flex items-center gap-1.5">
              <Monitor className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              Last Known Route: <strong className="text-white">{modeLabel(device.reported_screen || device.display_mode || 'rotation')}</strong>
            </span>
            {tele.last_error_code ? (
              <span className="text-[#EF4444] font-semibold flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                Last Feed Error: {tele.last_error_code}
              </span>
            ) : (
              <span className="text-[#BDD0E2] flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                Zero Recent Feed Errors
              </span>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 bg-[#040D18] border-t border-[#445E77]/70 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <SatinButton
              variant="primary"
              size="sm"
              type="button"
              disabled={busy || capturingProof}
              data-testid="tv-diag-capture-proof-btn"
              onClick={() => onCaptureProof?.(device)}
              className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Camera className="w-3.5 h-3.5" aria-hidden="true" />
              {capturingProof ? 'Capturing...' : 'Capture Live Proof'}
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              type="button"
              disabled={busy}
              data-testid="tv-diag-hard-repair-btn"
              onClick={() => onHardRepair?.(device)}
              className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Wrench className="w-3.5 h-3.5" aria-hidden="true" />
              Hard Repair Cache
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              type="button"
              disabled={busy}
              data-testid="tv-diag-replace-stick-btn"
              onClick={() => onReplaceStick?.(device)}
              className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              Replace Stick
            </SatinButton>
            {typeof onRemove === 'function' && (
              <SatinButton
                variant="danger"
                size="sm"
                type="button"
                disabled={busy}
                data-testid="tv-diag-remove-btn"
                aria-label={`Remove ${name}`}
                onClick={() => onRemove(device)}
                className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                Remove TV
              </SatinButton>
            )}
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            type="button"
            onClick={onClose}
            className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <HardDrive className="w-3.5 h-3.5" aria-hidden="true" />
            Done
          </SatinButton>
        </div>
      </div>
    </SatinDialog>
  );
}
