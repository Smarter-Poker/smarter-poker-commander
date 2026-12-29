import { useState, useEffect, useCallback } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  Download,
  FileCode2,
  FileSpreadsheet,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

function formatUsd(val) {
  return `$${asNumber(val, 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function downloadBlobFile(content, filename, mimeType) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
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
}

/**
 * IRS Form 8027 / GITCA Dealer Toke Report & Dual-Custody IRS IRIS XML E-Filing Panel (P8-01)
 */
export default function IrsFilingAnd8027Panel({
  venueId,
  year,
  payerEin = '',
  onToast,
}) {
  const activeYear = Number(year) || new Date().getFullYear();

  // Form 8027 & GITCA state
  const [grossReceiptsInput, setGrossReceiptsInput] = useState('');
  const [gitcaRateInput, setGitcaRateInput] = useState('');
  const [report8027, setReport8027] = useState(null);
  const [loading8027, setLoading8027] = useState(false);
  const [error8027, setError8027] = useState('');
  const [downloading8027Csv, setDownloading8027Csv] = useState(false);

  // Dual-Custody IRS IRIS XML E-Filing state
  const [irisFormType, setIrisFormType] = useState('W-2G');
  const [irisEin, setIrisEin] = useState(payerEin || '');
  const [irisTcc, setIrisTcc] = useState('DG000');
  const [approverPin, setApproverPin] = useState('');
  const [secondStaffSession, setSecondStaffSession] = useState('');
  const [exportingIris, setExportingIris] = useState(false);
  const [irisError, setIrisError] = useState('');

  useEffect(() => {
    if (payerEin && !irisEin) setIrisEin(payerEin);
  }, [payerEin, irisEin]);

  const notify = useCallback((type, msg) => {
    if (typeof onToast === 'function') {
      onToast({ type, msg, text: msg });
    }
  }, [onToast]);

  const loadForm8027 = useCallback(async () => {
    if (!venueId) return;
    setLoading8027(true);
    setError8027('');
    try {
      const qs = new URLSearchParams({
        venue_id: String(venueId),
        year: String(activeYear),
        format: 'json',
      });
      const grossNum = Number(grossReceiptsInput);
      if (Number.isFinite(grossNum) && grossNum > 0) {
        qs.set('gross_receipts', String(grossNum));
      }
      const rateNum = Number(gitcaRateInput);
      if (Number.isFinite(rateNum) && rateNum > 0) {
        qs.set('gitca_rate', String(rateNum));
      }
      const res = await commanderFetch(`/api/commander/tax/form-8027?${qs.toString()}`);
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setReport8027(null);
        setError8027(apiError(res, json, 'IRS Form 8027 Report'));
        return;
      }
      setReport8027(asObject(apiData(json)));
    } catch {
      setReport8027(null);
      setError8027('Could Not Load IRS Form 8027 Report');
    } finally {
      setLoading8027(false);
    }
  }, [venueId, activeYear, grossReceiptsInput, gitcaRateInput]);

  useEffect(() => {
    loadForm8027();
  }, [loadForm8027]);

  const handleDownload8027Csv = async () => {
    if (!venueId || downloading8027Csv) return;
    setDownloading8027Csv(true);
    setError8027('');
    try {
      const qs = new URLSearchParams({
        venue_id: String(venueId),
        year: String(activeYear),
        format: 'csv',
      });
      const grossNum = Number(grossReceiptsInput);
      if (Number.isFinite(grossNum) && grossNum > 0) {
        qs.set('gross_receipts', String(grossNum));
      }
      const rateNum = Number(gitcaRateInput);
      if (Number.isFinite(rateNum) && rateNum > 0) {
        qs.set('gitca_rate', String(rateNum));
      }
      const res = await commanderFetch(`/api/commander/tax/form-8027?${qs.toString()}`);
      if (!res.ok) {
        const errJson = await readJson(res);
        const msg = apiError(res, errJson, 'Form 8027 CSV');
        setError8027(msg);
        notify('error', msg);
        return;
      }
      const csvText = await res.text();
      downloadBlobFile(
        `\uFEFF${csvText}`,
        `form-8027-gitca-${venueId}-${activeYear}.csv`,
        'text/csv;charset=utf-8;'
      );
      notify('success', `IRS Form 8027 And GITCA CSV Downloaded For ${activeYear}`);
    } catch {
      setError8027('Could Not Download Form 8027 CSV');
      notify('error', 'Could Not Download Form 8027 CSV');
    } finally {
      setDownloading8027Csv(false);
    }
  };

  const handleExportIrisXml = async (e) => {
    e.preventDefault();
    if (!venueId || exportingIris) return;
    setExportingIris(true);
    setIrisError('');
    try {
      const cleanPin = String(approverPin || '').replace(/\D+/g, '').slice(0, 6);
      const cleanSession = String(secondStaffSession || '').trim();
      const headers = {
        'Content-Type': 'application/json',
        ...(cleanPin ? { 'x-approver-pin': cleanPin } : {}),
        ...(cleanSession ? { 'x-second-staff-session': cleanSession } : {}),
      };
      const payload = {
        venue_id: Number(venueId),
        year: activeYear,
        form_type: irisFormType,
        ...(irisEin.trim() ? { payer_ein: irisEin.trim() } : {}),
        ...(irisTcc.trim() ? { tcc: irisTcc.trim() } : {}),
        ...(cleanPin ? { approver_pin: cleanPin } : {}),
        ...(cleanSession ? { second_staff_session: cleanSession } : {}),
      };
      const res = await commanderFetch('/api/commander/tax/iris-export', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const errJson = await readJson(res);
        const msg = typeof errJson?.error === 'string'
          ? errJson.error
          : (errJson?.error?.message || 'IRS IRIS XML Export Failed');
        setIrisError(msg);
        notify('error', msg);
        return;
      }
      const xmlText = await res.text();
      const filename = `irs-iris-${irisFormType.toLowerCase()}-${venueId}-${activeYear}.xml`;
      downloadBlobFile(xmlText, filename, 'application/xml;charset=utf-8;');
      setApproverPin('');
      notify('success', `IRS IRIS ${irisFormType} XML Downloaded For ${activeYear}`);
    } catch {
      setIrisError('Network Error Exporting IRS IRIS XML');
      notify('error', 'Network Error Exporting IRS IRIS XML');
    } finally {
      setExportingIris(false);
    }
  };

  const safeReport = asObject(report8027);
  const dealers = asArray(safeReport.dealers);
  const meetsSafeHarbor = safeReport.meetsEightPctSafeHarbor !== false;
  const shortfallUsd = asNumber(safeReport.allocationShortfallUsd, 0);

  return (
    <div data-testid="irs-filing-and-8027-panel" className="space-y-4">
      {/* Section 1: IRS Form 8027 & GITCA Dealer Toke Report */}
      <SatinPanel
        depth="raised"
        data-testid="form-8027-gitca-panel"
        className="p-4 space-y-4 bg-[#0D192E] border border-[#1E3A5F] rounded-xl"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-sm font-bold text-[#F2F7FF] flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
              IRS Form 8027 &amp; GITCA Dealer Toke Report
            </h2>
            <p className="text-xs text-[#BDD0E2]">
              Annual Dealer Toke-Pool Settlements, Rotation Hours, And 8 Percent Safe-Harbor Allocation Check For Tax Year {activeYear}.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              disabled={loading8027}
              onClick={loadForm8027}
              data-testid="refresh-form-8027-btn"
              className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
            >
              {loading8027 ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="w-4 h-4" aria-hidden="true" />
              )}
              Refresh Form 8027
            </SatinButton>
            <SatinButton
              type="button"
              variant="primary"
              size="sm"
              disabled={downloading8027Csv}
              onClick={handleDownload8027Csv}
              data-testid="download-form-8027-csv-btn"
              className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
            >
              {downloading8027Csv ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="w-4 h-4" aria-hidden="true" />
              )}
              Download Form 8027 CSV
            </SatinButton>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="text-xs text-[#BDD0E2] space-y-1">
            <span>Gross Food And Beverage / Room Receipts (USD)</span>
            <input
              type="number"
              min="0"
              step="0.01"
              value={grossReceiptsInput}
              onChange={(e) => setGrossReceiptsInput(e.target.value)}
              placeholder="0.00"
              aria-label="Gross Receipts USD"
              className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#285681] rounded-lg text-xs text-[#F2F7FF]"
            />
          </label>
          <label className="text-xs text-[#BDD0E2] space-y-1">
            <span>GITCA Tip Rate Per Hour (Optional USD)</span>
            <input
              type="number"
              min="0"
              step="0.01"
              value={gitcaRateInput}
              onChange={(e) => setGitcaRateInput(e.target.value)}
              placeholder="Use Reported Tokes"
              aria-label="GITCA Hourly Rate USD"
              className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#285681] rounded-lg text-xs text-[#F2F7FF]"
            />
          </label>
        </div>

        {error8027 && (
          <div role="alert" className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs font-semibold text-[#EF4444] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{error8027}</span>
          </div>
        )}

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <SatinPanel depth="inset" className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
            <div className="text-xs text-[#BDD0E2]">Gross Receipts</div>
            <div className="text-lg font-bold text-[#F2F7FF] mt-0.5">
              {formatUsd(safeReport.grossReceiptsUsd)}
            </div>
          </SatinPanel>
          <SatinPanel depth="inset" className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
            <div className="text-xs text-[#BDD0E2]">Total Reported Tokes</div>
            <div className="text-lg font-bold text-[#F2F7FF] mt-0.5">
              {formatUsd(safeReport.totalReportedTokesUsd)}
            </div>
          </SatinPanel>
          <SatinPanel depth="inset" className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
            <div className="text-xs text-[#BDD0E2]">8% Threshold Allocation Status</div>
            <div className={`text-sm font-bold mt-1 flex items-center gap-1.5 ${meetsSafeHarbor ? 'text-[#10B981]' : 'text-[#F59E0B]'}`}>
              {meetsSafeHarbor ? (
                <>
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Safe Harbor Met</span>
                </>
              ) : (
                <>
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{`Allocation Shortfall: ${formatUsd(shortfallUsd)}`}</span>
                </>
              )}
            </div>
          </SatinPanel>
          <SatinPanel depth="inset" className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
            <div className="text-xs text-[#BDD0E2]">Dealer Count</div>
            <div className="text-lg font-bold text-[#F2F7FF] mt-0.5">
              {asNumber(safeReport.dealerCount, dealers.length)}
            </div>
          </SatinPanel>
        </div>

        {dealers.length > 0 && (
          <div className="overflow-x-auto rounded-lg border border-[#1E3A5F] bg-[#040D18]">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#132A42] text-[#BDD0E2] uppercase">
                  <th className="p-2.5">Dealer</th>
                  <th className="p-2.5 text-right">Downs Dealt</th>
                  <th className="p-2.5 text-right">Hours Worked</th>
                  <th className="p-2.5 text-right">Pooled Tokes</th>
                  <th className="p-2.5 text-right">Declared Tips</th>
                  <th className="p-2.5 text-right">GITCA Allocated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E3A5F]">
                {dealers.slice(0, 10).map((d) => (
                  <tr key={d.dealerId} className="text-[#F2F7FF]">
                    <td className="p-2.5 font-semibold">{d.dealerName}</td>
                    <td className="p-2.5 text-right">{asNumber(d.downsDealt)}</td>
                    <td className="p-2.5 text-right">{asNumber(d.hoursWorked).toFixed(2)}</td>
                    <td className="p-2.5 text-right">{formatUsd(d.pooledTokesUsd)}</td>
                    <td className="p-2.5 text-right">{formatUsd(d.declaredTipsUsd)}</td>
                    <td className="p-2.5 text-right font-semibold">{formatUsd(d.gitcaAllocatedTokesUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SatinPanel>

      {/* Section 2: Dual-Custody IRS IRIS XML E-Filing Export */}
      <SatinPanel
        depth="raised"
        data-testid="iris-xml-export-panel"
        className="p-4 space-y-4 bg-[#0D192E] border border-[#1054AE] rounded-xl"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-sm font-bold text-[#F2F7FF] flex items-center gap-2">
              <FileCode2 className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
              Dual-Custody IRS IRIS XML E-Filing Export
            </h2>
            <p className="text-xs text-[#BDD0E2]">
              Two-Person Supervisor Co-Sign Required To Decrypt Taxpayer IDs And Generate Upload-Ready IRS IRIS XML Transmission Files.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <SatinChip
              selected={irisFormType === 'W-2G'}
              onClick={() => setIrisFormType('W-2G')}
              data-testid="iris-form-w2g-chip"
              className="min-h-[44px] px-3.5 text-xs font-bold"
            >
              Form W-2G
            </SatinChip>
            <SatinChip
              selected={irisFormType === '1099-MISC'}
              onClick={() => setIrisFormType('1099-MISC')}
              data-testid="iris-form-1099misc-chip"
              className="min-h-[44px] px-3.5 text-xs font-bold"
            >
              Form 1099-MISC
            </SatinChip>
          </div>
        </div>

        {irisError && (
          <div role="alert" data-testid="iris-xml-export-error" className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs font-semibold text-[#EF4444] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{irisError}</span>
          </div>
        )}

        <form onSubmit={handleExportIrisXml} className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
          <label className="text-xs text-[#BDD0E2] space-y-1">
            <span>Payer Federal EIN (Optional Override)</span>
            <input
              type="text"
              value={irisEin}
              onChange={(e) => setIrisEin(e.target.value)}
              placeholder="12-3456789"
              maxLength={12}
              aria-label="IRS IRIS Payer EIN"
              className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#285681] rounded-lg text-xs text-[#F2F7FF]"
            />
          </label>
          <label className="text-xs text-[#BDD0E2] space-y-1">
            <span>Transmitter Control Code (TCC)</span>
            <input
              type="text"
              value={irisTcc}
              onChange={(e) => setIrisTcc(e.target.value.toUpperCase())}
              placeholder="DG000"
              maxLength={10}
              aria-label="Transmitter Control Code"
              className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#285681] rounded-lg text-xs text-[#F2F7FF] font-mono"
            />
          </label>
          <label className="text-xs text-[#BDD0E2] space-y-1">
            <span>Second Approver Manager PIN</span>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              value={approverPin}
              onChange={(e) => setApproverPin(e.target.value.replace(/\D+/g, '').slice(0, 6))}
              placeholder="4-6 Digit Co-Sign PIN"
              aria-label="Second Approver Manager PIN"
              data-testid="iris-approver-pin-input"
              className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#285681] rounded-lg text-xs text-[#F2F7FF] font-mono"
            />
          </label>
          <SatinButton
            type="submit"
            variant="primary"
            disabled={exportingIris}
            data-testid="download-iris-xml-btn"
            className="min-h-[44px] px-4 py-2 text-xs font-bold flex items-center justify-center gap-1.5"
          >
            {exportingIris ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Lock className="w-4 h-4" aria-hidden="true" />
            )}
            {`Export IRS IRIS ${irisFormType} XML`}
          </SatinButton>
        </form>

        <details className="text-xs text-[#BDD0E2]">
          <summary className="cursor-pointer select-none font-semibold text-[#F2F7FF] inline-flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-[#0C55C0]" aria-hidden="true" />
            Co-Sign With Second Approver Session Token (Optional)
          </summary>
          <div className="mt-2">
            <input
              type="password"
              autoComplete="off"
              value={secondStaffSession}
              onChange={(e) => setSecondStaffSession(e.target.value)}
              placeholder="Second Manager Override Session Token"
              aria-label="Second Manager Session Token"
              className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#285681] rounded-lg text-xs text-[#F2F7FF] font-mono"
            />
          </div>
        </details>
      </SatinPanel>
    </div>
  );
}
