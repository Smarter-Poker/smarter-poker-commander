/**
 * TvPairingPanel
 *
 * Full end-to-end "Pair TV Device" experience for /commander/displays:
 *   1. Live "Search For TVs" auto-discovery (same room Wi-Fi OR room pairing link)
 *   2. 6-character TV Code claim (works across any network / VLAN / guest Wi-Fi)
 *   3. Wireless Cast via W3C Presentation API (Chromecast / Google TV / wireless displays)
 *      plus one-time QR Code & direct authenticated setup link (no staff login on TV)
 *   4. Manual registration fallback (preserves classic POST /api/commander/displays)
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Tv, Wifi, Search, Cast, QrCode, Copy, CheckCircle2, ExternalLink,
  Loader2, RefreshCw, KeyRound, Sliders, X, AlertCircle, MonitorSmartphone,
} from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { commanderFetch, commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { qrSymbol } from '../../../lib/commander/qrSymbol';
import { DISPLAY_MODE_OPTIONS as DISPLAY_MODES, ROTATION_SCREEN_OPTIONS } from '../../../lib/commander/displayHubOptions';
import {
  normalizePairCode,
  formatPairCode,
  tvPairChannelName,
  detectBrowserCastSupport,
  startWirelessPresentation,
} from '../../../lib/commander/tvPairing';
import {
  TV_TEXT_SCALE_PCTS,
  normalizeOverscanPct,
  normalizeTvRotation,
  normalizeTvTextScale,
} from '../../../lib/commander/tvViewportFit';
import { SatinButton } from '../shared/Satin';

const SCAN_INTERVAL_MS = 5000;

const TV_ROOM_PRESETS = [
  {
    id: 'waitlist_wall',
    label: 'Waitlist Wall',
    display_mode: 'waitlist',
    rotation_screens: ['waitlist', 'high_hand', 'promotions'],
    rotation_interval: 30,
    rotation_deg: 0,
    overscan_pct: 0,
    text_scale: 100,
  },
  {
    id: 'live_clock',
    label: 'Live Clock',
    display_mode: 'live_clock',
    rotation_screens: ['live_clock'],
    rotation_interval: 30,
    rotation_deg: 0,
    overscan_pct: 0,
    text_scale: 100,
  },
  {
    id: 'portrait_waitlist',
    label: 'Portrait Waitlist 90°',
    display_mode: 'waitlist',
    rotation_screens: ['waitlist', 'high_hand', 'promotions'],
    rotation_interval: 30,
    rotation_deg: 90,
    overscan_pct: 0,
    text_scale: 112,
  },
  {
    id: 'promos_high_hand',
    label: 'Promos & High Hand',
    display_mode: 'rotation',
    rotation_screens: ['promotions', 'high_hand', 'announcements'],
    rotation_interval: 30,
    rotation_deg: 0,
    overscan_pct: 0,
    text_scale: 100,
  },
];

const DEVICE_TYPE_OPTIONS = [
  { value: 'tv', label: 'Wall TV / Smart TV' },
  { value: 'monitor', label: 'Monitor / HDMI Stick' },
  { value: 'projector', label: 'Projector' },
  { value: 'kiosk', label: 'Lobby Kiosk' },
];

function extractError(json, fallback) {
  if (typeof json?.error === 'string' && json.error.trim()) return json.error;
  if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message;
  return fallback;
}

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

function InlineQr({ target, size = 168 }) {
  const symbol = useMemo(() => (target ? qrSymbol(target) : null), [target]);
  if (!symbol) return null;
  return (
    <svg
      role="img"
      aria-label="Scan With TV Or Phone Camera To Connect This Display"
      width={size}
      height={size}
      viewBox={`-4 -4 ${symbol.width} ${symbol.width}`}
      shapeRendering="crispEdges"
      className="rounded-lg"
    >
      <rect x="-4" y="-4" width={symbol.width} height={symbol.width} fill="#FFFFFF" />
      <path d={symbol.path} fill="#040D18" />
    </svg>
  );
}

export default function TvPairingPanel({
  venueId,
  baseUrl,
  existingDeviceCount = 0,
  activeTournaments = [],
  initialCode = '',
  targetDevice = null,
  onClose,
  onPaired,
  onCopyUrl,
  onToast,
}) {
  const isReconnect = Boolean(targetDevice?.device_id);
  const [activeTab, setActiveTab] = useState(isReconnect ? 'cast' : 'discover'); // 'discover' | 'cast' | 'manual'
  const [discovered, setDiscovered] = useState([]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState('');
  const [lastScannedAt, setLastScannedAt] = useState(null);

  const [pairCodeInput, setPairCodeInput] = useState(initialCode ? formatPairCode(initialCode) : '');
  const [submitting, setSubmitting] = useState(false);
  const [claimingCode, setClaimingCode] = useState('');
  const [castState, setCastState] = useState({ status: 'idle', message: '' });
  const [inviteData, setInviteData] = useState(null); // { invite_url, device_name, device_id, expires_at }
  const [connectedResult, setConnectedResult] = useState(null); // { device_name, device_id, code? }

  const [draft, setDraft] = useState({
    device_name: targetDevice?.device_name || '',
    device_id: targetDevice?.device_id || '',
    device_type: targetDevice?.device_type || 'tv',
    display_mode: targetDevice?.display_mode || 'rotation',
    rotation_screens: asArray(targetDevice?.rotation_screens).length > 0
      ? asArray(targetDevice?.rotation_screens)
      : ['waitlist', 'high_hand', 'promotions'],
    rotation_interval: Number(targetDevice?.rotation_interval) || 30,
    clock_tournament_id: targetDevice?.clock_tournament_id || (activeTournaments[0]?.id || ''),
    rotation_deg: normalizeTvRotation(targetDevice?.config?.rotation_deg),
    overscan_pct: normalizeOverscanPct(targetDevice?.config?.overscan_pct),
    text_scale: normalizeTvTextScale(targetDevice?.config?.text_scale),
  });

  const castSupport = useMemo(() => detectBrowserCastSupport(), []);
  const scanInFlightRef = useRef(false);
  const prevTargetDeviceIdRef = useRef(targetDevice?.device_id || '');
  const defaultTournamentId = activeTournaments[0]?.id || '';

  useEffect(() => {
    if (initialCode) {
      setPairCodeInput(formatPairCode(initialCode));
      setActiveTab('discover');
    }
  }, [initialCode]);

  // Only reset panel draft & generated QR/invite state when switching to a
  // DIFFERENT targetDevice.device_id — never on parent refreshes (e.g. fetchData
  // after requestInvite or toast re-renders) which recreate activeTournaments.
  const targetDeviceId = targetDevice?.device_id || '';
  useEffect(() => {
    if (!targetDeviceId || targetDeviceId === prevTargetDeviceIdRef.current) return;
    prevTargetDeviceIdRef.current = targetDeviceId;
    setDraft({
      device_name: targetDevice.device_name || '',
      device_id: targetDeviceId,
      device_type: targetDevice.device_type || 'tv',
      display_mode: targetDevice.display_mode || 'rotation',
      rotation_screens: asArray(targetDevice.rotation_screens).length > 0
        ? asArray(targetDevice.rotation_screens)
        : ['waitlist', 'high_hand', 'promotions'],
      rotation_interval: Number(targetDevice.rotation_interval) || 30,
      clock_tournament_id: targetDevice.clock_tournament_id || defaultTournamentId,
      rotation_deg: normalizeTvRotation(targetDevice.config?.rotation_deg),
      overscan_pct: normalizeOverscanPct(targetDevice.config?.overscan_pct),
      text_scale: normalizeTvTextScale(targetDevice.config?.text_scale),
    });
    setActiveTab('cast');
    setInviteData(null);
    setConnectedResult(null);
  }, [targetDeviceId, targetDevice, defaultTournamentId]);

  useEffect(() => {
    if (!targetDeviceId) {
      prevTargetDeviceIdRef.current = '';
    }
  }, [targetDeviceId]);

  const scanForTvs = useCallback(async ({ quiet = false } = {}) => {
    if (!venueId || scanInFlightRef.current) return;
    scanInFlightRef.current = true;
    if (!quiet) setScanning(true);
    setScanError('');
    try {
      const json = await commanderFetchJSON(`/api/commander/displays/pair?venue_id=${encodeURIComponent(venueId)}`);
      if (!json?.success) {
        setScanError(extractError(json, 'Could Not Search For Waiting TVs'));
      } else {
        const d = apiData(json);
        setDiscovered(asArray(d.discovered));
        setLastScannedAt(d.scanned_at || new Date().toISOString());
      }
    } catch (err) {
      setScanError(err?.message || 'Network Error Searching For TVs');
    } finally {
      scanInFlightRef.current = false;
      setScanning(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId || activeTab !== 'discover') return undefined;
    scanForTvs();
    const timer = setInterval(() => scanForTvs({ quiet: true }), SCAN_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [venueId, activeTab, scanForTvs]);

  const toggleRotationScreen = (screenVal) => {
    setDraft((prev) => {
      const exists = prev.rotation_screens.includes(screenVal);
      const next = exists
        ? prev.rotation_screens.filter((s) => s !== screenVal)
        : [...prev.rotation_screens, screenVal];
      return { ...prev, rotation_screens: next };
    });
  };

  const buildDisplayPayload = (fallbackName) => {
    const payload = {
      venue_id: venueId,
      device_name: draft.device_name.trim() || fallbackName || `Room TV ${existingDeviceCount + 1}`,
      device_type: draft.device_type || 'tv',
      display_mode: draft.display_mode || 'rotation',
      rotation_screens: draft.rotation_screens.length > 0 ? draft.rotation_screens : ['waitlist', 'high_hand', 'promotions'],
      rotation_interval: Number(draft.rotation_interval) || 30,
      rotation_deg: normalizeTvRotation(draft.rotation_deg),
      overscan_pct: normalizeOverscanPct(draft.overscan_pct),
      text_scale: normalizeTvTextScale(draft.text_scale),
    };
    if (draft.device_id.trim()) payload.device_id = draft.device_id.trim();
    if (draft.display_mode === 'clock' && draft.clock_tournament_id) {
      payload.clock_tournament_id = draft.clock_tournament_id;
    }
    return payload;
  };

  const applyRoomPreset = (preset) => {
    setDraft((prev) => ({
      ...prev,
      display_mode: preset.display_mode,
      rotation_screens: [...preset.rotation_screens],
      rotation_interval: preset.rotation_interval,
      rotation_deg: preset.rotation_deg,
      overscan_pct: preset.overscan_pct,
      text_scale: preset.text_scale,
    }));
  };

  const handleClaimTv = async (rawCode, fallbackBrandName = '') => {
    if (!venueId || submitting) return;
    const normCode = normalizePairCode(rawCode);
    if (!normCode) {
      onToast?.({ type: 'error', text: 'Enter The 6-Character Code Shown On The TV Screen' });
      return;
    }
    setSubmitting(true);
    setClaimingCode(normCode);
    try {
      const payload = {
        action: 'claim',
        code: normCode,
        ...buildDisplayPayload(fallbackBrandName || `Room TV ${existingDeviceCount + 1}`),
      };
      const res = await commanderFetch('/api/commander/displays/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        onToast?.({ type: 'error', text: extractError(json, 'Failed To Connect TV') });
        return;
      }
      const d = apiData(json);
      const display = d.display || {};
      broadcastPairClaimed(normCode);
      broadcastChange('displays');
      setConnectedResult({
        device_name: display.device_name || payload.device_name,
        device_id: display.device_id,
        code: formatPairCode(normCode),
      });
      setPairCodeInput('');
      setDiscovered((prev) => prev.filter((item) => item.code !== normCode));
      onToast?.({
        type: 'success',
        text: `${display.device_name || 'TV'} Connected! Launching Live Display On The TV Now.`,
      });
      await onPaired?.(display);
    } catch {
      onToast?.({ type: 'error', text: 'Network Error Connecting TV' });
    } finally {
      setSubmitting(false);
      setClaimingCode('');
    }
  };

  const requestInvite = async ({ reuseExisting = isReconnect } = {}) => {
    const payload = {
      action: 'create_invite',
      reuse_existing: Boolean(reuseExisting && draft.device_id.trim()),
      ...buildDisplayPayload(`Room TV ${existingDeviceCount + 1}`),
    };
    const res = await commanderFetch('/api/commander/displays/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      throw new Error(extractError(json, 'Could Not Create TV Pairing Link'));
    }
    const d = apiData(json);
    const absoluteUrl = `${baseUrl}${d.invite_path}`;
    const info = {
      invite_url: absoluteUrl,
      invite_path: d.invite_path,
      device_name: d.display?.device_name || payload.device_name,
      device_id: d.display?.device_id || payload.device_id,
      expires_at: d.expires_at,
      display: d.display,
    };
    setInviteData(info);
    await onPaired?.(d.display);
    return info;
  };

  const handleGenerateInviteQr = async () => {
    if (!venueId || submitting) return;
    setSubmitting(true);
    setCastState({ status: 'idle', message: '' });
    try {
      const info = await requestInvite();
      onToast?.({
        type: 'success',
        text: `One-Time Pairing QR Ready For ${info.device_name}. Scan Or Open On The TV.`,
      });
    } catch (err) {
      onToast?.({ type: 'error', text: err?.message || 'Could Not Generate TV Pairing Link' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleWirelessCast = async () => {
    if (!venueId || submitting) return;
    setSubmitting(true);
    setCastState({ status: 'searching', message: 'Preparing Authenticated TV Link And Searching Wi-Fi For Cast TVs...' });
    try {
      const info = await requestInvite();
      if (!castSupport.presentationApi) {
        setCastState({
          status: 'fallback',
          message: castSupport.safariAirPlay
            ? 'Safari Uses Apple AirPlay From Control Center. Use The QR Code Or Setup Link Below On Any Smart TV, Or Open Commander In Chrome / Edge For Direct Cast Discovery.'
            : 'Direct Cast Discovery Requires Chrome Or Edge. Use The QR Code Or Setup Link Below On Your TV Browser.',
        });
        return;
      }
      const castResult = await startWirelessPresentation(info.invite_url);
      if (castResult.ok) {
        setCastState({
          status: 'connected',
          message: `Casting ${info.device_name} To Selected TV! The Display Will Authenticate And Start Automatically.`,
        });
        onToast?.({ type: 'success', text: `Casting ${info.device_name} To TV!` });
      } else {
        setCastState({
          status: castResult.reason === 'cancelled' ? 'cancelled' : 'fallback',
          message: castResult.message,
        });
      }
    } catch (err) {
      setCastState({
        status: 'error',
        message: err?.message || 'Could Not Start Wireless Cast',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleManualRegister = async (e) => {
    e.preventDefault();
    if (!venueId || submitting) return;
    const cleanId = draft.device_id.trim() || `tv-${venueId}-${Date.now().toString(36).slice(-4)}`;
    const cleanName = draft.device_name.trim() || `Room TV ${existingDeviceCount + 1}`;
    setSubmitting(true);
    try {
      const res = await commanderFetch('/api/commander/displays', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          device_id: cleanId,
          device_name: cleanName,
          device_type: draft.device_type || 'tv',
          display_mode: draft.display_mode || 'rotation',
          rotation_screens: draft.rotation_screens.length > 0 ? draft.rotation_screens : ['waitlist', 'high_hand', 'promotions'],
          rotation_interval: Number(draft.rotation_interval) || 30,
          rotation_deg: normalizeTvRotation(draft.rotation_deg),
          overscan_pct: normalizeOverscanPct(draft.overscan_pct),
          text_scale: normalizeTvTextScale(draft.text_scale),
          ...(draft.display_mode === 'clock' && draft.clock_tournament_id
            ? { clock_tournament_id: draft.clock_tournament_id }
            : {}),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        onToast?.({ type: 'error', text: extractError(json, 'Failed To Pair TV Device') });
      } else {
        const display = apiData(json).display || { device_id: cleanId, device_name: cleanName };
        setDraft((p) => ({ ...p, device_id: display.device_id, device_name: display.device_name }));
        onToast?.({
          type: 'success',
          text: `${cleanName} Registered. Use Wireless Cast, QR, Or A TV Code To Connect It Live.`,
        });
        await onPaired?.(display);
        // Immediately mint a one-time pairing QR/link so the manager can connect the TV right away.
        setActiveTab('cast');
        try {
          const invRes = await commanderFetch('/api/commander/displays/pair', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'create_invite',
              reuse_existing: true,
              venue_id: venueId,
              device_id: display.device_id,
              device_name: display.device_name,
            }),
          });
          const invJson = await invRes.json().catch(() => null);
          if (invRes.ok && invJson?.success) {
            const d = apiData(invJson);
            setInviteData({
              invite_url: `${baseUrl}${d.invite_path}`,
              invite_path: d.invite_path,
              device_name: display.device_name,
              device_id: display.device_id,
              expires_at: d.expires_at,
              display,
            });
          }
        } catch { /* non-fatal; user can click Generate QR anytime */ }
      }
    } catch {
      onToast?.({ type: 'error', text: 'Network Error Pairing TV Device' });
    } finally {
      setSubmitting(false);
    }
  };

  const venuePairPath = venueId ? `/commander/displays/pair?venue=${encodeURIComponent(venueId)}` : '/commander/displays/pair';
  const venuePairUrl = `${baseUrl}${venuePairPath}`;

  const renderScreenConfigFields = ({ showDeviceId = false } = {}) => (
    <div className="space-y-3">
      <div>
        <p className="text-xs font-semibold text-[#BDD0E2] mb-1.5">Quick Room Presets</p>
        <div className="flex flex-wrap gap-2">
          {TV_ROOM_PRESETS.map((preset) => {
            const isSelected = draft.display_mode === preset.display_mode
              && Number(draft.rotation_deg) === preset.rotation_deg
              && Number(draft.text_scale) === preset.text_scale;
            return (
              <SatinButton
                key={preset.id}
                variant={isSelected ? 'primary' : 'secondary'}
                type="button"
                data-testid={`tv-preset-${preset.id}`}
                onClick={() => applyRoomPreset(preset)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                  isSelected
                    ? 'border-[#1054AE] text-white'
                    : 'border-[#445E77] text-[#BDD0E2]'
                }`}
              >
                {preset.label}
              </SatinButton>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label htmlFor="tv-pair-device-name" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
            TV / Display Name
          </label>
          <input
            id="tv-pair-device-name"
            type="text"
            value={draft.device_name}
            onChange={(e) => setDraft((p) => ({ ...p, device_name: e.target.value }))}
            placeholder="Lobby Main TV"
            className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-white"
          />
        </div>
        {showDeviceId ? (
          <div>
            <label htmlFor="tv-pair-device-id" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
              Device ID (Optional)
            </label>
            <input
              id="tv-pair-device-id"
              type="text"
              value={draft.device_id}
              onChange={(e) => setDraft((p) => ({ ...p, device_id: e.target.value }))}
              placeholder="Auto-Generated If Blank"
              className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-white"
            />
          </div>
        ) : (
          <div>
            <label htmlFor="tv-pair-device-type" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
              Hardware Type
            </label>
            <select
              id="tv-pair-device-type"
              value={draft.device_type}
              onChange={(e) => setDraft((p) => ({ ...p, device_type: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-white"
            >
              {DEVICE_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </div>
        )}
        <div>
          <label htmlFor="tv-pair-display-mode" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
            Assigned Display Mode
          </label>
          <select
            id="tv-pair-display-mode"
            value={draft.display_mode}
            onChange={(e) => setDraft((p) => ({ ...p, display_mode: e.target.value }))}
            className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-white"
          >
            {DISPLAY_MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="tv-pair-rotation-interval" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
            Rotation Interval (Seconds)
          </label>
          <select
            id="tv-pair-rotation-interval"
            value={draft.rotation_interval}
            onChange={(e) => setDraft((p) => ({ ...p, rotation_interval: Number(e.target.value) }))}
            className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-white"
          >
            <option value={15}>15 Seconds</option>
            <option value={30}>30 Seconds</option>
            <option value={45}>45 Seconds</option>
            <option value={60}>60 Seconds</option>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label htmlFor="tv-pair-rotation" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
            TV Rotation
          </label>
          <select
            id="tv-pair-rotation"
            data-testid="tv-pair-rotation-select"
            value={draft.rotation_deg}
            onChange={(e) => setDraft((p) => ({ ...p, rotation_deg: normalizeTvRotation(e.target.value) }))}
            className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-white"
          >
            <option value={0}>0° Landscape</option>
            <option value={90}>90° Portrait CW</option>
            <option value={270}>270° Portrait CCW</option>
          </select>
        </div>
        <div>
          <label htmlFor="tv-pair-overscan" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
            Overscan Inset
          </label>
          <select
            id="tv-pair-overscan"
            data-testid="tv-pair-overscan-select"
            value={draft.overscan_pct}
            onChange={(e) => setDraft((p) => ({ ...p, overscan_pct: normalizeOverscanPct(e.target.value) }))}
            className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-white"
          >
            {[0, 1, 2, 2.5, 3, 4, 5].map((pct) => (
              <option key={pct} value={pct}>{pct === 0 ? '0% Default' : `${pct}%`}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="tv-pair-text-scale" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
            Readability Text Scale
          </label>
          <select
            id="tv-pair-text-scale"
            data-testid="tv-pair-text-scale-select"
            value={draft.text_scale}
            onChange={(e) => setDraft((p) => ({ ...p, text_scale: normalizeTvTextScale(e.target.value) }))}
            className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-white"
          >
            {TV_TEXT_SCALE_PCTS.map((pct) => (
              <option key={pct} value={pct}>{pct === 100 ? '100% Standard' : `${pct}% Large`}</option>
            ))}
          </select>
        </div>
      </div>

      {draft.display_mode === 'clock' && activeTournaments.length > 0 && (
        <div>
          <label htmlFor="tv-pair-tournament" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
            Tournament Clock Event
          </label>
          <select
            id="tv-pair-tournament"
            value={draft.clock_tournament_id}
            onChange={(e) => setDraft((p) => ({ ...p, clock_tournament_id: e.target.value }))}
            className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-white"
          >
            {activeTournaments.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>
        </div>
      )}

      {draft.display_mode === 'rotation' && (
        <div>
          <p className="text-xs font-semibold text-[#BDD0E2] mb-1.5">Auto-Rotate Playlist Screens</p>
          <div className="flex flex-wrap gap-2">
            {ROTATION_SCREEN_OPTIONS.map((opt) => {
              const active = draft.rotation_screens.includes(opt.value);
              return (
                <SatinButton
                  variant={active ? 'primary' : 'secondary'}
                  key={opt.value}
                  type="button"
                  onClick={() => toggleRotationScreen(opt.value)}
                  aria-pressed={active}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                    active
                      ? 'border-[#1054AE] text-white'
                      : 'border-[#445E77] text-[#BDD0E2]'
                  }`}
                >
                  {opt.label}
                </SatinButton>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div
      data-testid="tv-pair-panel"
      className="bg-[#0A1829] rounded-xl border-2 border-[#1054AE]/70 p-4 mb-4 space-y-4 shadow-xl"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#445E77]/40">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-[#1054AE]/25 border border-[#1054AE]/60 flex items-center justify-center shrink-0">
            <Tv className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-white">
              {isReconnect ? `Connect Or Cast: ${targetDevice.device_name || targetDevice.device_id}` : 'Pair & Connect A Room TV'}
            </h3>
            <p className="text-xs text-[#9FB3C8]">
              Search For Waiting Smart TVs, Enter A 6-Character TV Code, Cast Over Wi-Fi, Or Scan A One-Time QR
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Pair TV Panel"
          className="p-2 rounded-lg border border-[#445E77] text-[#BDD0E2] hover:text-white"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {/* Mode tabs */}
      <div role="tablist" aria-label="TV Pairing Methods" className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'discover'}
          onClick={() => setActiveTab('discover')}
          className={`px-3 py-2.5 rounded-lg border text-xs font-bold flex items-center justify-center gap-1.5 ${
            activeTab === 'discover'
              ? 'bg-[#1054AE] border-[#1054AE] text-white'
              : 'bg-[#040D18] border-[#445E77] text-[#BDD0E2] hover:text-white'
          }`}
        >
          <Search className="w-4 h-4 shrink-0" aria-hidden="true" />
          Search TVs &amp; Code
          {discovered.length > 0 && (
            <span className="ml-1 px-1.5 py-0.5 rounded-full bg-white/20 text-[10px] font-black">
              {discovered.length}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'cast'}
          onClick={() => setActiveTab('cast')}
          className={`px-3 py-2.5 rounded-lg border text-xs font-bold flex items-center justify-center gap-1.5 ${
            activeTab === 'cast'
              ? 'bg-[#1054AE] border-[#1054AE] text-white'
              : 'bg-[#040D18] border-[#445E77] text-[#BDD0E2] hover:text-white'
          }`}
        >
          <Cast className="w-4 h-4 shrink-0" aria-hidden="true" />
          Wireless Cast &amp; QR
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'manual'}
          onClick={() => setActiveTab('manual')}
          className={`px-3 py-2.5 rounded-lg border text-xs font-bold flex items-center justify-center gap-1.5 ${
            activeTab === 'manual'
              ? 'bg-[#1054AE] border-[#1054AE] text-white'
              : 'bg-[#040D18] border-[#445E77] text-[#BDD0E2] hover:text-white'
          }`}
        >
          <Sliders className="w-4 h-4 shrink-0" aria-hidden="true" />
          Manual Setup
        </button>
      </div>

      {/* Connected confirmation banner */}
      {connectedResult && (
        <div
          role="status"
          data-testid="tv-pair-success-banner"
          className="rounded-xl border border-[#1054AE] bg-[#1054AE]/15 p-3 flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
            <div className="text-xs">
              <p className="font-bold text-white">
                {connectedResult.device_name} Connected ({connectedResult.code})
              </p>
              <p className="text-[#BDD0E2]">
                Signed TV Credential Delivered. The TV Launches Automatically And Reports Live Heartbeats.
              </p>
            </div>
          </div>
          <SatinButton variant="secondary" size="sm" onClick={onClose} className="px-3 py-1.5 text-xs font-semibold">
            Done
          </SatinButton>
        </div>
      )}

      {/* TAB 1: LIVE TV DISCOVERY + 6-CHAR CODE CLAIM */}
      {activeTab === 'discover' && (
        <div className="space-y-4">
          {/* Live discovered TVs list */}
          <div className="bg-[#040D18] rounded-xl border border-[#2A4560] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Wifi className={`w-4 h-4 text-[#F2F7FF] ${scanning ? 'animate-pulse' : ''}`} aria-hidden="true" />
                <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                  Nearby Waiting TVs ({discovered.length})
                </p>
                {lastScannedAt && (
                  <span className="text-[11px] text-[#7F97B0]">
                    Auto-Scanning Every 5s
                  </span>
                )}
              </div>
              <SatinButton
                variant="secondary"
                type="button"
                data-testid="tv-scan-btn"
                disabled={scanning || !venueId}
                onClick={() => scanForTvs()}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} aria-hidden="true" />
                {scanning ? 'Searching...' : 'Search For TVs'}
              </SatinButton>
            </div>

            {scanError && (
              <p role="alert" className="text-xs text-[#EF4444] flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                {scanError}
              </p>
            )}

            {discovered.length > 0 ? (
              <div className="space-y-2">
                {discovered.map((tv) => (
                  <div
                    key={tv.code}
                    data-testid="discovered-tv-card"
                    className="bg-[#0A1829] rounded-lg border border-[#1054AE]/60 p-3 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-lg bg-[#1054AE]/20 border border-[#1054AE]/50 flex items-center justify-center shrink-0">
                        <MonitorSmartphone className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-white truncate">{tv.tv_brand}</span>
                          <span className="font-mono text-xs font-black px-2 py-0.5 rounded bg-[#132A42] border border-[#1054AE]/50 text-[#F2F7FF]">
                            {tv.formatted_code}
                          </span>
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#1054AE]/15 text-[#9FB3C8]">
                            {tv.match_reason === 'room_link' ? 'Room Link' : 'Same Room Wi-Fi'}
                          </span>
                        </div>
                        <p className="text-xs text-[#9FB3C8] mt-0.5">
                          {tv.screen_resolution ? `${tv.screen_resolution} · ` : ''}
                          {tv.orientation === 'portrait' ? 'Portrait' : 'Landscape'} · Ready Now
                        </p>
                      </div>
                    </div>
                    <SatinButton
                      variant="primary"
                      type="button"
                      data-testid="connect-discovered-tv-btn"
                      disabled={submitting}
                      onClick={() => handleClaimTv(tv.code, tv.tv_brand)}
                      className="px-4 py-2 rounded-lg text-xs font-bold text-white flex items-center gap-1.5"
                    >
                      {claimingCode === tv.code ? (
                        <><Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> Connecting...</>
                      ) : (
                        <>Connect &amp; Pair</>
                      )}
                    </SatinButton>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-[#445E77]/70 bg-[#0A1829]/70 p-3.5 space-y-2.5">
                <p className="text-xs font-semibold text-white">
                  No Waiting TVs Detected Yet. Open This Setup Page On Any Smart TV, Fire TV, Apple TV, Or HDMI Stick Browser:
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="flex-1 min-w-0 truncate px-2.5 py-1.5 rounded bg-[#040D18] border border-[#445E77] text-xs text-[#F2F7FF]">
                    {venuePairUrl}
                  </code>
                  <SatinButton
                    variant="secondary"
                    type="button"
                    onClick={() => onCopyUrl?.(venuePairUrl, 'TV Setup URL Copied')}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" /> Copy Setup URL
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    type="button"
                    onClick={() => window.open(venuePairPath, '_blank', 'noopener')}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" /> Open TV Pairing Screen
                  </SatinButton>
                </div>
                <p className="text-[11px] text-[#9FB3C8]">
                  Have A Chromecast Or Google TV Already On Wi-Fi?{' '}
                  <button
                    type="button"
                    onClick={() => setActiveTab('cast')}
                    className="text-[#F2F7FF] underline font-semibold hover:text-white"
                  >
                    Switch To Wireless Cast &amp; QR
                  </button>{' '}
                  To Search Cast Devices Directly.
                </p>
              </div>
            )}
          </div>

          {/* 6-character code claim form */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleClaimTv(pairCodeInput);
            }}
            className="bg-[#040D18] rounded-xl border border-[#2A4560] p-3.5 space-y-3"
          >
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
              <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                Pair With 6-Character TV Code
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <div>
                <label htmlFor="tv-pair-code-input" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                  TV Pairing Code
                </label>
                <input
                  id="tv-pair-code-input"
                  data-testid="tv-code-input"
                  type="text"
                  maxLength={9}
                  value={pairCodeInput}
                  onChange={(e) => setPairCodeInput(e.target.value.toUpperCase())}
                  placeholder="K7M-4P2"
                  className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#1054AE] font-mono text-base font-black tracking-[0.18em] text-white uppercase placeholder:text-[#445E77]"
                />
              </div>
              <div className="sm:col-span-2 flex justify-end">
                <SatinButton
                  variant="primary"
                  type="submit"
                  data-testid="tv-claim-code-btn"
                  disabled={submitting || !normalizePairCode(pairCodeInput)}
                  className="w-full sm:w-auto px-5 py-2.5 rounded-lg text-white text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  {submitting && claimingCode ? (
                    <><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Connecting TV...</>
                  ) : (
                    <>Connect TV With Code</>
                  )}
                </SatinButton>
              </div>
            </div>

            {renderScreenConfigFields({ showDeviceId: false })}
          </form>
        </div>
      )}

      {/* TAB 2: WIRELESS CAST (CHROMECAST / GOOGLE TV) & ONE-TIME QR SETUP */}
      {activeTab === 'cast' && (
        <div className="space-y-4">
          {!isReconnect && (
            <div className="bg-[#040D18] rounded-xl border border-[#2A4560] p-3.5">
              {renderScreenConfigFields({ showDeviceId: false })}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* Wireless Cast Card */}
            <div className="bg-[#040D18] rounded-xl border border-[#2A4560] p-4 space-y-3 flex flex-col justify-between">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Cast className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                    <h4 className="text-xs font-bold uppercase tracking-wider text-white">
                      Wireless Cast To TV
                    </h4>
                  </div>
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#132A42] text-[#BDD0E2]">
                    {castSupport.label}
                  </span>
                </div>
                <p className="text-xs text-[#BDD0E2] leading-relaxed">
                  {castSupport.presentationApi
                    ? 'Search Your Local Wi-Fi For Chromecast, Google TV, Android TV, Or Wireless Displays And Push An Authenticated Live Screen Directly.'
                    : 'This Browser Does Not Expose Direct Cast Discovery. Use Chrome Or Edge For Native Chromecast Search, Or Use The One-Time QR / AirPlay Option.'}
                </p>
                {castState.message && (
                  <p
                    role={castState.status === 'error' ? 'alert' : 'status'}
                    className={`text-xs rounded-lg p-2.5 border ${
                      castState.status === 'connected'
                        ? 'bg-[#1054AE]/20 border-[#1054AE] text-[#F2F7FF]'
                        : castState.status === 'error'
                          ? 'bg-[#EF4444]/15 border-[#EF4444]/50 text-[#EF4444]'
                          : 'bg-[#0A1829] border-[#445E77] text-[#BDD0E2]'
                    }`}
                  >
                    {castState.message}
                  </p>
                )}
              </div>

              <SatinButton
                variant="primary"
                type="button"
                data-testid="tv-wireless-cast-btn"
                disabled={submitting || !venueId}
                onClick={handleWirelessCast}
                className="w-full px-4 py-2.5 rounded-lg text-white text-xs font-bold flex items-center justify-center gap-2"
              >
                {submitting && castState.status === 'searching' ? (
                  <><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Searching Cast TVs...</>
                ) : (
                  <><Cast className="w-4 h-4" aria-hidden="true" /> Search &amp; Cast To Wireless TV</>
                )}
              </SatinButton>
            </div>

            {/* One-Time QR & Link Card */}
            <div className="bg-[#040D18] rounded-xl border border-[#2A4560] p-4 space-y-3 flex flex-col justify-between">
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <QrCode className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                  <h4 className="text-xs font-bold uppercase tracking-wider text-white">
                    One-Time QR &amp; Direct Setup Link
                  </h4>
                </div>
                <p className="text-xs text-[#BDD0E2] leading-relaxed">
                  Mint A Single-Use 15-Minute Pairing Link. Open It On Any TV, Fire Stick, Or Tablet Browser To Authenticate And Launch Automatically With Zero Staff Login.
                </p>
              </div>

              {inviteData ? (
                <div data-testid="tv-invite-qr-card" className="bg-[#0A1829] rounded-xl border border-[#1054AE]/60 p-3 space-y-3">
                  <div className="flex flex-col sm:flex-row items-center gap-3">
                    <div className="p-2 bg-white rounded-xl shrink-0">
                      <InlineQr target={inviteData.invite_url} size={136} />
                    </div>
                    <div className="min-w-0 flex-1 space-y-2 text-center sm:text-left">
                      <p className="text-xs font-bold text-white truncate">{inviteData.device_name}</p>
                      <p className="text-[11px] text-[#9FB3C8]">
                        Single-Use Link Valid 15 Minutes. Grants Signed TV Access Automatically.
                      </p>
                      <div className="flex flex-wrap justify-center sm:justify-start gap-2">
                        <SatinButton
                          variant="secondary"
                          type="button"
                          onClick={() => onCopyUrl?.(inviteData.invite_url, 'One-Time TV Pairing Link Copied')}
                          className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1"
                        >
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" /> Copy Link
                        </SatinButton>
                        <SatinButton
                          variant="primary"
                          type="button"
                          onClick={() => window.open(inviteData.invite_path, '_blank', 'noopener')}
                          className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 text-white"
                        >
                          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" /> Open Now
                        </SatinButton>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <SatinButton
                  variant="secondary"
                  type="button"
                  data-testid="tv-generate-qr-btn"
                  disabled={submitting || !venueId}
                  onClick={handleGenerateInviteQr}
                  className="w-full px-4 py-2.5 rounded-lg text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-2"
                >
                  {submitting ? (
                    <><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Generating QR...</>
                  ) : (
                    <><QrCode className="w-4 h-4" aria-hidden="true" /> Generate One-Time QR &amp; Link</>
                  )}
                </SatinButton>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: MANUAL REGISTRATION (Classic form preserved) */}
      {activeTab === 'manual' && (
        <form onSubmit={handleManualRegister} className="bg-[#040D18] rounded-xl border border-[#2A4560] p-4 space-y-3">
          <p className="text-xs text-[#9FB3C8]">
            Pre-Register A Display Slot With A Custom Device ID. After Saving, A One-Time QR &amp; Cast Link Is Generated So The TV Authenticates Without Staff Login.
          </p>
          {renderScreenConfigFields({ showDeviceId: true })}
          <div className="flex justify-end gap-2 pt-1">
            <SatinButton
              variant="secondary"
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-[#BDD0E2] text-xs font-semibold"
            >
              Cancel
            </SatinButton>
            <SatinButton
              variant="primary"
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded-lg text-white text-xs font-semibold disabled:opacity-50"
            >
              {submitting ? 'Pairing...' : 'Save And Pair TV'}
            </SatinButton>
          </div>
        </form>
      )}
    </div>
  );
}
