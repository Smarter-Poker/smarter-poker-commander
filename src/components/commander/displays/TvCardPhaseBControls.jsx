/**
 * TvCardPhaseBControls (Dynamically loaded ssr: false inside paired TV cards)
 *
 * Per-TV Fleet Operations Controls:
 *  - Zone assignment (Cash Floor, Tournament Wall, Lobby, High Limit, Bar / Lounge)
 *  - Canary TV flag (for Canary-First rollouts)
 *  - Synchronized Playlist Phase-Lock + Slot Offset (0..5)
 *  - 1-Click Overscan Alignment Grid
 *  - Remote Audio Chime Test
 *  - Clear Cache & Hard Repair TV (preserves signed TV credentials)
 *  - Clone Settings From Another TV
 */
import { Grid, Volume2, Wrench, ShieldCheck, Layers, Copy, Link2, Activity, RefreshCw } from 'lucide-react';
import { SatinButton, SatinChip } from '../shared/Satin';
import { STANDARD_TV_ZONES, deviceZoneOf } from '../../../lib/commander/tvZones';
import {
  PUBLISHED_FIRETV_APK_VERSION,
  isFireTvApkOutdated,
  normalizeWallSlice,
  normalizeFallbackScreen,
} from '../../../lib/commander/displayPrefs';

