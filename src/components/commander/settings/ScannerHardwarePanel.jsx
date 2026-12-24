/**
 * ScannerHardwarePanel - Socket Mobile S740 Setup Sheet & Live Diagnostics Tester
 *
 * Dynamically loaded inside /commander/settings (More / Related Pages tab) so it adds
 * 0 kB to Settings' First-Load JS budget. Provides:
 *  - Audio scan chime preference toggle + tone test
 *  - Live Socket Mobile S740 / USB wedge diagnostics (ms/char, Enter suffix, payload type)
 *  - Official verified Socket Mobile S740 Code 128B command barcodes + printable Setup Sheet
 *  - Scannable Club Commander Test QR (`CMD-DIAG-TEST-0001`) for instant verification
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { qrImageUrl } from '../../../lib/commander/qrSymbol';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Printer,
  QrCode,
  RefreshCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { buildCode128DataUrl, buildCode128Svg } from '../../../lib/commander/code128Svg';
import {
  attachWindowHardwareWedge,
  autoReconnectDirectSerialScanner,
  connectDirectSerialScanner,
  HARDWARE_SCAN_EVENT,
  isDirectHardwareScannerSupported,
} from '../../../lib/commander/hardwareWedge';
import {
  getLocalScannerTestResult,
  getScanAudioPrefs,
  isScanSoundEnabled,
  playScanTone,
  recordLocalScannerTestResult,
  SCAN_SOUND_CHANGE_EVENT,
  SCAN_TELEMETRY_EVENT_TYPES,
  setScanAudioPrefs,
  setScanSoundEnabled,
} from '../../../lib/commander/scanFeedback';
import { printHtml } from '../../../lib/commander/receiptTemplates';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getVenueId } from '../../../lib/commander/clientAuth';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';

// Desk Stations (per-computer hardware profiles + scanner health), loaded on demand.
const DeskStationsPanel = dynamic(() => import('./DeskStationsPanel'), { ssr: false });
const ComplianceScanAuditFleetPanel = dynamic(() => import('./ComplianceScanAuditFleetPanel'), { ssr: false });
const VenueScannerHealthDashboard = dynamic(() => import('./VenueScannerHealthDashboard'), { ssr: false });

const DIAGNOSTIC_TEST_QR = 'CMD-DIAG-TEST-0001';
const SCAN_TELEMETRY_EVENT_SET = new Set(SCAN_TELEMETRY_EVENT_TYPES);
const BENCH_TEST_ITEMS = Object.freeze([
  { id: 's740_test_qr', label: '1. Paired Socket S740 Scans Test QR With < 55ms/Key' },
  { id: 'pdf417_dl', label: '2. Driver License PDF417 Populates Add Member Fields' },
  { id: 'tablet_torch', label: '3. Table Tablet Camera Reads QR & Torch Toggles Cleanly' },
  { id: 'thermal_print', label: '4. Thermal Seat Card / Temp QR Pass Prints Without Popup' },
]);

// Official Socket Mobile S740 / 700-Series Code 128 Command Barcodes
export const SOCKET_S740_COMMAND_BARCODES = Object.freeze([
  {
    id: 'factory-reset',
    label: '1. Factory Reset (Unpair First)',
    detail: 'Clears Old Pairings And Restores Default HID + Enter Suffix. Scanner Powers Off.',
    code: '#FNB00F0#',
  },
  {
    id: 'basic-hid',
    label: '2. Basic Mode (Bluetooth HID Keyboard)',
    detail: 'Required For Club Commander In Chrome Or Safari On Mac, iPad, And Windows.',
    code: '#FNB00F40001#',
  },
  {
    id: 'mobile-trigger',
    label: '3. Manual Trigger Mode (Default)',
    detail: 'Scans Only When Staff Press The Trigger Button.',
    code: '#FNB 41FBA50000#',
  },
  {
    id: 'auto-stand',
    label: '4. Auto Stand Presentation Mode',
    detail: 'Auto-Scans Hands-Free When Placed In A Socket Charging Dock Or Stand.',
    code: '#FNB 41FBA50003#',
  },
]);

function formatKindLabel(kind) {
  switch (kind) {
    case 'member_card':
      return 'Member QR Card';
    case 'staff_badge':
      return 'Staff / Dealer Badge QR';
    case 'receipt_verify':
      return 'Signed Receipt / Voucher QR';
    case 'bag_tag':
      return 'Tournament Bag Tag QR';
    case 'seat_transfer':
      return 'Must-Move Seat Transfer QR';
    case 'aamva_id':
      return 'Driver License PDF417';
    case 'magstripe':
      return 'ID MagStripe';
    case 'satellite_voucher':
      return 'Satellite Voucher';
    case 'bounty_envelope':
      return 'Mystery Bounty Envelope';
    case 'world_hub_profile':
      return 'Smarter.Poker Profile QR';
    case 'barcode_id':
      return 'Barcode Or RFID Token';
    default:
      return 'Raw Hardware Scan';
  }
}

function maskDiagnosticPreview(parsed) {
  if (!parsed) return '';
  if (parsed.kind === 'aamva_id' || parsed.kind === 'magstripe') {
    const name = parsed.fullName ? `${parsed.fullName} (PII Masked)` : 'Driver License Parsed (PII Masked)';
    return name;
  }
  return String(parsed.code || parsed.raw || '').slice(0, 64);
}

export default function ScannerHardwarePanel() {
  const [soundOn, setSoundOn] = useState(() => isScanSoundEnabled());
  const [audioPrefs, setAudioPrefs] = useState(() => getScanAudioPrefs());
  const [lastVerifiedTest, setLastVerifiedTest] = useState(() => getLocalScannerTestResult());
  const [directSerialSupported, setDirectSerialSupported] = useState(false);
  const [directSerialStatus, setDirectSerialStatus] = useState('idle');
  const [directSerialError, setDirectSerialError] = useState('');
  const directDisconnectRef = useRef(null);
  const [diagLog, setDiagLog] = useState([]);
  const [liveListening, setLiveListening] = useState(true);
  const [telemetry, setTelemetry] = useState(null);
  const [telemetryLoading, setTelemetryLoading] = useState(false);
  const [benchChecks, setBenchChecks] = useState({});
  const lastRecordedScanRef = useRef({ key: '', at: 0 });

  useEffect(() => {
    const supported = isDirectHardwareScannerSupported();
    setDirectSerialSupported(supported);
    if (supported) {
      autoReconnectDirectSerialScanner({
        onStatus: (st) => setDirectSerialStatus(st === 'connected' ? 'connected' : 'idle'),
        onError: () => setDirectSerialStatus('idle'),
      }).then((disconnectFn) => {
        if (typeof disconnectFn === 'function') {
          directDisconnectRef.current = disconnectFn;
        }
      }).catch(() => {});
    }
    return () => {
      try { directDisconnectRef.current?.(); } catch { /* ignore */ }
      directDisconnectRef.current = null;
    };
  }, []);

  useEffect(() => {
    const syncSound = () => setSoundOn(isScanSoundEnabled());
    window.addEventListener(SCAN_SOUND_CHANGE_EVENT, syncSound);
    window.addEventListener('storage', syncSound);
    return () => {
      window.removeEventListener(SCAN_SOUND_CHANGE_EVENT, syncSound);
      window.removeEventListener('storage', syncSound);
    };
  }, []);

  const loadTelemetry = async () => {
    const venueId = getVenueId();
    if (!venueId) return;
    setTelemetryLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/activity?venue_id=${encodeURIComponent(venueId)}&limit=200`);
      if (!res.ok) {
        setTelemetry(null);
        return;
      }
      const json = await readJson(res);
      const rows = asArray(json?.events).length > 0 ? asArray(json?.events) : asArray(json?.data);
      const nowMs = Date.now();
      const oneHourAgo = nowMs - 3600 * 1000;
      const scanRows = rows.filter((r) => SCAN_TELEMETRY_EVENT_SET.has(String(r?.event_type || '')));
      const scansLastHour = scanRows.filter((r) => {
        const ts = Date.parse(r?.created_at || '');
        return Number.isFinite(ts) && ts >= oneHourAgo;
      }).length;
      const blockedCount = scanRows.filter((r) => r.event_type === 'qr_scan_blocked' || r.event_type === 'qr_card_revoked').length;
      const speeds = scanRows
        .map((r) => Number(r?.metadata?.avg_interkey_ms))
        .filter((v) => Number.isFinite(v) && v > 0);
      const avgInterKeyMs = speeds.length > 0 ? Math.round(speeds.reduce((a, b) => a + b, 0) / speeds.length) : null;
      setTelemetry({
        totalRecent: scanRows.length,
        scansLastHour,
        blockedCount,
        avgInterKeyMs,
        slowHidWarning: avgInterKeyMs !== null && avgInterKeyMs > 55,
      });
    } catch {
      setTelemetry(null);
    } finally {
      setTelemetryLoading(false);
    }
  };

  useEffect(() => {
    loadTelemetry();
  }, []);

  const commandBarcodes = useMemo(
    () =>
      SOCKET_S740_COMMAND_BARCODES.map((item) => ({
        ...item,
        dataUrl: buildCode128DataUrl(item.code, { barHeight: 46, moduleWidth: 2, quietModules: 10 }),
      })),
    []
  );

  const testQrUrl = useMemo(() => {
    try {
      return qrImageUrl(DIAGNOSTIC_TEST_QR, { quietZone: 2 });
    } catch {
      return '';
    }
  }, []);

  useEffect(() => {
    if (!liveListening) return undefined;
    const recordEntry = (parsed) => {
      if (!parsed) return;
      const dedupeKey = String(parsed.code || parsed.raw || '');
      const now = Date.now();
      if (dedupeKey && lastRecordedScanRef.current.key === dedupeKey && now - lastRecordedScanRef.current.at < 180) {
        return;
      }
      lastRecordedScanRef.current = { key: dedupeKey, at: now };
      playScanTone('success');
      const stats = parsed.stats || { charCount: 0, avgInterKeyMs: 0, durationMs: 0, endedWithEnter: false };
      const entry = {
        id: `${now}-${Math.random().toString(36).slice(2, 6)}`,
        kind: parsed.kind,
        kindLabel: formatKindLabel(parsed.kind),
        preview: maskDiagnosticPreview(parsed),
        verifiedTest: parsed.code === DIAGNOSTIC_TEST_QR,
        stats,
      };
      setDiagLog((prev) => [entry, ...prev].slice(0, 5));
      if (entry.verifiedTest && stats.avgInterKeyMs > 0 && stats.avgInterKeyMs < 55) {
        setBenchChecks((prev) => ({ ...prev, s740_test_qr: true }));
      } else if (entry.kind === 'aamva_id') {
        setBenchChecks((prev) => ({ ...prev, pdf417_dl: true }));
      }
      const savedTest = recordLocalScannerTestResult({
        avgInterKeyMs: stats.avgInterKeyMs,
        charCount: stats.charCount,
        source: parsed.source || 's740_wedge',
        ok: true,
      });
      if (savedTest) setLastVerifiedTest(savedTest);
    };

    // Intercept CommanderPowerHost HARDWARE_SCAN_EVENT so test scans never trigger /api/commander/members/scan
    const onPowerHostScan = (event) => {
      const parsed = event?.detail;
      if (!parsed) return;
      event.preventDefault();
      recordEntry(parsed);
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onPowerHostScan);

    // Fallback standalone wedge only if CommanderPowerHost is not yet mounted;
    // detach immediately if PowerHost finishes lazy-loading afterward.
    let detach = window.__commanderPowerHostActive
      ? () => {}
      : attachWindowHardwareWedge({
          duplicateWindowMs: 0,
          onScan: recordEntry,
        });
    const onPowerHostReady = () => {
      detach();
      detach = () => {};
    };
    window.addEventListener('commander-power-host-ready', onPowerHostReady);
    return () => {
      window.removeEventListener(HARDWARE_SCAN_EVENT, onPowerHostScan);
      window.removeEventListener('commander-power-host-ready', onPowerHostReady);
      detach();
    };
  }, [liveListening]);

  const handleToggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    setScanSoundEnabled(next);
    if (next) playScanTone('success');
  };

  const handleUpdateAudioPrefs = (patch) => {
    const merged = setScanAudioPrefs(patch);
    setAudioPrefs(merged);
  };

  const handleToggleDirectSerial = async () => {
    setDirectSerialError('');
    if (directDisconnectRef.current) {
      await directDisconnectRef.current();
      directDisconnectRef.current = null;
      setDirectSerialStatus('idle');
      return;
    }
    try {
      setDirectSerialStatus('connecting');
      const disconnect = await connectDirectSerialScanner({
        onStatus: (st) => setDirectSerialStatus(st),
        onError: (err) => setDirectSerialError(err?.message || 'Serial Scanner Disconnected'),
      });
      directDisconnectRef.current = disconnect;
    } catch (err) {
      setDirectSerialStatus('idle');
      if (err?.name !== 'NotFoundError') {
        setDirectSerialError(err?.message || 'Could Not Open Direct Serial Scanner Port');
      }
    }
  };

  const handlePrintSetupSheet = () => {
    const rowsHtml = SOCKET_S740_COMMAND_BARCODES.map((item) => {
      const svg = buildCode128Svg(item.code, { barHeight: 54, moduleWidth: 2, quietModules: 10 });
      return `
        <div class="card">
          <div class="card-title">${item.label}</div>
          <div class="card-sub">${item.detail}</div>
          <div class="barcode-wrap">${svg}</div>
          <div class="code-text">${item.code}</div>
        </div>
      `;
    }).join('');
    const testQrBlock = testQrUrl
      ? `<div class="qr-box"><img src="${testQrUrl}" alt="Test QR" width="110" height="110" /><div><strong>Live Floor Test QR</strong><div class="code-text">${DIAGNOSTIC_TEST_QR}</div><div class="card-sub">Scan on Settings -> Hardware to verify &lt;55ms/key HID timing.</div></div></div>`
      : '';

    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Club Commander Shift Hardware Setup &amp; Recovery Sheet</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #0A1829; margin: 20px; }
    h1 { font-size: 19px; margin: 0 0 4px 0; }
    p.lead { font-size: 12px; color: #334155; margin: 0 0 14px 0; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .card { border: 1px solid #CBD5E1; border-radius: 10px; padding: 12px; break-inside: avoid; }
    .card-title { font-weight: 700; font-size: 13px; margin-bottom: 3px; }
    .card-sub { font-size: 11px; color: #475569; margin-bottom: 8px; }
    .barcode-wrap { text-align: center; background: #FFFFFF; padding: 6px 4px; }
    .barcode-wrap svg { max-width: 100%; height: auto; }
    .code-text { font-family: monospace; font-size: 11px; text-align: center; color: #475569; margin-top: 4px; }
    .qr-box { display: flex; align-items: center; gap: 14px; border: 1px solid #CBD5E1; border-radius: 10px; padding: 10px 14px; margin-top: 12px; break-inside: avoid; }
    .steps { margin-top: 12px; border-top: 1px solid #CBD5E1; padding-top: 10px; font-size: 11.5px; line-height: 1.5; display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .steps-col { border: 1px solid #E2E8F0; border-radius: 8px; padding: 10px; }
    .steps-col h3 { font-size: 12px; margin: 0 0 6px 0; }
    .steps-col ul { margin: 0; padding-left: 16px; }
  </style>
</head>
<body>
  <h1>Club Commander - Shift Hardware Setup &amp; Recovery Sheet</h1>
  <p class="lead">Keep laminated at Front Desk &amp; Cage. Unpair the Socket S740 in Bluetooth settings before scanning barcodes, then re-pair as a Bluetooth keyboard.</p>
  <div class="grid">${rowsHtml}</div>
  ${testQrBlock}
  <div class="steps">
    <div class="steps-col">
      <h3>Socket S740 Emergency Hardware Reset</h3>
      <ul>
        <li>Power ON &rarr; hold Scan button &rarr; tap Power once &rarr; hold Scan 15s until 1 long + 5 confirmation beeps.</li>
        <li>Re-scan Barcode 2 (Basic HID Mode) then pair in macOS / iPadOS Bluetooth Settings.</li>
      </ul>
    </div>
    <div class="steps-col">
      <h3>Star TSP100III LAN &amp; Table Tablet Recovery</h3>
      <ul>
        <li><strong>Star TSP100III:</strong> Open Print Station &rarr; click <em>Scan Router For Star TSP100III</em> (TCP 9100). Verify Print Bridge is running on <code>127.0.0.1:18100</code>.</li>
        <li><strong>Table Tablets:</strong> Open <code>/commander/tablet/&lt;Table#&gt;</code> &rarr; tap Pair / Manager PIN &rarr; confirm green <em>Paired</em> strip.</li>
      </ul>
    </div>
  </div>
</body>
</html>`;
    printHtml(html, { title: 'Club Commander Shift Hardware Setup & Recovery Sheet' });
  };

  return (
    <section
      data-testid="scanner-hardware-panel"
      className="mt-6 rounded-2xl border border-[#2A4560] bg-[#0A1829] p-5 text-[#F2F7FF]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-xl bg-[#132A42] border border-[#2A4560] flex items-center justify-center shrink-0">
            <QrCode className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div>
            <h2 className="text-base font-bold text-[#F2F7FF]">
              QR &amp; Barcode Scanner Hardware (Socket Mobile S740)
            </h2>
            <p className="text-xs text-[#BDD0E2]">
              Live HID Diagnostics, Audio Chime Settings, And 1-Scan Configuration Barcodes
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleToggleSound}
            aria-pressed={soundOn}
          >
            {soundOn ? <Volume2 className="w-4 h-4 mr-1.5 inline" /> : <VolumeX className="w-4 h-4 mr-1.5 inline" />}
            {soundOn ? 'Scan Chime: On' : 'Scan Chime: Muted'}
          </SatinButton>
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => playScanTone('success')}
          >
            Test Chime
          </SatinButton>
          <SatinButton
            type="button"
            variant="primary"
            size="sm"
            onClick={handlePrintSetupSheet}
          >
            <Printer className="w-4 h-4 mr-1.5 inline" />
            Print S740 Setup Sheet
          </SatinButton>
        </div>
      </div>

      <DeskStationsPanel />

      {/* Live Scanner Diagnostics Tester + Built-In Test QR */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mb-5">
        <div className="lg:col-span-2 rounded-xl border border-[#2A4560] bg-[#040D18] p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#F2F7FF]" />
              <h3 className="text-sm font-bold text-[#F2F7FF]">
                Live Scanner Diagnostics Tester
              </h3>
            </div>
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setLiveListening((prev) => !prev)}
            >
              {liveListening ? 'Listening: Active' : 'Listening: Paused'}
            </SatinButton>
          </div>
          <p className="text-xs text-[#9FB3C8] mb-3">
            Scan Any Member QR Card, Driver License PDF417, Or The Test QR On The Right To Inspect Keystroke Speed And Suffix Detection.
          </p>

          {diagLog.length === 0 ? (
            <div
              data-testid="scanner-diag-empty"
              className="rounded-lg border border-dashed border-[#2A4560] px-4 py-5 text-center text-xs text-[#9FB3C8]"
            >
              Waiting For Hardware Scan Burst (Bluetooth HID Or USB Wedge)
            </div>
          ) : (
            <div className="space-y-2" data-testid="scanner-diag-results">
              {diagLog.map((row) => (
                <div
                  key={row.id}
                  className="rounded-lg border border-[#2A4560] bg-[#0A1829] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] shrink-0" />
                      <span className="text-xs font-bold text-[#F2F7FF]">
                        {row.verifiedTest ? 'Scanner Verified (Test QR Matched)' : row.kindLabel}
                      </span>
                    </div>
                    <p className="text-[11px] font-mono text-[#BDD0E2] truncate mt-0.5">
                      {row.preview}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-[#9FB3C8]">
                    <span className="px-2 py-0.5 rounded bg-[#132A42] border border-[#2A4560]">
                      {row.stats.charCount} Chars
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[#132A42] border border-[#2A4560]">
                      {row.stats.avgInterKeyMs}ms/Key
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[#132A42] border border-[#2A4560]">
                      {row.stats.endedWithEnter ? 'Enter Suffix: Yes' : 'Auto-Flushed'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-[#2A4560] bg-[#040D18] p-4 flex flex-col items-center justify-center text-center">
          <p className="text-xs font-bold text-[#F2F7FF] mb-2">
            Scan To Verify Scanner
          </p>
          {testQrUrl ? (
            <div className="bg-white p-2 rounded-xl border border-[#2A4560]">
              <img
                src={testQrUrl}
                alt="Club Commander Scanner Verification QR Code"
                className="w-32 h-32 block"
              />
            </div>
          ) : (
            <div className="w-36 h-36 rounded-xl bg-[#132A42]" />
          )}
          <p className="text-[11px] font-mono text-[#9FB3C8] mt-2">
            {DIAGNOSTIC_TEST_QR}
          </p>
        </div>
      </div>

      {/* Live Scanner Health & Activity Telemetry + Bench Test Checklist */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-5">
        <div
          data-testid="scanner-health-telemetry"
          className="rounded-xl border border-[#2A4560] bg-[#040D18] p-4"
        >
          <div className="flex items-center justify-between gap-2 mb-3">
            <h3 className="text-sm font-bold text-[#F2F7FF]">
              Scanner Health &amp; Activity Telemetry
            </h3>
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              disabled={telemetryLoading}
              onClick={loadTelemetry}
              className="text-xs px-2.5 py-1 inline-flex items-center gap-1"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${telemetryLoading ? 'animate-spin' : ''}`} />
              Refresh
            </SatinButton>
          </div>
          {telemetry ? (
            <div className="space-y-2.5">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-lg bg-[#0A1829] border border-[#2A4560] p-2.5">
                  <p className="text-lg font-extrabold text-[#F2F7FF]">{telemetry.scansLastHour}</p>
                  <p className="text-[11px] text-[#9FB3C8]">Scans / Hour</p>
                </div>
                <div className="rounded-lg bg-[#0A1829] border border-[#2A4560] p-2.5">
                  <p className="text-lg font-extrabold text-[#F2F7FF]">{telemetry.blockedCount}</p>
                  <p className="text-[11px] text-[#9FB3C8]">Blocked / Revoked</p>
                </div>
                <div className="rounded-lg bg-[#0A1829] border border-[#2A4560] p-2.5">
                  <p className="text-lg font-extrabold text-[#F2F7FF]">
                    {telemetry.avgInterKeyMs !== null ? `${telemetry.avgInterKeyMs}ms` : '--'}
                  </p>
                  <p className="text-[11px] text-[#9FB3C8]">Avg HID Speed</p>
                </div>
              </div>
              {telemetry.slowHidWarning && (
                <div className="rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/50 px-3 py-2 flex items-center gap-2 text-xs text-[#F2F7FF]">
                  <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" />
                  <span>Slow Bluetooth HID Latency ({telemetry.avgInterKeyMs}ms/Key). Check S740 Battery Or Re-Pair Bluetooth.</span>
                </div>
              )}
            </div>
          ) : (
            <p className="text-xs text-[#9FB3C8]">
              Manager Session Required To View Club-Wide Scan Telemetry, Or No Scans Logged Yet.
            </p>
          )}
          {lastVerifiedTest && (
            <p className="text-[11px] text-[#9FB3C8] mt-2.5">
              This Station Last Verified: {new Date(lastVerifiedTest.verifiedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              {lastVerifiedTest.avgInterKeyMs != null ? ` (${lastVerifiedTest.avgInterKeyMs}ms/Key)` : ''}
            </p>
          )}
        </div>

        <div
          data-testid="scanner-bench-checklist"
          className="rounded-xl border border-[#2A4560] bg-[#040D18] p-4"
        >
          <h3 className="text-sm font-bold text-[#F2F7FF] mb-2.5">
            Floor Hardware Bench-Test Checklist
          </h3>
          <div className="space-y-1.5">
            {BENCH_TEST_ITEMS.map((item) => {
              const checked = Boolean(benchChecks[item.id]);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setBenchChecks((prev) => ({ ...prev, [item.id]: !prev[item.id] }))}
                  className={`w-full text-left px-3 py-2 rounded-lg border text-xs flex items-center gap-2 transition-colors ${
                    checked
                      ? 'bg-[#1054AE]/20 border-[#1054AE] text-[#F2F7FF]'
                      : 'bg-[#0A1829] border-[#2A4560] text-[#BDD0E2]'
                  }`}
                >
                  <CheckCircle2 className={`w-4 h-4 shrink-0 ${checked ? 'text-[#F2F7FF]' : 'text-[#445E77]'}`} />
                  <span className="font-medium">{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Audio Tone Profiles, Quiet Hours & Optional Direct Serial Companion Mode */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-5">
        <div
          data-testid="scanner-audio-profiles"
          className="rounded-xl border border-[#2A4560] bg-[#040D18] p-4 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#F2F7FF]">
              Scan Chime Profiles &amp; Quiet Hours
            </h3>
            <label className="inline-flex items-center gap-1.5 text-xs text-[#BDD0E2] cursor-pointer">
              <input
                type="checkbox"
                checked={audioPrefs.quietEnabled}
                onChange={(e) => handleUpdateAudioPrefs({ quietEnabled: e.target.checked })}
                className="accent-[#1054AE]"
              />
              Quiet Hours ({audioPrefs.quietStartHour}:00 - {audioPrefs.quietEndHour}:00)
            </label>
          </div>
          <div className="flex items-center gap-3">
            <label htmlFor="scanner-audio-volume" className="text-xs text-[#9FB3C8] shrink-0">
              Volume ({Math.round(audioPrefs.volume * 100)}%)
            </label>
            <input
              id="scanner-audio-volume"
              type="range"
              min="0.1"
              max="1"
              step="0.1"
              value={audioPrefs.volume}
              onChange={(e) => handleUpdateAudioPrefs({ volume: Number(e.target.value) })}
              className="flex-1 accent-[#1054AE]"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {[
              { kind: 'success', label: 'Verified' },
              { kind: 'vip', label: 'VIP' },
              { kind: 'mtl_warning', label: 'MTL Warning' },
              { kind: 'staff_override', label: 'Staff Badge' },
              { kind: 'error', label: 'Blocked' },
            ].map((tone) => (
              <SatinButton
                key={tone.kind}
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => playScanTone(tone.kind)}
                className="text-xs px-2.5 py-1"
              >
                {tone.label}
              </SatinButton>
            ))}
          </div>
        </div>

        <div
          data-testid="scanner-direct-serial-panel"
          className="rounded-xl border border-[#2A4560] bg-[#040D18] p-4 flex flex-col justify-between gap-3"
        >
          <div>
            <h3 className="text-sm font-bold text-[#F2F7FF]">
              Direct Serial Companion Mode (Zero Focus Coupling)
            </h3>
            <p className="text-xs text-[#9FB3C8] mt-1">
              Optional Desktop Chrome/Edge Serial Mode Captures Scans Even While Staff Are Typing Inside Notes Or Dollar Inputs. Bluetooth HID Wedge Stays Active Automatically.
            </p>
          </div>
          {directSerialError && (
            <p className="text-xs text-[#EF4444]" role="alert">{directSerialError}</p>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#BDD0E2]">
              {directSerialStatus === 'connected'
                ? 'Direct Serial Connected'
                : directSerialSupported
                  ? 'Ready For USB / Serial Scanner'
                  : 'Bluetooth HID Wedge Active (Web Serial Unsupported Here)'}
            </span>
            {directSerialSupported && (
              <SatinButton
                className="text-xs"
                type="button"
                variant={directSerialStatus === 'connected' ? 'secondary' : 'primary'}
                size="sm"
                disabled={directSerialStatus === 'connecting'}
                onClick={handleToggleDirectSerial}
              >
                {directSerialStatus === 'connected' ? 'Disconnect Serial' : directSerialStatus === 'connecting' ? 'Connecting Scanner' : 'Connect Serial Scanner'}
              </SatinButton>
            )}
          </div>
        </div>
      </div>

      {/* Socket Mobile S740 Command Barcodes */}
      <h3 className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-2.5">
        Socket Mobile S740 1-Scan Configuration Barcodes (Disconnect Bluetooth First)
      </h3>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {commandBarcodes.map((item) => (
          <div
            key={item.id}
            data-s740-command={item.id}
            className="rounded-xl border border-[#2A4560] bg-[#040D18] p-3.5"
          >
            <p className="text-xs font-bold text-[#F2F7FF]">{item.label}</p>
            <p className="text-[11px] text-[#9FB3C8] mt-0.5 mb-2.5">{item.detail}</p>
            <div className="bg-white rounded-lg p-2 flex items-center justify-center overflow-hidden">
              <img
                src={item.dataUrl}
                alt={`${item.label} Command Barcode`}
                className="max-w-full h-12 object-contain"
              />
            </div>
            <p className="text-[11px] font-mono text-[#9FB3C8] text-center mt-1.5">
              {item.code}
            </p>
          </div>
        ))}
      </div>

      {/* Unified Compliance Scan Audit Export & Multi-Station Hardware Fleet Board */}
      <VenueScannerHealthDashboard venueId={getVenueId()} />
      <ComplianceScanAuditFleetPanel venueId={getVenueId()} />
    </section>
  );
}
