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
import { supabase } from '../../../lib/supabase';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { broadcastTvSignal } from '../../../lib/commander/tvRealtime';
import { displayModeOptions } from '../../../lib/commander/displayHubOptions';
import { TV_OVERSCAN_STEPS } from '../../../lib/commander/tvViewportFit';
import { resolveCommanderDirectOrigin, tvPairChannelName } from '../../../lib/commander/tvPairing';
import { qrSymbol } from '../../../lib/commander/qrSymbol';
import { deviceZoneOf, tvZoneLabel } from '../../../lib/commander/tvZones';
import { useQrImage } from '../../../lib/commander/useQrImage';
import { SatinButton } from '../shared/Satin';

function broadcastPairClaimed(code) {
  const chName = tvPairChannelName(code);
  if (!chName || !supabase || typeof supabase.channel !== 'function') return;
  try {
    const ch = supabase.channel(chName, { config: { broadcast: { self: false } } });
    ch.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        try { ch.send({ type: 'broadcast', event: 'claimed', payload: { code, ts: Date.now() } }); } catch { /* ignore */ }
        if (typeof supabase.removeChannel === 'function') {
          try { supabase.removeChannel(ch); } catch { /* ignore */ }
        }
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        if (typeof supabase.removeChannel === 'function') {
          try { supabase.removeChannel(ch); } catch { /* ignore */ }
        }
      }
    });
  } catch { /* non-fatal; TV 3s poll guarantees delivery */ }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Build a printable sheet of adhesive AV Rack & Fire TV Stick labels
 * (zero inline scripts/handlers, HTML-escaped). Each label carries the TV Name,
 * Device ID, Zone, and a scannable Manage QR pointing to
 * /commander/displays?focus_device=<deviceId>.
 */
