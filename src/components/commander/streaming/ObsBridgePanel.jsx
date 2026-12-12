/**
 * Honest OBS / Broadcast Bridge Config & Push Feature Table Overlay To TV Panel.
 * Stores optional obs_ws_url and overlay_theme inside commander_streams.overlay_config
 * and sends /commander/displays/stream-overlay to any paired room TV via
 * PATCH /api/commander/displays/[deviceId]/config.
 * Always reports External Encoder (OBS / vMix) truthfully and never fabricates audience metrics.
 */
import { useState, useEffect, useMemo } from 'react';
import { Tv, Radio, Loader2, Save, Send, CheckCircle2 } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { broadcastTvSignal } from '../../../lib/commander/tvRealtime';
import {
  OVERLAY_THEME_OPTIONS,
  UUID_PATTERN,
  extractApiError,
  mergeOverlayConfig,
  validateObsWsUrl,
} from './streamOverlayUtils';

export default function ObsBridgePanel({
  venueId,
  streams,
  selectedStream,
  overlayTournamentId,
  overlayBg,
  overlayPosition,
  onSaveStreamConfig,
  onNotify,
}) {
  const [displays, setDisplays] = useState([]);
  const [loadingDisplays, setLoadingDisplays] = useState(false);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [pushingTv, setPushingTv] = useState(false);

  const [targetTableId, setTargetTableId] = useState('');
  const [obsWsUrl, setObsWsUrl] = useState('');
  const [overlayTheme, setOverlayTheme] = useState('smarterdesign_dark');
  const [savingBridge, setSavingBridge] = useState(false);
  const [bridgeError, setBridgeError] = useState('');

  const targetStream = useMemo(() => {
    const list = asArray(streams);
    return list.find((s) => String(s.table_id) === String(targetTableId)) || selectedStream || list[0] || null;
  }, [streams, targetTableId, selectedStream]);

  useEffect(() => {
    if (!targetStream) return;
    setTargetTableId(String(targetStream.table_id));
    const merged = mergeOverlayConfig(targetStream.overlay_config);
    setObsWsUrl(merged.obsWsUrl || '');
    setOverlayTheme(merged.overlayTheme || 'smarterdesign_dark');
    setBridgeError('');
  }, [targetStream?.table_id, targetStream?.overlay_config]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    setLoadingDisplays(true);
    commanderFetch(`/api/commander/displays?venue_id=${encodeURIComponent(venueId)}`, {
      signal: ctrl.signal,
    })
      .then((res) => readJson(res).then((json) => ({ res, json })))
      .then(({ res, json }) => {
        if (ctrl.signal.aborted) return;
        if (res.ok && json?.success) {
          const list = asArray(apiData(json).displays);
          setDisplays(list);
          setSelectedDeviceId((prev) => {
            if (prev && list.some((d) => String(d.device_id) === String(prev))) return prev;
            const onlineTv = list.find((d) => d.is_online);
            return onlineTv?.device_id || list[0]?.device_id || '';
          });
        }
      })
      .catch((err) => {
        if (err?.name !== 'AbortError') {
          console.warn('Load displays for streaming overlay push failed:', err);
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadingDisplays(false);
      });
    return () => ctrl.abort();
  }, [venueId]);

  async function handleSaveBridgeConfig() {
    if (!targetStream || savingBridge) return;
    const wsCheck = validateObsWsUrl(obsWsUrl);
    if (!wsCheck.ok) {
      setBridgeError(wsCheck.error);
      return;
    }
    setBridgeError('');
    setSavingBridge(true);
    try {
      const currentOverlay = mergeOverlayConfig(targetStream.overlay_config);
      const nextOverlay = {
        ...currentOverlay,
        obsWsUrl: wsCheck.value,
        obs_ws_url: wsCheck.value,
        overlayTheme,
        overlay_theme: overlayTheme,
      };
      const errMsg = await onSaveStreamConfig(targetStream.table_id, {
        platforms: asArray(targetStream.platforms),
        delay_minutes: targetStream.delay_minutes ?? 15,
        overlay_config: nextOverlay,
      });
      if (errMsg) {
        setBridgeError(errMsg);
      }
    } finally {
      setSavingBridge(false);
    }
  }

  async function handlePushOverlayToTv() {
    if (!selectedDeviceId || pushingTv) return;
    setPushingTv(true);
    try {
      const cleanTournamentId = String(overlayTournamentId || '').trim();
      const body = {
        display_mode: 'stream_overlay',
        stream_overlay: {
          ...(cleanTournamentId ? { tournament_id: cleanTournamentId } : {}),
          ...(targetStream?.table_number != null ? { table_number: targetStream.table_number } : {}),
          bg: overlayBg === 'chroma' ? 'chroma' : 'transparent',
          position: overlayPosition === 'top' ? 'top' : 'bottom',
        },
      };
      if (!cleanTournamentId) {
        body.clock_tournament_id = null;
      } else if (UUID_PATTERN.test(cleanTournamentId)) {
        body.clock_tournament_id = cleanTournamentId;
      }

      const res = await commanderFetch(
        `/api/commander/displays/${encodeURIComponent(selectedDeviceId)}/config`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      );
      const json = await readJson(res);
      if (!res.ok || json?.success !== true) {
        onNotify?.({
          type: 'error',
          text: extractApiError(json, `Failed To Push Overlay To TV (${res.status})`),
        });
        return;
      }
      broadcastChange('displays');
      broadcastTvSignal(venueId, 'config', {
        device_id: selectedDeviceId,
        display_mode: 'stream_overlay',
      });
      const picked = displays.find((d) => String(d.device_id) === String(selectedDeviceId));
      onNotify?.({
        type: 'success',
        text: `Feature Table Overlay Pushed To ${picked?.device_name || 'Paired TV'}`,
      });
    } catch (err) {
      console.warn('Push feature table overlay to TV failed:', err);
      onNotify?.({ type: 'error', text: 'Could Not Push Overlay To Paired TV.' });
    } finally {
      setPushingTv(false);
    }
  }

  return (
    <SatinPanel as="section" depth="raised" id="obs-bridge" className="scroll-mt-24 p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <Radio className="w-5 h-5 text-[#86DAFF]" />
            OBS / Broadcast Bridge Config
          </h2>
          <p className="text-xs text-[#93A9C0] mt-0.5">
            Save Optional Local OBS WebSocket Notes And Push The Feature Table Overlay Directly To A Room TV.
          </p>
        </div>
        <span
          data-obs-encoder-badge=""
          className="px-3 py-1.5 rounded-lg bg-[#040D18] border border-[#2A4560] text-xs font-semibold text-[#86DAFF] inline-flex items-center gap-1.5"
        >
          <CheckCircle2 className="w-3.5 h-3.5 text-[#5AA9FF]" />
          External Encoder (OBS / vMix)
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* One-Tap Push Feature Table Overlay To TV */}
        <SatinPanel depth="inset" className="p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Tv className="w-4 h-4 text-[#86DAFF]" />
            <h3 className="text-sm font-bold text-white">Push Feature Table Overlay To TV</h3>
          </div>
          <p className="text-xs text-[#93A9C0]">
            Switches Any Paired Room TV To /commander/displays/stream-overlay Using The Active Broadcast Settings Above.
          </p>

          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
              Target Paired TV
            </label>
            <select
              value={selectedDeviceId}
              onChange={(e) => setSelectedDeviceId(e.target.value)}
              aria-label="Target Paired TV For Stream Overlay"
              disabled={loadingDisplays || displays.length === 0}
              className="cmd-input w-full text-sm min-h-[44px]"
            >
              {loadingDisplays ? (
                <option value="">Loading Paired Room TVs...</option>
              ) : displays.length === 0 ? (
                <option value="">No Paired Room TVs Available</option>
              ) : (
                displays.map((d) => (
                  <option key={d.device_id} value={d.device_id}>
                    {d.device_name || d.device_id} ({d.is_online ? 'Online' : 'Offline'})
                  </option>
                ))
              )}
            </select>
          </div>

          <SatinButton
            variant="primary"
            disabled={!selectedDeviceId || pushingTv}
            onClick={handlePushOverlayToTv}
            className="w-full min-h-[44px] flex items-center justify-center gap-2 text-xs font-semibold"
          >
            {pushingTv ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            Push Feature Table Overlay To TV
          </SatinButton>
        </SatinPanel>

        {/* OBS WebSocket & Theme Preset Bridge Config */}
        <SatinPanel depth="inset" className="p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-white">OBS Studio Bridge Settings</h3>
            <span className="text-xs text-[#93A9C0]">
              Encoder Status: External Encoder (OBS / vMix)
            </span>
          </div>

          {asArray(streams).length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1">
                  Feature Table
                </label>
                <select
                  value={targetStream ? String(targetStream.table_id) : ''}
                  onChange={(e) => setTargetTableId(e.target.value)}
                  aria-label="Select Feature Table For OBS Bridge"
                  className="cmd-input w-full text-sm min-h-[44px]"
                >
                  {asArray(streams).map((s) => (
                    <option key={s.table_id} value={String(s.table_id)}>
                      Table {s.table_number}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1">
                  Overlay Theme
                </label>
                <select
                  value={overlayTheme}
                  onChange={(e) => setOverlayTheme(e.target.value)}
                  aria-label="OBS Bridge Overlay Theme"
                  className="cmd-input w-full text-sm min-h-[44px]"
                >
                  {OVERLAY_THEME_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>{opt.label}</option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1">
              Optional OBS WebSocket URL
            </label>
            <input
              type="text"
              value={obsWsUrl}
              onChange={(e) => {
                setObsWsUrl(e.target.value);
                setBridgeError('');
              }}
              placeholder="ws://192.168.1.50:4455"
              aria-label="OBS WebSocket URL"
              className="cmd-input w-full text-sm font-mono min-h-[44px]"
            />
            {bridgeError && (
              <p className="text-xs text-[#EF4444] mt-1">{bridgeError}</p>
            )}
          </div>

          <SatinButton
            variant="secondary"
            disabled={!targetStream || savingBridge}
            onClick={handleSaveBridgeConfig}
            className="w-full min-h-[44px] flex items-center justify-center gap-2 text-xs font-semibold"
          >
            {savingBridge ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            Save Bridge Config
          </SatinButton>
        </SatinPanel>
      </div>
    </SatinPanel>
  );
}
