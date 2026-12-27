import { useState, useEffect } from 'react';
import { Download, Loader2, Users } from 'lucide-react';
import { SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { readJson, apiError } from '../../../lib/commander/apiShape';

const PAYROLL_FORMATS = [
  { key: 'gusto', label: 'Gusto CSV' },
  { key: 'adp', label: 'ADP Run CSV' },
  { key: 'paychex', label: 'Paychex Flex CSV' },
  { key: 'json', label: 'Payroll JSON' },
];

function computeDefaultStartDate(endDateKey) {
  if (!endDateKey || !/^\d{4}-\d{2}-\d{2}$/.test(endDateKey)) return '';
  const dt = new Date(`${endDateKey}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return endDateKey;
  dt.setUTCDate(dt.getUTCDate() - 13);
  return dt.toISOString().slice(0, 10);
}

export default function DealerPayrollExportCard({ venueId, businessToday, onMessage }) {
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [payrollFormat, setPayrollFormat] = useState('gusto');
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    const fallbackToday = businessToday || new Date().toISOString().slice(0, 10);
    setEndDate((prev) => prev || fallbackToday);
    setStartDate((prev) => prev || computeDefaultStartDate(fallbackToday));
  }, [businessToday]);

  const handleDownloadPayroll = async () => {
    if (!venueId || downloading) return;
    if (!startDate || !endDate || startDate > endDate) {
      onMessage?.({ type: 'error', text: 'Select A Valid Payroll Start Date And End Date' });
      return;
    }
    setDownloading(true);
    try {
      const qs = new URLSearchParams({
        venue_id: String(venueId),
        start_date: startDate,
        end_date: endDate,
        format: payrollFormat,
      });
      const res = await commanderFetch(`/api/commander/exports/payroll?${qs.toString()}`);
      if (!res.ok) {
        const json = await readJson(res);
        onMessage?.({
          type: 'error',
          text: apiError(res, json, 'Dealer & Dual-Rate Payroll Export'),
        });
        return;
      }

      const isJson = payrollFormat === 'json';
      const content = await res.text();
      const mime = isJson ? 'application/json;charset=utf-8;' : 'text/csv;charset=utf-8;';
      const ext = isJson ? 'json' : 'csv';
      const filename = `commander-payroll-${payrollFormat}-${venueId}-${startDate}_to_${endDate}.${ext}`;

      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => {
        try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      }, 1000);

      onMessage?.({
        type: 'success',
        text: 'Dealer & Dual-Rate Payroll Export Downloaded',
      });
    } catch {
      onMessage?.({
        type: 'error',
        text: 'Could Not Download Dealer & Dual-Rate Payroll Export',
      });
    } finally {
      setDownloading(false);
    }
  };

  return (
    <SatinPanel
      depth="raised"
      data-testid="dealer-dual-rate-payroll-export-card"
      className="p-4 rounded-2xl space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-base font-extrabold text-[#F2F7FF] flex items-center gap-2">
            <Users className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            Dealer &amp; Dual-Rate Payroll Export (Gusto / ADP / Paychex)
          </h2>
          <p className="text-xs text-[#BDD0E2]">
            Aggregates Time-Clock Hours, Verified Dealer Downs Dealt, Dual-Rate Floor Wages, And Settled Toke Allocations With Formula-Safe CSV Sanitization.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="space-y-1 text-xs text-[#BDD0E2]">
          <span>Pay Period Start Date</span>
          <input
            type="date"
            value={startDate}
            max={endDate || undefined}
            onChange={(e) => setStartDate(e.target.value)}
            aria-label="Pay Period Start Date"
            className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none"
          />
        </label>
        <label className="space-y-1 text-xs text-[#BDD0E2]">
          <span>Pay Period End Date</span>
          <input
            type="date"
            value={endDate}
            min={startDate || undefined}
            onChange={(e) => setEndDate(e.target.value)}
            aria-label="Pay Period End Date"
            className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Payroll Provider Format">
          {PAYROLL_FORMATS.map((fmt) => (
            <SatinChip
              key={fmt.key}
              selected={payrollFormat === fmt.key}
              onClick={() => setPayrollFormat(fmt.key)}
              className="min-h-[44px] px-3.5 text-xs font-semibold"
            >
              {fmt.label}
            </SatinChip>
          ))}
        </div>

        <SatinButton
          variant="primary"
          size="sm"
          disabled={downloading}
          onClick={handleDownloadPayroll}
          data-testid="download-dealer-payroll-btn"
          className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-2"
        >
          {downloading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
          {downloading ? 'Building Payroll Export...' : 'Download Payroll Export'}
        </SatinButton>
      </div>
    </SatinPanel>
  );
}