export function buildAvRackLabelsHtml(devices = [], baseUrl = 'https://commander.smarter.poker') {
  const origin = String(baseUrl || 'https://commander.smarter.poker').replace(/\/+$/, '');
  const list = Array.isArray(devices)
    ? devices.filter((d) => d && d.device_id && ['tv', 'monitor', 'projector'].includes(d.device_type || 'tv'))
    : [];
  const cards = list.map((dev) => {
    const devId = String(dev.device_id);
    const name = escapeHtml(dev.device_name || devId);
    const safeId = escapeHtml(devId);
    const zone = deviceZoneOf(dev);
    const safeZone = escapeHtml(zone ? tvZoneLabel(zone) : 'Room Display');
    const focusUrl = `${origin}/commander/displays?focus_device=${encodeURIComponent(devId)}`;
    const lanIp = typeof dev?.config?.telemetry?.lan_ip === 'string' && dev.config.telemetry.lan_ip.trim()
      ? escapeHtml(dev.config.telemetry.lan_ip.trim())
      : '';
    const sym = qrSymbol(focusUrl);
    const qrSvg = sym
      ? `<svg width="92" height="92" viewBox="-4 -4 ${sym.width} ${sym.width}" shape-rendering="crispEdges" aria-label="Manage ${name} QR"><rect x="-4" y="-4" width="${sym.width}" height="${sym.width}" fill="#FFFFFF"/><path d="${sym.path}" fill="#040D18"/></svg>`
      : '';
    return `<div class="label" data-focus-url="${escapeHtml(focusUrl)}"><div class="qr">${qrSvg}</div><div class="meta"><div class="zone">${safeZone}</div><div class="name">${name}</div><div class="id">ID: ${safeId}</div>${lanIp ? `<div class="id">IP: ${lanIp}</div>` : ''}<div class="hint">Scan To Manage TV</div></div></div>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Club Commander AV Rack &amp; TV Stick Labels</title>
<style>
  @page { size: letter portrait; margin: 0.4in; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif; color: #0A1829; background: #FFFFFF; }
  h1 { font-size: 16px; margin: 0 0 10px; border-bottom: 2px solid #1054AE; padding-bottom: 6px; }
  .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; }
  .label { display: flex; align-items: center; gap: 10px; border: 1.5px solid #0A1829; border-radius: 8px; padding: 8px 10px; break-inside: avoid; }
  .qr { flex-shrink: 0; border: 1px solid #CBD5E1; border-radius: 4px; padding: 2px; background: #FFFFFF; }
  .meta { min-width: 0; }
  .zone { font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.6px; color: #1054AE; }
  .name { font-size: 14px; font-weight: 900; color: #0A1829; margin: 2px 0; word-break: break-word; }
  .id { font-family: ui-monospace, Menlo, monospace; font-size: 11px; color: #354D66; word-break: break-all; }
  .hint { font-size: 10px; color: #475569; margin-top: 3px; }
</style>
</head>
<body>
  <h1>Smarter.Poker Club Commander - AV Rack &amp; TV Stick Labels (${list.length})</h1>
  <div class="grid">${cards || '<p>No Paired TVs Found.</p>'}</div>
</body>
</html>`;
}

/**
 * Build a clean, self-contained 1-page printable Room TV Quick-Start Sheet
 * (zero inline scripts/handlers, CSP-safe, black-on-white print friendly)
 * for hanging in the poker room AV closet or brush desk.
 */
export function buildRoomTvQuickStartHtml({
  tvUrl = 'https://commander.smarter.poker/tv',
  apkUrl = 'https://commander.smarter.poker/downloads/commander-tv-kiosk.apk',
  qrDataUrl = '',
  adbCmd = 'bash scripts/ops/provision-firetv.sh 192.168.1.50 --install-apk',
} = {}) {
  const safeTvUrl = escapeHtml(tvUrl);
  const safeApkUrl = escapeHtml(apkUrl);
  const safeAdbCmd = escapeHtml(adbCmd);
  const qrMarkup = qrDataUrl && /^data:image\/(png|svg\+xml);/i.test(String(qrDataUrl))
    ? `<img src="${escapeHtml(qrDataUrl)}" alt="TV Pairing QR Code" width="148" height="148" style="display:block;border:2px solid #0A1829;border-radius:8px;padding:6px;background:#fff;" />`
    : `<div style="width:148px;height:148px;border:2px dashed #445E77;border-radius:8px;display:flex;align-items:center;justify-content:center;font-size:12px;text-align:center;padding:8px;">Open ${safeTvUrl}</div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Club Commander Wall TV Quick-Start Sheet</title>
<style>
  @page { size: letter portrait; margin: 0.45in; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif; color: #0A1829; background: #FFFFFF; line-height: 1.4; }
  .sheet { max-width: 7.6in; margin: 0 auto; }
  .banner { display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #1054AE; padding-bottom: 12px; margin-bottom: 16px; }
  .banner h1 { margin: 0; font-size: 22px; letter-spacing: 0.4px; }
  .banner p { margin: 4px 0 0; font-size: 13px; color: #354D66; }
  .grid { display: grid; grid-template-columns: 1fr 172px; gap: 16px; align-items: start; margin-bottom: 14px; }
  .card { border: 1.5px solid #B8C8D8; border-radius: 10px; padding: 12px 14px; margin-bottom: 12px; }
  .card h2 { margin: 0 0 8px; font-size: 15px; color: #1054AE; text-transform: uppercase; letter-spacing: 0.6px; }
  ol, ul { margin: 0; padding-left: 18px; font-size: 13px; }
  li { margin-bottom: 5px; }
  code { display: block; background: #F1F5F9; border: 1px solid #CBD5E1; border-radius: 6px; padding: 6px 8px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; word-break: break-all; margin-top: 4px; }
  .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th, td { border: 1px solid #CBD5E1; padding: 6px 8px; text-align: left; }
  th { background: #F1F5F9; font-weight: 700; }
  .footer { margin-top: 10px; border-top: 1px solid #CBD5E1; padding-top: 8px; font-size: 11px; color: #475569; display: flex; justify-content: space-between; }
</style>
</head>
<body>
  <div class="sheet">
    <header class="banner">
      <div>
        <h1>Club Commander Wall TV Quick-Start Sheet</h1>
        <p>Amazon Fire TV Stick, Native Kiosk APK, Never-Sleep &amp; Picture Size Reference</p>
      </div>
      <div style="font-weight:800;font-size:13px;color:#1054AE;">Powered By Smarter.Poker</div>
    </header>

    <div class="grid">
      <section class="card" style="margin-bottom:0;">
        <h2>1. Zero-Typing Wall TV Pairing (30 Seconds)</h2>
        <ol>
          <li>Open the <strong>Commander TV Kiosk App</strong> (recommended) or Amazon Silk on the Fire TV Stick and navigate to:<code>${safeTvUrl}</code></li>
          <li>The TV displays a large 6-character pairing code and QR code.</li>
          <li>Scan the QR with any staff phone/tablet OR open <strong>Display Hub</strong> and enter the 6-character code, TV label, display mode, rotation, and overscan.</li>
          <li>The TV locks onto its assigned screen automatically and stays paired across power cycles.</li>
        </ol>
      </section>
      <div style="text-align:center;">
        ${qrMarkup}
        <div style="font-size:11px;font-weight:700;margin-top:6px;">Scan Or Visit /tv</div>
      </div>
    </div>

    <div class="two-col">
      <section class="card">
        <h2>2. Native Fire TV Kiosk App (Zero Address Bar)</h2>
        <ul>
          <li>Eliminates Silk browser toolbar permanently at the Android OS window level.</li>
          <li>Hardware wake lock, auto-start on power restore, and instant Wi-Fi recovery.</li>
          <li>Install via Amazon Downloader or ADB:<code>${safeApkUrl}</code></li>
        </ul>
      </section>
      <section class="card">
        <h2>3. 1-Command LAN Never-Sleep (ADB)</h2>
        <ul>
          <li>On Fire Stick: <strong>Settings &gt; My Fire TV &gt; Developer Options &gt; ADB Debugging = ON</strong>.</li>
          <li>Run from the room Mac to disable Fire OS sleep &amp; screensaver forever:<code>${safeAdbCmd}</code></li>
        </ul>
      </section>
    </div>

    <section class="card">
      <h2>4. TV Panel Settings (Eliminate Side Cropping &amp; Auto-Off)</h2>
      <ul>
        <li><strong>Roku TV:</strong> Settings &gt; TV Picture Settings &gt; Picture Size = <strong>Direct</strong>. Settings &gt; System &gt; Power &gt; Auto Power Savings = <strong>Off</strong>.</li>
        <li><strong>Samsung TV:</strong> Settings &gt; Picture &gt; Picture Size = <strong>16:9 Standard / Fit To Screen = On</strong>. General &gt; Eco Solution &gt; Auto Power Off = <strong>Off</strong>.</li>
        <li><strong>LG TV:</strong> Settings &gt; Picture &gt; Aspect Ratio &gt; <strong>Just Scan = On</strong>. General &gt; Energy Saving / Auto Power Off = <strong>Off</strong>.</li>
        <li><strong>Bezel Safe-Area:</strong> If a commercial TV still crops edges after Direct/Just Scan, set <strong>Overscan Inset (1% to 5%)</strong> for that TV in Display Hub.</li>
      </ul>
    </section>

    <section class="card">
      <h2>5. Fire TV Remote Quick Controls</h2>
      <table>
        <thead><tr><th>Remote Button</th><th>Action On Wall TV Display</th></tr></thead>
        <tbody>
          <tr><td><strong>OK / Select / Play</strong></td><td>Lock Fullscreen Mode &amp; Unlock Tournament Clock Audio / PA</td></tr>
          <tr><td><strong>Menu / Info</strong></td><td>Toggle Live Diagnostic HUD (Viewport, Scale, Wake Lock, Rotation, Overscan)</td></tr>
          <tr><td><strong>Up / Down Arrows</strong></td><td>Cycle Readability Text Boost (100% / 112% / 125%)</td></tr>
          <tr><td><strong>Left / Right Arrows</strong></td><td>Advance Or Go Back Between Waitlist / Clock / Payout Pages</td></tr>
          <tr><td><strong>Fast Forward / Rewind</strong></td><td>Reload Display Immediately</td></tr>
          <tr><td><strong>Back (5x Rapidly in Kiosk App)</strong></td><td>Exit Kiosk App For Service</td></tr>
        </tbody>
      </table>
    </section>

    <footer class="footer">
      <span>Club Commander Display Operations</span>
      <span>${safeTvUrl}</span>
    </footer>
  </div>
</body>
</html>`;
}

export function PairTvByCodeBar({
  venueId,
  initialCode = '',
  initialDeviceId = '',
  devices = [],
  activeTournaments = [],
  onPaired,
  onCommission,
  onToast,
  onCopy,
}) {
  const [code, setCode] = useState(String(initialCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6));
  const [deviceId, setDeviceId] = useState(String(initialDeviceId || '').trim());
  const [deviceName, setDeviceName] = useState('');
  const [displayMode, setDisplayMode] = useState('waitlist');
  const [tournamentId, setTournamentId] = useState('');
  const selectedTournament = activeTournaments.find(event => String(event.id) === tournamentId);
  const needsEvent = displayMode === 'clock' && !selectedTournament;
  const [rotationDeg, setRotationDeg] = useState(0);
  const [overscanPct, setOverscanPct] = useState(0);
  const [replaceDeviceId, setReplaceDeviceId] = useState('');
  const [busy, setBusy] = useState(false);
  const [lastPairedDevice, setLastPairedDevice] = useState(null);

  const offlineTvs = (Array.isArray(devices) ? devices : []).filter(
    (d) => d && !d.is_online && ['tv', 'monitor', 'projector'].includes(String(d.device_type || '').toLowerCase())
  );
  const replacementMissing = Boolean(replaceDeviceId && !offlineTvs.some(tv => tv.device_id === replaceDeviceId));
  const normalizedTypedName = deviceName.trim().toLowerCase();
  const duplicateOfflineMatch = !replaceDeviceId && normalizedTypedName.length >= 2
    ? offlineTvs.find((d) => String(d.device_name || '').trim().toLowerCase() === normalizedTypedName)
    : null;

  const selectReplacementTv = (targetId) => {
    setReplaceDeviceId(targetId);
    const match = offlineTvs.find((d) => d.device_id === targetId);
    const previous = devices.find(tv => tv.device_id === replaceDeviceId);
    if (!deviceName.trim() || previous?.device_name === deviceName.trim()) setDeviceName(match?.device_name || '');
    setDisplayMode(match?.display_mode === 'clock' && !match.clock_tournament_id ? 'live_clock' : match?.display_mode || 'waitlist');
    setTournamentId(String(match?.clock_tournament_id || ''));
    setRotationDeg(Number(match?.config?.rotation_deg) || 0);
    setOverscanPct(Number(match?.config?.overscan_pct) || 0);
  };

  useEffect(() => {
    const clean = String(initialCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (clean) setCode(clean);
    if (initialDeviceId) setDeviceId(String(initialDeviceId).trim());
  }, [initialCode, initialDeviceId]);

  const tvShortUrl = `${resolveCommanderDirectOrigin()}/tv`;

  const handleClaim = async (e) => {
    e.preventDefault();
    if (!venueId || busy || needsEvent || replacementMissing) return;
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
          ...(displayMode === 'clock' ? { clock_tournament_id: tournamentId } : {}),
          rotation_deg: Number(rotationDeg) || 0,
          overscan_pct: Number(overscanPct) || 0,
          ...(replaceDeviceId ? { replace_device_id: replaceDeviceId, inherit_replaced_settings: true, override_replaced_mode: true } : {}),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Failed To Pair Wall TV');
        onToast?.({ type: 'error', text: msg });
      } else {
        const pairedId = json.data?.device_id || deviceId || `tv-${cleanCode.toLowerCase()}`;
        const pairedLabel = json.data?.display?.device_name || deviceName.trim() || `Wall TV ${cleanCode.slice(0, 3)}`;
        setLastPairedDevice({
          device_id: pairedId,
          device_name: pairedLabel,
          config: json.data?.display?.config || { overscan_pct: Number(overscanPct) || 0 },
        });
        onToast?.({
          type: 'success',
          text: replaceDeviceId
            ? `Wall TV Paired (${cleanCode}) And Replaced Offline TV.`
            : `Wall TV Paired (${cleanCode}). Launching Display Automatically.`,
        });
        setCode('');
        setDeviceId('');
        setDeviceName('');
        setReplaceDeviceId('');
        setTournamentId('');
        setDisplayMode('waitlist');
        setOverscanPct(0);
        setRotationDeg(0);
        broadcastChange('displays');
        broadcastTvSignal(venueId, 'config', { pair_code: cleanCode });
        broadcastPairClaimed(cleanCode);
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
          className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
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
            onChange={(e) => {
              const next = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
              setCode(next);
              setDeviceId(next === String(initialCode).toUpperCase() ? String(initialDeviceId).trim() : '');
            }}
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
            {displayModeOptions(displayMode).map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        </div>
        {displayMode === 'clock' && (
          <div className="min-w-0">
            <label htmlFor="claim-tv-event" className="block text-[11px] font-semibold text-[#BDD0E2] mb-1">
              Tournament
            </label>
            <select
              id="claim-tv-event"
              required
              value={selectedTournament ? tournamentId : ''}
              onChange={e => setTournamentId(e.target.value)}
              className="w-full px-2.5 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#FFFFFF]"
            >
              <option value="" disabled>Select Tournament</option>
              {activeTournaments.map(event => <option key={event.id} value={event.id}>{event.name}</option>)}
            </select>
            {activeTournaments.length === 0 && (
              <p role="status" className="text-xs text-[#BDD0E2]">No Events Available. Choose Live Tournament Clock To Follow The Next Event.</p>
            )}
          </div>
        )}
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
          disabled={busy || !venueId || needsEvent || replacementMissing}
          className="min-h-[44px] sm:min-h-[40px] px-4 text-xs font-bold inline-flex items-center justify-center gap-1.5"
        >
          <Tv className="w-4 h-4" aria-hidden="true" />
          {busy ? 'Pairing...' : 'Pair TV Now'}
        </SatinButton>
      </form>

      {(offlineTvs.length > 0 || replaceDeviceId) && (
        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#445E77]/40">
          <label htmlFor="claim-tv-replace-device" className="text-xs font-semibold text-[#BDD0E2]">
            Replace Offline TV (Optional):
          </label>
          <select
            id="claim-tv-replace-device"
            data-testid="claim-tv-replace-select"
            value={replaceDeviceId}
            onChange={(e) => selectReplacementTv(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-[#FFFFFF]"
          >
            <option value="">Add As New TV</option>
            {replacementMissing && <option value={replaceDeviceId} disabled>TV No Longer Offline</option>}
            {offlineTvs.map((d) => (
              <option key={d.device_id} value={d.device_id}>
                Replace {d.device_name || d.device_id} ({d.device_id})
              </option>
            ))}
          </select>
          {replaceDeviceId && !replacementMissing && (
            <span className="text-[11px] font-semibold text-[#F2F7FF]">
              Migrates Saved Zone, Schedule, Audio, And Retires Old Offline Stick.
            </span>
          )}
        </div>
      )}

      {duplicateOfflineMatch && (
        <div
          role="status"
          data-testid="pair-duplicate-offline-warning"
          className="rounded-lg bg-[#040D18] border border-[#1054AE]/70 px-3 py-2 flex flex-wrap items-center justify-between gap-2"
        >
          <span className="text-xs font-semibold text-[#F2F7FF]">
            Offline TV Named {duplicateOfflineMatch.device_name} Already Exists. Replace It Instead Of Creating A Duplicate?
          </span>
          <SatinButton
            variant="secondary"
            size="sm"
            data-testid="pair-use-replace-btn"
            onClick={() => selectReplacementTv(duplicateOfflineMatch.device_id)}
            className="min-h-[44px] sm:min-h-[32px] px-3 text-xs font-semibold"
          >
            Replace Existing TV
          </SatinButton>
        </div>
      )}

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
            className="min-h-[44px] sm:min-h-[38px] px-3.5 text-xs font-bold"
          >
            Commission TV Now
          </SatinButton>
        </div>
      )}
    </div>
  );
}

export function FireTvSetupAndQuickStartPanel({ onCopy, devices = [], venueId = null, baseUrl = '' }) {
  const detectedIps = Array.from(new Set(
    (Array.isArray(devices) ? devices : [])
      .map((d) => (typeof d?.config?.telemetry?.lan_ip === 'string' ? d.config.telemetry.lan_ip.trim() : ''))
      .filter((ip) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip))
  ));
  const [fireTvIp, setFireTvIp] = useState(detectedIps[0] || '192.168.1.50');
  const [copiedKey, setCopiedKey] = useState('');

  useEffect(() => {
    if (detectedIps.length > 0 && fireTvIp === '192.168.1.50') {
      setFireTvIp(detectedIps[0]);
    }
  }, [detectedIps.join(','), fireTvIp]);

  const cleanIp = String(fireTvIp || '192.168.1.50').trim().replace(/[^0-9a-zA-Z.:-]/g, '') || '192.168.1.50';
  const venueFlag = venueId && /^\d+$/.test(String(venueId)) ? ` --venue ${venueId}` : '';
  const adbCmd = detectedIps.length > 1
    ? `bash scripts/ops/provision-firetv.sh --ips ${detectedIps.join(',')}${venueFlag} --install-apk`
    : `bash scripts/ops/provision-firetv.sh ${cleanIp}${venueFlag} --install-apk`;
  const directOrigin = resolveCommanderDirectOrigin();
  const tvShortUrl = venueId ? `${directOrigin}/tv?v=${encodeURIComponent(venueId)}` : `${directOrigin}/tv`;
  const apkUrl = `${directOrigin}/downloads/commander-tv-kiosk.apk`;
  const tvQrDataUrl = useQrImage(tvShortUrl);
  const tvCount = (Array.isArray(devices) ? devices : []).filter((d) => ['tv', 'monitor', 'projector'].includes(d?.device_type)).length;

  const copyText = (key, value, label) => {
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(''), 2000);
    onCopy?.(value, label);
  };

  const handlePrintAvLabels = () => {
    if (typeof window === 'undefined') return;
    const html = buildAvRackLabelsHtml(devices, baseUrl || window.location.origin);
    const printWin = window.open('', '_blank', 'width=860,height=1040');
    if (printWin && printWin.document) {
      printWin.document.open();
      printWin.document.write(html);
      printWin.document.close();
      printWin.focus();
      setTimeout(() => {
        try { printWin.print(); } catch { /* ignore */ }
      }, 200);
      return;
    }
    window.print();
  };

  const handlePrintGuide = () => {
    if (typeof window === 'undefined') return;
    const html = buildRoomTvQuickStartHtml({
      tvUrl: tvShortUrl,
      apkUrl,
      qrDataUrl: tvQrDataUrl,
      adbCmd,
    });
    const printWin = window.open('', '_blank', 'width=860,height=1040');
    if (printWin && printWin.document) {
      printWin.document.open();
      printWin.document.write(html);
      printWin.document.close();
      printWin.focus();
      setTimeout(() => {
        try { printWin.print(); } catch { /* ignore */ }
      }, 200);
      return;
    }
    window.print();
  };

  return (
    <div id="firetv-kiosk-setup" className="px-4 pb-4 scroll-mt-24">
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
                Zero Browser Address Bar, Hardware Wake Lock, And Instant Pairing At <span className="font-mono text-[#F2F7FF]">/tv</span>. Install With Amazon Downloader Or ADB. Open Commander TV After Restarting The Fire Stick.
              </p>
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              <a
                href={apkUrl}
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
                className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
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
              {detectedIps.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {detectedIps.map((ip) => (
                    <button
                      key={ip}
                      type="button"
                      onClick={() => setFireTvIp(ip)}
                      className="px-2 py-0.5 rounded bg-[#132A42] border border-[#1054AE]/50 text-[11px] font-mono text-[#F2F7FF]"
                    >
                      {ip}
                    </button>
                  ))}
                </div>
              )}
              <code className="block p-2 rounded-lg bg-[#0A1829] border border-[#354D66] text-[11px] font-mono text-[#F2F7FF] break-all">
                {adbCmd}
              </code>
            </div>
            <SatinButton
              variant="secondary"
              size="sm"
              type="button"
              onClick={() => copyText('adb', adbCmd, 'ADB Provisioning Command Copied')}
              className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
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
            <div className="flex flex-wrap gap-2">
              <SatinButton
                variant="secondary"
                size="sm"
                type="button"
                onClick={handlePrintGuide}
                className="flex-1 min-h-[44px] sm:min-h-[40px] px-3 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                Print Quick-Start Sheet
              </SatinButton>
              {tvCount > 0 && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  type="button"
                  data-testid="tv-print-av-labels-btn"
                  onClick={handlePrintAvLabels}
                  className="flex-1 min-h-[44px] sm:min-h-[40px] px-3 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                >
                  <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
                  Print AV Rack Labels
                </SatinButton>
              )}
            </div>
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
              Zero-Dependency Native Kiosk Shells Under <code className="font-mono text-[#F2F7FF]">apps/smart-tv-kiosk/</code> Auto-Launch <code className="font-mono text-[#F2F7FF]">/tv</code> With OS Keep-Awake And Offline Auto-Retry.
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
                className="min-h-[44px] sm:min-h-[36px] px-2.5 text-[11px] font-semibold"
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
                className="min-h-[44px] sm:min-h-[36px] px-2.5 text-[11px] font-semibold"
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
                className="min-h-[44px] sm:min-h-[36px] px-2.5 text-[11px] font-semibold"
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
