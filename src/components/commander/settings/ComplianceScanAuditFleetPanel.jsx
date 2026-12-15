/**
 * ComplianceScanAuditFleetPanel - Unified Compliance Scan Audit Export & Hardware Fleet Board
 *
 * Mounted lazily in `ScannerHardwarePanel.jsx` (/commander/settings) and
 * `/commander/reports/staff-activity`:
 *  1. 1-Click Compliance & Security Scan Audit Export (CSV + Printable Report) covering
 *     all hardware/camera QR scans, blocked/revoked/self-excluded/card-sharing alerts.
 *  2. Room-Wide Multi-Station Hardware Fleet Board showing every paired tablet/kiosk/desk
 *     station, online status, and last heartbeat.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, CheckCircle2, Download, Monitor, Printer, RefreshCw, Shield, Wifi, WifiOff,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { downloadCsv, openPrintReport } from '../../../lib/commander/reportExport';
import { SCAN_TELEMETRY_EVENT_TYPES } from '../../../lib/commander/scanFeedback';
import { SatinButton } from '../shared/Satin';

const SCAN_EVENT_SET = new Set(SCAN_TELEMETRY_EVENT_TYPES);
const ONLINE_WINDOW_MS = 10 * 60 * 1000;

function formatTs(iso) {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export default function ComplianceScanAuditFleetPanel({ venueId }) {
  const [scanRows, setScanRows] = useState([]);
  const [securityAlerts, setSecurityAlerts] = useState([]);
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(false);

  const loadFleetAndAudit = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    try {
      const [actRes, callRes, devRes] = await Promise.all([
        commanderFetch(`/api/commander/activity?venue_id=${encodeURIComponent(venueId)}&limit=100`).catch(() => null),
        commanderFetch(`/api/commander/floor-calls?venue_id=${encodeURIComponent(venueId)}&reason=security&status=pending,acknowledged,en_route,resolved&limit=50`).catch(() => null),
        commanderFetch(`/api/commander/displays?venue_id=${encodeURIComponent(venueId)}`).catch(() => null),
      ]);
      const [actJson, callJson, devJson] = await Promise.all([
        actRes && actRes.ok ? readJson(actRes) : Promise.resolve(null),
        callRes && callRes.ok ? readJson(callRes) : Promise.resolve(null),
        devRes && devRes.ok ? readJson(devRes) : Promise.resolve(null),
      ]);
      const allAct = asArray(apiData(actJson).activities).length > 0
        ? asArray(apiData(actJson).activities)
        : asArray(apiData(actJson).events).length > 0
          ? asArray(apiData(actJson).events)
          : asArray(actJson?.data);
      setScanRows(allAct.filter((r) => SCAN_EVENT_SET.has(String(r?.event_type || ''))));

      const calls = asArray(apiData(callJson).floor_calls).length > 0
        ? asArray(apiData(callJson).floor_calls)
        : asArray(callJson?.data);
      setSecurityAlerts(calls.filter((c) => String(c?.description || '').includes('BLOCKED_SCAN')));

      const devs = asArray(apiData(devJson).displays).length > 0
        ? asArray(apiData(devJson).displays)
        : asArray(apiData(devJson).devices).length > 0
          ? asArray(apiData(devJson).devices)
          : asArray(devJson?.data);
      setDevices(devs);
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    loadFleetAndAudit();
  }, [loadFleetAndAudit]);

  const fleetSummary = useMemo(() => {
    const now = Date.now();
    return devices.map((d) => {
      const lastSeen = d?.last_seen_at || d?.last_heartbeat || d?.last_heartbeat_at || d?.updated_at || null;
      const online = Boolean(
        d?.is_online === true ||
        (lastSeen && now - new Date(lastSeen).getTime() <= ONLINE_WINDOW_MS)
      );
      return {
        id: d.id || d.device_id || d.name,
        name: d.device_name || d.name || d.device_type || 'Station',
        type: d.device_type || 'tablet',
        tableNumber: d.table_number ?? null,
        online,
        lastSeen,
      };
    });
  }, [devices]);

  const handleExportCsv = () => {
    const headers = ['Timestamp', 'Category', 'Event Type', 'Message', 'Detail', 'Table'];
    const rows = [
      ...securityAlerts.map((a) => [
        a.created_at || '',
        'SECURITY_ALERT',
        a.priority || 'high',
        a.description || '',
        a.called_by || '',
        a.table_number != null ? String(a.table_number) : '',
      ]),
      ...scanRows.map((r) => [
        r.created_at || '',
        'SCAN_TELEMETRY',
        r.event_type || '',
        r.message || '',
        r.detail || '',
        r.table_number != null ? String(r.table_number) : '',
      ]),
    ];
    const now = new Date();
    const dateStamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    downloadCsv({
      filename: `commander-compliance-scan-audit-${dateStamp}.csv`,
      headers,
      rows,
    });
  };

  const handlePrintAudit = () => {
    const tableRows = [
      ...securityAlerts.map((a) => [formatTs(a.created_at), 'SECURITY', a.description || '', a.called_by || '']),
      ...scanRows.slice(0, 60).map((r) => [formatTs(r.created_at), r.event_type || '', r.message || '', r.detail || '']),
    ];
    openPrintReport({
      title: 'Compliance & Security Scan Audit',
      subtitle: `${scanRows.length} Recent Scans · ${securityAlerts.length} Security Alerts`,
      sections: [
        {
          title: 'Compliance & Security Scan Audit',
          headers: ['Time', 'Type', 'Event', 'Station / Detail'],
          rows: tableRows.length > 0 ? tableRows : [['-', '-', 'No Scan Audit Entries Recorded', '-']],
        },
      ],
    });
  };

  if (!venueId) return null;

  return (
    <div
      data-testid="compliance-scan-audit-fleet-panel"
      className="mt-6 rounded-2xl border border-[#2A4560] bg-[#040D18] p-4 space-y-4 text-xs text-[#F2F7FF]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Shield className="w-4 h-4 text-[#F2F7FF]" />
          <h3 className="text-sm font-bold text-[#F2F7FF]">
            Compliance Scan Audit &amp; Multi-Station Hardware Fleet
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            onClick={loadFleetAndAudit}
            disabled={loading}
          >
            <RefreshCw className={`w-3.5 h-3.5 mr-1 inline ${loading ? 'animate-spin' : ''}`} /> Refresh
          </SatinButton>
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            onClick={handlePrintAudit}
            data-testid="compliance-scan-audit-print-btn"
          >
            <Printer className="w-3.5 h-3.5 mr-1 inline" /> Print Audit
          </SatinButton>
          <SatinButton
            type="button"
            variant="primary"
            size="sm"
            onClick={handleExportCsv}
            data-testid="compliance-scan-audit-csv-btn"
          >
            <Download className="w-3.5 h-3.5 mr-1 inline" /> Export Scan Audit CSV
          </SatinButton>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        <div className="rounded-xl border border-[#2A4560] bg-[#0A1829] p-3">
          <p className="text-[11px] text-[#9FB3C8]">Recorded QR &amp; ID Scans</p>
          <p className="text-lg font-extrabold text-[#F2F7FF] mt-0.5">{scanRows.length}</p>
        </div>
        <div className="rounded-xl border border-[#2A4560] bg-[#0A1829] p-3">
          <p className="text-[11px] text-[#9FB3C8]">Blocked / Anomaly Security Alerts</p>
          <p className={`text-lg font-extrabold mt-0.5 ${securityAlerts.length > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
            {securityAlerts.length}
          </p>
        </div>
        <div className="rounded-xl border border-[#2A4560] bg-[#0A1829] p-3">
          <p className="text-[11px] text-[#9FB3C8]">Active Room Stations Online</p>
          <p className="text-lg font-extrabold text-[#F2F7FF] mt-0.5">
            {fleetSummary.filter((s) => s.online).length} / {fleetSummary.length}
          </p>
        </div>
      </div>

      {/* Multi-Station Hardware Fleet Grid */}
      <div>
        <p className="text-[11px] font-bold uppercase tracking-wider text-[#BDD0E2] mb-2 flex items-center gap-1.5">
          <Monitor className="w-3.5 h-3.5" /> Room-Wide Hardware Fleet Board
        </p>
        {fleetSummary.length === 0 ? (
          <p className="text-[11px] text-[#9FB3C8]">No Paired Hardware Stations Registered For This Room Yet.</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {fleetSummary.slice(0, 12).map((st) => (
              <div
                key={st.id}
                className="rounded-xl border border-[#2A4560] bg-[#0A1829] px-3 py-2 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <p className="font-semibold text-[#F2F7FF] truncate">{st.name}</p>
                  <p className="text-[10px] text-[#9FB3C8]">
                    {st.type}{st.tableNumber ? ` · Table ${st.tableNumber}` : ''} · {formatTs(st.lastSeen)}
                  </p>
                </div>
                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  st.online ? 'bg-[#0C55C0]/25 text-[#F2F7FF]' : 'bg-[#EF4444]/15 text-[#EF4444]'
                }`}>
                  {st.online ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
                  {st.online ? 'Online' : 'Offline'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Latest Security Alerts Preview */}
      {securityAlerts.length > 0 && (
        <div className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 space-y-1.5">
          <p className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-[#EF4444]" />
            <span>Recent Security &amp; Card-Sharing Scan Alerts</span>
          </p>
          {securityAlerts.slice(0, 4).map((a) => (
            <p key={a.id} className="text-[11px] text-[#F2F7FF] truncate">
              {formatTs(a.created_at)} · {a.description}
            </p>
          ))}
        </div>
      )}
      {securityAlerts.length === 0 && (
        <p className="text-[11px] text-[#9FB3C8] flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 text-[#F2F7FF]" />
          <span>Zero Revoked, Self-Excluded, Or Dual-Station Card Sharing Alerts In Current Window.</span>
        </p>
      )}
    </div>
  );
}
