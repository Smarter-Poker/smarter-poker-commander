/**
 * TvDeviceCard — Per-Device Management Card for /commander/displays#display-devices
 *
 * Extracted from pages/commander/displays/index.js for modular rendering and
 * enhanced with:
 *  - Inline Rename TV & Physical Location / Hardware Note editing
 *  - Custom Wall Order (Move Up / Move Down) & Rotation Playlist Sequence Reordering
 *  - Clear Web Reload Needed vs. Kiosk APK Update badges + Audio Locked card warning
 *  - Grouped Hardware Lifecycle controls (Unpair Stick, Replace Stick, Remove TV)
 *    with role-aware disabled states & tooltips
 *  - Collapsible Display & Hardware Settings section controlled by Compact Cards toggle
 *  - 100% SatinButton / SatinChip controls (zero raw flat buttons)
 */
import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Cast,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  Loader2,
  MapPin,
  Pencil,
  RefreshCw,
  RotateCw,
  Sliders,
  Smartphone,
  Trash2,
  Tv,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { SatinButton, SatinChip } from '../shared/Satin';
import { ROTATION_SCREEN_OPTIONS, displayModeOptions } from '../../../lib/commander/displayHubOptions';
import { TvScheduleEditor, modeLabel } from './TvDeviceControls';
import { standardFor } from '../../../lib/commander/tvSchedule';
import {
  tvVersionStatus,
  classifyTvHealth,
  isFireTvApkOutdated,
  PUBLISHED_FIRETV_APK_VERSION,
} from '../../../lib/commander/displayPrefs';
import { deviceZoneOf, tvZoneLabel } from '../../../lib/commander/tvZones';
import { buildScreenUrl } from '../../../hooks/useDisplayHeartbeat';
import { asArray } from '../../../lib/commander/apiShape';
import { degradedReasonLabel } from '../../../lib/commander/tvLiveProof';
import TvCardPhaseBControls from './TvCardPhaseBControls';
import TvAudioProfileEditor from './TvAudioProfileEditor';
import TvClockLayoutEditor from './TvClockLayoutEditor';

