/**
 * Multi-TV Wall Zones & Staggered Playlists Panel (Lazy-Loaded)
 *
 * Lets staff group paired TVs into named physical wall zones (Main Wall,
 * Tournament Wing, Lobby, High Limit, or custom), switch an entire zone in
 * one tap with presets (Cash Night, Tournament Day, Final Table, Lobby Welcome),
 * and stagger rotating playlists so side-by-side TVs never show identical boards.
 */
import { useState, useMemo } from 'react';
import { Layers, Shuffle, Sparkles, Loader2 } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { broadcastTvSignal } from '../../../lib/commander/tvRealtime';
import {
  DEFAULT_WALL_ZONES,
  WALL_ZONE_PRESET_LIST,
  groupDevicesByWallZone,
  sanitizeWallZoneName,
} from '../../../lib/commander/tvWallZones';

export default function TvWallZonesPanel({
  venueId,
  tvList = [],
  onUpdated,
  onToast,
}) {
  const [selectedZone, setSelectedZone] = useState('Main Wall');
  const [customZoneInput, setCustomZoneInput] = useState('');
  const [busyKey, setBusyKey] = useState('');

  const zoneGroups = useMemo(() => groupDevicesByWallZone(tvList), [tvList]);
  const allZoneChoices = useMemo(() => {
    const set = new Set(DEFAULT_WALL_ZONES);
    for (const grp of zoneGroups) {
      if (grp.zone && grp.zone !== 'Unassigned') set.add(grp.zone);
    }
    return Array.from(set);
  }, [zoneGroups]);

  const callZonesApi = async (payload, successFallback) => {
    if (!venueId || busyKey) return;
    setBusyKey(`${payload.action}:${payload.preset || payload.device_id || payload.wall_zone || 'go'}`);
    try {
      const res = await commanderFetch('/api/commander/displays/zones', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, ...payload }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Failed To Update TV Wall Zone');
        onToast?.({ type: 'error', text: msg });
        return;
      }
      broadcastChange('displays');
      broadcastTvSignal(venueId, 'config', {
        wall_zone: payload.wall_zone || '',
        preset: payload.preset || '',
      });
      onToast?.({ type: 'success', text: successFallback });
      await onUpdated?.();
    } catch {
      onToast?.({ type: 'error', text: 'Network Error Updating TV Wall Zone' });
    } finally {
      setBusyKey('');
    }
  };

  const handleAssignDeviceZone = (dev, nextZone) => {
    const clean = sanitizeWallZoneName(nextZone);
    callZonesApi(
      { action: 'assign_zone', device_id: dev.device_id, wall_zone: clean },
      clean
        ? `${dev.device_name || dev.device_id} Assigned To ${clean}`
        : `${dev.device_name || dev.device_id} Removed From Wall Zone`
    );
  };

  const handleApplyPreset = (preset) => {
    callZonesApi(
      { action: 'apply_zone_preset', wall_zone: selectedZone, preset: preset.id },
      `Applied ${preset.label} Preset With Staggered Playlists To ${selectedZone}`
    );
  };

  const handleStaggerZone = () => {
    callZonesApi(
      { action: 'stagger_zone', wall_zone: selectedZone },
      `Staggered Rotation Phases Across ${selectedZone}`
    );
  };

  if (tvList.length === 0) return null;

  return (
    <section
      id="display-wall-zones"
      data-testid="tv-wall-zones-panel"
      aria-label="Multi-TV Wall Zones And Staggered Playlists"
      className="px-4 pb-4"
    >
      <SatinPanel depth="raised" className="rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[#132A42] border border-[#1054AE]/40 flex items-center justify-center shrink-0">
              <Layers className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[#F2F7FF]">
                Multi-TV Wall Zones &amp; Staggered Playlists
              </h2>
              <p className="text-xs text-[#9FB3C8]">
                Switch An Entire Wall Zone In One Tap And Auto-Stagger Rotation Slots So Adjacent TVs Never Duplicate Boards
              </p>
            </div>
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyKey) || !venueId}
            onClick={handleStaggerZone}
            data-testid="stagger-zone-btn"
            className="min-h-[44px] px-3.5 text-xs font-bold inline-flex items-center gap-1.5"
          >
            {busyKey.startsWith('stagger_zone:')
              ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              : <Shuffle className="w-4 h-4" aria-hidden="true" />}
            Stagger Zone Phases
          </SatinButton>
        </div>

        {/* Zone Picker Chips */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-[#BDD0E2]">Target Zone:</span>
          {[...allZoneChoices, 'All Zones'].map((zoneName) => (
            <SatinChip
              key={zoneName}
              selected={selectedZone === zoneName}
              onClick={() => setSelectedZone(zoneName)}
              className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-bold"
            >
              {zoneName}
            </SatinChip>
          ))}
        </div>

        {/* 1-Click Zone Presets */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          {WALL_ZONE_PRESET_LIST.map((preset) => (
            <div
              key={preset.id}
              className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3 flex flex-col justify-between gap-2.5"
            >
              <div>
                <p className="text-xs font-extrabold text-[#FFFFFF] flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[#1054AE]" aria-hidden="true" />
                  {preset.label}
                </p>
                <p className="text-[11px] text-[#9FB3C8] mt-1 leading-snug">{preset.description}</p>
              </div>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={Boolean(busyKey) || !venueId}
                data-testid={`zone-preset-${preset.id}`}
                onClick={() => handleApplyPreset(preset)}
                className="min-h-[44px] sm:min-h-[40px] w-full text-xs font-bold"
              >
                Apply To {selectedZone}
              </SatinButton>
            </div>
          ))}
        </div>

        {/* Per-TV Zone Assignment Row */}
        <div className="pt-2 border-t border-[#2A4560] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#BDD0E2]">TV Zone Assignments</span>
            <div className="flex items-center gap-2">
              <input
                type="text"
                maxLength={48}
                aria-label="Custom Wall Zone Name"
                value={customZoneInput}
                onChange={(e) => setCustomZoneInput(e.target.value)}
                placeholder="Custom Zone Name"
                className="px-2.5 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#FFFFFF]"
              />
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={!sanitizeWallZoneName(customZoneInput)}
                onClick={() => {
                  const clean = sanitizeWallZoneName(customZoneInput);
                  if (!clean) return;
                  setSelectedZone(clean);
                  setCustomZoneInput('');
                }}
                className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold"
              >
                Add Zone
              </SatinButton>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {tvList.map((dev) => {
              const currentZone = sanitizeWallZoneName(dev.config?.wall_zone);
              const staggerIdx = Number.isInteger(Number(dev.config?.stagger_index))
                ? Number(dev.config.stagger_index)
                : 0;
              return (
                <div
                  key={`zone-dev-${dev.device_id}`}
                  className="rounded-xl bg-[#040D18] border border-[#2A4560] px-3 py-2 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-[#FFFFFF] truncate">
                      {dev.device_name || dev.device_id}
                    </p>
                    <p className="text-[11px] text-[#9FB3C8]">
                      Phase Slot #{staggerIdx + 1} · {currentZone || 'Unassigned'}
                    </p>
                  </div>
                  <select
                    aria-label={`Wall Zone For ${dev.device_name || dev.device_id}`}
                    value={currentZone}
                    disabled={Boolean(busyKey)}
                    onChange={(e) => handleAssignDeviceZone(dev, e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs font-semibold text-[#FFFFFF] min-h-[38px]"
                  >
                    <option value="">Unassigned</option>
                    {allZoneChoices.map((z) => (
                      <option key={z} value={z}>{z}</option>
                    ))}
                    {selectedZone && selectedZone !== 'All Zones' && !allZoneChoices.includes(selectedZone) && (
                      <option value={selectedZone}>{selectedZone}</option>
                    )}
                  </select>
                </div>
              );
            })}
          </div>
        </div>
      </SatinPanel>
    </section>
  );
}
