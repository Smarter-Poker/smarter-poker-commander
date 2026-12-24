/**
 * Floor-Tablet Instant TV Remote Control Drawer (Lazy-Loaded)
 *
 * Opened from /commander/floor via dynamic(..., { ssr: false }) so Floor Map
 * adds 0.00 kB First-Load JS. Lists the room's paired TVs with online status
 * and gives floor supervisors 1-click Prev Slide, Next Slide, Identify TV,
 * Pin Screen (Waitlist / Promotions / L-Bar / Live Clock / Rotation), and
 * Force Reload over the authenticated config + Realtime routes.
 */
import { useState, useEffect, useCallback } from 'react';
import {
  Tv, Wifi, WifiOff, ChevronLeft, ChevronRight, RotateCw, RefreshCw, X, Loader2, Sparkles,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import { commanderFetch, commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { broadcastTvSignal } from '../../../lib/commander/tvRealtime';
import { isTvDevice } from '../../../lib/commander/tvSchedule';

const PIN_MODES = [
  { value: 'waitlist', label: 'Waitlist' },
  { value: 'promotions', label: 'Promotions' },
  { value: 'l_bar', label: 'L-Bar' },
  { value: 'live_clock', label: 'Live Clock' },
  { value: 'rotation', label: 'Rotation' },
];

export default function FloorTvRemoteDrawer({
  open = true,
  tables = [],
  venueId,
  onClose,
  onToast,
}) {
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const loadDevices = useCallback(async (signal) => {
    if (!open || !venueId) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const json = await commanderFetchJSON(
        `/api/commander/displays?venue_id=${encodeURIComponent(venueId)}`,
        signal ? { signal } : {}
      );
      if (signal?.aborted) return;
      if (!json?.success) {
        setErrorMsg('Could Not Load Paired Room TVs');
        setDevices([]);
        return;
      }
      const d = apiData(json);
      const raw = Array.isArray(d.displays) ? d.displays : asArray(json.data);
      setDevices(raw.filter(isTvDevice));
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setErrorMsg('Network Error Loading Room TVs');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [open, venueId]);

  useEffect(() => {
    if (!open || !venueId) return undefined;
    const ctrl = new AbortController();
    loadDevices(ctrl.signal);
    return () => ctrl.abort();
  }, [open, venueId, loadDevices]);

  const sendCommand = async (dev, patchBody, signalEvent, signalPayload, successLabel) => {
    if (!dev?.device_id || busyKey) return;
    const key = `${dev.device_id}:${signalEvent}:${JSON.stringify(patchBody)}`;
    setBusyKey(key);
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/displays/${encodeURIComponent(dev.device_id)}/config`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patchBody),
        }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Failed To Send TV Remote Command');
        setErrorMsg(msg);
        onToast?.({ type: 'error', text: msg });
        return;
      }
      broadcastChange('displays');
      broadcastTvSignal(venueId, signalEvent, {
        device_id: dev.device_id,
        device_name: dev.device_name || dev.device_id,
        ...signalPayload,
      });
      onToast?.({ type: 'success', text: successLabel });
      await loadDevices();
    } catch {
      const msg = 'Network Error Sending TV Remote Command';
      setErrorMsg(msg);
      onToast?.({ type: 'error', text: msg });
    } finally {
      setBusyKey('');
    }
  };

  if (!open) return null;

  return (
    <SatinDialog
      id="floor-tv-remote-drawer"
      open
      onDismiss={onClose}
      labelledBy="floor-tv-remote-title"
      className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-end sm:justify-center p-0 sm:p-4"
      sheetClassName="w-full sm:max-w-2xl max-h-[88vh] rounded-t-2xl sm:rounded-2xl border border-[#445E77] flex flex-col overflow-hidden"
      style={{ background: '#0A1829' }}
    >
      <div className="px-4 py-3.5 border-b border-[#2A4560] bg-[#040D18] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <Tv className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h2 id="floor-tv-remote-title" className="text-base font-bold text-[#FFFFFF] truncate">
              Floor Tablet Instant TV Remote
            </h2>
            <p className="text-xs text-[#BDD0E2]">
              Switch Slides, Pin Screens, Identify Panels, Or Force Reload Any Room TV Directly From The Floor
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={() => loadDevices()}
            aria-label="Refresh Room TVs"
            className="min-w-[44px] min-h-[44px] p-0 flex items-center justify-center"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </SatinButton>
          <SatinButton
            variant="ghost"
            onClick={onClose}
            aria-label="Close TV Remote Drawer"
            className="min-w-[44px] min-h-[44px] p-0 flex items-center justify-center"
          >
            <X className="w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
          </SatinButton>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {errorMsg && (
          <p role="alert" className="rounded-xl border border-[#EF4444]/60 bg-[#2A0A0A] px-3 py-2 text-xs font-semibold text-[#EF4444]">
            {errorMsg}
          </p>
        )}

        {loading && devices.length === 0 ? (
          <div className="py-10 flex flex-col items-center justify-center gap-2 text-[#BDD0E2]">
            <Loader2 className="w-6 h-6 animate-spin" aria-hidden="true" />
            <span className="text-xs font-semibold">Loading Paired Room TVs...</span>
          </div>
        ) : devices.length === 0 ? (
          <div className="rounded-xl border border-[#2A4560] bg-[#040D18] p-6 text-center space-y-1">
            <p className="text-sm font-bold text-[#FFFFFF]">No Paired Room TVs Found</p>
            <p className="text-xs text-[#9FB3C8]">
              Pair Wall TVs Under Displays Management To Control Them From The Floor Map.
            </p>
          </div>
        ) : (
          devices.map((dev) => {
            const nearest = tables.find(t => t.id === dev.config?.floor_table_id);
            const name = dev.device_name || dev.device_id;
            const currentMode = String(dev.display_mode || 'rotation').toLowerCase();
            const wallZone = dev.config?.wall_zone || '';
            return (
              <SatinPanel
                key={dev.device_id}
                depth="row"
                data-testid={`floor-remote-tv-${dev.device_id}`}
                className="rounded-xl border border-[#2A4560] p-3.5 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-bold text-[#FFFFFF] truncate">{name}</p>
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                        dev.is_online
                          ? 'bg-[#1054AE]/20 border-[#1054AE] text-[#F2F7FF]'
                          : 'bg-[#2A0A0A] border-[#EF4444]/60 text-[#EF4444]'
                      }`}>
                        {dev.is_online ? <Wifi className="w-3 h-3" aria-hidden="true" /> : <WifiOff className="w-3 h-3" aria-hidden="true" />}
                        {dev.is_online ? 'Online' : 'Offline'}
                      </span>
                      {wallZone && (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#132A42] border border-[#445E77] text-[#BDD0E2]">
                          {wallZone}
                        </span>
                      )}
                    </div>
                    {nearest && <p className="text-sm">Nearest Table · {nearest.table_number || nearest.number}</p>}
                    {dev.config?.location_note && <p className="text-sm text-[#BDD0E2] break-words">{dev.config.location_note}</p>}
                    <p className="text-[11px] text-[#9FB3C8] font-mono mt-0.5">{dev.device_id}</p>
                  </div>

                  {/* Quick Slide & Hardware Controls */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      disabled={Boolean(busyKey)}
                      data-testid={`remote-prev-${dev.device_id}`}
                      onClick={() => sendCommand(dev, { slide_step: -1 }, 'config', { slide_step: -1 }, `Previous Slide Sent To ${name}`)}
                      className="min-h-[44px] sm:min-h-[40px] px-2.5 text-xs font-bold inline-flex items-center gap-1"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                      Prev Slide
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      disabled={Boolean(busyKey)}
                      data-testid={`remote-next-${dev.device_id}`}
                      onClick={() => sendCommand(dev, { slide_step: 1 }, 'config', { slide_step: 1 }, `Next Slide Sent To ${name}`)}
                      className="min-h-[44px] sm:min-h-[40px] px-2.5 text-xs font-bold inline-flex items-center gap-1"
                    >
                      Next Slide
                      <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      disabled={Boolean(busyKey)}
                      data-testid={`remote-identify-${dev.device_id}`}
                      onClick={() => sendCommand(dev, { identify: true }, 'identify', { duration_ms: 8000 }, `Identify Flash Sent To ${name}`)}
                      className="min-h-[44px] sm:min-h-[40px] px-2.5 text-xs font-bold inline-flex items-center gap-1"
                    >
                      <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                      Identify TV
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      disabled={Boolean(busyKey)}
                      data-testid={`remote-reload-${dev.device_id}`}
                      onClick={() => sendCommand(dev, { force_reload: true }, 'force_reload', {}, `Force Reload Sent To ${name}`)}
                      className="min-h-[44px] sm:min-h-[40px] px-2.5 text-xs font-bold inline-flex items-center gap-1"
                    >
                      <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                      Force Reload
                    </SatinButton>
                  </div>
                </div>

                {/* Pin Screen Quick Chips */}
                <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#2A4560]">
                  <span className="text-[11px] font-semibold text-[#BDD0E2] mr-1">Pin Screen:</span>
                  {PIN_MODES.map((m) => (
                    <SatinChip
                      key={m.value}
                      selected={currentMode === m.value}
                      disabled={Boolean(busyKey)}
                      data-testid={`remote-pin-${dev.device_id}-${m.value}`}
                      onClick={() => sendCommand(
                        dev,
                        { display_mode: m.value },
                        'config',
                        { screen: m.value },
                        `${name} Pinned To ${m.label}`
                      )}
                      className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-bold"
                    >
                      {m.label}
                    </SatinChip>
                  ))}
                </div>
              </SatinPanel>
            );
          })
        )}
      </div>
    </SatinDialog>
  );
}
