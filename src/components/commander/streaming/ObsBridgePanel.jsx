/**
 * Honest OBS WebSocket v5 Bridge & Push Feature Table Overlay To TV Panel.
 * Connects directly from the staff browser to local OBS Studio WebSocket v5
 * (ws://127.0.0.1:4455 or custom LAN host), inspects live OBS output telemetry
 * (streaming active, duration, skipped frames, congestion), provides a 1-click
 * transparent OBS Browser Source URL, and toggles Auto-Switch Lobby TV via
 * POST /api/commander/streaming/health (action: 'sync_lobby_tv').
 */
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Tv, Radio, Loader2, Save, Send, CheckCircle2, Plug, Unplug,
  Copy, Check, RotateCcw, Activity,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { broadcastTvSignal } from '../../../lib/commander/tvRealtime';
import { isTvDevice } from '../../../lib/commander/tvSchedule';
import {
  OBS_WS_DEFAULT_URL,
  OBS_OPCODE,
  computeObsV5Auth,
  buildObsIdentifyPayload,
  buildObsGetStreamStatusRequest,
  parseObsStreamStatus,
  buildTransparentObsSourceUrl,
} from '../../../lib/commander/obsWebSocketV5';
import {
  OVERLAY_THEME_OPTIONS,
  UUID_PATTERN,
  extractApiError,
  mergeOverlayConfig,
  validateObsWsUrl,
} from './streamOverlayUtils';

const OBS_POLL_MS = 3000;
const OBS_CONNECT_TIMEOUT_MS = 8000;

