/**
 * Staff Streaming Page: Feature Table Tracker
 * Marks which feature tables are on air, keeps their overlay and RFID delay
 * settings, and generates OBS / vMix overlay URLs. Commander never carries
 * video: the broadcast itself runs in OBS or vMix (2026-12-11, lane 4).
 * "Mark Table Live" only records a commander_streams status row.
 * #SMARTERDESIGN theme
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Video,
  Play,
  Square,
  Settings,
  Loader2,
  Clock,
  Wifi,
  Youtube,
  Twitch,
  Facebook,
  X,
  Copy,
  Check,
  ExternalLink,
  Shield,
  ShieldAlert,
  RefreshCw,
  Radio,
  Tv,
  ChevronDown,
  ChevronUp,
  History,
  Trophy,
  Monitor
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { busEmit } from '../../src/engine/EventBus';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { apiData, asArray, asObject, asNumber, readJson } from '../../src/lib/commander/apiShape';
import useClientNow, { formatClientDateTime } from '../../src/hooks/useClientNow';
import { streamDelayError, canDisableHoleCardLock, startStreamBody } from '../../src/lib/commander/streamSettings';

const PLATFORMS = [
  { id: 'youtube', label: 'YouTube', icon: Youtube, color: '#EF4444' },
  { id: 'twitch', label: 'Twitch', icon: Twitch, color: '#F2F7FF' },
  { id: 'facebook', label: 'Facebook', icon: Facebook, color: '#F2F7FF' }
];

const DEFAULT_OVERLAY_CONFIG = {
  showPotSize: true,
  showPlayerNames: true,
  showChipCounts: true,
  showBlinds: true,
  showClubLogo: true,
  showHighHandTicker: false,
  showHoleCards: false,
  rfidEnabled: false,
  holeCardSecurityLock: true,
  streamTitle: '',
  watchUrl: '',
  rtmpIngestUrl: ''
};

const DELAY_PRESETS = [
  { minutes: 0, label: '0m (Live)' },
  { minutes: 5, label: '5m' },
  { minutes: 10, label: '10m' },
  { minutes: 15, label: '15m' },
  { minutes: 30, label: '30m' }
];

const STREAMING_HELP_STEPS = [
  {
    title: 'The Stream Runs In OBS Or vMix',
    body: 'Commander Does Not Send Video Anywhere. Start And End The Broadcast In OBS Studio Or vMix; This Page Tracks Which Feature Tables Are On Air And Gives You Their Overlays.'
  },
  {
    title: 'Mark Table Live And Mark Table Off Air',
    body: 'Mark Table Live Records That A Table Is On Air So Overlays And Staff Screens Show It. Mark Table Off Air Clears That Record. Neither Button Starts Or Stops The Video.'
  },
  {
    title: 'Configure Feature Table',
    body: 'Tap Settings On Any Table To Set Its Broadcast Title, Overlay Elements And RFID Security Delay. Platforms And The RTMP Endpoint Are Notes For Your Crew; Enter The Real Stream Key In OBS Or vMix.'
  },
  {
    title: 'Copy OBS Browser-Source URL',
    body: 'Use Copy Overlay URL To Paste A Live Transparent Table Graphic Directly Into OBS Studio Or vMix.'
  },
  {
    title: 'RFID Security Delay Lock',
    body: 'Enable Hole-Card Security Lock To Guarantee At Least 15 Minutes Of Broadcast Delay Whenever RFID Cards Are Shown.'
  }
];

function extractApiError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

function mergeOverlayConfig(raw) {
  const obj = asObject(raw);
  return {
    ...DEFAULT_OVERLAY_CONFIG,
    ...obj,
    showPotSize: obj.showPotSize !== undefined ? Boolean(obj.showPotSize) : true,
    showPlayerNames: obj.showPlayerNames !== undefined ? Boolean(obj.showPlayerNames) : true,
    showChipCounts: obj.showChipCounts !== undefined ? Boolean(obj.showChipCounts) : true,
    showBlinds: obj.showBlinds !== undefined ? Boolean(obj.showBlinds) : true,
    showClubLogo: obj.showClubLogo !== undefined ? Boolean(obj.showClubLogo) : true,
    showHighHandTicker: Boolean(obj.showHighHandTicker),
    showHoleCards: Boolean(obj.showHoleCards),
    rfidEnabled: Boolean(obj.rfidEnabled),
    holeCardSecurityLock: obj.holeCardSecurityLock !== undefined ? Boolean(obj.holeCardSecurityLock) : true,
    streamTitle: typeof obj.streamTitle === 'string' ? obj.streamTitle : '',
    watchUrl: typeof obj.watchUrl === 'string' ? obj.watchUrl : '',
    rtmpIngestUrl: typeof obj.rtmpIngestUrl === 'string' ? obj.rtmpIngestUrl : ''
  };
}

function formatDurationClock(startedAt, nowMs) {
  if (!startedAt || nowMs == null) return '00:00:00';
  const startedMs = new Date(startedAt).getTime();
  if (!Number.isFinite(startedMs)) return '00:00:00';
  const elapsedSec = Math.max(0, Math.floor((nowMs - startedMs) / 1000));
  const hrs = Math.floor(elapsedSec / 3600);
  const mins = Math.floor((elapsedSec % 3600) / 60);
  const secs = elapsedSec % 60;
  return [hrs, mins, secs].map(v => String(v).padStart(2, '0')).join(':');
}

function formatEndedDuration(startedAt, endedAt) {
  if (!startedAt || !endedAt) return 'Unknown';
  const diffMs = Math.max(0, new Date(endedAt).getTime() - new Date(startedAt).getTime());
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return `${hrs}h ${rem}m`;
}

function buildObsOverlayUrl(origin, venueId, stream, overrideConfig) {
  const base = origin || 'https://commander.smarter.poker';
  const overlay = overrideConfig ? mergeOverlayConfig(overrideConfig.overlay_config) : mergeOverlayConfig(stream?.overlay_config);
  const delay = overrideConfig ? (overrideConfig.delay_minutes ?? 15) : (stream?.delay_minutes ?? 15);
  const params = new URLSearchParams({
    venue_id: String(venueId || ''),
    table: String(stream?.table_number || ''),
    overlay: '1',
    pot: overlay.showPotSize ? '1' : '0',
    names: overlay.showPlayerNames ? '1' : '0',
    chips: overlay.showChipCounts ? '1' : '0',
    blinds: overlay.showBlinds ? '1' : '0',
    logo: overlay.showClubLogo ? '1' : '0',
    ticker: overlay.showHighHandTicker ? '1' : '0',
    rfid: overlay.showHoleCards || overlay.rfidEnabled ? '1' : '0',
    delay: String(delay)
  });
  return `${base}/commander/displays/tables?${params.toString()}`;
}

function buildTournamentStreamOverlayPath({ tournamentId, venueId, bg = 'transparent', position = 'bottom' }) {
  const params = new URLSearchParams();
  if (tournamentId && String(tournamentId).trim()) {
    params.set('tournamentId', String(tournamentId).trim());
  }
  if (venueId && String(venueId).trim()) {
    params.set('venueId', String(venueId).trim());
  }
  params.set('bg', bg === 'chroma' ? 'chroma' : 'transparent');
  params.set('position', position === 'top' ? 'top' : 'bottom');
  return `/commander/displays/stream-overlay?${params.toString()}`;
}

function StreamCard({
  stream,
  venueId,
  origin,
  nowMs,
  isBusy,
  isSelected,
  onSelect,
  onStart,
  onStop,
  onConfigure,
  onCopyUrl
}) {
  const isLive = stream.status === 'live';
  const overlay = mergeOverlayConfig(stream.overlay_config);
  const roster = asArray(stream.seated_players);
  const delayMinutes = stream.delay_minutes ?? 15;
  const securityLocked = (overlay.showHoleCards || overlay.rfidEnabled) && overlay.holeCardSecurityLock;
  const obsUrl = buildObsOverlayUrl(origin, venueId, stream);

  return (
    <div
      className={`cmd-panel overflow-hidden border transition-colors ${
        isSelected ? 'border-[#1054AE]' : 'border-[#2A4560]'
      }`}
    >
      {/* Preview Header */}
      <div
        onClick={() => onSelect(stream.table_id)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(stream.table_id); } }}
        className={`h-36 px-4 flex flex-col items-center justify-center relative cursor-pointer ${
          isLive ? 'bg-[#0A1829]' : 'bg-[#0D1E31]'
        }`}
      >
        {/* Top badges */}
        <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2">
          <span className="px-2.5 py-1 rounded-md bg-[#040D18]/90 border border-[#2A4560] text-xs font-semibold text-[#F2F7FF]">
            {roster.length}/{stream.max_seats || 9} Seated
          </span>
          {securityLocked && (
            <span className="px-2.5 py-1 rounded-md bg-[#1054AE]/15 border border-[#1054AE]/40 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1">
              <Shield className="w-3.5 h-3.5" />
              RFID {delayMinutes}m Lock
            </span>
          )}
        </div>

        {isLive ? (
          <div className="text-center mt-3">
            <div className="flex items-center justify-center gap-2 text-[#EF4444] font-bold text-sm mb-1">
              <span className="w-2.5 h-2.5 bg-[#EF4444] rounded-full animate-pulse" />
              On Air
              {stream.started_at && (
                <span className="font-mono text-xs px-2 py-0.5 rounded bg-[#EF4444]/15 text-[#F2F7FF]">
                  {formatDurationClock(stream.started_at, nowMs)}
                </span>
              )}
            </div>
            {overlay.streamTitle && (
              <p className="text-xs text-[#BDD0E2] mt-0.5 truncate max-w-[260px]">{overlay.streamTitle}</p>
            )}
          </div>
        ) : (
          <div className="text-center mt-3">
            <Video className="w-10 h-10 text-[#7F97B0] mx-auto mb-1" />
            <p className="text-xs text-[#93A9C0]">
              {overlay.streamTitle || 'Off Air Feature Table'}
            </p>
          </div>
        )}
      </div>

      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="font-semibold text-white text-base">Table {stream.table_number}</h3>
            <p className="text-sm text-[#BDD0E2] truncate">{stream.game_info || 'No Active Game'}</p>
          </div>
          {isLive ? (
            <span className="px-2.5 py-1 bg-[#EF4444]/15 text-[#EF4444] text-xs font-semibold rounded-md flex items-center gap-1 shrink-0">
              <Wifi className="w-3.5 h-3.5" />
              On Air
            </span>
          ) : (
            <span className="px-2.5 py-1 bg-[#132A42] text-[#93A9C0] text-xs font-semibold rounded-md shrink-0">
              Off Air
            </span>
          )}
        </div>

        {/* Platforms & Delay */}
        <div className="flex flex-wrap items-center gap-2">
          {asArray(stream.platforms).map(platformId => {
            const platform = PLATFORMS.find(p => p.id === platformId);
            if (!platform) return null;
            const Icon = platform.icon;
            return (
              <span
                key={platformId}
                className="px-2 py-1 rounded-md text-xs font-medium flex items-center gap-1.5"
                style={{ backgroundColor: `${platform.color}18`, color: platform.color }}
              >
                <Icon className="w-3.5 h-3.5" />
                {platform.label}
              </span>
            );
          })}
          <span className="px-2 py-1 rounded-md bg-[#040D18] border border-[#2A4560] text-xs text-[#BDD0E2] flex items-center gap-1">
            <Clock className="w-3.5 h-3.5 text-[#F2F7FF]" />
            {delayMinutes === 0 ? 'No Delay' : `${delayMinutes}m Delay`}
          </span>
        </div>

        {/* Quick OBS Overlay Copy Row */}
        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => onCopyUrl(obsUrl, stream.table_number)}
            className="flex-1 min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#2A4560] hover:border-[#1054AE] text-[#F2F7FF] text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
          >
            <Copy className="w-3.5 h-3.5" />
            Copy OBS Overlay URL
          </button>
          <a
            href={obsUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Preview Overlay For Table ${stream.table_number}`}
            className="min-h-[44px] min-w-[44px] px-3 rounded-lg bg-[#040D18] border border-[#2A4560] hover:border-[#1054AE] text-[#BDD0E2] hover:text-white flex items-center justify-center transition-colors"
          >
            <ExternalLink className="w-4 h-4" />
          </a>
        </div>

        {/* Primary Controls */}
        <div className="flex gap-2">
          {isLive ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onStop(stream)}
              className="flex-1 min-h-[44px] py-2 bg-[#EF4444] text-white text-sm font-semibold rounded-lg hover:bg-[#DC2626] transition-colors disabled:opacity-50 flex items-center justify-center gap-1.5"
            >
              {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Square className="w-4 h-4" />}
              Mark Table Off Air
            </button>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onStart(stream)}
              className="flex-1 min-h-[44px] py-2 bg-[#0C55C0] text-white text-sm font-semibold rounded-lg hover:bg-[#0C55C0] transition-colors disabled:opacity-50 flex items-center justify-center gap-1.5"
            >
              {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
              Mark Table Live
            </button>
          )}
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onConfigure(stream)}
            aria-label={`Configure Stream Settings For Table ${stream.table_number}`}
            className="cmd-btn cmd-btn-secondary min-h-[44px] min-w-[44px] px-4 flex items-center justify-center"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

function ConfigureModal({ stream, venueId, origin, staffRole, onSave, onClose, onCopyUrl }) {
  const initialOverlay = mergeOverlayConfig(stream.overlay_config);
  const [config, setConfig] = useState({
    platforms: asArray(stream.platforms),
    delay_minutes: stream.delay_minutes ?? 15,
    overlay_config: initialOverlay
  });
  const [customDelayInput, setCustomDelayInput] = useState(String(stream.delay_minutes ?? 15));
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState(null);
  const [copiedKey, setCopiedKey] = useState(false);

  // Escape key to close modal
  useEffect(() => {
    function handleKeyDown(e) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const rfidActive = config.overlay_config.showHoleCards || config.overlay_config.rfidEnabled;
  const securityViolation = rfidActive && config.overlay_config.holeCardSecurityLock && Number(config.delay_minutes) < 15;
  // The box is the source of the saved delay: blank, negative or over 120
  // used to save the last valid number, or be refused only after Save.
  const delayError = streamDelayError(customDelayInput, rfidActive && config.overlay_config.holeCardSecurityLock);
  // Only owner, manager and admin may turn the lock off; the route refuses
  // anyone else, so the box says so instead of failing on Save.
  const lockToggleBlocked = config.overlay_config.holeCardSecurityLock && !canDisableHoleCardLock(staffRole);
  const obsUrl = buildObsOverlayUrl(origin, venueId, stream, config);

  function togglePlatform(platformId) {
    setConfig(prev => ({
      ...prev,
      platforms: prev.platforms.includes(platformId)
        ? prev.platforms.filter(p => p !== platformId)
        : [...prev.platforms, platformId]
    }));
  }

  function setDelay(mins) {
    const safeMins = Math.max(0, Math.min(120, Number(mins) || 0));
    setFormError(null);
    setConfig(prev => ({ ...prev, delay_minutes: safeMins }));
    setCustomDelayInput(String(safeMins));
  }

  function updateOverlayField(key, value) {
    setFormError(null);
    setConfig(prev => {
      const nextOverlay = { ...prev.overlay_config, [key]: value };
      let nextDelay = prev.delay_minutes;
      // Auto-bump delay to 15m when enabling RFID / Hole Cards with Security Lock on
      if ((key === 'showHoleCards' || key === 'rfidEnabled' || key === 'holeCardSecurityLock') && value === true) {
        const willBeRfid = nextOverlay.showHoleCards || nextOverlay.rfidEnabled;
        if (willBeRfid && nextOverlay.holeCardSecurityLock && Number(nextDelay) < 15) {
          nextDelay = 15;
          setCustomDelayInput('15');
        }
      }
      return { ...prev, delay_minutes: nextDelay, overlay_config: nextOverlay };
    });
  }

  async function handleSave() {
    if (saving) return;
    if (securityViolation) {
      setFormError('Hole-Card Security Lock Requires At Least 15 Minutes Delay.');
      return;
    }
    if (delayError) {
      setFormError(delayError);
      return;
    }
    setSaving(true);
    setFormError(null);
    const errMsg = await onSave(stream.table_id, config);
    if (errMsg) {
      setFormError(errMsg);
    }
    setSaving(false);
  }

  function handleCopyObsInline() {
    onCopyUrl(obsUrl, stream.table_number);
    setCopiedKey(true);
    setTimeout(() => setCopiedKey(false), 2000);
  }

  return (
    <div
      className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Stream Settings For Table ${stream.table_number}`}
    >
      <div
        className="w-full max-w-lg cmd-panel cmd-corner-lights p-6 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-5">
          <div>
            <h2 className="text-xl font-bold text-white">Table {stream.table_number} Stream Settings</h2>
            <p className="text-xs text-[#93A9C0] mt-0.5">{stream.game_info || 'Feature Table Configuration'}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Stream Settings"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center hover:bg-[#132A42] rounded-lg transition-colors"
          >
            <X className="w-5 h-5 text-[#BDD0E2]" />
          </button>
        </div>

        {formError && (
          <div className="mb-4 p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-sm text-[#EF4444] font-medium">
            {formError}
          </div>
        )}

        <div className="space-y-5">
          {/* Stream Title & Destination URL */}
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
                Broadcast Title
              </label>
              <input
                type="text"
                value={config.overlay_config.streamTitle}
                onChange={(e) => updateOverlayField('streamTitle', e.target.value)}
                placeholder="Friday High-Stakes Feature Table"
                className="cmd-input w-full text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
                Public Watch URL
              </label>
              <input
                type="url"
                value={config.overlay_config.watchUrl}
                onChange={(e) => updateOverlayField('watchUrl', e.target.value)}
                placeholder="https://youtube.com/@club"
                className="cmd-input w-full text-sm"
              />
            </div>
          </div>

          {/* RTMP Ingest URL */}
          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
              RTMP Ingest Endpoint (Note For Your Crew)
            </label>
            <input
              type="text"
              value={config.overlay_config.rtmpIngestUrl}
              onChange={(e) => updateOverlayField('rtmpIngestUrl', e.target.value)}
              placeholder="rtmp://a.rtmp.youtube.com/live2"
              className="cmd-input w-full text-sm font-mono"
            />
          </div>

          {/* Platforms */}
          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
              Broadcast Platforms (Notes Only)
            </label>
            <p className="text-xs text-[#93A9C0] mb-2">Commander Does Not Send Video To These. Set Up Each Destination In OBS Or vMix.</p>
            <div className="flex gap-2">
              {PLATFORMS.map(platform => {
                const Icon = platform.icon;
                const isSelected = config.platforms.includes(platform.id);
                return (
                  <button
                    key={platform.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => togglePlatform(platform.id)}
                    className={`flex-1 min-h-[56px] py-2.5 rounded-lg border flex flex-col items-center justify-center gap-1 transition-colors ${
                      isSelected ? 'border-2' : 'border-[#445E77]'
                    }`}
                    style={{
                      borderColor: isSelected ? platform.color : undefined,
                      backgroundColor: isSelected ? `${platform.color}18` : undefined
                    }}
                  >
                    <Icon className="w-5 h-5" style={{ color: isSelected ? platform.color : '#BDD0E2' }} />
                    <span className="text-xs font-semibold" style={{ color: isSelected ? platform.color : '#BDD0E2' }}>
                      {platform.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* RFID & Hole-Card Security Delay Lock */}
          <div className="p-3.5 rounded-xl bg-[#040D18] border border-[#2A4560] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {securityViolation ? (
                  <ShieldAlert className="w-5 h-5 text-[#EF4444]" />
                ) : (
                  <Shield className="w-5 h-5 text-[#F2F7FF]" />
                )}
                <span className="text-sm font-semibold text-white">RFID / Hole-Card Security Lock</span>
              </div>
              <input
                type="checkbox"
                checked={config.overlay_config.holeCardSecurityLock}
                onChange={(e) => updateOverlayField('holeCardSecurityLock', e.target.checked)}
                disabled={lockToggleBlocked}
                aria-label="Enable Hole-Card Security Lock"
                className="w-5 h-5 rounded border-[#445E77] text-[#F2F7FF] disabled:opacity-50"
              />
            </div>
            {lockToggleBlocked && (
              <p className="text-xs text-[#93A9C0]">Only An Owner Or Manager Can Turn The Security Lock Off.</p>
            )}

            <label className="flex items-center justify-between text-sm text-[#BDD0E2]">
              <span>RFID Reader / Show Hole Cards</span>
              <input
                type="checkbox"
                checked={config.overlay_config.showHoleCards}
                onChange={(e) => {
                  updateOverlayField('showHoleCards', e.target.checked);
                  updateOverlayField('rfidEnabled', e.target.checked);
                }}
                className="w-5 h-5 rounded border-[#445E77] text-[#F2F7FF]"
              />
            </label>

            <div>
              <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
                Stream Delay (Minutes)
              </label>
              <div className="grid grid-cols-5 gap-1.5 mb-2">
                {DELAY_PRESETS.map(preset => {
                  const blocked = rfidActive && config.overlay_config.holeCardSecurityLock && preset.minutes < 15;
                  return (
                    <button
                      key={preset.minutes}
                      type="button"
                      disabled={blocked}
                      onClick={() => setDelay(preset.minutes)}
                      className={`min-h-[44px] rounded-lg border text-xs font-semibold transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
                        Number(config.delay_minutes) === preset.minutes
                          ? 'border-[#1054AE] bg-[#0C55C0]/30 text-[#F2F7FF]'
                          : 'border-[#445E77] text-[#BDD0E2] hover:border-[#1054AE]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-[#93A9C0]">Custom Minutes:</span>
                <input
                  type="number"
                  min={rfidActive && config.overlay_config.holeCardSecurityLock ? 15 : 0}
                  max={120}
                  value={customDelayInput}
                  onChange={(e) => {
                    setCustomDelayInput(e.target.value);
                    const n = parseInt(e.target.value, 10);
                    if (Number.isFinite(n)) setConfig(prev => ({ ...prev, delay_minutes: n }));
                  }}
                  className="cmd-input w-24 text-sm text-center"
                />
                <span className="text-xs text-[#93A9C0]">(0 - 120m)</span>
              </div>
              {delayError && (
                <p className="text-xs text-[#EF4444] mt-1.5">{delayError}</p>
              )}
            </div>

            {rfidActive && config.overlay_config.holeCardSecurityLock && (
              <p className="text-xs text-[#F2F7FF]">
                Security Lock Active: Minimum 15-Minute Delay Enforced While Hole Cards Are Broadcast.
              </p>
            )}
          </div>

          {/* OBS Browser-Source Overlay URL */}
          <div className="p-3.5 rounded-xl bg-[#040D18] border border-[#2A4560] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#F2F7FF] uppercase tracking-wide">
                OBS / vMix Browser-Source Overlay URL
              </span>
              <button
                type="button"
                onClick={handleCopyObsInline}
                className="px-3 min-h-[36px] rounded-lg bg-[#0C55C0] hover:bg-[#1054AE] text-white text-xs font-semibold flex items-center gap-1.5"
              >
                {copiedKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey ? 'Copied' : 'Copy URL'}
              </button>
            </div>
            <p className="text-xs font-mono text-[#BDD0E2] break-all bg-[#0A1829] p-2 rounded border border-[#2A4560]">
              {obsUrl}
            </p>
          </div>

          {/* Overlay Options */}
          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
              Overlay Graphics Layers
            </label>
            <div className="grid sm:grid-cols-2 gap-2">
              {[
                { key: 'showPotSize', label: 'Show Pot Size' },
                { key: 'showPlayerNames', label: 'Show Player Names' },
                { key: 'showChipCounts', label: 'Show Chip Counts' },
                { key: 'showBlinds', label: 'Show Blinds & Stakes' },
                { key: 'showClubLogo', label: 'Show Club Logo' },
                { key: 'showHighHandTicker', label: 'Show High-Hand Ticker' }
              ].map(option => (
                <label
                  key={option.key}
                  className="flex items-center justify-between p-3 min-h-[44px] bg-[#040D18] border border-[#2A4560] rounded-lg cursor-pointer"
                >
                  <span className="text-sm text-white">{option.label}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(config.overlay_config[option.key])}
                    onChange={(e) => updateOverlayField(option.key, e.target.checked)}
                    className="w-5 h-5 rounded border-[#445E77] text-[#F2F7FF]"
                  />
                </label>
              ))}
            </div>
          </div>

          <div className="flex gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="cmd-btn cmd-btn-secondary flex-1 min-h-[48px]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || securityViolation || Boolean(delayError)}
              className="cmd-btn cmd-btn-primary flex-1 min-h-[48px] flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {saving ? <Loader2 className="w-5 h-5 animate-spin" /> : 'Save Settings'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function StreamingPage() {
  useEffect(() => { busEmit.sessionStart('commander-streaming'); }, []);
  const router = useRouter();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  // Hydration-safe ticking clock for live stream HH:MM:SS duration badges
  const [nowMs] = useClientNow({ asNumber: true, intervalMs: 1000 });

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [origin, setOrigin] = useState('');
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [streams, setStreams] = useState([]);
  const [recentBroadcasts, setRecentBroadcasts] = useState([]);
  const [summary, setSummary] = useState({ total_tables: 0, live_count: 0, total_viewers: 0, configured_count: 0 });
  const [configuring, setConfiguring] = useState(null);
  const [selectedTableId, setSelectedTableId] = useState(null);
  const [busyTableId, setBusyTableId] = useState(null);
  const [showHistory, setShowHistory] = useState(false);
  // Refs, not state: two taps in one frame both read the same state value.
  const busyRef = useRef(false);
  const streamsLoadedRef = useRef(false);

  // OBS / vMix Tournament Broadcast Overlay URL Generator state
  const [tournaments, setTournaments] = useState([]);
  const [loadingTournaments, setLoadingTournaments] = useState(false);
  const [overlayTournamentId, setOverlayTournamentId] = useState('');
  const [overlayBg, setOverlayBg] = useState('transparent');
  const [overlayPosition, setOverlayPosition] = useState('bottom');
  const [overlayCopied, setOverlayCopied] = useState(false);

  // Toast notification state
  const [toast, setToast] = useState(null);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setOrigin(window.location.origin);
    }
  }, []);

  useEffect(() => {
    const storedStaff = getStaffSession();
    if (!storedStaff) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }

    try {
      const staffData = JSON.parse(storedStaff);
      if (!staffData.venue_id) {
        router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      setStaff(staffData);
      setVenueId(staffData.venue_id);
    } catch {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  const fetchStreams = useCallback(async (signal = null, silent = false) => {
    if (!venueId) return;
    if (!silent) {
      setRefreshing(true);
    }
    setLoadError(null);
    try {
      const safeSignal = signal instanceof AbortSignal ? signal : undefined;
      const res = await commanderFetch(`/api/commander/streaming?venue_id=${venueId}`, {
        ...(safeSignal ? { signal: safeSignal } : {})
      });
      const json = await readJson(res);
      if (!res.ok || json?.success !== true) {
        // The 15 second background refresh must not replace the tables on
        // screen with an error page because one poll failed.
        if (!silent || !streamsLoadedRef.current) {
          setLoadError(extractApiError(json, `Failed To Load Streams (${res.status})`));
        }
        return;
      }
      streamsLoadedRef.current = true;
      const payload = apiData(json);
      const list = asArray(payload.streams);
      setStreams(list);
      setRecentBroadcasts(asArray(payload.recent_broadcasts));
      const sum = asObject(payload.summary);
      setSummary({
        total_tables: asNumber(sum.total_tables, list.length),
        live_count: asNumber(sum.live_count, list.filter(s => s.status === 'live').length),
        total_viewers: asNumber(sum.total_viewers, 0),
        configured_count: asNumber(sum.configured_count, 0)
      });
      setSelectedTableId(prev => {
        if (prev && list.some(s => s.table_id === prev)) return prev;
        const firstLive = list.find(s => s.status === 'live');
        return firstLive?.table_id || list[0]?.table_id || null;
      });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn('Fetch streams failed:', err);
      if (!silent || !streamsLoadedRef.current) {
        setLoadError('Could Not Load Streaming Tables. Please Try Again.');
      }
    } finally {
      setInitialLoading(false);
      setRefreshing(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchStreams(ctrl.signal, false);
    return () => ctrl.abort();
  }, [venueId, fetchStreams]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    setLoadingTournaments(true);
    commanderFetch(`/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}&limit=50`, {
      signal: ctrl.signal
    })
      .then((res) => readJson(res).then((json) => ({ res, json })))
      .then(({ res, json }) => {
        if (ctrl.signal.aborted) return;
        if (res.ok && json?.success) {
          const list = asArray(apiData(json).tournaments).filter(
            (t) => !['cancelled', 'completed'].includes(String(t.status || '').toLowerCase())
          );
          setTournaments(list);
          setOverlayTournamentId((prev) => {
            if (prev) return prev;
            const live = list.find((t) =>
              ['running', 'final_table', 'paused', 'break'].includes(String(t.status || '').toLowerCase())
            );
            return live?.id ? String(live.id) : (list[0]?.id ? String(list[0].id) : '');
          });
        }
      })
      .catch((err) => {
        if (err?.name !== 'AbortError') {
          console.warn('Fetch tournaments for stream overlay failed:', err);
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadingTournaments(false);
      });
    return () => ctrl.abort();
  }, [venueId]);

  // Commander Data Bus + 15s polling fallback (commander_streams has no Realtime publication)
  useCommanderSync(venueId || '', () => fetchStreams(null, true), {
    entities: ['streaming'],
    poll: { fastMs: 15000 }
  });

  async function handleStartStream(stream) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyTableId(stream.table_id);
    try {
      const res = await commanderFetch(`/api/commander/streaming/${stream.table_id}/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(startStreamBody(venueId, stream))
      });
      const json = await readJson(res);
      if (!res.ok || json?.success !== true) {
        setToast({ type: 'error', text: extractApiError(json, `Failed To Mark Table Live (${res.status})`) });
        // Another staff member may have started it: show the table as it is.
        await fetchStreams(null, true);
        return;
      }
      setToast({ type: 'success', text: `Table ${stream.table_number} Marked Live` });
      await fetchStreams(null, true);
      broadcastChange('streaming');
    } catch (err) {
      console.warn('Start stream failed:', err);
      setToast({ type: 'error', text: 'Failed To Mark Table Live. Please Try Again.' });
    } finally {
      busyRef.current = false;
      setBusyTableId(null);
    }
  }

  async function executeStopStream(stream) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyTableId(stream.table_id);
    try {
      const res = await commanderFetch(`/api/commander/streaming/${stream.table_id}/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId })
      });
      const json = await readJson(res);
      if (!res.ok || json?.success !== true) {
        setToast({ type: 'error', text: extractApiError(json, `Failed To Mark Table Off Air (${res.status})`) });
        // Already stopped elsewhere: stop showing it as live.
        await fetchStreams(null, true);
        return;
      }
      setToast({ type: 'success', text: `Table ${stream.table_number} Marked Off Air` });
      await fetchStreams(null, true);
      broadcastChange('streaming');
    } catch (err) {
      console.warn('Stop stream failed:', err);
      setToast({ type: 'error', text: 'Failed To Mark Table Off Air. Please Try Again.' });
    } finally {
      busyRef.current = false;
      setBusyTableId(null);
    }
  }

  function handleStopStream(stream) {
    if (busyRef.current) return;
    requestConfirm({
      title: `Mark Table ${stream.table_number} Off Air?`,
      message: 'This Only Updates Commander. End The Broadcast Itself In OBS Or vMix.',
      confirmLabel: 'Mark Table Off Air',
      variant: 'danger',
      onConfirm: () => executeStopStream(stream)
    });
  }

  async function handleSaveConfig(tableId, config) {
    try {
      const res = await commanderFetch(`/api/commander/streaming/${tableId}/config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, ...config })
      });
      const json = await readJson(res);
      if (!res.ok || json?.success !== true) {
        const msg = extractApiError(json, `Failed To Save Stream Settings (${res.status})`);
        setToast({ type: 'error', text: msg });
        return msg;
      }
      setConfiguring(null);
      setToast({ type: 'success', text: 'Stream Settings Saved' });
      await fetchStreams(null, true);
      broadcastChange('streaming');
      return null;
    } catch (err) {
      console.warn('Save config failed:', err);
      const msg = 'Failed To Save Streaming Config. Please Try Again.';
      setToast({ type: 'error', text: msg });
      return msg;
    }
  }

  function handleCopyObsUrl(url, tableNumber) {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url)
        .then(() => setToast({ type: 'success', text: `Table ${tableNumber} OBS Overlay URL Copied` }))
        .catch(() => setToast({ type: 'error', text: 'Could Not Copy URL To Clipboard' }));
    } else {
      setToast({ type: 'error', text: 'Clipboard Unavailable In This Browser' });
    }
  }

  const liveStreams = useMemo(() => streams.filter(s => s.status === 'live'), [streams]);
  const offlineStreams = useMemo(() => streams.filter(s => s.status !== 'live'), [streams]);
  const selectedStream = useMemo(
    () => streams.find(s => s.table_id === selectedTableId) || streams[0] || null,
    [streams, selectedTableId]
  );

  const tournamentOverlayPath = useMemo(
    () => buildTournamentStreamOverlayPath({
      tournamentId: overlayTournamentId,
      venueId,
      bg: overlayBg,
      position: overlayPosition
    }),
    [overlayTournamentId, venueId, overlayBg, overlayPosition]
  );
  const tournamentOverlayFullUrl = `${origin || 'https://commander.smarter.poker'}${tournamentOverlayPath}`;

  function handleCopyTournamentOverlayUrl() {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(tournamentOverlayFullUrl)
        .then(() => {
          setOverlayCopied(true);
          setToast({ type: 'success', text: 'OBS Broadcast Overlay URL Copied' });
          setTimeout(() => setOverlayCopied(false), 2000);
        })
        .catch(() => setToast({ type: 'error', text: 'Could Not Copy URL To Clipboard' }));
    } else {
      setToast({ type: 'error', text: 'Clipboard Unavailable In This Browser' });
    }
  }

  if (!staff) {
    return (
      <CommanderLayout title="Streaming" backHref="/commander/dashboard?card=displays">
        <div className="cmd-page flex items-center justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
        </div>
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Streaming" backHref="/commander/dashboard?card=displays">
      <SEOHead
        title="Commander - Streaming"
        description="Club Commander Feature Table Tracker And OBS Or vMix Overlay URLs."
        noindex={true}
      />

      <div className="cmd-page">
        <PageBar
          title="Feature Table Tracker"
          summary="Mark Which Feature Tables Are On Air And Copy Their OBS Or vMix Overlays."
          steps={STREAMING_HELP_STEPS}
          status={`${summary.live_count} On Air | ${summary.total_tables} Tables`}
        >
          <button
            type="button"
            onClick={() => fetchStreams(null, false)}
            disabled={refreshing}
            className="min-h-[44px] px-3.5 rounded-lg bg-[#132A42] border border-[#2A4560] hover:border-[#1054AE] text-[#BDD0E2] hover:text-white text-xs font-semibold flex items-center gap-1.5 transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </PageBar>

        <main className="max-w-6xl mx-auto px-4 py-6 space-y-6">
          <div className="space-y-1">
            <h2 className="text-lg font-bold text-white">Feature Table Tracker</h2>
            <p data-stream-honesty className="text-sm text-[#BDD0E2]">
              The Actual Stream Runs In OBS Or vMix. Commander Does Not Send Video; It Tracks Which Tables Are On Air And Builds The Overlay URLs You Add To OBS Or vMix.
            </p>
          </div>
          <nav aria-label="Streaming Tools" className="flex flex-wrap gap-2">
            <a className="cmd-panel px-4 py-2 font-semibold text-[#F2F7FF]" href="#broadcast-overlay">Set Up OBS Overlay</a>
            <a className="cmd-panel px-4 py-2 font-semibold text-[#F2F7FF]" href="#feature-table-streams">Manage Feature Tables</a>
          </nav>
          {/* Telemetry Summary Bar. No viewer tile: nothing in this repo
              records an audience size (the stream row is only ever written
              with 0 when a stream starts), so the tile always read 0. */}
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
            <div className="cmd-panel p-4 border border-[#2A4560]">
              <div className="flex items-center gap-2 text-xs text-[#93A9C0] uppercase font-semibold">
                <Radio className="w-4 h-4 text-[#EF4444]" />
                Tables On Air
              </div>
              <p className="text-2xl font-bold text-white mt-1">{summary.live_count}</p>
            </div>
            <div className="cmd-panel p-4 border border-[#2A4560]">
              <div className="flex items-center gap-2 text-xs text-[#93A9C0] uppercase font-semibold">
                <Tv className="w-4 h-4 text-[#F2F7FF]" />
                Configured Tables
              </div>
              <p className="text-2xl font-bold text-white mt-1">{summary.configured_count}</p>
            </div>
            <div className="cmd-panel p-4 border border-[#2A4560]">
              <div className="flex items-center gap-2 text-xs text-[#93A9C0] uppercase font-semibold">
                <Video className="w-4 h-4 text-[#F2F7FF]" />
                Total Tables
              </div>
              <p className="text-2xl font-bold text-white mt-1">{summary.total_tables}</p>
            </div>
          </div>

          {/* OBS / vMix Tournament Broadcast Overlay URL Generator */}
          <section id="broadcast-overlay" className="scroll-mt-24 cmd-panel p-5 border border-[#2A4560] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-[#FFFFFF] flex items-center gap-2">
                  <Monitor className="w-5 h-5 text-[#F2F7FF]" />
                  OBS / vMix Broadcast Overlay URL Generator
                </h2>
                <p className="text-xs text-[#93A9C0] mt-0.5">
                  Transparent 16:9 Tournament Lower-Third Ticker &amp; Prize Pool Bug For OBS Studio And vMix Browser Sources.
                </p>
              </div>
              <a
                href={tournamentOverlayPath}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] px-4 rounded-lg bg-[#132A42] border border-[#2A4560] hover:border-[#1054AE] text-[#F2F7FF] hover:text-[#FFFFFF] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <ExternalLink className="w-4 h-4" />
                Open Live Overlay
              </a>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
                  Active / Upcoming Tournament
                </label>
                <div className="relative">
                  <select
                    value={tournaments.some((t) => String(t.id) === String(overlayTournamentId)) ? overlayTournamentId : ''}
                    onChange={(e) => setOverlayTournamentId(e.target.value)}
                    aria-label="Select Broadcast Tournament"
                    disabled={loadingTournaments}
                    className="cmd-input w-full text-sm min-h-[44px]"
                  >
                    <option value="">
                      {loadingTournaments ? 'Loading Venue Tournaments...' : 'Auto-Detect Venue Active Event'}
                    </option>
                    {tournaments.map((t) => (
                      <option key={t.id} value={String(t.id)}>
                        {t.name} ({String(t.status || 'Scheduled').replace(/_/g, ' ')})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
                  Custom Tournament ID (Optional)
                </label>
                <input
                  type="text"
                  value={overlayTournamentId}
                  onChange={(e) => setOverlayTournamentId(e.target.value)}
                  placeholder="Enter Tournament ID Or Pick Above"
                  aria-label="Tournament ID For Overlay"
                  className="cmd-input w-full text-sm font-mono min-h-[44px]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <span className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
                  Canvas Background Mode
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setOverlayBg('transparent')}
                    className={`min-h-[44px] px-3 rounded-lg border text-xs font-semibold transition-colors ${
                      overlayBg === 'transparent'
                        ? 'bg-[#0C55C0]/30 border-[#1054AE] text-[#F2F7FF]'
                        : 'bg-[#040D18] border-[#2A4560] text-[#BDD0E2] hover:border-[#445E77]'
                    }`}
                  >
                    Transparent Alpha
                  </button>
                  <button
                    type="button"
                    onClick={() => setOverlayBg('chroma')}
                    className={`min-h-[44px] px-3 rounded-lg border text-xs font-semibold transition-colors ${
                      overlayBg === 'chroma'
                        ? 'bg-[#0C55C0]/30 border-[#1054AE] text-[#F2F7FF]'
                        : 'bg-[#040D18] border-[#2A4560] text-[#BDD0E2] hover:border-[#445E77]'
                    }`}
                  >
                    Blue Chroma Key (#0000FF)
                  </button>
                </div>
              </div>

              <div>
                <span className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
                  Ticker Bar Position
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setOverlayPosition('bottom')}
                    className={`min-h-[44px] px-3 rounded-lg border text-xs font-semibold transition-colors ${
                      overlayPosition === 'bottom'
                        ? 'bg-[#0C55C0]/30 border-[#1054AE] text-[#F2F7FF]'
                        : 'bg-[#040D18] border-[#2A4560] text-[#BDD0E2] hover:border-[#445E77]'
                    }`}
                  >
                    Bottom Lower-Third
                  </button>
                  <button
                    type="button"
                    onClick={() => setOverlayPosition('top')}
                    className={`min-h-[44px] px-3 rounded-lg border text-xs font-semibold transition-colors ${
                      overlayPosition === 'top'
                        ? 'bg-[#0C55C0]/30 border-[#1054AE] text-[#F2F7FF]'
                        : 'bg-[#040D18] border-[#2A4560] text-[#BDD0E2] hover:border-[#445E77]'
                    }`}
                  >
                    Top Bar
                  </button>
                </div>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-[#040D18] border border-[#2A4560] space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#F2F7FF] uppercase tracking-wide flex items-center gap-1.5">
                  <Trophy className="w-3.5 h-3.5 text-[#F2F7FF]" />
                  Generated Browser Source URL (1920x1080)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyTournamentOverlayUrl}
                    className="min-h-[40px] px-3.5 rounded-lg bg-[#0C55C0] hover:bg-[#1054AE] text-[#FFFFFF] text-xs font-semibold flex items-center gap-1.5 transition-colors"
                  >
                    {overlayCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {overlayCopied ? 'Copied URL' : 'Copy OBS Browser Source URL'}
                  </button>
                </div>
              </div>
              <p className="text-xs font-mono text-[#BDD0E2] break-all bg-[#0A1829] p-2.5 rounded-lg border border-[#2A4560]">
                {tournamentOverlayFullUrl}
              </p>
            </div>
          </section>

          {initialLoading ? (
            <div className="flex justify-center py-12">
              <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
            </div>
          ) : loadError ? (
            <LoadError message={loadError} onRetry={() => fetchStreams(null, false)} />
          ) : (
            <>
              {/* Selected Feature Table: OBS Overlay & Seated-Player Roster Preview */}
              {selectedStream && (
                <section className="cmd-panel p-5 border border-[#2A4560] space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold text-white flex items-center gap-2">
                        <Tv className="w-5 h-5 text-[#F2F7FF]" />
                        Feature Table {selectedStream.table_number} - OBS Overlay & Live Roster
                      </h2>
                      <p className="text-xs text-[#93A9C0] mt-0.5">
                        {selectedStream.game_info || 'No Active Game'} • Delay: {selectedStream.delay_minutes ?? 15}m
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleCopyObsUrl(buildObsOverlayUrl(origin, venueId, selectedStream), selectedStream.table_number)}
                        className="min-h-[44px] px-4 rounded-lg bg-[#0C55C0] hover:bg-[#1054AE] text-white text-xs font-semibold flex items-center gap-1.5"
                      >
                        <Copy className="w-4 h-4" />
                        Copy Overlay URL
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfiguring(selectedStream)}
                        className="min-h-[44px] px-4 rounded-lg bg-[#132A42] border border-[#2A4560] hover:border-[#1054AE] text-[#BDD0E2] hover:text-white text-xs font-semibold flex items-center gap-1.5"
                      >
                        <Settings className="w-4 h-4" />
                        Configure RFID & Overlay
                      </button>
                    </div>
                  </div>

                  {/* Seated Player Roster Grid */}
                  <div>
                    <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
                      Seated Players ({asArray(selectedStream.seated_players).length}/{selectedStream.max_seats || 9})
                    </p>
                    {asArray(selectedStream.seated_players).length === 0 ? (
                      <div className="p-4 rounded-lg bg-[#040D18] border border-[#2A4560] text-sm text-[#93A9C0]">
                        No Seated Players Reported For Table {selectedStream.table_number} Yet.
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
                        {asArray(selectedStream.seated_players).map(seat => (
                          <div
                            key={`${selectedStream.table_id}-seat-${seat.seat_number}`}
                            className="p-2.5 rounded-lg bg-[#040D18] border border-[#2A4560] flex items-center gap-2"
                          >
                            <span className="w-7 h-7 rounded-full bg-[#0C55C0]/30 border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold flex items-center justify-center shrink-0">
                              S{seat.seat_number}
                            </span>
                            <span className="text-xs font-medium text-white truncate">
                              {seat.player_name}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </section>
              )}

              <h2 id="feature-table-streams" className="scroll-mt-24 text-lg font-bold">Feature Tables</h2>
              {/* Live Streams */}
              {liveStreams.length > 0 && (
                <section>
                  <h2 className="font-semibold text-white mb-3 flex items-center gap-2">
                    <span className="w-2.5 h-2.5 bg-[#EF4444] rounded-full animate-pulse" />
                    On Air Now ({liveStreams.length})
                  </h2>
                  <div className="grid md:grid-cols-2 gap-4">
                    {liveStreams.map(stream => (
                      <StreamCard
                        key={stream.table_id}
                        stream={stream}
                        venueId={venueId}
                        origin={origin}
                        nowMs={nowMs}
                        isBusy={busyTableId === stream.table_id}
                        isSelected={selectedStream?.table_id === stream.table_id}
                        onSelect={setSelectedTableId}
                        onStart={handleStartStream}
                        onStop={handleStopStream}
                        onConfigure={setConfiguring}
                        onCopyUrl={handleCopyObsUrl}
                      />
                    ))}
                  </div>
                </section>
              )}

              {/* Available Tables */}
              {offlineStreams.length > 0 && (
                <section>
                  <h2 className="font-semibold text-white mb-3">Available Tables ({offlineStreams.length})</h2>
                  <div className="grid md:grid-cols-2 gap-4">
                    {offlineStreams.map(stream => (
                      <StreamCard
                        key={stream.table_id}
                        stream={stream}
                        venueId={venueId}
                        origin={origin}
                        nowMs={nowMs}
                        isBusy={busyTableId === stream.table_id}
                        isSelected={selectedStream?.table_id === stream.table_id}
                        onSelect={setSelectedTableId}
                        onStart={handleStartStream}
                        onStop={handleStopStream}
                        onConfigure={setConfiguring}
                        onCopyUrl={handleCopyObsUrl}
                      />
                    ))}
                  </div>
                </section>
              )}

              {streams.length === 0 && (
                <div className="cmd-panel p-8 text-center border border-[#2A4560]">
                  <Video className="w-12 h-12 text-[#7F97B0] mx-auto mb-3" />
                  <p className="text-[#BDD0E2] font-medium">No Tables Configured For Streaming</p>
                  <p className="text-xs text-[#93A9C0] mt-1">Add Tables In Floor Management To Track Them As Feature Tables.</p>
                </div>
              )}

              {/* Collapsible Recent Broadcasts History */}
              <section className="cmd-panel border border-[#2A4560] overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowHistory(prev => !prev)}
                  className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between text-left hover:bg-[#132A42]/40 transition-colors"
                >
                  <span className="text-sm font-semibold text-white flex items-center gap-2">
                    <History className="w-4 h-4 text-[#F2F7FF]" />
                    Recent Broadcasts ({recentBroadcasts.length})
                  </span>
                  {showHistory ? (
                    <ChevronUp className="w-4 h-4 text-[#BDD0E2]" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-[#BDD0E2]" />
                  )}
                </button>
                {showHistory && (
                  <div className="border-t border-[#2A4560] divide-y divide-[#2A4560]">
                    {recentBroadcasts.length === 0 ? (
                      <p className="p-4 text-sm text-[#93A9C0]">No Completed Broadcasts Recorded Yet.</p>
                    ) : (
                      recentBroadcasts.map(item => (
                        <div key={`${item.table_id}-${item.ended_at}`} className="p-4 flex flex-wrap items-center justify-between gap-2 text-sm">
                          <div>
                            <p className="font-semibold text-white">
                              Table {item.table_number}{item.stream_title ? ` - ${item.stream_title}` : ''}
                            </p>
                            <p className="text-xs text-[#93A9C0]">
                              Started: {formatClientDateTime(item.started_at)} • Ended: {formatClientDateTime(item.ended_at)}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 text-xs text-[#F2F7FF] font-semibold">
                            <span className="px-2 py-1 rounded bg-[#040D18] border border-[#2A4560]">
                              Duration: {formatEndedDuration(item.started_at, item.ended_at)}
                            </span>
                            <span className="px-2 py-1 rounded bg-[#040D18] border border-[#2A4560]">
                              {item.delay_minutes ?? 15}m Delay
                            </span>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </section>
            </>
          )}
        </main>

        {/* Configure Modal */}
        {configuring && (
          <ConfigureModal
            stream={configuring}
            venueId={venueId}
            origin={origin}
            staffRole={staff?.role}
            onSave={handleSaveConfig}
            onClose={() => setConfiguring(null)}
            onCopyUrl={handleCopyObsUrl}
          />
        )}
      </div>

      {/* TOAST */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-6 right-6 z-50 px-5 py-3 rounded-xl text-white text-sm font-semibold shadow-xl flex items-center gap-2 max-w-sm ${
            toast.type === 'success' ? 'bg-[#0C55C0]' : 'bg-[#EF4444]'
          }`}
        >
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            className="ml-2 p-1 text-white/90 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <ConfirmDialog />
    </CommanderLayout>
  );
}