export default function TvDeviceCard({
  dev,
  allDevices = [],
  venueId = null,
  baseUrl = '',
  timeZone = 'America/Chicago',
  serverVersion = '',
  highlighted = false,
  updatingDeviceId = null,
  requestingProofId = '',
  compactCards = false,
  canManageDisplays = true,
  canMoveUp = false,
  canMoveDown = false,
  formatSeen,
  onMoveOrder,
  onRequestLiveProof,
  onCommission,
  onConnect,
  onIdentify,
  onForceReload,
  onCopyUrl,
  onUpdateConfig,
  onToggleScreen,
  onReorderPlaylist,
  onUnpairStick,
  onReplaceStick,
  onRemoveDevice,
  onCalibrate,
  onTestAudio,
  onHardRepair,
  onCloneFrom,
  onOpenDiagnostics,
  onPatchQuiet,
}) {
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [editingLocation, setEditingLocation] = useState(false);
  const [locationDraft, setLocationDraft] = useState('');
  const [detailsOpen, setDetailsOpen] = useState(!compactCards);

  useEffect(() => {
    setDetailsOpen(!compactCards);
  }, [compactCards]);

  if (!dev) return null;

  const isBusy = Boolean(updatingDeviceId);
  const isThisBusy = updatingDeviceId === dev.device_id;
  const isTv = ['tv', 'monitor', 'projector'].includes(dev.device_type);
  const screens = asArray(dev.rotation_screens);
  const mode = dev.display_mode || 'rotation';
  const devicePath = isTv && buildScreenUrl(
    mode === 'rotation' ? (screens[0] || 'waitlist') : mode,
    dev.device_id,
    venueId,
    dev.clock_tournament_id,
    dev.config?.stream_overlay || null
  );
  const telemetry = dev.config?.telemetry && typeof dev.config.telemetry === 'object' ? dev.config.telemetry : null;
  const reportedSha = telemetry?.build_sha || telemetry?.app_version || '';
  const shortSha = reportedSha ? String(reportedSha).slice(0, 8) : '';
  const renderedScreenLabel = telemetry?.rendered_screen || dev.reported_screen || dev.display_mode || '';
  const verState = tvVersionStatus(reportedSha, serverVersion);
  const nativeVer = typeof telemetry?.native_app_version === 'string' ? telemetry.native_app_version.trim() : '';
  const apkOutdated = isTv && isFireTvApkOutdated(nativeVer, PUBLISHED_FIRETV_APK_VERSION);
  const tvHealth = classifyTvHealth(dev);
  const tvZone = deviceZoneOf(dev);
  const tvOrient = String(dev.config?.orientation || telemetry?.orientation || 'landscape').toLowerCase() === 'portrait' ? 'portrait' : 'landscape';
  const audioChimesOn = dev.config?.audio_chimes === true;
  const voiceCalloutsOn = dev.config?.voice_callouts === true;
  const primaryAudioOn = dev.config?.primary_audio === true;
  const secondaryAudioMuted = dev.config?.primary_audio_only === true && !primaryAudioOn;
  const audioLocked = isTv && !secondaryAudioMuted && telemetry?.audio_unlocked === false;
  const wallZoneLabel = typeof dev.config?.wall_zone === 'string' ? dev.config.wall_zone.trim() : '';
  const locationNote = typeof dev.config?.location_note === 'string' ? dev.config.location_note.trim() : '';
  const uptimePct = Number.isFinite(Number(telemetry?.uptime_pct)) ? Number(telemetry.uptime_pct) : null;
  const degradedText = degradedReasonLabel(telemetry?.degraded_reason || dev.config?.last_proof?.degraded_reason);
  const lastProof = dev.config?.last_proof && typeof dev.config.last_proof === 'object' ? dev.config.last_proof : null;
  const isCommissioned = Boolean(dev.config?.commissioned_at);
  const displayName = dev.device_name || dev.device_id;
  const roleHint = !canManageDisplays ? 'Display Management Requires Owner, Manager, Floor, Or Brush Role' : undefined;

  const startRename = () => {
    setNameDraft(dev.device_name || '');
    setEditingName(true);
  };
  const submitRename = async (e) => {
    e.preventDefault();
    const cleaned = nameDraft.trim().slice(0, 64);
    if (!cleaned) return;
    await onUpdateConfig?.(dev.device_id, { device_name: cleaned }, `Renamed TV To ${cleaned}`);
    setEditingName(false);
  };

  const startLocationEdit = () => {
    setLocationDraft(locationNote);
    setEditingLocation(true);
  };
  const submitLocation = async (e) => {
    e.preventDefault();
    const cleaned = locationDraft.trim().slice(0, 120);
    await onUpdateConfig?.(
      dev.device_id,
      { location_note: cleaned },
      cleaned ? `${displayName} Location Note Saved` : `${displayName} Location Note Cleared`
    );
    setEditingLocation(false);
  };

  const tvRot = Number(dev.config?.rotation_deg) === 90 ? 90 : Number(dev.config?.rotation_deg) === 270 ? 270 : 0;
  const tvOverscan = Number(dev.config?.overscan_pct) || 0;
  const tvTheme = dev.config?.theme_override === 'light'
    ? 'light'
    : dev.config?.theme_override === 'dark'
      ? 'dark'
      : 'follow';
  const tvTextScale = [100, 112, 125].includes(Number(dev.config?.text_scale)) ? Number(dev.config.text_scale) : 100;
  const std = isTv ? standardFor(dev) : null;

  return (
    <div
      id={`tv-card-${dev.device_id}`}
      data-tv-focused={highlighted ? '1' : undefined}
      className={`bg-[#0A1829] rounded-xl border p-4 space-y-3 ${
        highlighted
          ? 'border-2 border-[#1054AE] ring-2 ring-[#1054AE]/50'
          : 'border-[#445E77]'
      }`}
    >
      {/* Card Header + Primary Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <span
            className={`w-3 h-3 rounded-full shrink-0 mt-1.5 ${
              tvHealth.status === 'degraded'
                ? 'bg-[#1054AE]'
                : dev.is_online
                  ? 'bg-[#0C55C0]'
                  : 'bg-[#EF4444]'
            }`}
            role="img"
            aria-label={tvHealth.status === 'degraded' ? 'Degraded' : (dev.is_online ? 'Online' : 'Offline')}
          />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {editingName ? (
                <form onSubmit={submitRename} className="inline-flex flex-wrap items-center gap-1.5">
                  <input
                    type="text"
                    maxLength={64}
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    data-testid={`rename-tv-input-${dev.device_id}`}
                    aria-label={`New Name For ${displayName}`}
                    className="px-2.5 py-1 rounded-lg bg-[#040D18] border border-[#1054AE] text-sm font-bold text-white"
                  />
                  <SatinButton
                    variant="primary"
                    size="sm"
                    type="submit"
                    disabled={isBusy || !nameDraft.trim()}
                    data-testid={`save-rename-tv-btn-${dev.device_id}`}
                    aria-label={`Save Name For ${displayName}`}
                    className="min-h-[44px] sm:min-h-[32px] px-2.5 text-xs font-semibold inline-flex items-center gap-1"
                  >
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    Save
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => setEditingName(false)}
                    aria-label="Cancel Rename"
                    className="min-h-[44px] sm:min-h-[32px] px-2 text-xs font-semibold"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </SatinButton>
                </form>
              ) : (
                <>
                  <p className="text-sm font-bold text-white truncate" data-testid={`tv-card-name-${dev.device_id}`}>
                    {displayName}
                  </p>
                  <SatinButton
                    variant="ghost"
                    size="sm"
                    disabled={isBusy || !canManageDisplays}
                    title={roleHint || `Rename ${displayName}`}
                    data-testid={`rename-tv-btn-${dev.device_id}`}
                    aria-label={`Rename ${displayName}`}
                    onClick={startRename}
                    className="min-h-[44px] sm:min-h-[28px] px-2 text-[11px] font-semibold inline-flex items-center gap-1"
                  >
                    <Pencil className="w-3 h-3" aria-hidden="true" />
                    Rename
                  </SatinButton>
                </>
              )}

              {!isTv && (
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[#BDD0E2]">
                  Tablet
                </span>
              )}
              {isTv && tvHealth.status === 'degraded' && (
                <span
                  data-testid={`tv-degraded-badge-${dev.device_id}`}
                  className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE]/60 text-[#F2F7FF]"
                >
                  Degraded
                </span>
              )}
              {isTv && tvZone && (
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77]/60 text-[#BDD0E2]">
                  {tvZoneLabel(tvZone)}
                </span>
              )}
              {isTv && dev.config?.is_canary === true && (
                <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/50 text-[#F2F7FF]">
                  Canary
                </span>
              )}
              {isTv && tvHealth.warnings.map((warn) => (
                <span key={warn} className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#1054AE]/15 text-[#F2F7FF]">
                  {warn}
                </span>
              ))}
              {isTv && verState === 'current' && (
                <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/45 text-[#F2F7FF]">
                  Current
                </span>
              )}
              {isTv && verState === 'outdated' && (
                <>
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#EF4444]">
                    Update Available
                  </span>
                  <span
                    data-testid={`tv-web-reload-badge-${dev.device_id}`}
                    className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#1054AE]/60 text-[#F2F7FF]"
                  >
                    Web Reload Needed
                  </span>
                </>
              )}
              {apkOutdated && (
                <span
                  data-testid={`tv-header-apk-badge-${dev.device_id}`}
                  className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF]"
                >
                  Kiosk APK Update V{PUBLISHED_FIRETV_APK_VERSION}
                </span>
              )}
              {audioLocked && (
                <SatinButton
                  variant="danger"
                  size="sm"
                  disabled={isBusy || !canManageDisplays}
                  data-testid={`tv-audio-locked-badge-${dev.device_id}`}
                  title="Browser Audio Is Locked On This TV. Click To Trigger An Audio Test Chime."
                  aria-label={`Audio Locked On ${displayName}. Test Audio`}
                  onClick={() => onTestAudio?.(dev)}
                  className="min-h-[44px] sm:min-h-[26px] px-2 text-[11px] font-bold inline-flex items-center gap-1"
                >
                  <VolumeX className="w-3 h-3" aria-hidden="true" />
                  Audio Locked
                </SatinButton>
              )}
              {isTv && (renderedScreenLabel || shortSha) && (
                <span
                  data-testid="tv-screen-sha-badge"
                  className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77]/70 text-[#DCE8F5]"
                >
                  {renderedScreenLabel ? `Screen: ${renderedScreenLabel.startsWith('/') ? renderedScreenLabel : modeLabel(renderedScreenLabel)}` : 'Screen: Unknown'}
                  {shortSha ? ` | SHA: ${shortSha}` : ''}
                </span>
              )}
              {isTv && telemetry?.is_fire_tv === true && (
                <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">
                  Fire TV
                </span>
              )}
              {isTv && typeof telemetry?.is_fullscreen === 'boolean' && (
                <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${
                  telemetry.is_fullscreen
                    ? 'bg-[#1054AE]/15 border-[#1054AE]/45 text-[#F2F7FF]'
                    : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
                }`}>
                  {telemetry.is_fullscreen ? 'Fullscreen' : 'Windowed'}
                </span>
              )}
              {isTv && telemetry?.wake_lock && telemetry.wake_lock !== 'none' && (
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#040D18] border border-[#354D66] text-[#BDD0E2]">
                  Awake: {telemetry.wake_lock}
                </span>
              )}
              {isTv && primaryAudioOn && (
                <span
                  data-testid="tv-primary-audio-badge"
                  className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE] text-[#F2F7FF]"
                >
                  Primary Audio
                </span>
              )}
              {isTv && secondaryAudioMuted && (
                <span
                  data-testid="tv-secondary-muted-badge"
                  className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#040D18] border border-[#445E77] text-[#9FB3C8]"
                >
                  Secondary Audio Muted
                </span>
              )}
              {isTv && wallZoneLabel && (
                <span
                  data-testid="tv-wall-zone-badge"
                  className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#1054AE]/60 text-[#F2F7FF]"
                >
                  {wallZoneLabel}
                </span>
              )}
              {isTv && isCommissioned && (
                <span
                  data-testid="tv-commissioned-badge"
                  className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE] text-[#F2F7FF]"
                >
                  Commissioned
                </span>
              )}
              {isTv && uptimePct !== null && (
                <span
                  data-testid="tv-uptime-badge"
                  className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full bg-[#040D18] border border-[#445E77] text-[#F2F7FF]"
                >
                  Uptime {uptimePct}%
                </span>
              )}
              {isTv && degradedText && (
                <span
                  data-testid="tv-degraded-pill"
                  className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#2A0A0A] border border-[#EF4444]/70 text-[#EF4444]"
                >
                  {degradedText}
                </span>
              )}
            </div>

            <p className="text-xs text-[#BDD0E2] flex flex-wrap items-center gap-1.5">
              {dev.is_online
                ? <><Wifi className="w-3.5 h-3.5 text-[#F2F7FF]" /> Online</>
                : <><WifiOff className="w-3.5 h-3.5 text-[#EF4444]" /> <span className="text-[#EF4444] font-semibold">{formatSeen?.(dev.last_heartbeat) ? `Offline Since ${formatSeen(dev.last_heartbeat)}` : 'Offline: Never Connected'}</span></>}
              <span>&middot;</span>
              <span className="font-mono">{dev.device_id}</span>
              {telemetry?.viewport && (
                <>
                  <span>&middot;</span>
                  <span className="font-mono text-[#F2F7FF]">
                    {telemetry.viewport}{telemetry.stage_scale ? ` (${Math.round(Number(telemetry.stage_scale) * 100)}%)` : ''}
                  </span>
                </>
              )}
              {(dev.reported_screen || dev.display_mode) && (
                <>
                  <span>&middot;</span>
                  <span className="text-[#9FB3C8]">Route: {modeLabel(dev.reported_screen || dev.display_mode)}</span>
                </>
              )}
            </p>

            {/* Physical Location / Hardware Sticker Note */}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {editingLocation ? (
                <form onSubmit={submitLocation} className="inline-flex flex-wrap items-center gap-1.5">
                  <input
                    type="text"
                    maxLength={120}
                    value={locationDraft}
                    onChange={(e) => setLocationDraft(e.target.value)}
                    placeholder="Above Table 4 · HDMI 2 · Fire Stick #3"
                    data-testid={`location-note-input-${dev.device_id}`}
                    aria-label={`Location Note For ${displayName}`}
                    className="w-64 max-w-full px-2.5 py-1 rounded-lg bg-[#040D18] border border-[#1054AE] text-xs text-white"
                  />
                  <SatinButton
                    variant="primary"
                    size="sm"
                    type="submit"
                    disabled={isBusy}
                    data-testid={`save-location-note-btn-${dev.device_id}`}
                    className="min-h-[44px] sm:min-h-[30px] px-2.5 text-xs font-semibold inline-flex items-center gap-1"
                  >
                    <Check className="w-3 h-3" aria-hidden="true" />
                    Save Note
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => setEditingLocation(false)}
                    aria-label="Cancel Location Note"
                    className="min-h-[44px] sm:min-h-[30px] px-2 text-xs font-semibold"
                  >
                    <X className="w-3 h-3" aria-hidden="true" />
                  </SatinButton>
                </form>
              ) : (
                <button
                  type="button"
                  disabled={isBusy || !canManageDisplays}
                  data-testid={`location-note-btn-${dev.device_id}`}
                  onClick={startLocationEdit}
                  title={roleHint || 'Edit Physical Location Or Hardware Sticker Note'}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-[#9FB3C8] hover:text-[#F2F7FF] disabled:opacity-50"
                >
                  <MapPin className="w-3 h-3 text-[#1054AE]" aria-hidden="true" />
                  <span data-testid={`location-note-text-${dev.device_id}`}>
                    {locationNote || 'Add Location / Stick Note'}
                  </span>
                </button>
              )}
            </div>

            {isTv && lastProof && (
              <p
                data-testid="tv-live-proof-badge"
                className="text-[11px] text-[#DCE8F5] mt-1 flex flex-wrap items-center gap-1.5"
              >
                <span className="font-bold text-[#F2F7FF]">Live Proof:</span>
                <span>{lastProof.title || lastProof.screen}</span>
                {lastProof.captured_at && (
                  <span className="text-[#9FB3C8]">&middot; {formatSeen?.(lastProof.captured_at)}</span>
                )}
              </p>
            )}
          </div>
        </div>

        {/* Wall Position Ordering */}
        {typeof onMoveOrder === 'function' && (canMoveUp || canMoveDown) && (
          <div className="flex items-center gap-1 shrink-0" role="group" aria-label={`Reorder ${displayName}`}>
            <SatinButton
              variant="ghost"
              size="sm"
              disabled={isBusy || !canMoveUp || !canManageDisplays}
              data-testid={`move-tv-up-${dev.device_id}`}
              title={roleHint || `Move ${displayName} Earlier In Wall Order`}
              aria-label={`Move ${displayName} Earlier In Wall Order`}
              onClick={() => onMoveOrder(dev.device_id, -1)}
              className="min-h-[44px] sm:min-h-[34px] px-2"
            >
              <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
            </SatinButton>
            <SatinButton
              variant="ghost"
              size="sm"
              disabled={isBusy || !canMoveDown || !canManageDisplays}
              data-testid={`move-tv-down-${dev.device_id}`}
              title={roleHint || `Move ${displayName} Later In Wall Order`}
              aria-label={`Move ${displayName} Later In Wall Order`}
              onClick={() => onMoveOrder(dev.device_id, 1)}
              className="min-h-[44px] sm:min-h-[34px] px-2"
            >
              <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
            </SatinButton>
          </div>
        )}
      </div>

      {/* Primary Daily Controls + Grouped Hardware Lifecycle */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#445E77]/40">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={`Assign Display Mode For ${displayName}`}
            value={dev.display_mode || 'rotation'}
            disabled={isBusy || !canManageDisplays}
            onChange={(e) => onUpdateConfig?.(dev.device_id, { display_mode: e.target.value })}
            className="px-2.5 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-white min-h-[40px]"
          >
            {displayModeOptions(dev.display_mode).map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
          <select
            aria-label={`Rotation Interval For ${displayName}`}
            value={dev.rotation_interval || 30}
            disabled={isBusy || !canManageDisplays}
            onChange={(e) => onUpdateConfig?.(dev.device_id, { rotation_interval: Number(e.target.value) })}
            className="px-2.5 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] min-h-[40px]"
          >
            <option value={15}>15s</option>
            <option value={30}>30s</option>
            <option value={45}>45s</option>
            <option value={60}>60s</option>
          </select>
          {isTv && (
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={isBusy || Boolean(requestingProofId) || !canManageDisplays}
              title={roleHint}
              data-testid={`live-proof-btn-${dev.device_id}`}
              onClick={() => onRequestLiveProof?.(dev)}
              aria-label={`Capture Live Proof From ${displayName}`}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <Eye className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              {requestingProofId === dev.device_id ? 'Capturing...' : 'Live Proof'}
            </SatinButton>
          )}
          {isTv && (
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={isBusy || !canManageDisplays}
              title={roleHint}
              data-testid={`commission-tv-btn-${dev.device_id}`}
              onClick={() => onCommission?.(dev)}
              aria-label={`Commission ${displayName}`}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <CheckCircle2 className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              Commission TV
            </SatinButton>
          )}
          {isTv && (
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={isBusy || !canManageDisplays}
              title={roleHint}
              onClick={() => onConnect?.(dev)}
              aria-label={`Connect ${displayName}`}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <Cast className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              Connect
            </SatinButton>
          )}
          {isTv && (
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={isBusy || !canManageDisplays}
              title={roleHint}
              onClick={() => onIdentify?.(dev)}
              aria-label={`Identify ${displayName}`}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <Tv className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              Identify TV
            </SatinButton>
          )}
          {isTv && (
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={isBusy || !canManageDisplays}
              title={roleHint}
              onClick={() => onForceReload?.(dev)}
              aria-label={`Force Reload ${displayName}`}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <RotateCw className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              Force Reload
            </SatinButton>
          )}
          {devicePath && (
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => onCopyUrl?.(baseUrl + devicePath)}
              aria-label={`Copy Device Link For ${displayName}`}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <Copy className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              Copy Device Link
            </SatinButton>
          )}
        </div>

        {/* Grouped Hardware Lifecycle Controls */}
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`Hardware Lifecycle For ${displayName}`}>
          {isTv && (
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={isBusy || !canManageDisplays}
              data-testid={`unpair-stick-btn-${dev.device_id}`}
              title={roleHint || 'Revoke Physical Stick Access While Keeping Saved Settings'}
              onClick={() => onUnpairStick?.(dev)}
              aria-label={`Unpair Stick For ${displayName}`}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <WifiOff className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              Unpair Stick
            </SatinButton>
          )}
          {isTv && (
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={isBusy || !canManageDisplays}
              data-testid={`header-replace-stick-btn-${dev.device_id}`}
              title={roleHint || 'Revoke Old Stick, Keep All Settings, And Generate Replacement QR'}
              onClick={() => onReplaceStick?.(dev)}
              aria-label={`Swap Hardware Stick For ${displayName}`}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              Swap Stick
            </SatinButton>
          )}
          <SatinButton
            variant="danger"
            size="sm"
            onClick={() => onRemoveDevice?.(dev.device_id, dev.device_name, isTv)}
            disabled={isBusy || !canManageDisplays}
            data-testid={`remove-device-btn-${dev.device_id}`}
            title={roleHint || `Permanently Remove ${displayName} And Revoke Access`}
            aria-label={`Remove ${displayName}`}
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
          >
            {isThisBusy
              ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              : <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />}
            {isThisBusy ? 'Removing...' : (isTv ? 'Remove TV' : 'Remove Device')}
          </SatinButton>
        </div>
      </div>

      {/* Rotation Playlist + Sequence Reordering */}
      {dev.display_mode === 'rotation' && (
        <div className="space-y-2 pt-2 border-t border-[#445E77]/40">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-[#BDD0E2] mr-1">Playlist:</span>
            {ROTATION_SCREEN_OPTIONS.map((opt) => {
              const on = screens.includes(opt.value);
              return (
                <SatinButton
                  variant={on ? 'primary' : 'secondary'}
                  size="sm"
                  key={opt.value}
                  disabled={isBusy || !canManageDisplays}
                  onClick={() => onToggleScreen?.(dev, opt.value)}
                  aria-pressed={on}
                  className="px-2.5 py-1 text-xs font-semibold"
                >
                  {opt.label}
                </SatinButton>
              );
            })}
          </div>
          {screens.length > 1 && typeof onReorderPlaylist === 'function' && (
            <div className="flex flex-wrap items-center gap-1.5" data-testid={`playlist-sequence-${dev.device_id}`}>
              <span className="text-[11px] font-semibold text-[#9FB3C8] mr-1">Slide Order:</span>
              {screens.map((slug, idx) => (
                <span
                  key={`${slug}-${idx}`}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#040D18] border border-[#445E77]/70 px-2 py-1 text-[11px] font-semibold text-[#F2F7FF]"
                >
                  <span className="text-[#9FB3C8]">{idx + 1}.</span>
                  <span>{modeLabel(slug)}</span>
                  <button
                    type="button"
                    disabled={isBusy || idx === 0 || !canManageDisplays}
                    data-testid={`playlist-move-left-${dev.device_id}-${slug}`}
                    aria-label={`Move ${modeLabel(slug)} Earlier On ${displayName}`}
                    onClick={() => onReorderPlaylist(dev, idx, -1)}
                    className="p-0.5 text-[#BDD0E2] hover:text-white disabled:opacity-30"
                  >
                    <ArrowLeft className="w-3 h-3" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={isBusy || idx === screens.length - 1 || !canManageDisplays}
                    data-testid={`playlist-move-right-${dev.device_id}-${slug}`}
                    aria-label={`Move ${modeLabel(slug)} Later On ${displayName}`}
                    onClick={() => onReorderPlaylist(dev, idx, 1)}
                    className="p-0.5 text-[#BDD0E2] hover:text-white disabled:opacity-30"
                  >
                    <ArrowRight className="w-3 h-3" aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Collapsible Display & Hardware Settings (expanded by default; collapses with Compact Cards) */}
      {isTv && (
        <details
          open={detailsOpen}
          onToggle={(e) => setDetailsOpen(Boolean(e.currentTarget?.open))}
          data-testid={`tv-hardware-settings-${dev.device_id}`}
          className="pt-2 border-t border-[#445E77]/40 space-y-2.5"
        >
          <summary className="cursor-pointer text-xs font-bold uppercase tracking-wider text-[#BDD0E2] inline-flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
            Display &amp; Hardware Settings
          </summary>

          <div className="space-y-3 pt-2">
            {std && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-[#BDD0E2]">
                  Standard: {std.saved ? modeLabel(std.display_mode) : 'Default Playlist (Not Saved)'}
                </span>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={isBusy || !canManageDisplays}
                  onClick={() => onUpdateConfig?.(
                    dev.device_id,
                    { save_as_standard: true },
                    `${dev.device_name || 'TV'} Standard Saved: ${modeLabel(dev.display_mode || 'rotation')}`
                  )}
                  className="px-2.5 py-1.5 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                  aria-label={`Save Current Screen As Standard For ${displayName}`}
                >
                  {isThisBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Save As Standard
                </SatinButton>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#445E77]/40">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-[#BDD0E2] inline-flex items-center gap-1">
                  <Smartphone className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                  Orientation:
                </span>
                <SatinChip
                  selected={tvOrient === 'landscape'}
                  disabled={isBusy || !canManageDisplays}
                  onClick={() => onUpdateConfig?.(dev.device_id, { orientation: 'landscape' }, `${dev.device_name || 'TV'} Set To Landscape 16:9`)}
                  aria-label={`Set ${displayName} To Landscape 16:9`}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  Landscape 16:9
                </SatinChip>
                <SatinChip
                  selected={tvOrient === 'portrait'}
                  disabled={isBusy || !canManageDisplays}
                  onClick={() => onUpdateConfig?.(dev.device_id, { orientation: 'portrait' }, `${dev.device_name || 'TV'} Set To Portrait 9:16`)}
                  aria-label={`Set ${displayName} To Portrait 9:16`}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  Portrait 9:16
                </SatinChip>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <SatinChip
                  selected={audioChimesOn}
                  disabled={isBusy || !canManageDisplays}
                  onClick={() => onUpdateConfig?.(dev.device_id, { audio_chimes: !audioChimesOn }, `${dev.device_name || 'TV'} Audio Chimes ${!audioChimesOn ? 'Enabled' : 'Disabled'}`)}
                  aria-label={`Toggle Audio Chimes For ${displayName}`}
                  className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  {audioChimesOn ? <Volume2 className="w-3.5 h-3.5" aria-hidden="true" /> : <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />}
                  Audio Chimes
                </SatinChip>
                <SatinChip
                  selected={voiceCalloutsOn}
                  disabled={isBusy || !canManageDisplays}
                  onClick={() => onUpdateConfig?.(dev.device_id, { voice_callouts: !voiceCalloutsOn }, `${dev.device_name || 'TV'} Voice Callouts ${!voiceCalloutsOn ? 'Enabled' : 'Disabled'}`)}
                  aria-label={`Toggle Voice Callouts For ${displayName}`}
                  className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  {voiceCalloutsOn ? <Volume2 className="w-3.5 h-3.5" aria-hidden="true" /> : <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />}
                  Voice Callouts
                </SatinChip>
                <SatinChip
                  selected={primaryAudioOn}
                  disabled={isBusy || !canManageDisplays}
                  onClick={() => onUpdateConfig?.(
                    dev.device_id,
                    { primary_audio: !primaryAudioOn },
                    !primaryAudioOn
                      ? `${dev.device_name || 'TV'} Set As Primary Audio TV`
                      : `${dev.device_name || 'TV'} Primary Audio Lock Cleared`
                  )}
                  aria-label={`Toggle Primary Audio TV For ${displayName}`}
                  className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  {primaryAudioOn ? <Volume2 className="w-3.5 h-3.5" aria-hidden="true" /> : <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />}
                  Primary Audio TV
                </SatinChip>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#445E77]/40">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-[#BDD0E2] mr-1">TV Rotation:</span>
                {[
                  { deg: 0, label: '0° Normal' },
                  { deg: 90, label: '90° CW' },
                  { deg: 270, label: '270° CCW' },
                ].map((opt) => (
                  <SatinChip
                    key={opt.deg}
                    selected={tvRot === opt.deg}
                    disabled={isBusy || !canManageDisplays}
                    onClick={() => onUpdateConfig?.(
                      dev.device_id,
                      { rotation_deg: opt.deg },
                      `${dev.device_name || 'TV'} Rotation Set To ${opt.label}`
                    )}
                    aria-label={`Rotate ${displayName} ${opt.label}`}
                    className="min-h-[44px] sm:min-h-[38px] px-2.5 text-xs font-semibold"
                  >
                    {opt.label}
                  </SatinChip>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1.5" data-tv-theme-override="">
                <span className="text-xs text-[#BDD0E2] mr-1">Screen Theme:</span>
                {[
                  { value: 'follow', label: 'Room Default' },
                  { value: 'dark', label: 'Dark' },
                  { value: 'light', label: 'Light' },
                ].map((opt) => (
                  <SatinChip
                    key={opt.value}
                    selected={tvTheme === opt.value}
                    disabled={isBusy || !canManageDisplays}
                    onClick={() => onUpdateConfig?.(
                      dev.device_id,
                      { theme_override: opt.value },
                      `${dev.device_name || 'TV'} Screen Theme Set To ${opt.label}`
                    )}
                    aria-label={`Set ${displayName} Screen Theme To ${opt.label}`}
                    className="min-h-[44px] sm:min-h-[38px] px-2.5 text-xs font-semibold"
                  >
                    {opt.label}
                  </SatinChip>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-[#BDD0E2] mr-1">Text Scale:</span>
                {[100, 112, 125].map((pct) => (
                  <SatinChip
                    key={pct}
                    selected={tvTextScale === pct}
                    disabled={isBusy || !canManageDisplays}
                    onClick={() => onUpdateConfig?.(
                      dev.device_id,
                      { text_scale: pct },
                      `${dev.device_name || 'TV'} Text Scale Set To ${pct}%`
                    )}
                    aria-label={`Set ${displayName} Text Scale To ${pct}%`}
                    className="min-h-[44px] sm:min-h-[38px] px-2.5 text-xs font-semibold"
                  >
                    {pct}%
                  </SatinChip>
                ))}
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-[#BDD0E2]">
                <span>Overscan Inset:</span>
                <select
                  aria-label={`Overscan Safe Area For ${displayName}`}
                  value={tvOverscan}
                  disabled={isBusy || !canManageDisplays}
                  onChange={(e) => onUpdateConfig?.(
                    dev.device_id,
                    { overscan_pct: Number(e.target.value) },
                    `${dev.device_name || 'TV'} Overscan Set To ${e.target.value}%`
                  )}
                  className="px-2 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-[#FFFFFF]"
                >
                  {[0, 1, 2, 2.5, 3, 4, 5].map((pct) => (
                    <option key={pct} value={pct}>{pct === 0 ? '0% Default' : `${pct}%`}</option>
                  ))}
                </select>
              </label>
            </div>

            <TvCardPhaseBControls
              device={dev}
              allDevices={allDevices}
              disabled={isBusy || !canManageDisplays}
              onUpdate={onUpdateConfig}
              onCalibrate={onCalibrate}
              onTestAudio={onTestAudio}
              onHardRepair={onHardRepair}
              onCloneFrom={onCloneFrom}
              onOpenDiagnostics={onOpenDiagnostics}
              onReplaceStick={onReplaceStick}
            />
          </div>
        </details>
      )}

      {isTv && <TvAudioProfileEditor device={dev} disabled={isBusy || !canManageDisplays} onSave={onPatchQuiet} />}
      {isTv && <TvClockLayoutEditor device={dev} disabled={isBusy || !canManageDisplays} onSave={onPatchQuiet} />}
      {isTv && <TvScheduleEditor device={dev} timeZone={timeZone} disabled={isBusy || !canManageDisplays} onSave={onPatchQuiet} />}
    </div>
  );
}