export default function ObsBridgePanel({
  venueId,
  origin = '',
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
  const [restoringTv, setRestoringTv] = useState(false);

  const [targetTableId, setTargetTableId] = useState('');
  const [obsWsUrl, setObsWsUrl] = useState(OBS_WS_DEFAULT_URL);
  const [obsPassword, setObsPassword] = useState('');
  const [overlayTheme, setOverlayTheme] = useState('smarterdesign_dark');
  const [autoSwitchLobbyTv, setAutoSwitchLobbyTv] = useState(false);
  const [savingBridge, setSavingBridge] = useState(false);
  const [bridgeError, setBridgeError] = useState('');
  const [copiedSource, setCopiedSource] = useState(false);

  // Browser-side OBS WebSocket v5 live session state
  const [obsConnState, setObsConnState] = useState('disconnected'); // disconnected | connecting | connected | error
  const [obsConnMessage, setObsConnMessage] = useState('');
  const [obsStatus, setObsStatus] = useState(null);
  const wsRef = useRef(null);
  const pollTimerRef = useRef(null);
  const connectTimerRef = useRef(null);
  const obsPasswordRef = useRef(obsPassword);
  obsPasswordRef.current = obsPassword;

  const targetStream = useMemo(() => {
    const list = asArray(streams);
    return list.find((s) => String(s.table_id) === String(targetTableId)) || selectedStream || list[0] || null;
  }, [streams, targetTableId, selectedStream]);

  useEffect(() => {
    if (!targetStream) return;
    setTargetTableId(String(targetStream.table_id));
    const merged = mergeOverlayConfig(targetStream.overlay_config);
    setObsWsUrl(merged.obsWsUrl || OBS_WS_DEFAULT_URL);
    setOverlayTheme(merged.overlayTheme || 'smarterdesign_dark');
    setAutoSwitchLobbyTv(Boolean(merged.autoSwitchLobbyTv));
    if (merged.lobbyTvDeviceId) {
      setSelectedDeviceId(merged.lobbyTvDeviceId);
    }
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
          const list = asArray(apiData(json).displays).filter(isTvDevice);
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

  const disconnectObs = useCallback((nextMessage = '') => {
    if (connectTimerRef.current) {
      clearTimeout(connectTimerRef.current);
      connectTimerRef.current = null;
    }
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (wsRef.current) {
      const sock = wsRef.current;
      wsRef.current = null;
      try {
        sock.onopen = null;
        sock.onmessage = null;
        sock.onerror = null;
        sock.onclose = null;
        sock.close();
      } catch { /* ignore socket close error */ }
    }
    setObsConnState('disconnected');
    setObsStatus(null);
    if (nextMessage) setObsConnMessage(nextMessage);
  }, []);

  useEffect(() => () => disconnectObs(), [disconnectObs]);

  const handleTestObsConnection = useCallback(() => {
    const rawTarget = String(obsWsUrl || '').trim() || OBS_WS_DEFAULT_URL;
    const wsCheck = validateObsWsUrl(rawTarget);
    if (!wsCheck.ok || !wsCheck.value) {
      setBridgeError(wsCheck.error || 'Enter A Valid OBS WebSocket URL.');
      return;
    }
    if (typeof window === 'undefined' || typeof window.WebSocket !== 'function') {
      setObsConnState('error');
      setObsConnMessage('Browser WebSocket API Is Unavailable.');
      return;
    }

    disconnectObs();
    setBridgeError(wsCheck.warning || '');
    setObsConnState('connecting');
    setObsConnMessage(`Connecting To ${wsCheck.value}`);

    try {
      const socket = new window.WebSocket(wsCheck.value);
      wsRef.current = socket;

      connectTimerRef.current = setTimeout(() => {
        if (wsRef.current !== socket) return;
        wsRef.current = null;
        connectTimerRef.current = null;
        try {
          socket.onopen = null;
          socket.onmessage = null;
          socket.onerror = null;
          socket.onclose = null;
          socket.close();
        } catch { /* ignore */ }
        setObsConnState('error');
        setObsConnMessage('OBS WebSocket Connection Timed Out After 8 Seconds. Confirm OBS Is Running And Reachable.');
      }, OBS_CONNECT_TIMEOUT_MS);

      const clearConnectTimer = () => {
        if (connectTimerRef.current) {
          clearTimeout(connectTimerRef.current);
          connectTimerRef.current = null;
        }
      };

      const sendStatusPoll = () => {
        if (wsRef.current !== socket || socket.readyState !== 1) return;
        try {
          socket.send(JSON.stringify(buildObsGetStreamStatusRequest(`cmd-${Date.now()}`)));
        } catch { /* ignore send race */ }
      };

      socket.onmessage = async (event) => {
        if (wsRef.current !== socket) return;
        let msg;
        try {
          msg = JSON.parse(String(event.data || ''));
        } catch {
          return;
        }
        if (msg?.op === OBS_OPCODE.HELLO) {
          const authInfo = msg.d?.authentication;
          let authToken = '';
          if (authInfo?.challenge && authInfo?.salt) {
            if (!obsPasswordRef.current) {
              clearConnectTimer();
              setObsConnState('error');
              setObsConnMessage('OBS Requires A WebSocket Password.');
              try { socket.close(); } catch { /* ignore */ }
              return;
            }
            try {
              authToken = await computeObsV5Auth(obsPasswordRef.current, authInfo.salt, authInfo.challenge);
            } catch {
              clearConnectTimer();
              setObsConnState('error');
              setObsConnMessage('Could Not Compute OBS Authentication Hash.');
              try { socket.close(); } catch { /* ignore */ }
              return;
            }
          }
          try {
            socket.send(JSON.stringify(buildObsIdentifyPayload({
              rpcVersion: msg.d?.rpcVersion || 1,
              authentication: authToken,
            })));
          } catch {
            clearConnectTimer();
            setObsConnState('error');
            setObsConnMessage('Failed To Send OBS Identify Handshake.');
          }
          return;
        }

        if (msg?.op === OBS_OPCODE.IDENTIFIED) {
          clearConnectTimer();
          setObsConnState('connected');
          setObsConnMessage('Connected To OBS WebSocket v5');
          sendStatusPoll();
          if (pollTimerRef.current) clearInterval(pollTimerRef.current);
          pollTimerRef.current = setInterval(sendStatusPoll, OBS_POLL_MS);
          return;
        }

        if (msg?.op === OBS_OPCODE.REQUEST_RESPONSE && msg.d?.requestType === 'GetStreamStatus') {
          if (msg.d?.requestStatus?.result) {
            setObsStatus(parseObsStreamStatus(msg.d.responseData));
          }
        }
      };

      socket.onerror = () => {
        if (wsRef.current !== socket) return;
        clearConnectTimer();
        setObsConnState('error');
        setObsConnMessage('Unable To Reach Local OBS WebSocket. Confirm OBS Is Open And WebSocket Server Is Enabled.');
      };

      socket.onclose = (ev) => {
        clearConnectTimer();
        if (pollTimerRef.current) {
          clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        if (wsRef.current !== socket) return;
        wsRef.current = null;
        if (ev?.code === 4009) {
          setObsConnState('error');
          setObsConnMessage('OBS Authentication Failed. Check Your OBS WebSocket Password.');
        } else {
          setObsConnState((prev) => (prev === 'error' ? 'error' : 'disconnected'));
        }
      };
    } catch {
      if (connectTimerRef.current) {
        clearTimeout(connectTimerRef.current);
        connectTimerRef.current = null;
      }
      setObsConnState('error');
      setObsConnMessage('Could Not Open Local OBS WebSocket Connection.');
    }
  }, [obsWsUrl, disconnectObs]);

  const transparentSourceUrl = useMemo(() => buildTransparentObsSourceUrl(origin, {
    venueId,
    tableNumber: targetStream?.table_number ?? '',
    tournamentId: overlayTournamentId || '',
    bg: overlayBg || 'transparent',
    position: overlayPosition || 'bottom',
  }), [origin, venueId, targetStream?.table_number, overlayTournamentId, overlayBg, overlayPosition]);

  function handleCopyTransparentSource() {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(transparentSourceUrl)
        .then(() => {
          setCopiedSource(true);
          onNotify?.({ type: 'success', text: 'OBS Transparent Browser Source URL Copied' });
          setTimeout(() => setCopiedSource(false), 2000);
        })
        .catch(() => onNotify?.({ type: 'error', text: 'Could Not Copy URL To Clipboard' }));
    } else {
      onNotify?.({ type: 'error', text: 'Clipboard Unavailable In This Browser' });
    }
  }

  async function saveBridgeConfigPatch(overrideAutoSwitch = null) {
    if (!targetStream || savingBridge) return;
    const wsCheck = validateObsWsUrl(obsWsUrl);
    if (!wsCheck.ok) {
      setBridgeError(wsCheck.error);
      return;
    }
    const nextAuto = overrideAutoSwitch !== null ? Boolean(overrideAutoSwitch) : autoSwitchLobbyTv;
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
        autoSwitchLobbyTv: nextAuto,
        auto_switch_lobby_tv: nextAuto,
        lobbyTvDeviceId: selectedDeviceId || currentOverlay.lobbyTvDeviceId || '',
        lobby_tv_device_id: selectedDeviceId || currentOverlay.lobbyTvDeviceId || '',
      };
      const errMsg = await onSaveStreamConfig(targetStream.table_id, {
        platforms: asArray(targetStream.platforms),
        delay_minutes: targetStream.delay_minutes ?? 15,
        overlay_config: nextOverlay,
      });
      if (errMsg) {
        setBridgeError(errMsg);
      } else if (overrideAutoSwitch !== null) {
        setAutoSwitchLobbyTv(nextAuto);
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

  async function handleRestoreLobbyTv() {
    if (!selectedDeviceId || restoringTv) return;
    setRestoringTv(true);
    try {
      const res = await commanderFetch('/api/commander/streaming/health', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'sync_lobby_tv',
          device_id: selectedDeviceId,
          mode: 'off_air',
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success !== true) {
        onNotify?.({
          type: 'error',
          text: extractApiError(json, `Failed To Return Lobby TV (${res.status})`),
        });
        return;
      }
      broadcastChange('displays');
      broadcastTvSignal(venueId, 'config', { device_id: selectedDeviceId });
      const picked = displays.find((d) => String(d.device_id) === String(selectedDeviceId));
      onNotify?.({
        type: 'success',
        text: `${picked?.device_name || 'Lobby TV'} Returned To Standard Board`,
      });
    } catch {
      onNotify?.({ type: 'error', text: 'Could Not Restore Lobby TV Board.' });
    } finally {
      setRestoringTv(false);
    }
  }

  return (
    <SatinPanel as="section" depth="raised" id="obs-bridge" className="scroll-mt-24 p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <Radio className="w-5 h-5 text-[#F2F7FF]" />
            OBS / Broadcast Bridge Config
          </h2>
          <p className="text-xs text-[#93A9C0] mt-0.5">
            Connect Directly To Local OBS WebSocket v5, Copy The Transparent Browser Source URL, And Auto-Switch Your Lobby TV.
          </p>
        </div>
        <span
          data-obs-encoder-badge=""
          className="px-3 py-1.5 rounded-lg bg-[#040D18] border border-[#2A4560] text-xs font-semibold text-[#F2F7FF] inline-flex items-center gap-1.5"
        >
          <CheckCircle2 className="w-3.5 h-3.5 text-[#F2F7FF]" />
          External Encoder (OBS / vMix)
        </span>
      </div>

      {/* Exact Transparent OBS Browser Source URL */}
      <SatinPanel depth="inset" className="p-4 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#F2F7FF] uppercase tracking-wide">
            Transparent OBS Browser Source URL
          </span>
          <SatinButton
            variant="primary"
            size="sm"
            onClick={handleCopyTransparentSource}
            className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            {copiedSource ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedSource ? 'Copied Source URL' : 'Copy Browser Source URL'}
          </SatinButton>
        </div>
        <code className="block text-xs font-mono text-[#BDD0E2] bg-[#040D18] border border-[#2A4560] rounded-lg px-3 py-2 break-all">
          {transparentSourceUrl}
        </code>
      </SatinPanel>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* One-Tap Push Feature Table Overlay To TV & Auto-Switch Lobby TV */}
        <SatinPanel depth="inset" className="p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Tv className="w-4 h-4 text-[#F2F7FF]" />
              <h3 className="text-sm font-bold text-white">Push Feature Table Overlay To TV</h3>
            </div>
            <SatinChip
              selected={autoSwitchLobbyTv}
              disabled={!targetStream || !selectedDeviceId || savingBridge}
              onClick={() => saveBridgeConfigPatch(!autoSwitchLobbyTv)}
              aria-label="Toggle Auto-Switch Lobby TV"
              className="min-h-[44px] sm:min-h-[36px] px-2.5 text-xs font-semibold"
            >
              Auto-Switch Lobby TV: {autoSwitchLobbyTv ? 'On' : 'Off'}
            </SatinChip>
          </div>
          <p className="text-xs text-[#93A9C0]">
            Assigns A Paired Lobby TV To The Stream Overlay When Live And Restores Its Standard Board When Marked Off Air.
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

          <div className="flex flex-wrap gap-2">
            <SatinButton
              variant="primary"
              disabled={!selectedDeviceId || pushingTv || restoringTv}
              onClick={handlePushOverlayToTv}
              className="px-2 flex-1 min-h-[44px] flex items-center justify-center gap-2 text-xs font-semibold"
            >
              {pushingTv ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              Push Feature Table Overlay To TV
            </SatinButton>
            <SatinButton
              variant="secondary"
              disabled={!selectedDeviceId || pushingTv || restoringTv}
              onClick={handleRestoreLobbyTv}
              className="min-h-[44px] px-3 flex items-center justify-center gap-1.5 text-xs font-semibold"
            >
              {restoringTv ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
              Return To Board
            </SatinButton>
          </div>
        </SatinPanel>

        {/* OBS WebSocket v5 Live Connector & Theme Preset Config */}
        <SatinPanel depth="inset" className="p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-white">OBS WebSocket v5 Bridge</h3>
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

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1">
                OBS WebSocket URL
              </label>
              <input
                type="text"
                value={obsWsUrl}
                onChange={(e) => {
                  setObsWsUrl(e.target.value);
                  setBridgeError('');
                }}
                placeholder="ws://127.0.0.1:4455"
                aria-label="OBS WebSocket URL"
                className="cmd-input w-full text-sm font-mono min-h-[44px]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1">
                OBS Password (Session)
              </label>
              <input
                type="password"
                value={obsPassword}
                onChange={(e) => setObsPassword(e.target.value)}
                placeholder="Optional"
                aria-label="OBS WebSocket Password"
                autoComplete="off"
                className="cmd-input w-full text-sm min-h-[44px]"
              />
            </div>
          </div>

          {bridgeError && (
            <p className="text-xs text-[#EF4444]">{bridgeError}</p>
          )}

          {obsConnMessage && (
            <p
              role="status"
              className={`text-xs font-semibold ${obsConnState === 'error' ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}
            >
              {obsConnMessage}
            </p>
          )}

          {obsConnState === 'connected' && obsStatus && (
            <div
              data-obs-live-telemetry="1"
              className="rounded-lg bg-[#040D18] border border-[#1054AE]/50 p-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs"
            >
              <div>
                <span className="block text-[#93A9C0]">Output</span>
                <span className={`font-bold ${obsStatus.active ? 'text-[#F2F7FF]' : 'text-[#BDD0E2]'}`}>
                  {obsStatus.active ? 'Streaming Live' : 'Standby'}
                </span>
              </div>
              <div>
                <span className="block text-[#93A9C0]">Duration</span>
                <span className="font-mono font-bold text-white">{obsStatus.timecode}</span>
              </div>
              <div>
                <span className="block text-[#93A9C0]">Dropped Frames</span>
                <span className={`font-mono font-bold ${obsStatus.skippedFrames > 0 ? 'text-[#EF4444]' : 'text-white'}`}>
                  {obsStatus.skippedFrames} ({obsStatus.droppedPct}%)
                </span>
              </div>
              <div>
                <span className="block text-[#93A9C0]">Congestion</span>
                <span className="font-mono font-bold text-white flex items-center gap-1">
                  <Activity className="w-3 h-3 text-[#F2F7FF]" aria-hidden="true" />
                  {Math.round(obsStatus.congestion * 100)}%
                </span>
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {obsConnState === 'connected' ? (
              <SatinButton
                variant="danger"
                onClick={() => disconnectObs('Disconnected From OBS WebSocket')}
                className="flex-1 min-h-[44px] flex items-center justify-center gap-2 text-xs font-semibold"
              >
                <Unplug className="w-4 h-4" />
                Disconnect OBS
              </SatinButton>
            ) : obsConnState === 'connecting' ? (
              <SatinButton
                variant="danger"
                onClick={() => disconnectObs('OBS Connection Cancelled')}
                className="flex-1 min-h-[44px] flex items-center justify-center gap-2 text-xs font-semibold"
              >
                <Loader2 className="w-4 h-4 animate-spin" />
                Cancel Connection
              </SatinButton>
            ) : (
              <SatinButton
                variant="primary"
                onClick={handleTestObsConnection}
                className="px-2 flex-1 min-h-[44px] flex items-center justify-center gap-2 text-xs font-semibold"
              >
                <Plug className="w-4 h-4" />
                Test OBS Connection
              </SatinButton>
            )}
            <SatinButton
              variant="secondary"
              disabled={!targetStream || savingBridge}
              onClick={() => saveBridgeConfigPatch(null)}
              className="flex-1 min-h-[44px] flex items-center justify-center gap-2 text-xs font-semibold"
            >
              {savingBridge ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              Save Bridge Config
            </SatinButton>
          </div>
        </SatinPanel>
      </div>
    </SatinPanel>
  );
}
