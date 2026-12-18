/**
 * DeskStationsPanel - Per-Desk Hardware Station Profiles & Scanner Health.
 *
 * Dynamically loaded (ssr: false) inside ScannerHardwarePanel, so it adds
 * nothing to Settings' first-load JS.
 *  - Managers add, edit and remove up to 12 desk stations (Front Desk 1,
 *    Cage, Kiosk...). Saved in desk_customization.desk_stations via
 *    PUT /api/commander/settings (owner/manager only on the server).
 *  - "This Computer Is:" picks the station for this computer and applies all
 *    of its printer, member-card and scanner settings in one step.
 *  - A Scanner Health card per station reads this computer's 100-scan log.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, Loader2, Monitor, Pencil, Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getStaffData } from '../../../lib/commander/clientAuth';
import { apiData, apiError, apiFailed, readJson } from '../../../lib/commander/apiShape';
import {
  CARD_COPIES_MAX,
  DEFAULT_STATION_PROFILE,
  DESK_STATION_CHANGE_EVENT,
  LAN_PORT_MAX,
  LAN_PORT_MIN,
  MAX_DESK_STATIONS,
  SCANNER_TELEMETRY_EVENT,
  UNASSIGNED_STATION_ID,
  applyStationProfileLocally,
  clearActiveDeskStation,
  clearScannerTelemetry,
  extractDeskStations,
  getActiveDeskStationId,
  normalizeDeskStations,
  readScannerTelemetryEvents,
  slugifyStationId,
  summarizeScannerTelemetry,
  validateDeskStations,
} from '../../../lib/commander/deskStationProfiles';

const MANAGER_ROLES = new Set(['owner', 'manager', 'admin']);

const ROLE_OPTIONS = [
  { value: 'front_desk', label: 'Front Desk' },
  { value: 'cage', label: 'Cage' },
  { value: 'kiosk', label: 'Kiosk' },
  { value: 'tournament', label: 'Tournament Desk' },
];
const SCANNER_OPTIONS = [
  { value: 'camera', label: 'Camera' },
  { value: 'eseek_m280', label: 'M280 Flatbed' },
  { value: 'usb_serial', label: 'USB Serial Scanner' },
  { value: 'hid_wedge', label: 'Keyboard Wedge Scanner' },
];
const PROTOCOL_OPTIONS = [
  { value: 'auto', label: 'Auto Detect' },
  { value: 'star-graphic', label: 'Star Graphic' },
  { value: 'escpos', label: 'ESC/POS' },
];
const FORMAT_OPTIONS = [
  { value: '80mm', label: '80mm Receipt' },
  { value: 'cr80', label: 'CR80 Card' },
];
const MODE_OPTIONS = [
  { value: 'auto', label: 'Auto' },
  { value: 'print_station', label: 'Print Station' },
  { value: 'browser', label: 'Browser Print' },
];
const THEME_OPTIONS = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'by_tier', label: 'By Tier' },
];
const DENSITY_OPTIONS = [
  { value: 'normal', label: 'Normal' },
  { value: 'crisp', label: 'Crisp' },
  { value: 'bold', label: 'Bold' },
];
const BAUD_OPTIONS = [9600, 19200, 38400, 57600, 115200];

function optionLabel(options, value) {
  const hit = options.find((o) => o.value === value);
  return hit ? hit.label : value;
}

function formatMs(ms) {
  if (ms === null || ms === undefined) return '-';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

function formatWhen(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function Field({ label, htmlFor, children }) {
  return (
    <label htmlFor={htmlFor} className="flex flex-col gap-1 text-xs font-semibold text-[#BDD0E2]">
      <span>{label}</span>
      {children}
    </label>
  );
}

function SelectField({ id, label, value, options, onChange, disabled }) {
  return (
    <Field label={label} htmlFor={id}>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="cmd-input h-11 px-3 text-sm"
      >
        {options.map((o) => (
          <option key={String(o.value)} value={o.value}>{o.label}</option>
        ))}
      </select>
    </Field>
  );
}

function ToggleField({ id, label, checked, onChange, disabled }) {
  return (
    <label htmlFor={id} className="flex items-center gap-2 min-h-[44px] text-xs font-semibold text-[#F2F7FF]">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="w-5 h-5 accent-[#2D53D3]"
      />
      <span>{label}</span>
    </label>
  );
}

export function StationHealthCard({ station, summary, onClear }) {
  const tone = summary.totalScans === 0
    ? 'text-[#BDD0E2]'
    : (summary.successRatePct >= 90 ? 'text-[#F2F7FF]' : 'text-[#EF4444]');
  return (
    <div data-testid={`station-health-${station.id}`} className="rounded-xl border border-[#2A4560] bg-[#040D18] p-4">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <Activity className="w-4 h-4 text-[#2D53D3] shrink-0" aria-hidden="true" />
          <h4 className="text-sm font-bold text-[#F2F7FF] truncate">{station.name}</h4>
        </div>
        {summary.totalScans > 0 && onClear && (
          <SatinButton type="button" variant="secondary" size="sm" onClick={onClear}>
            Clear Log
          </SatinButton>
        )}
      </div>
      {summary.totalScans === 0 ? (
        <p className="text-xs text-[#BDD0E2]">No Scans Recorded On This Computer Yet</p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg bg-[#132A42] p-2">
              <div className={`text-lg font-bold ${tone}`}>{summary.successRatePct}%</div>
              <div className="text-[11px] text-[#BDD0E2]">Success Rate</div>
            </div>
            <div className="rounded-lg bg-[#132A42] p-2">
              <div className="text-lg font-bold text-[#F2F7FF]">{formatMs(summary.avgCaptureMs)}</div>
              <div className="text-[11px] text-[#BDD0E2]">Avg Capture Time</div>
            </div>
            <div className="rounded-lg bg-[#132A42] p-2">
              <div className={`text-lg font-bold ${summary.hardwareErrorCount ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                {summary.hardwareErrorCount}
              </div>
              <div className="text-[11px] text-[#BDD0E2]">Hardware Errors</div>
            </div>
          </div>
          <p className="mt-2 text-[11px] text-[#BDD0E2]">
            {`${summary.successCount} Of ${summary.totalScans} Scans Read`}
            {' · '}
            {`Last Scan ${formatWhen(summary.lastScanAt)}`}
          </p>
          {summary.recentHardwareErrors.length > 0 && (
            <ul className="mt-2 space-y-1" aria-label="Recent Hardware Errors">
              {summary.recentHardwareErrors.map((ev, i) => (
                <li key={`${ev.ts}-${i}`} className="text-[11px] text-[#EF4444]">
                  {formatWhen(ev.ts)}
                  {' · '}
                  {optionLabel(SCANNER_OPTIONS, ev.scanner_type || '') || 'Scanner'}
                  {' · '}
                  {ev.error_code || 'Hardware Error'}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

export default function DeskStationsPanel({ canManageSettings }) {
  const [stations, setStations] = useState([]);
  const [savedStations, setSavedStations] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [activeId, setActiveId] = useState(null);
  const [events, setEvents] = useState([]);
  const [role, setRole] = useState('');

  const canManage = typeof canManageSettings === 'boolean' ? canManageSettings : MANAGER_ROLES.has(role);
  const isDirty = JSON.stringify(stations) !== JSON.stringify(savedStations);

  const refreshLocal = useCallback(() => {
    setActiveId(getActiveDeskStationId());
    setEvents(readScannerTelemetryEvents());
  }, []);

  useEffect(() => {
    setRole(String(getStaffData()?.role || '').toLowerCase());
    refreshLocal();
    const onChange = () => refreshLocal();
    window.addEventListener(SCANNER_TELEMETRY_EVENT, onChange);
    window.addEventListener(DESK_STATION_CHANGE_EVENT, onChange);
    window.addEventListener('storage', onChange);
    return () => {
      window.removeEventListener(SCANNER_TELEMETRY_EVENT, onChange);
      window.removeEventListener(DESK_STATION_CHANGE_EVENT, onChange);
      window.removeEventListener('storage', onChange);
    };
  }, [refreshLocal]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await commanderFetch('/api/commander/settings');
        const json = await readJson(res);
        if (cancelled) return;
        if (apiFailed(res, json)) {
          setLoadError(apiError(res, json, 'Could Not Load Desk Stations'));
          return;
        }
        const list = extractDeskStations(apiData(json));
        setStations(list);
        setSavedStations(list);
      } catch {
        if (!cancelled) setLoadError('Could Not Load Desk Stations');
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const activeStation = useMemo(
    () => savedStations.find((st) => st.id.toLowerCase() === String(activeId || '').toLowerCase()) || null,
    [savedStations, activeId],
  );

  const updateStation = useCallback((id, key, value) => {
    setFeedback(null);
    setStations((prev) => prev.map((st) => (st.id === id ? { ...st, [key]: value } : st)));
  }, []);

  const handleAdd = useCallback(() => {
    if (stations.length >= MAX_DESK_STATIONS) return;
    setFeedback(null);
    const names = new Set(stations.map((st) => st.name.toLowerCase()));
    let k = stations.length + 1;
    let name = `Front Desk ${k}`;
    while (names.has(name.toLowerCase())) { k += 1; name = `Front Desk ${k}`; }
    const id = slugifyStationId(name, stations.map((st) => st.id));
    setStations([...stations, { ...DEFAULT_STATION_PROFILE, id, name }]);
    setEditingId(id);
  }, [stations]);

  const handleRemove = useCallback((id) => {
    setFeedback(null);
    setStations((prev) => prev.filter((st) => st.id !== id));
    setEditingId((cur) => (cur === id ? null : cur));
  }, []);

  const handleReset = useCallback(() => {
    setStations(savedStations);
    setEditingId(null);
    setFeedback(null);
  }, [savedStations]);

  const handleSave = useCallback(async () => {
    if (!canManage || saving) return;
    const payload = stations.map((st) => ({
      ...st,
      name: String(st.name || '').trim(),
      lan_printer_ip: String(st.lan_printer_ip || '').trim(),
      lan_printer_port: Number(st.lan_printer_port),
      scanner_baud: Number(st.scanner_baud),
      card_copies: Number(st.card_copies),
    }));
    const err = validateDeskStations(payload);
    if (err) {
      setFeedback({ tone: 'error', text: err });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const res = await commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ desk_customization: { desk_stations: normalizeDeskStations(payload) } }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setFeedback({ tone: 'error', text: apiError(res, json, 'Could Not Save Desk Stations') });
        return;
      }
      const persisted = extractDeskStations(apiData(json));
      const list = persisted.length || payload.length === 0 ? persisted : normalizeDeskStations(payload);
      setStations(list);
      setSavedStations(list);
      setEditingId(null);
      // Re-apply this computer's station so edits to it take effect here at once.
      const mine = list.find((st) => st.id.toLowerCase() === String(getActiveDeskStationId() || '').toLowerCase());
      if (mine) applyStationProfileLocally(mine);
      refreshLocal();
      setFeedback({ tone: 'ok', text: 'Desk Stations Saved' });
    } catch {
      setFeedback({ tone: 'error', text: 'Network Error Saving Desk Stations' });
    } finally {
      setSaving(false);
    }
  }, [canManage, saving, stations, refreshLocal]);

  const handlePickStation = useCallback(async (id) => {
    if (!id) {
      clearActiveDeskStation();
      refreshLocal();
      setFeedback({ tone: 'ok', text: 'This Computer Is No Longer Assigned To A Station' });
      return;
    }
    const station = savedStations.find((st) => st.id === id);
    if (!station) return;
    const result = applyStationProfileLocally(station);
    refreshLocal();
    if (!result.applied) {
      setFeedback({ tone: 'error', text: 'Could Not Apply Station Settings On This Computer' });
      return;
    }
    // Push the new settings into hardware that is already connected.
    try {
      const printer = await import('../../../lib/commander/escposPrinter');
      printer.setPrinterProtocolOverride(result.profile.printer_protocol);
    } catch { /* printer module unavailable: saved setting applies on next connect */ }
    try {
      const flatbedMod = await import('@smarter-poker/commander-shared/lib/idscan/m280Flatbed.mjs');
      const { applyFlatbedAutoTrigger } = await import('../../../lib/commander/flatbedAutoTrigger');
      applyFlatbedAutoTrigger(flatbedMod.getSharedFlatbedScanner());
    } catch { /* no flatbed support in this browser */ }
    setFeedback({ tone: 'ok', text: `This Computer Is Now ${station.name}` });
  }, [savedStations, refreshLocal]);

  const healthRows = useMemo(() => {
    const rows = savedStations.map((st) => ({ station: st, summary: summarizeScannerTelemetry(events, st.id) }));
    const known = new Set(savedStations.map((st) => st.id));
    const unassigned = events.filter((e) => !known.has(String(e.station_id)));
    if (unassigned.length) {
      rows.push({
        station: { id: UNASSIGNED_STATION_ID, name: 'No Station Selected' },
        summary: summarizeScannerTelemetry(unassigned),
        clearIds: [...new Set(unassigned.map((e) => String(e.station_id)))],
      });
    }
    return rows;
  }, [savedStations, events]);

  const editing = stations.find((st) => st.id === editingId) || null;
  const disabled = !canManage || saving || !loaded;

  return (
    <section
      data-testid="desk-stations-panel"
      className="mb-5 rounded-xl border border-[#2A4560] bg-[#040D18] p-4"
      aria-labelledby="desk-stations-heading"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-2.5">
          <Monitor className="w-5 h-5 text-[#2D53D3]" aria-hidden="true" />
          <div>
            <h3 id="desk-stations-heading" className="text-sm font-bold text-[#F2F7FF]">Desk Stations</h3>
            <p className="text-xs text-[#BDD0E2]">
              Printer, Member Card And ID Scanner Settings For Each Desk. Pick A Station To Set Up This Computer In One Step.
            </p>
          </div>
        </div>
        {canManage && (
          <div className="flex flex-wrap items-center gap-2">
            {isDirty && (
              <SatinButton type="button" variant="secondary" size="sm" onClick={handleReset} disabled={saving}>
                <RotateCcw className="w-3.5 h-3.5 mr-1 inline" aria-hidden="true" />
                Reset
              </SatinButton>
            )}
            <SatinButton className="text-xs"
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleAdd}
              disabled={disabled || stations.length >= MAX_DESK_STATIONS}
              data-testid="desk-station-add"
            >
              <Plus className="w-3.5 h-3.5 mr-1 inline" aria-hidden="true" />
              Add Station
            </SatinButton>
            <SatinButton className="text-xs"
              type="button"
              variant="primary"
              size="sm"
              onClick={handleSave}
              disabled={disabled || !isDirty}
              data-testid="desk-station-save"
            >
              {saving
                ? <Loader2 className="w-3.5 h-3.5 mr-1 inline animate-spin" aria-hidden="true" />
                : <Save className="w-3.5 h-3.5 mr-1 inline" aria-hidden="true" />}
              {saving ? 'Saving...' : 'Save Stations'}
            </SatinButton>
          </div>
        )}
      </div>

      {feedback && (
        <div
          role="status"
          className={`mb-3 rounded-lg px-3 py-2 text-xs font-semibold ${
            feedback.tone === 'error' ? 'bg-[#2A0A0A] text-[#EF4444]' : 'bg-[#132A42] text-[#F2F7FF]'
          }`}
        >
          {feedback.text}
        </div>
      )}
      {loadError && <p className="mb-3 text-xs text-[#EF4444]">{loadError}</p>}

      {/* This Computer Is: */}
      <div className="mb-4 flex flex-wrap items-end gap-3 rounded-lg border border-[#2A4560] bg-[#0A1829] p-3">
        <Field label="This Computer Is:" htmlFor="desk-station-picker">
          <select
            id="desk-station-picker"
            data-testid="desk-station-picker"
            value={activeStation ? activeStation.id : ''}
            disabled={!loaded || savedStations.length === 0}
            onChange={(e) => handlePickStation(e.target.value)}
            className="cmd-input h-11 px-3 text-sm min-w-[220px]"
          >
            <option value="">Not Set</option>
            {savedStations.filter((st) => st.enabled !== false).map((st) => (
              <option key={st.id} value={st.id}>{st.name}</option>
            ))}
          </select>
        </Field>
        <p className="text-xs text-[#BDD0E2] max-w-md">
          {activeStation
            ? `${optionLabel(SCANNER_OPTIONS, activeStation.scanner_type)} · ${optionLabel(FORMAT_OPTIONS, activeStation.printer_format)} · ${optionLabel(PROTOCOL_OPTIONS, activeStation.printer_protocol)}`
            : (loaded && savedStations.length === 0
              ? 'No Desk Stations Yet. A Manager Can Add Them Here.'
              : 'Choose A Station To Apply Its Printer And Scanner Settings Here.')}
        </p>
      </div>

      {/* Station list */}
      {!loaded ? (
        <p className="text-xs text-[#BDD0E2]">Loading Desk Stations...</p>
      ) : (
        <ul className="grid grid-cols-1 md:grid-cols-2 gap-2 mb-4">
          {stations.map((st) => (
            <li
              key={st.id}
              data-testid={`desk-station-row-${st.id}`}
              className={`rounded-lg border p-3 flex items-center justify-between gap-2 ${
                st.id === editingId ? 'border-[#2D53D3] bg-[#132A42]' : 'border-[#2A4560] bg-[#0A1829]'
              }`}
            >
              <div className="min-w-0">
                <div className="text-sm font-semibold text-[#F2F7FF] truncate">
                  {st.name}
                  {activeStation && activeStation.id === st.id ? ' (This Computer)' : ''}
                </div>
                <div className="text-[11px] text-[#BDD0E2] truncate">
                  {`${optionLabel(ROLE_OPTIONS, st.role)} · ${optionLabel(SCANNER_OPTIONS, st.scanner_type)}${st.enabled === false ? ' · Off' : ''}`}
                </div>
              </div>
              {canManage && (
                <div className="flex items-center gap-1.5 shrink-0">
                  <SatinButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setEditingId(st.id === editingId ? null : st.id)}
                    aria-label={`Edit ${st.name}`}
                  >
                    <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                  </SatinButton>
                  <SatinButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => handleRemove(st.id)}
                    aria-label={`Remove ${st.name}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </SatinButton>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {/* Station editor */}
      {canManage && editing && (
        <div data-testid="desk-station-editor" className="mb-4 rounded-lg border border-[#2D53D3] bg-[#0A1829] p-3">
          <h4 className="text-sm font-bold text-[#F2F7FF] mb-3">{`Edit ${editing.name || 'Station'}`}</h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <Field label="Station Name" htmlFor="desk-station-name">
              <input
                id="desk-station-name"
                type="text"
                maxLength={64}
                value={editing.name}
                disabled={disabled}
                onChange={(e) => updateStation(editing.id, 'name', e.target.value)}
                className="cmd-input h-11 px-3 text-sm"
              />
            </Field>
            <SelectField id="desk-station-role" label="Desk Type" value={editing.role} options={ROLE_OPTIONS} disabled={disabled}
              onChange={(v) => updateStation(editing.id, 'role', v)} />
            <SelectField id="desk-station-scanner" label="ID Scanner" value={editing.scanner_type} options={SCANNER_OPTIONS} disabled={disabled}
              onChange={(v) => updateStation(editing.id, 'scanner_type', v)} />
            <SelectField id="desk-station-baud" label="Scanner Speed (Baud)" value={editing.scanner_baud}
              options={BAUD_OPTIONS.map((b) => ({ value: b, label: String(b) }))} disabled={disabled}
              onChange={(v) => updateStation(editing.id, 'scanner_baud', Number(v))} />
            <SelectField id="desk-station-protocol" label="Thermal Printer Type" value={editing.printer_protocol} options={PROTOCOL_OPTIONS} disabled={disabled}
              onChange={(v) => updateStation(editing.id, 'printer_protocol', v)} />
            <Field label="Network Printer IP (Optional)" htmlFor="desk-station-ip">
              <input
                id="desk-station-ip"
                type="text"
                inputMode="decimal"
                placeholder="192.168.1.50"
                value={editing.lan_printer_ip}
                disabled={disabled}
                onChange={(e) => updateStation(editing.id, 'lan_printer_ip', e.target.value)}
                className="cmd-input h-11 px-3 text-sm font-mono"
              />
            </Field>
            <Field label={`Network Printer Port (${LAN_PORT_MIN}-${LAN_PORT_MAX})`} htmlFor="desk-station-port">
              <input
                id="desk-station-port"
                type="number"
                min={LAN_PORT_MIN}
                max={LAN_PORT_MAX}
                value={editing.lan_printer_port}
                disabled={disabled}
                onChange={(e) => updateStation(editing.id, 'lan_printer_port', e.target.value)}
                className="cmd-input h-11 px-3 text-sm"
              />
            </Field>
            <SelectField id="desk-station-format" label="Member Card Format" value={editing.printer_format} options={FORMAT_OPTIONS} disabled={disabled}
              onChange={(v) => updateStation(editing.id, 'printer_format', v)} />
            <SelectField id="desk-station-mode" label="Member Card Print Mode" value={editing.printer_mode} options={MODE_OPTIONS} disabled={disabled}
              onChange={(v) => updateStation(editing.id, 'printer_mode', v)} />
            <SelectField id="desk-station-theme" label="Member Card Theme" value={editing.card_theme} options={THEME_OPTIONS} disabled={disabled}
              onChange={(v) => updateStation(editing.id, 'card_theme', v)} />
            <SelectField id="desk-station-density" label="Member Card Print Darkness" value={editing.card_density} options={DENSITY_OPTIONS} disabled={disabled}
              onChange={(v) => updateStation(editing.id, 'card_density', v)} />
            <SelectField id="desk-station-copies" label="Member Card Copies" value={editing.card_copies}
              options={Array.from({ length: CARD_COPIES_MAX }, (_, i) => ({ value: i + 1, label: String(i + 1) }))} disabled={disabled}
              onChange={(v) => updateStation(editing.id, 'card_copies', Number(v))} />
          </div>
          <div className="mt-3 flex flex-wrap gap-x-6">
            <ToggleField id="desk-station-handsfree" label="M280 Hands-Free Scanning" checked={editing.flatbed_auto_trigger !== false} disabled={disabled}
              onChange={(v) => updateStation(editing.id, 'flatbed_auto_trigger', v)} />
            <ToggleField id="desk-station-autoprint" label="Auto-Print Card On Enroll" checked={editing.auto_print_on_enroll !== false} disabled={disabled}
              onChange={(v) => updateStation(editing.id, 'auto_print_on_enroll', v)} />
            <ToggleField id="desk-station-enabled" label="Station On" checked={editing.enabled !== false} disabled={disabled}
              onChange={(v) => updateStation(editing.id, 'enabled', v)} />
          </div>
        </div>
      )}

      {/* Scanner Health */}
      <div>
        <h4 className="text-sm font-bold text-[#F2F7FF] mb-1">Scanner Health</h4>
        <p className="text-xs text-[#BDD0E2] mb-3">Last 100 ID Scans Recorded On This Computer, By Station</p>
        {healthRows.length === 0 ? (
          <p className="text-xs text-[#BDD0E2]">No Scans Recorded On This Computer Yet</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {healthRows.map((row) => (
              <StationHealthCard
                key={row.station.id}
                station={row.station}
                summary={row.summary}
                onClear={() => {
                  for (const id of (row.clearIds || [row.station.id])) clearScannerTelemetry(id);
                  refreshLocal();
                }}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
