/**
 * System Security, First-Party Telemetry, Device Kill-Switch & Regulatory ZIP Panel
 * Lazy-loaded inside /commander/system-info via next/dynamic({ ssr: false }).
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Activity, Shield, Smartphone, Lock, Unlock, Download, RefreshCw, Plus, Loader2, CheckCircle2, AlertTriangle,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getPerfSnapshot, clearPerfSnapshot } from '../../../lib/commander/perfTelemetry';
import { useBusinessToday } from '../../../hooks/useVenueTimeZone';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';

/**
 * The packet URL. With no date chosen the route picks the venue's current
 * business day (its zone and rollover hour) (r3 sweep 2026-12-11): the panel
 * used to send this device's Chicago calendar date, so after midnight in a
 * late-rollover room, or in another zone, it asked for the wrong day.
 */
export function regulatoryPacketUrl(chosenDate) {
  const date = typeof chosenDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(chosenDate) ? chosenDate : '';
  return `/api/commander/exports/regulatory-packet?${date ? `date=${encodeURIComponent(date)}&` : ''}format=zip`;
}

export default function SystemSecurityOpsPanel() {
  const [perf, setPerf] = useState({ vitals: {}, slowApis: [], updatedAt: null });
  const [devices, setDevices] = useState([]);
  const [loadingDevices, setLoadingDevices] = useState(true);
  const [newDeviceName, setNewDeviceName] = useState('');
  const [newDeviceType, setNewDeviceType] = useState('tablet');
  const [busyId, setBusyId] = useState('');
  // '' until a manager picks a day: the route then answers for the venue's
  // current business day. The input shows the venue's date meanwhile.
  const [packetDate, setPacketDate] = useState('');
  const venueToday = useBusinessToday();
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [notice, setNotice] = useState(null);
  const devicesSeqRef = useRef(0);

  const refreshPerf = useCallback(() => {
    setPerf(getPerfSnapshot());
  }, []);

  const fetchDevices = useCallback(async (signal = undefined) => {
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    const seq = ++devicesSeqRef.current;
    const isCurrent = () => !validSignal?.aborted && seq === devicesSeqRef.current;
    setLoadingDevices(true);
    try {
      const res = await commanderFetch('/api/commander/devices/revoke', validSignal ? { signal: validSignal } : {});
      const json = await readJson(res);
      if (!isCurrent()) return;
      if (res.ok && json?.success) {
        setDevices(asArray(apiData(json).devices));
      }
    } catch (err) {
      if (err?.name === 'AbortError' || !isCurrent()) return;
      // non-fatal
    } finally {
      if (isCurrent()) setLoadingDevices(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    refreshPerf();
    fetchDevices(controller.signal);
    return () => controller.abort();
  }, [refreshPerf, fetchDevices]);

  const handleRegisterDevice = async (e) => {
    e.preventDefault();
    if (!newDeviceName.trim()) return;
    setBusyId('register');
    setNotice(null);
    try {
      const res = await commanderFetch('/api/commander/devices/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'register',
          device_name: newDeviceName.trim(),
          device_type: newDeviceType,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        setNotice({ type: 'error', text: json?.error?.message || 'Could Not Register Device' });
        return;
      }
      setDevices(asArray(apiData(json).devices));
      setNewDeviceName('');
      setNotice({ type: 'success', text: 'Floor Device Registered In Revocable Registry' });
    } catch {
      setNotice({ type: 'error', text: 'Connection Error Registering Device' });
    } finally {
      setBusyId('');
    }
  };

  const handleToggleRevoke = async (device) => {
    const isRevoked = device.status === 'revoked';
    setBusyId(device.device_id);
    setNotice(null);
    try {
      const res = await commanderFetch('/api/commander/devices/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: isRevoked ? 'restore' : 'revoke',
          device_id: device.device_id,
          reason: isRevoked ? undefined : 'Manager Remote Kill Switch Activated',
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        setNotice({ type: 'error', text: json?.error?.message || 'Could Not Update Device State' });
        return;
      }
      setDevices(asArray(apiData(json).devices));
      setNotice({
        type: 'success',
        text: isRevoked
          ? `Restored ${device.device_name}`
          : `Remote Kill Switch Activated For ${device.device_name}`,
      });
    } catch {
      setNotice({ type: 'error', text: 'Connection Error Updating Device' });
    } finally {
      setBusyId('');
    }
  };

  const handleDownloadRegulatoryZip = async () => {
    setDownloadingZip(true);
    setNotice(null);
    try {
      const res = await commanderFetch(regulatoryPacketUrl(packetDate));
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setNotice({ type: 'error', text: json?.error?.message || 'Failed To Generate Regulatory Packet' });
        return;
      }
      const digest = res.headers.get('X-Packet-SHA256') || '';
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const packetDay = res.headers.get('X-Packet-Business-Date') || packetDate || venueToday || 'today';
      a.download = `commander-regulatory-packet-${packetDay}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setNotice({
        type: 'success',
        text: digest
          ? `Regulatory Packet Downloaded · SHA-256 ${digest.slice(0, 14)}...`
          : 'Regulatory Packet Downloaded (PII Masked)',
      });
    } catch {
      setNotice({ type: 'error', text: 'Failed To Download Regulatory Packet' });
    } finally {
      setDownloadingZip(false);
    }
  };

  const vitals = perf?.vitals || {};

  return (
    <div className="space-y-4">
      {notice && (
        <div
          className={`rounded-xl px-4 py-3 text-sm font-medium border flex items-center gap-2 ${
            notice.type === 'success'
              ? 'bg-[#0C55C0]/15 border-[#1054AE]/50 text-[#F2F7FF]'
              : 'bg-[#2A0A0A] border-red-500/50 text-red-400'
          }`}
        >
          {notice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {/* 1. First-Party Web Vitals & Slow-API Telemetry */}
      <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
        <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-[#1054AE]/10 rounded-lg flex items-center justify-center">
              <Activity className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
            </div>
            <div>
              <h2 className="font-semibold text-white">First-Party Performance Telemetry</h2>
              <p className="text-xs text-[#BDD0E2]">Browser Web Vitals &amp; Slow-API Ring Buffer (Zero External SDKs)</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={refreshPerf}
              className="min-h-11 px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-white hover:border-[#1054AE] inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" /> Refresh
            </button>
            <button
              type="button"
              onClick={() => setPerf(clearPerfSnapshot())}
              className="min-h-11 px-3 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-[#BDD0E2] hover:text-white"
            >
              Clear
            </button>
          </div>
        </div>
        <div className="p-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: 'LCP', value: vitals.lcpMs != null ? `${vitals.lcpMs} ms` : 'Pending' },
            { label: 'CLS', value: vitals.cls != null ? String(vitals.cls) : 'Pending' },
            { label: 'TTFB', value: vitals.ttfbMs != null ? `${vitals.ttfbMs} ms` : 'Pending' },
            { label: 'Slow APIs (>500ms)', value: String((perf?.slowApis || []).length) },
          ].map((metric) => (
            <div key={metric.label} className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3">
              <div className="text-xs text-[#BDD0E2]">{metric.label}</div>
              <div className="text-base font-bold text-white mt-1 font-mono">{metric.value}</div>
            </div>
          ))}
        </div>
      </section>

      {/* 2. Daily Regulatory & Audit Packet Bundle (ZIP) */}
      <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
        <div className="p-4 border-b border-[#445E77] flex items-center gap-3">
          <div className="w-10 h-10 bg-[#0C55C0]/10 rounded-lg flex items-center justify-center">
            <Shield className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          </div>
          <div>
            <h2 className="font-semibold text-white">Daily Regulatory &amp; Audit Packet (ZIP)</h2>
            <p className="text-xs text-[#BDD0E2]">
              EOD Close, Title 31 MTL/CTR, Cage Vault/Markers, Incidents &amp; SHA-256 Verification Manifest (PII Masked)
            </p>
          </div>
        </div>
        <div className="p-4 flex flex-wrap items-center gap-3">
          <input
            type="date"
            value={packetDate || venueToday || ''}
            onChange={(e) => setPacketDate(e.target.value)}
            aria-label="Regulatory Packet Business Date"
            className="px-3 py-2 rounded-xl bg-[#040D18] border border-[#445E77] text-sm text-white"
          />
          <button
            type="button"
            disabled={downloadingZip}
            onClick={handleDownloadRegulatoryZip}
            className="px-4 py-2 rounded-xl bg-[#0C55C0] hover:bg-[#1054AE] text-white text-sm font-bold inline-flex items-center gap-2 disabled:opacity-50"
          >
            {downloadingZip ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="w-4 h-4" aria-hidden="true" />
            )}
            Download Regulatory Packet (.zip)
          </button>
        </div>
      </section>

      {/* 3. Revocable Floor-Device Registry & Lost-Tablet Remote Kill Switch */}
      <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
        <div className="p-4 border-b border-[#445E77] flex items-center gap-3">
          <div className="w-10 h-10 bg-[#EF4444]/10 rounded-lg flex items-center justify-center">
            <Smartphone className="w-5 h-5 text-[#EF4444]" aria-hidden="true" />
          </div>
          <div>
            <h2 className="font-semibold text-white">Floor-Device Registry &amp; Remote Kill Switch</h2>
            <p className="text-xs text-[#BDD0E2]">
              Register Floor iPads/Kiosks And Remotely Revoke A Lost Device Without Rotating Room PINs
            </p>
          </div>
        </div>
        <div className="p-4 space-y-3">
          <form onSubmit={handleRegisterDevice} className="flex flex-wrap gap-2">
            <input
              type="text"
              value={newDeviceName}
              onChange={(e) => setNewDeviceName(e.target.value)}
              placeholder="e.g. Table 4 Dealer iPad"
              className="flex-1 min-w-[180px] px-3 py-2 rounded-xl bg-[#040D18] border border-[#445E77] text-sm text-white placeholder-[#7F97B0]"
            />
            <select
              value={newDeviceType}
              onChange={(e) => setNewDeviceType(e.target.value)}
              aria-label="Device Type"
              className="px-3 py-2 rounded-xl bg-[#040D18] border border-[#445E77] text-sm text-white"
            >
              <option value="tablet">Table Tablet</option>
              <option value="kiosk">Lobby Kiosk</option>
              <option value="brush_ipad">Floor iPad</option>
              <option value="cage_terminal">Cage Terminal</option>
            </select>
            <button
              type="submit"
              disabled={busyId === 'register' || !newDeviceName.trim()}
              className="px-4 py-2 rounded-xl bg-[#132A42] border border-[#1054AE]/60 text-white text-sm font-bold hover:bg-[#1C3D5E] inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Plus className="w-4 h-4" aria-hidden="true" /> Register Device
            </button>
          </form>

          {loadingDevices ? (
            <div className="text-xs text-[#BDD0E2] py-2">Loading Registered Devices...</div>
          ) : devices.length === 0 ? (
            <div className="text-xs text-[#BDD0E2] py-2">No Floor Devices Registered Yet.</div>
          ) : (
            <div className="divide-y divide-[#2A4560] border border-[#2A4560] rounded-xl overflow-hidden">
              {devices.map((dev) => {
                const revoked = dev.status === 'revoked';
                return (
                  <div key={dev.device_id} className="p-3 bg-[#040D18] flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-white truncate">{dev.device_name}</span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-xs font-bold uppercase ${
                            revoked
                              ? 'bg-[#EF4444]/20 text-[#FCA5A5]'
                              : 'bg-[#0C55C0]/20 text-[#F2F7FF]'
                          }`}
                        >
                          {revoked ? 'Revoked' : 'Active'}
                        </span>
                      </div>
                      <p className="text-xs text-[#BDD0E2] font-mono">
                        {dev.device_id} · {dev.device_type}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busyId === dev.device_id}
                      onClick={() => handleToggleRevoke(dev)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50 ${
                        revoked
                          ? 'bg-[#0C55C0]/20 border border-[#1054AE]/60 text-[#F2F7FF]'
                          : 'bg-[#EF4444]/20 border border-[#EF4444]/60 text-[#FCA5A5]'
                      }`}
                    >
                      {revoked ? (
                        <>
                          <Unlock className="w-3.5 h-3.5" aria-hidden="true" /> Restore
                        </>
                      ) : (
                        <>
                          <Lock className="w-3.5 h-3.5" aria-hidden="true" /> Remote Lock
                        </>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
