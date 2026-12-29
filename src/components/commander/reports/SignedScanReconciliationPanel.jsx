/**
 * SignedScanReconciliationPanel
 * End-Of-Shift Signed Scan Reconciliation Report UI (JSON, Signed CSV, Printable PDF).
 * Calls GET /api/commander/reports/scan-reconciliation.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Printer, RefreshCw, ShieldCheck } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { openPrintReport } from '../../../lib/commander/reportExport';

export default function SignedScanReconciliationPanel({ venueId }) {
  const [hours, setHours] = useState(12);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState(null);
  const reqSeqRef = useRef(0);

  const loadReport = useCallback(async (windowHours = hours, signal = undefined) => {
    const seq = ++reqSeqRef.current;
    const isCurrent = () => !signal?.aborted && seq === reqSeqRef.current;
    setLoading(true);
    setError('');
    try {
      const to = new Date();
      const from = new Date(to.getTime() - windowHours * 60 * 60 * 1000);
      const qs = new URLSearchParams({
        from: from.toISOString(),
        to: to.toISOString(),
        ...(venueId ? { venue_id: String(venueId) } : {}),
      });
      const res = await commanderFetch(
        `/api/commander/reports/scan-reconciliation?${qs.toString()}`,
        signal ? { signal } : {}
      );
      const json = await res.json().catch(() => null);
      if (!isCurrent()) return;
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Could Not Load Signed Scan Reconciliation');
        setError(msg);
        return;
      }
      setReport(json.data || null);
    } catch (err) {
      if (err?.name === 'AbortError' || !isCurrent()) return;
      setError('Network Error Loading Signed Scan Reconciliation');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [hours, venueId]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadReport(hours, ctrl.signal);
    return () => ctrl.abort();
  }, [hours, loadReport]);

  const handleDownloadCsv = async () => {
    if (!report) return;
    setError('');
    const qs = new URLSearchParams({
      from: report.shift_from,
      to: report.shift_to,
      format: 'csv',
      ...(venueId ? { venue_id: String(venueId) } : {}),
    });
    try {
      const res = await commanderFetch(`/api/commander/reports/scan-reconciliation?${qs.toString()}`);
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Could Not Download Signed Scan Reconciliation CSV');
        setError(msg);
        return;
      }
      const csv = await res.text();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `signed-scan-reconciliation-${String(report.shift_from || '').slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError('Network Error Downloading Signed Scan Reconciliation CSV');
    }
  };

  const handlePrintPdf = () => {
    if (!report) return;
    openPrintReport({
      title: 'End-Of-Shift Signed Scan Reconciliation',
      subtitle: `Shift Window: ${new Date(report.shift_from).toLocaleString()} - ${new Date(report.shift_to).toLocaleString()}`,
      sections: [
        {
          title: 'Cryptographic Witness',
          headers: ['Field', 'Value'],
          rows: [
            ['Signed By', `${report.signed_by?.name || 'Staff'} (${report.signed_by?.role || 'staff'})`],
            ['Key ID (Kid)', report.witness?.kid || 'k1'],
            ['SHA-256 Digest', report.witness?.sha256 || ''],
            ['HMAC-SHA256 Signature', report.witness?.signature || ''],
          ],
        },
        {
          title: 'Scan Category Totals',
          headers: ['Category', 'Count'],
          rows: (report.categories || []).map((c) => [c.label, String(c.count)]),
        },
        {
          title: 'Active Stations',
          headers: ['Station', 'Scans'],
          rows: (report.stations || []).map((s) => [s.station, `${s.count} Scans`]),
        },
      ],
    });
  };

  return (
    <div
      data-testid="signed-scan-reconciliation-panel"
      className="rounded-2xl border border-[#2A4560] bg-[#0D1E31] p-5 text-[#F2F7FF]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#1054AE]/25 border border-[#1054AE] flex items-center justify-center">
            <ShieldCheck className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div>
            <h3 className="text-base font-bold text-[#F2F7FF]">End-Of-Shift Signed Scan Reconciliation</h3>
            <p className="text-xs text-[#9FB3C8]">
              Cryptographically Signed Shift Scan Totals With SHA-256 Witness &amp; CSV/PDF Export.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Reconciliation Shift Window"
            value={hours}
            onChange={(e) => setHours(Number(e.target.value))}
            className="h-9 rounded-lg border border-[#2A4560] bg-[#0A1829] px-3 text-xs font-semibold text-[#F2F7FF]"
          >
            <option value={8}>Last 8 Hours</option>
            <option value={12}>Last 12 Hours</option>
            <option value={24}>Last 24 Hours</option>
          </select>
          <SatinButton type="button" variant="secondary" size="sm" onClick={() => loadReport(hours)} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 mr-1 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </SatinButton>
          <SatinButton type="button" variant="secondary" size="sm" onClick={handleDownloadCsv} disabled={!report}>
            <Download className="w-3.5 h-3.5 mr-1" />
            Signed CSV
          </SatinButton>
          <SatinButton type="button" variant="primary" size="sm" onClick={handlePrintPdf} disabled={!report}>
            <Printer className="w-3.5 h-3.5 mr-1" />
            Print / PDF
          </SatinButton>
        </div>
      </div>

      {error && (
        <p className="mt-3 rounded-lg border border-[#EF4444]/50 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#EF4444]">
          {error}
        </p>
      )}

      {report && (
        <div className="mt-4 grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {(report.categories || []).map((cat) => (
              <div key={cat.key} className="rounded-xl border border-[#2A4560] bg-[#0A1829] p-3">
                <p className="text-[11px] font-semibold text-[#9FB3C8] truncate">{cat.label}</p>
                <p className="text-xl font-extrabold text-[#F2F7FF] mt-1">{cat.count}</p>
              </div>
            ))}
          </div>

          <div className="rounded-xl border border-[#1054AE]/60 bg-[#0A1829] p-3.5 flex flex-col justify-between">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#BDD0E2]">
                HMAC-SHA256 Witness (Kid: {report.witness?.kid || 'k1'})
              </p>
              <p className="text-[11px] font-mono text-[#BDD0E2] break-all mt-1.5">
                SHA256: {String(report.witness?.sha256 || '').slice(0, 32)}...
              </p>
              <p className="text-[11px] font-mono text-[#9FB3C8] break-all mt-1">
                SIG: {String(report.witness?.signature || '').slice(0, 28)}...
              </p>
            </div>
            {report.witness?.qr_data_url && (
              <div className="mt-3 flex items-center gap-3">
                <img
                  src={report.witness.qr_data_url}
                  alt="Signed Reconciliation Witness QR"
                  className="w-20 h-20 rounded-lg bg-white p-1"
                />
                <div className="text-[11px] text-[#9FB3C8] space-y-0.5">
                  <p className="font-semibold text-[#F2F7FF]">{report.total_events} Total Events</p>
                  <p>{report.security_alerts_count} Security Alerts</p>
                  <p>Signed: {report.signed_by?.name || 'Staff'}</p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