export default function TvCardPhaseBControls({
  device,
  allDevices = [],
  disabled = false,
  onUpdate,
  onCalibrate,
  onTestAudio,
  onHardRepair,
  onCloneFrom,
  onOpenDiagnostics,
  onReplaceStick,
}) {
  if (!device) return null;
  const cfg = device.config && typeof device.config === 'object' ? device.config : {};
  const zone = deviceZoneOf(device);
  const isCanary = cfg.is_canary === true;
  const dimMode = ['branded', 'oled_black', 'blackout'].includes(String(cfg.dim_mode || '').toLowerCase())
    ? String(cfg.dim_mode).toLowerCase()
    : 'branded';
  const tele = cfg.telemetry && typeof cfg.telemetry === 'object' ? cfg.telemetry : {};
  const lanIp = typeof tele.lan_ip === 'string' ? tele.lan_ip : '';
  const wifiRssi = Number.isFinite(Number(tele.wifi_rssi)) ? Number(tele.wifi_rssi) : null;
  const nativeVer = typeof tele.native_app_version === 'string' ? tele.native_app_version.trim() : '';
  const apkOutdated = isFireTvApkOutdated(nativeVer, PUBLISHED_FIRETV_APK_VERSION);
  const hdmiOff = tele.hdmi_connected === false;
  const syncPlaylist = cfg.sync_playlist === true;
  const playlistOffset = Math.max(0, Math.min(10, Math.floor(Number(cfg.playlist_offset) || 0)));
  const wallSlice = normalizeWallSlice(cfg.wall_slice) || '';
  const fallbackScreen = normalizeFallbackScreen(cfg.fallback_screen) || '';
  const otherTvs = allDevices.filter(
    (d) => d.device_id !== device.device_id && ['tv', 'monitor', 'projector'].includes(d.device_type)
  );
  const name = device.device_name || device.device_id;

  return (
    <div className="space-y-2 pt-2 border-t border-[#445E77]/40" data-testid={`tv-phase-b-controls-${device.device_id}`}>
      {/* Row 1: Zone, Canary, Phase-Lock Sync */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-xs text-[#BDD0E2]">
            <Layers className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
            <span>Zone:</span>
            <select
              data-testid={`tv-zone-select-${device.device_id}`}
              aria-label={`Assign Zone For ${name}`}
              value={zone}
              disabled={disabled}
              onChange={(e) => onUpdate?.(
                device.device_id,
                { zone: e.target.value },
                `${name} Zone Updated`
              )}
              className="px-2 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-white"
            >
              <option value="">Unassigned</option>
              {STANDARD_TV_ZONES.map((z) => (
                <option key={z.value} value={z.value}>{z.label}</option>
              ))}
              {zone && !STANDARD_TV_ZONES.some((z) => z.value === zone) && (
                <option value={zone}>{zone}</option>
              )}
            </select>
          </label>

          <SatinChip
            selected={isCanary}
            disabled={disabled}
            data-testid={`tv-canary-chip-${device.device_id}`}
            aria-label={`Toggle Canary TV For ${name}`}
            onClick={() => onUpdate?.(
              device.device_id,
              { is_canary: !isCanary },
              `${name} ${!isCanary ? 'Marked As Canary TV' : 'Removed From Canary Group'}`
            )}
            className="min-h-[44px] sm:min-h-[36px] px-2.5 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
            Canary TV
          </SatinChip>

          <label className="inline-flex items-center gap-1.5 text-xs text-[#BDD0E2]">
            <span>Dim Saver:</span>
            <select
              data-testid={`tv-dim-mode-select-${device.device_id}`}
              aria-label={`Closed-Hours Dim Mode For ${name}`}
              value={dimMode}
              disabled={disabled}
              onChange={(e) => onUpdate?.(
                device.device_id,
                { dim_mode: e.target.value },
                `${name} Closed-Hours Dim Mode Updated`
              )}
              className="px-2 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-white"
            >
              <option value="branded">Branded Standby</option>
              <option value="oled_black">OLED Pure Black</option>
              <option value="blackout">Full Blackout</option>
            </select>
          </label>

          <label className="inline-flex items-center gap-1.5 text-xs text-[#BDD0E2]">
            <span>Wall Split:</span>
            <select
              data-testid={`tv-wall-slice-select-${device.device_id}`}
              aria-label={`Waitlist Wall Split For ${name}`}
              value={wallSlice}
              disabled={disabled}
              onChange={(e) => onUpdate?.(
                device.device_id,
                { wall_slice: e.target.value },
                `${name} Wall Split Updated`
              )}
              className="px-2 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-white"
            >
              <option value="">Full Board</option>
              <option value="1/2">Screen 1 Of 2</option>
              <option value="2/2">Screen 2 Of 2</option>
              <option value="1/3">Screen 1 Of 3</option>
              <option value="2/3">Screen 2 Of 3</option>
              <option value="3/3">Screen 3 Of 3</option>
            </select>
          </label>

          <label className="inline-flex items-center gap-1.5 text-xs text-[#BDD0E2]">
            <span>Empty Fallback:</span>
            <select
              data-testid={`tv-fallback-screen-select-${device.device_id}`}
              aria-label={`Empty-State Fallback Screen For ${name}`}
              value={fallbackScreen}
              disabled={disabled}
              onChange={(e) => onUpdate?.(
                device.device_id,
                { fallback_screen: e.target.value },
                `${name} Fallback Screen Updated`
              )}
              className="px-2 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-white"
            >
              <option value="">Standby</option>
              <option value="waitlist">Waitlist</option>
              <option value="promotions">Promotions</option>
              <option value="announcements">Announcements</option>
              <option value="leaderboard">Leaderboard</option>
              <option value="tables">Tables</option>
              <option value="combined">Combined</option>
            </select>
          </label>

          {lanIp && (
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[#040D18] border border-[#445E77]/60 text-[#9FB3C8]">
              LAN {lanIp}{wifiRssi !== null ? ` (${wifiRssi} dBm)` : ''}
            </span>
          )}
          {hdmiOff && (
            <span
              data-testid={`tv-hdmi-off-badge-${device.device_id}`}
              className="text-[11px] font-bold px-2 py-0.5 rounded bg-[#2A0A0A] border border-[#EF4444]/70 text-[#EF4444]"
            >
              HDMI Off
            </span>
          )}
          {apkOutdated && (
            <span
              data-testid={`tv-apk-update-badge-${device.device_id}`}
              className="text-[11px] font-bold px-2 py-0.5 rounded bg-[#1054AE]/20 border border-[#1054AE] text-[#F2F7FF]"
            >
              APK Update V{PUBLISHED_FIRETV_APK_VERSION}
            </span>
          )}
        </div>

        {device.display_mode === 'rotation' && (
          <div className="flex flex-wrap items-center gap-2">
            <SatinChip
              selected={syncPlaylist}
              disabled={disabled}
              data-testid={`tv-sync-playlist-chip-${device.device_id}`}
              aria-label={`Toggle Synchronized Playlist Phase Lock For ${name}`}
              onClick={() => onUpdate?.(
                device.device_id,
                { sync_playlist: !syncPlaylist },
                `${name} Playlist Phase Lock ${!syncPlaylist ? 'Enabled' : 'Disabled'}`
              )}
              className="min-h-[44px] sm:min-h-[36px] px-2.5 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
              Sync Wall Flips
            </SatinChip>
            {syncPlaylist && (
              <label className="inline-flex items-center gap-1.5 text-xs text-[#BDD0E2]">
                <span>Slot Offset:</span>
                <select
                  data-testid={`tv-playlist-offset-${device.device_id}`}
                  aria-label={`Playlist Slot Offset For ${name}`}
                  value={playlistOffset}
                  disabled={disabled}
                  onChange={(e) => onUpdate?.(
                    device.device_id,
                    { playlist_offset: Number(e.target.value) },
                    `${name} Playlist Offset Set To +${e.target.value}`
                  )}
                  className="px-2 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-white"
                >
                  {[0, 1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>+{n} {n === 0 ? '(Lockstep)' : 'Offset'}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
      </div>

      {/* Row 2: Precision Diagnostics, Repair & Clone Settings */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <SatinButton
            variant="secondary"
            size="sm"
            type="button"
            disabled={disabled}
            data-testid={`tv-calibrate-btn-${device.device_id}`}
            aria-label={`Show Overscan Calibration Grid On ${name}`}
            onClick={() => onCalibrate?.(device)}
            className="min-h-[44px] sm:min-h-[36px] px-2.5 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Grid className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
            Alignment Grid
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            type="button"
            disabled={disabled}
            data-testid={`tv-test-audio-btn-${device.device_id}`}
            aria-label={`Play Remote Audio Test Chime On ${name}`}
            onClick={() => onTestAudio?.(device)}
            className="min-h-[44px] sm:min-h-[36px] px-2.5 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Volume2 className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
            Test Audio
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            type="button"
            disabled={disabled}
            data-testid={`tv-hard-repair-btn-${device.device_id}`}
            aria-label={`Clear Cache And Hard Repair ${name}`}
            onClick={() => onHardRepair?.(device)}
            className="min-h-[44px] sm:min-h-[36px] px-2.5 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Wrench className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
            Hard Repair Cache
          </SatinButton>

          {typeof onOpenDiagnostics === 'function' && (
            <SatinButton
              variant="secondary"
              size="sm"
              type="button"
              disabled={disabled}
              data-testid={`tv-diagnostics-btn-${device.device_id}`}
              aria-label={`Open Remote Diagnostics For ${name}`}
              onClick={() => onOpenDiagnostics(device)}
              className="min-h-[44px] sm:min-h-[36px] px-2.5 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Activity className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              Diagnostics
            </SatinButton>
          )}

          {typeof onReplaceStick === 'function' && (
            <SatinButton
              variant="secondary"
              size="sm"
              type="button"
              disabled={disabled}
              data-testid={`tv-replace-stick-btn-${device.device_id}`}
              aria-label={`Replace Hardware Stick For ${name}`}
              onClick={() => onReplaceStick(device)}
              className="min-h-[44px] sm:min-h-[36px] px-2.5 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              Replace Stick
            </SatinButton>
          )}
        </div>

        {otherTvs.length > 0 && (
          <label className="inline-flex max-w-full items-center gap-1.5 text-xs text-[#BDD0E2]">
            <Copy className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
            <span>Clone From:</span>
            <select
              data-testid={`tv-clone-from-select-${device.device_id}`}
              aria-label={`Clone Settings Into ${name}`}
              value=""
              disabled={disabled}
              onChange={(e) => {
                const srcId = e.target.value;
                if (srcId) onCloneFrom?.(device, srcId);
              }}
              className="min-w-0 px-2 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-white"
            >
              <option value="">Copy Another TV...</option>
              {otherTvs.map((other) => (
                <option key={other.device_id} value={other.device_id}>
                  {other.device_name || other.device_id}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </div>
  );
}
