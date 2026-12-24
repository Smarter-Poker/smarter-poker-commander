/**
 * TvWallGridOverview (Dynamically loaded ssr: false on /commander/displays)
 *
 * Compact Wall-Grid Overview + Zone Filter Bar + Canary-First / Staggered
 * Rollout strip for managing multi-TV poker rooms at a glance.
 */
import { useState, useMemo } from 'react';
import { Tv, LayoutGrid, ShieldCheck, RotateCw, AlertTriangle, CheckCircle2, WifiOff, Layers, Eye, Trash2 } from 'lucide-react';
import { SatinButton, SatinChip } from '../shared/Satin';
import { STANDARD_TV_ZONES, deviceZoneOf, tvZoneLabel } from '../../../lib/commander/tvZones';
import { classifyTvHealth, tvVersionStatus } from '../../../lib/commander/displayPrefs';
import { buildScreenUrl } from '../../../hooks/useDisplayHeartbeat';
import { modeLabel } from './TvDeviceControls';

export default function TvWallGridOverview({
  devices = [],
  venueId = null,
  serverVersion = '',
  selectedZone = '',
  onSelectZone,
  onIdentify,
  onFocusDevice,
  onRemove,
  onReloadCanary,
  onStaggeredReload,
  canOperateReloads = true,
  canManageDisplays = true,
  busy = false,
}) {
  const [gridExpanded, setGridExpanded] = useState(null);
  const [showVisualTiles, setShowVisualTiles] = useState(false);

  const tvDevices = useMemo(
    () => devices.filter((d) => ['tv', 'monitor', 'projector'].includes(d.device_type)),
    [devices]
  );
  const showGrid = gridExpanded === null ? tvDevices.length >= 2 : gridExpanded;

  const zoneCounts = useMemo(() => {
    const map = new Map();
    for (const z of STANDARD_TV_ZONES) map.set(z.value, 0);
    for (const dev of tvDevices) {
      const z = deviceZoneOf(dev) || '__unassigned__';
      map.set(z, (map.get(z) || 0) + 1);
    }
    return map;
  }, [tvDevices]);

  const activeZones = useMemo(() => {
    const known = STANDARD_TV_ZONES.map((z) => ({
      value: z.value,
      label: z.label,
      count: zoneCounts.get(z.value) || 0,
    })).filter((z) => z.count > 0);

    for (const [slug, count] of zoneCounts.entries()) {
      if (slug === '__unassigned__' || count === 0) continue;
      if (!STANDARD_TV_ZONES.some((z) => z.value === slug)) {
        known.push({ value: slug, label: tvZoneLabel(slug), count });
      }
    }
    return known;
  }, [zoneCounts]);

  const canaryTvs = useMemo(
    () => tvDevices.filter((d) => d.config?.is_canary === true),
    [tvDevices]
  );

  const canarySummary = useMemo(() => {
    if (canaryTvs.length === 0) return null;
    const allHealthyAndCurrent = canaryTvs.every((d) => {
      const health = classifyTvHealth(d);
      const sha = d.config?.telemetry?.build_sha || d.config?.telemetry?.app_version || '';
      const ver = tvVersionStatus(sha, serverVersion);
      return health.status === 'healthy' && (ver === 'current' || !serverVersion);
    });
    return { count: canaryTvs.length, verified: allHealthyAndCurrent };
  }, [canaryTvs, serverVersion]);

  const filteredTvs = useMemo(() => {
    if (!selectedZone) return tvDevices;
    if (selectedZone === '__unassigned__') return tvDevices.filter((d) => !deviceZoneOf(d));
    return tvDevices.filter((d) => deviceZoneOf(d) === selectedZone);
  }, [tvDevices, selectedZone]);

  if (tvDevices.length === 0) return null;

  const degradedCount = tvDevices.filter((d) => classifyTvHealth(d).status === 'degraded').length;

  return (
    <div className="bg-[#0A1829] rounded-xl border border-[#445E77]/70 p-3.5 mb-3 space-y-3" data-testid="tv-wall-overview">
      {/* Header Row: Wall Grid Toggle + Zone Filters + Canary / Rolling Reload */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            <LayoutGrid className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            Wall-Grid &amp; Zones ({tvDevices.length})
          </span>
          {degradedCount > 0 && (
            <span
              data-testid="tv-fleet-degraded-count"
              className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE]/60 text-[#F2F7FF]"
            >
              <AlertTriangle className="w-3 h-3" aria-hidden="true" />
              {degradedCount} Degraded
            </span>
          )}
          {canarySummary && (
            <span
              data-testid="tv-canary-status-pill"
              className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full border ${
                canarySummary.verified
                  ? 'bg-[#1054AE]/15 border-[#1054AE]/50 text-[#F2F7FF]'
                  : 'bg-[#1054AE]/15 border-[#1054AE]/50 text-[#F2F7FF]'
              }`}
            >
              <ShieldCheck className="w-3 h-3" aria-hidden="true" />
              {canarySummary.verified
                ? `Canary Verified (${canarySummary.count})`
                : `Canary Pending (${canarySummary.count})`}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canaryTvs.length > 0 && (
            <SatinButton
              variant="secondary"
              size="sm"
              type="button"
              data-testid="tv-reload-canary-btn"
              disabled={busy || !canOperateReloads}
              title={!canOperateReloads ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
              onClick={onReloadCanary}
              className="min-h-[44px] sm:min-h-[36px] px-2.5 text-xs font-semibold flex items-center gap-1.5"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              Reload Canary First
            </SatinButton>
          )}
          {tvDevices.length > 1 && (
            <SatinButton
              variant="secondary"
              size="sm"
              type="button"
              data-testid="tv-staggered-reload-btn"
              disabled={busy || !canOperateReloads}
              title={!canOperateReloads ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
              onClick={onStaggeredReload}
              className="min-h-[44px] sm:min-h-[36px] px-2.5 text-xs font-semibold flex items-center gap-1.5"
            >
              <RotateCw className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              Rolling Reload (3s)
            </SatinButton>
          )}
          <SatinButton
            variant={showVisualTiles ? 'primary' : 'secondary'}
            size="sm"
            type="button"
            data-testid="tv-toggle-visual-tiles-btn"
            aria-pressed={showVisualTiles}
            onClick={() => {
              setShowVisualTiles((v) => !v);
              if (!showGrid) setGridExpanded(true);
            }}
            className="min-h-[44px] sm:min-h-[36px] px-2.5 text-xs font-semibold flex items-center gap-1.5"
          >
            <Eye className="w-3.5 h-3.5" aria-hidden="true" />
            {showVisualTiles ? 'Hide Visual Tiles' : 'Visual Tiles'}
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            type="button"
            data-testid="tv-toggle-wall-grid-btn"
            onClick={() => setGridExpanded(!showGrid)}
            className="min-h-[44px] sm:min-h-[36px] px-2.5 text-xs font-semibold"
          >
            {showGrid ? 'Hide Grid' : 'Show Wall Grid'}
          </SatinButton>
        </div>
      </div>

      {/* Zone Filter Bar */}
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter TVs By Zone">
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#9FB3C8] mr-1">
          <Layers className="w-3.5 h-3.5" aria-hidden="true" />
          Zone:
        </span>
        <SatinChip
          selected={!selectedZone}
          data-testid="tv-zone-filter-all"
          onClick={() => onSelectZone?.('')}
          className="min-h-[44px] sm:min-h-[34px] px-2.5 text-xs font-semibold"
        >
          All Zones ({tvDevices.length})
        </SatinChip>
        {activeZones.map((z) => (
          <SatinChip
            key={z.value}
            selected={selectedZone === z.value}
            data-testid={`tv-zone-filter-${z.value}`}
            onClick={() => onSelectZone?.(selectedZone === z.value ? '' : z.value)}
            className="min-h-[44px] sm:min-h-[34px] px-2.5 text-xs font-semibold"
          >
            {z.label} ({z.count})
          </SatinChip>
        ))}
        {(zoneCounts.get('__unassigned__') || 0) > 0 && activeZones.length > 0 && (
          <SatinChip
            selected={selectedZone === '__unassigned__'}
            data-testid="tv-zone-filter-unassigned"
            onClick={() => onSelectZone?.(selectedZone === '__unassigned__' ? '' : '__unassigned__')}
            className="min-h-[44px] sm:min-h-[34px] px-2.5 text-xs font-semibold"
          >
            Unassigned ({zoneCounts.get('__unassigned__')})
          </SatinChip>
        )}
      </div>

      {/* Live Mini Wall-Grid Tiles */}
      {showGrid && (
        <div
          data-testid="tv-wall-grid"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5"
        >
          {filteredTvs.map((dev) => {
            const health = classifyTvHealth(dev);
            const zone = deviceZoneOf(dev);
            const tele = dev.config?.telemetry && typeof dev.config.telemetry === 'object' ? dev.config.telemetry : {};
            const isPortrait = String(dev.config?.orientation || tele.orientation || 'landscape').toLowerCase() === 'portrait'
              || Number(dev.config?.rotation_deg) === 90
              || Number(dev.config?.rotation_deg) === 270;
            const sha = String(tele.build_sha || tele.app_version || '').slice(0, 8);
            const ver = tvVersionStatus(sha, serverVersion);
            const isCanary = dev.config?.is_canary === true;
            const thumbUrl = typeof dev.config?.last_proof?.thumbnail_data_url === 'string' && dev.config.last_proof.thumbnail_data_url.startsWith('data:image/jpeg;base64,')
              ? dev.config.last_proof.thumbnail_data_url
              : '';
            const activeSlug = dev.reported_screen && dev.reported_screen !== 'rotation'
              ? dev.reported_screen
              : (dev.display_mode === 'rotation'
                  ? (Array.isArray(dev.rotation_screens) && dev.rotation_screens[0] ? dev.rotation_screens[0] : 'waitlist')
                  : (dev.display_mode || 'waitlist'));
            const tilePreviewPath = !thumbUrl && showVisualTiles && dev.is_online && venueId
              ? buildScreenUrl(activeSlug, null, venueId, dev.clock_tournament_id, dev.config?.stream_overlay || null)
              : null;
            const tilePreviewSrc = tilePreviewPath
              ? `${tilePreviewPath}${tilePreviewPath.includes('?') ? '&' : '?'}preview=1&muted=1`
              : '';

            return (
              <div
                key={dev.device_id}
                data-testid={`tv-wall-tile-${dev.device_id}`}
                className={`rounded-lg border p-2.5 bg-[#040D18] flex flex-col justify-between gap-2 ${
                  health.status === 'degraded'
                    ? 'border-[#1054AE]/70'
                    : health.status === 'healthy'
                      ? 'border-[#1054AE]/60'
                      : 'border-[#445E77]/60'
                }`}
              >
                {showVisualTiles && (
                  <div
                    data-testid={`tv-wall-visual-${dev.device_id}`}
                    className="relative w-full aspect-video rounded-md overflow-hidden border border-[#2A4560] bg-[#0A1829] flex items-center justify-center"
                  >
                    {thumbUrl ? (
                      <>
                        <img
                          src={thumbUrl}
                          alt={`Captured Frame From ${dev.device_name || dev.device_id}`}
                          className="w-full h-full object-cover"
                        />
                        <span className="absolute bottom-1 right-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#040D18]/85 text-[#F2F7FF]">
                          Captured Frame
                        </span>
                      </>
                    ) : tilePreviewSrc ? (
                      <iframe
                        src={tilePreviewSrc}
                        title={`Tile Preview: ${dev.device_name || dev.device_id}`}
                        loading="lazy"
                        sandbox="allow-same-origin allow-scripts"
                        className="w-full h-full border-0 pointer-events-none"
                      />
                    ) : (
                      <span className="text-[11px] font-semibold text-[#9FB3C8]">
                        {dev.is_online ? 'No Frame Captured Yet' : 'TV Offline'}
                      </span>
                    )}
                  </div>
                )}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                          health.status === 'healthy'
                            ? 'bg-[#1054AE]'
                            : health.status === 'degraded'
                              ? 'bg-[#1054AE]'
                              : 'bg-[#EF4444]'
                        }`}
                        aria-label={health.status === 'healthy' ? 'Healthy' : health.status === 'degraded' ? 'Degraded' : 'Offline'}
                      />
                      <p className="text-xs font-bold text-white truncate">{dev.device_name || dev.device_id}</p>
                    </div>
                    <p className="text-[11px] text-[#9FB3C8] mt-0.5 truncate">
                      {modeLabel(dev.reported_screen || dev.display_mode || 'rotation')} · {isPortrait ? '9:16' : '16:9'}
                    </p>
                  </div>
                  <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                    health.status === 'healthy'
                      ? 'bg-[#1054AE]/15 text-[#F2F7FF]'
                      : health.status === 'degraded'
                        ? 'bg-[#1054AE]/20 text-[#F2F7FF]'
                        : 'bg-[#EF4444]/15 text-[#EF4444]'
                  }`}>
                    {health.status === 'healthy' ? (
                      <span className="inline-flex items-center gap-0.5"><CheckCircle2 className="w-2.5 h-2.5" aria-hidden="true" /> Live</span>
                    ) : health.status === 'degraded' ? (
                      <span className="inline-flex items-center gap-0.5"><AlertTriangle className="w-2.5 h-2.5" aria-hidden="true" /> Degraded</span>
                    ) : (
                      <span className="inline-flex items-center gap-0.5"><WifiOff className="w-2.5 h-2.5" aria-hidden="true" /> Offline</span>
                    )}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  {zone && (
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#132A42] text-[#BDD0E2]">
                      {tvZoneLabel(zone)}
                    </span>
                  )}
                  {isCanary && (
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF]">
                      Canary
                    </span>
                  )}
                  {dev.config?.sync_playlist === true && (
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#1054AE]/20 text-[#F2F7FF]">
                      Sync +{Number(dev.config?.playlist_offset) || 0}
                    </span>
                  )}
                  {dev.config?.primary_audio === true && (
                    <span
                      data-testid={`tv-primary-pa-${dev.device_id}`}
                      className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#1054AE]/25 border border-[#1054AE]/60 text-[#F2F7FF]"
                    >
                      Primary PA
                    </span>
                  )}
                  {dev.config?.primary_audio_only === true && dev.config?.primary_audio !== true && (
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#132A42] text-[#9FB3C8]">
                      Secondary Muted
                    </span>
                  )}
                  {!(dev.config?.primary_audio_only === true && dev.config?.primary_audio !== true) &&
                    (dev.config?.telemetry?.voice_pa_enabled === true || dev.config?.voice_callouts === true) && (
                    <span
                      title={dev.config?.telemetry?.last_announcement_at
                        ? `Last Announcement: ${new Date(dev.config.telemetry.last_announcement_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                        : 'Room Voice PA Status'}
                      className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#132A42] text-[#F2F7FF]"
                    >
                      {dev.config?.telemetry?.audio_unlocked === false ? 'Audio Locked' : 'PA Armed'}
                      {dev.config?.telemetry?.announcer_voice ? ` · ${dev.config.telemetry.announcer_voice.charAt(0).toUpperCase()}${dev.config.telemetry.announcer_voice.slice(1)}` : ''}
                      {dev.config?.telemetry?.last_announcement_at
                        ? ` · ${new Date(dev.config.telemetry.last_announcement_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                        : ''}
                    </span>
                  )}
                  {sha && (
                    <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                      ver === 'outdated' ? 'bg-[#EF4444]/15 text-[#EF4444]' : 'bg-[#0A1829] text-[#9FB3C8]'
                    }`}>
                      {sha}
                    </span>
                  )}
                </div>

                {health.warnings.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {health.warnings.map((w) => (
                      <span key={w} className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#1054AE]/15 text-[#F2F7FF]">
                        {w}
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#445E77]/30">
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={busy || !canManageDisplays}
                    onClick={() => onIdentify?.(dev)}
                    className="flex-1 min-h-[44px] sm:min-h-[30px] px-2 py-1 text-[11px] font-semibold inline-flex items-center justify-center gap-1"
                  >
                    <Tv className="w-3 h-3" aria-hidden="true" />
                    Identify
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => onFocusDevice?.(dev.device_id)}
                    className="flex-1 min-h-[44px] sm:min-h-[30px] px-2 py-1 text-[11px] font-semibold inline-flex items-center justify-center"
                  >
                    Configure
                  </SatinButton>
                  {typeof onRemove === 'function' && (
                    <SatinButton
                      variant="danger"
                      size="sm"
                      disabled={busy || !canManageDisplays}
                      data-testid={`tv-wall-remove-btn-${dev.device_id}`}
                      title={!canManageDisplays ? 'Display Management Requires Owner, Manager, Floor, Or Brush Role' : `Remove ${dev.device_name || dev.device_id}`}
                      aria-label={`Remove ${dev.device_name || dev.device_id}`}
                      onClick={() => onRemove(dev)}
                      className="min-h-[44px] sm:min-h-[30px] px-2 py-1 text-[11px] font-semibold inline-flex items-center justify-center gap-1"
                    >
                      <Trash2 className="w-3 h-3" aria-hidden="true" />
                      Remove TV
                    </SatinButton>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
