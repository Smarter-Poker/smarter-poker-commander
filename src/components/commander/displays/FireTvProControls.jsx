/**
 * Fire TV Pro Wall Controls (Dynamically Loaded on /commander/displays)
 *
 * Kept in a lazy-loaded module (ssr: false) so zero First-Load JS weight is
 * added to /commander/displays while giving poker room staff:
 *  1. Zero-Typing "Pair TV By 6-Char Code" claim bar (also auto-prefilled when
 *     opened by scanning the QR code on commander.smarter.poker/tv).
 *  2. Native Fire TV Kiosk APK download + ADB sideload instructions.
 *  3. One-click Mac/LAN Fire TV ADB never-sleep provisioner command builder.
 *  4. Printable 1-page Room TV Quick-Start Sheet (Fire OS + Roku/Samsung/LG).
 */
import { useState, useEffect } from 'react';
import {
  Tv, Copy, CheckCircle2, Download, Terminal, Printer, Sparkles, QrCode,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { broadcastTvSignal } from '../../../lib/commander/tvRealtime';
import { DISPLAY_MODE_OPTIONS } from '../../../lib/commander/displayHubOptions';
import { TV_OVERSCAN_STEPS } from '../../../lib/commander/tvViewportFit';
import { SatinButton } from '../shared/Satin';

export function PairTvByCodeBar({
  venueId,
  initialCode = '',
  initialDeviceId = '',
  onPaired,
  onCommission,
  onToast,
  onCopy,
}) {
  const [code, setCode] = useState(String(initialCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6));
  const [deviceId, setDeviceId] = useState(String(initialDeviceId || '').trim());
  const [deviceName, setDeviceName] = useState('');
  const [displayMode, setDisplayMode] = useState('waitlist');
  const [rotationDeg, setRotationDeg] = useState(0);
  const [overscanPct, setOverscanPct] = useState(0);
  const [busy, setBusy] = useState(false);
  const [lastPairedDevice, setLastPairedDevice] = useState(null);

  useEffect(() => {
    const clean = String(initialCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (clean) setCode(clean);
    if (initialDeviceId) setDeviceId(String(initialDeviceId).trim());
  }, [initialCode, initialDeviceId]);

  const tvShortUrl = typeof window !== 'undefined'
    ? `${window.location.origin}/tv`
    : 'https://commander.smarter.poker/tv';

  const handleClaim = async (e) => {
    e.preventDefault();
    if (!venueId || busy) return;
    const cleanCode = code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (cleanCode.length !== 6) {
      onToast?.({ type: 'error', text: 'Enter The 6-Character Pairing Code Shown On The TV' });
      return;
    }
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/displays/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          code: cleanCode,
          device_id: deviceId || `tv-${cleanCode.toLowerCase()}`,
          device_name: deviceName.trim() || `Wall TV ${cleanCode.slice(0, 3)}`,
          display_mode: displayMode,
          rotation_deg: Number(rotationDeg) || 0,
          overscan_pct: Number(overscanPct) || 0,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Failed To Pair Wall TV');
        onToast?.({ type: 'error', text: msg });
      } else {
        const pairedId = deviceId || `tv-${cleanCode.toLowerCase()}`;
        const pairedLabel = deviceName.trim() || `Wall TV ${cleanCode.slice(0, 3)}`;
        setLastPairedDevice({
          device_id: pairedId,
          device_name: pairedLabel,
          config: { overscan_pct: Number(overscanPct) || 0 },
        });
        onToast?.({ type: 'success', text: `Wall TV Paired (${cleanCode}). Launching Display Automatically.` });
        setCode('');
        setDeviceId('');
        setDeviceName('');
        broadcastChange('displays');
        broadcastTvSignal(venueId, 'config', { pair_code: cleanCode });
        await onPaired?.();
      }
    } catch {
      onToast?.({ type: 'error', text: 'Network Error Pairing Wall TV' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="pair-tv-by-code-bar"
      className="bg-[#0A1829] rounded-xl border border-[#1054AE]/60 p-4 mb-3 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <QrCode className="w-5 h-5 text-[#1054AE] shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-[#FFFFFF]">Quick-Pair Any Fire TV Or Wall Screen</h3>
            <p className="text-xs text-[#BDD0E2]">
              Open <span className="font-mono font-bold text-[#F2F7FF]">commander.smarter.poker/tv</span> On The TV, Then Scan Its QR Or Enter Its 6-Character Code Below.
            </p>
          </div>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          type="button"
          onClick={() => onCopy?.(tvShortUrl, 'Short TV Pairing URL Copied')}
          className="min-h-[40px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
        >
          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
          Copy /tv Link
        </SatinButton>
      </div>

      <form onSubmit={handleClaim} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end">
        <div>
          <label htmlFor="claim-tv-code" className="block text-[11px] font-semibold text-[#BDD0E2] mb-1">
            6-Char TV Code
          </label>
          <input
            id="claim-tv-code"
            type="text"
            maxLength={7}
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
            placeholder="K7P4MX"
            className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm font-mono font-bold tracking-widest text-[#FFFFFF] uppercase"
          />
        </div>
        <div>
          <label htmlFor="claim-tv-name" className="block text-[11px] font-semibold text-[#BDD0E2] mb-1">
            TV Label
          </label>
          <input
            id="claim-tv-name"
            type="text"
            maxLength={64}
            value={deviceName}
            onChange={(e) => setDeviceName(e.target.value)}
            placeholder="Main Wall Left"
            className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#FFFFFF]"
          />
        </div>
        <div>
          <label htmlFor="claim-tv-mode" className="block text-[11px] font-semibold text-[#BDD0E2] mb-1">
            Display Screen
          </label>
          <select
            id="claim-tv-mode"
            value={displayMode}
            onChange={(e) => setDisplayMode(e.target.value)}
            className="w-full px-2.5 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#FFFFFF]"
          >
            {DISPLAY_MODE_OPTIONS.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="claim-tv-rotation" className="block text-[11px] font-semibold text-[#BDD0E2] mb-1">
            Rotation
          </label>
          <select
            id="claim-tv-rotation"
            value={rotationDeg}
            onChange={(e) => setRotationDeg(Number(e.target.value))}
            className="w-full px-2.5 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#FFFFFF]"
          >
            <option value={0}>0° Landscape</option>
            <option value={90}>90° CW Portrait</option>
            <option value={270}>270° CCW Portrait</option>
          </select>
        </div>
        <div>
          <label htmlFor="claim-tv-overscan" className="block text-[11px] font-semibold text-[#BDD0E2] mb-1">
            Overscan Inset
          </label>
          <select
            id="claim-tv-overscan"
            value={overscanPct}
            onChange={(e) => setOverscanPct(Number(e.target.value))}
            className="w-full px-2.5 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#FFFFFF]"
          >
            {TV_OVERSCAN_STEPS.map((pct) => (
              <option key={pct} value={pct}>{pct === 0 ? '0% (None)' : `${pct}% Safe Area`}</option>
            ))}
          </select>
        </div>
        <SatinButton
          variant="primary"
          type="submit"
          disabled={busy || !venueId}
          className="min-h-[40px] px-4 text-xs font-bold inline-flex items-center justify-center gap-1.5"
        >
          <Tv className="w-4 h-4" aria-hidden="true" />
          {busy ? 'Pairing...' : 'Pair TV Now'}
        </SatinButton>
      </form>

      {lastPairedDevice && onCommission && (
        <div
          data-testid="post-pair-commission-prompt"
          className="rounded-lg bg-[#040D18] border border-[#1054AE]/70 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
        >
          <span className="text-xs font-semibold text-[#F2F7FF]">
            {lastPairedDevice.device_name} Paired! Run The 30-Second Calibration Grid &amp; Audio Check Now.
          </span>
          <SatinButton
            variant="primary"
            size="sm"
            onClick={() => onCommission(lastPairedDevice)}
            className="min-h-[38px] px-3.5 text-xs font-bold"
          >
            Commission TV Now
          </SatinButton>
        </div>
      )}
    </div>
  );
}

export function FireTvSetupAndQuickStartPanel({ onCopy }) {
  const [fireTvIp, setFireTvIp] = useState('192.168.1.50');
  const [copiedKey, setCopiedKey] = useState('');

  const cleanIp = String(fireTvIp || '192.168.1.50').trim().replace(/[^0-9a-zA-Z.:-]/g, '') || '192.168.1.50';
  const adbCmd = `bash scripts/ops/provision-firetv.sh ${cleanIp} --install-apk`;
  const apkUrl = typeof window !== 'undefined'
    ? `${window.location.origin}/downloads/commander-tv-kiosk.apk`
    : 'https://commander.smarter.poker/downloads/commander-tv-kiosk.apk';

  const copyText = (key, value, label) => {
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(''), 2000);
    onCopy?.(value, label);
  };

  const handlePrintGuide = () => {
    if (typeof window === 'undefined') return;
    window.print();
  };

  return (
    <div className="px-4 pb-4">
      <details className="cmd-hub-group bg-[#0A1829] rounded-xl border border-[#445E77] p-4 space-y-4">
        <summary className="cursor-pointer font-bold text-[#F2F7FF] flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-[#1054AE] inline-block" aria-hidden="true" />
          <span>Fire TV Stick Pro Setup, Kiosk APK &amp; Never-Sleep Guide</span>
        </summary>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 pt-1">
          {/* Card 1: Native First-Party Fire TV Kiosk APK */}
          <div className="rounded-xl bg-[#040D18] border border-[#445E77] p-3.5 space-y-2.5 flex flex-col justify-between">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-bold text-[#FFFFFF]">
                <Download className="w-4 h-4 text-[#1054AE]" aria-hidden="true" />
                <span>Commander Fire TV Kiosk App (APK)</span>
              </div>
              <p className="text-xs text-[#BDD0E2] leading-relaxed">
                Zero Browser Address Bar, Hardware Wake Lock, Automatic Boot Launch After Power Outages, And Instant Pairing At <span className="font-mono text-[#F2F7FF]">/tv</span>. Install With Amazon Downloader Or ADB.
              </p>
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              <a
                href="/downloads/commander-tv-kiosk.apk"
                download="commander-tv-kiosk.apk"
                className="cmd-satin-btn min-h-[40px] px-3 py-2 rounded-lg text-xs font-bold text-[#FFFFFF] inline-flex items-center gap-1.5"
                data-variant="primary"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                Download APK
              </a>
              <SatinButton
                variant="secondary"
                size="sm"
                type="button"
                onClick={() => copyText('apk', apkUrl, 'Kiosk APK URL Copied')}
                className="min-h-[40px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                {copiedKey === 'apk' ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                Copy APK URL
              </SatinButton>
            </div>
          </div>

          {/* Card 2: One-Click LAN ADB Never-Sleep Provisioner */}
          <div className="rounded-xl bg-[#040D18] border border-[#445E77] p-3.5 space-y-2.5 flex flex-col justify-between">
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-sm font-bold text-[#FFFFFF]">
                <Terminal className="w-4 h-4 text-[#1054AE]" aria-hidden="true" />
                <span>1-Command Fire TV Never-Sleep (ADB)</span>
              </div>
              <p className="text-xs text-[#BDD0E2]">
                Turn On ADB Debugging On The Fire Stick, Enter Its Wi-Fi IP, And Run This Command From The Room Mac To Disable Fire OS Sleep &amp; Screensaver Permanently:
              </p>
              <div className="flex items-center gap-2">
                <label htmlFor="firetv-lan-ip" className="text-[11px] font-semibold text-[#BDD0E2] shrink-0">
                  Fire TV IP
                </label>
                <input
                  id="firetv-lan-ip"
                  type="text"
                  value={fireTvIp}
                  onChange={(e) => setFireTvIp(e.target.value)}
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs font-mono text-[#FFFFFF]"
                />
              </div>
              <code className="block p-2 rounded-lg bg-[#0A1829] border border-[#354D66] text-[11px] font-mono text-[#F2F7FF] break-all">
                {adbCmd}
              </code>
            </div>
            <SatinButton
              variant="secondary"
              size="sm"
              type="button"
              onClick={() => copyText('adb', adbCmd, 'ADB Provisioning Command Copied')}
              className="min-h-[40px] px-3 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
            >
              {copiedKey === 'adb' ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              Copy Provision Command
            </SatinButton>
          </div>

          {/* Card 3: Room TV Quick-Start & Remote Controls */}
          <div className="rounded-xl bg-[#040D18] border border-[#445E77] p-3.5 space-y-2.5 flex flex-col justify-between">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-bold text-[#FFFFFF]">
                <Printer className="w-4 h-4 text-[#1054AE]" aria-hidden="true" />
                <span>Wall TV Checklist &amp; Remote Keys</span>
              </div>
              <ul className="text-xs text-[#BDD0E2] space-y-1 list-disc list-inside">
                <li><strong className="text-[#F2F7FF]">TV Picture Size:</strong> Set Roku / Samsung / LG HDMI Input To <strong>Direct</strong> Or <strong>Just Scan</strong>.</li>
                <li><strong className="text-[#F2F7FF]">TV Eco Mode:</strong> Turn Off TV Auto Power Off &amp; Sleep Timer.</li>
                <li><strong className="text-[#F2F7FF]">Fire TV Remote:</strong> OK = Fullscreen + Audio · Menu = Diagnostics · Up/Down = Text Boost · Left/Right = Page · FF = Reload.</li>
              </ul>
            </div>
            <SatinButton
              variant="secondary"
              size="sm"
              type="button"
              onClick={handlePrintGuide}
              className="min-h-[40px] px-3 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
            >
              <Printer className="w-3.5 h-3.5" aria-hidden="true" />
              Print Quick-Start Sheet
            </SatinButton>
          </div>
        </div>

        {/* Smart TV Native Kiosk Wrappers Beyond Fire TV */}
        <div
          data-testid="smart-tv-kiosk-wrappers-section"
          className="rounded-xl bg-[#040D18] border border-[#445E77] p-3.5 space-y-3"
        >
          <div>
            <h3 className="text-sm font-bold text-[#FFFFFF]">
              Smart TV Kiosk Wrappers · Fire TV · Android TV · Samsung Tizen · LG webOS · Roku
            </h3>
            <p className="text-xs text-[#BDD0E2] mt-0.5">
              Zero-Dependency Native Kiosk Shells Under <span className="font-mono text-[#F2F7FF]">apps/smart-tv-kiosk/</span> Auto-Launch <span className="font-mono text-[#F2F7FF]">/tv</span> With OS Keep-Awake And Offline Auto-Retry.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            <div className="rounded-lg bg-[#0A1829] border border-[#2A4560] p-3 space-y-1.5">
              <p className="text-xs font-bold text-[#FFFFFF]">Samsung Tizen WGT</p>
              <p className="text-[11px] text-[#9FB3C8]">Disables Tizen Screensaver Via WebAPIs And Auto-Launches /tv.</p>
              <code className="block p-1.5 rounded bg-[#040D18] border border-[#2A4560] text-[10px] font-mono text-[#F2F7FF] break-all">
                tizen package -t wgt -- apps/smart-tv-kiosk/tizen
              </code>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => copyText('tizen', 'tizen package -t wgt -- apps/smart-tv-kiosk/tizen', 'Samsung Tizen Build Command Copied')}
                className="min-h-[36px] px-2.5 text-[11px] font-semibold"
              >
                {copiedKey === 'tizen' ? 'Copied' : 'Copy Tizen Command'}
              </SatinButton>
            </div>
            <div className="rounded-lg bg-[#0A1829] border border-[#2A4560] p-3 space-y-1.5">
              <p className="text-xs font-bold text-[#FFFFFF]">LG webOS IPK</p>
              <p className="text-[11px] text-[#9FB3C8]">Calls webOS Luna TVPower Keep-Awake And Launches /tv Fullscreen.</p>
              <code className="block p-1.5 rounded bg-[#040D18] border border-[#2A4560] text-[10px] font-mono text-[#F2F7FF] break-all">
                ares-package apps/smart-tv-kiosk/webos
              </code>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => copyText('webos', 'ares-package apps/smart-tv-kiosk/webos', 'LG webOS Build Command Copied')}
                className="min-h-[36px] px-2.5 text-[11px] font-semibold"
              >
                {copiedKey === 'webos' ? 'Copied' : 'Copy webOS Command'}
              </SatinButton>
            </div>
            <div className="rounded-lg bg-[#0A1829] border border-[#2A4560] p-3 space-y-1.5">
              <p className="text-xs font-bold text-[#FFFFFF]">Roku &amp; Hisense Roku TV</p>
              <p className="text-[11px] text-[#9FB3C8]">BrightScript Health Companion Channel Plus Direct Picture Mode Guide.</p>
              <code className="block p-1.5 rounded bg-[#040D18] border border-[#2A4560] text-[10px] font-mono text-[#F2F7FF] break-all">
                cd apps/smart-tv-kiosk/roku &amp;&amp; zip -r commander-roku-companion.zip manifest source/Main.brs
              </code>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => copyText('roku', 'cd apps/smart-tv-kiosk/roku && zip -r commander-roku-companion.zip manifest source/Main.brs', 'Roku Companion Package Command Copied')}
                className="min-h-[36px] px-2.5 text-[11px] font-semibold"
              >
                {copiedKey === 'roku' ? 'Copied' : 'Copy Roku Command'}
              </SatinButton>
            </div>
          </div>
        </div>
      </details>
    </div>
  );
}

export default PairTvByCodeBar;
