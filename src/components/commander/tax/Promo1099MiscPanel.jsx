import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileCheck2, FileSpreadsheet, Loader2, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { buildVenue1099MiscCsv } from '../../../lib/commander/promo1099MiscCsv';

function formatUsd(val) {
  return `$${asNumber(val, 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function Promo1099MiscPanel({
  venueId,
  year,
  report,
  payerName = '',
  payerEin = '',
  search = '',
  onToast,
  onRecorded,
}) {
  const [scope, setScope] = useState('reportable');
  const [exportingCsv, setExportingCsv] = useState(false);
  const [recordedTins, setRecordedTins] = useState({});
  const [activeRecipient, setActiveRecipient] = useState(null);
  const [tinInput, setTinInput] = useState('');
  const [savingTin, setSavingTin] = useState(false);
  const [tinError, setTinError] = useState('');

  const safeReport = asObject(report);
  const allRecipients = useMemo(
    () =>
      asArray(safeReport.recipients).map((rec) => {
        const localTin = rec?.recipient_key ? recordedTins[rec.recipient_key] : null;
        if (!localTin) return rec;
        return {
          ...rec,
          tin_on_file: true,
          tin_verification_status: 'verified_v1_encrypted',
          tin_last4: localTin.tin_last4 || rec.tin_last4 || null,
        };
      }),
    [safeReport.recipients, recordedTins],
  );
  const reportableCount = asNumber(safeReport.reportable_count, 0);
  const missingW9Count = useMemo(() => {
    if (allRecipients.length > 0) {
      return allRecipients.filter((r) => Boolean(r?.requires_1099_misc) && !r?.tin_on_file).length;
    }
    return asNumber(safeReport.missing_w9_count, 0);
  }, [allRecipients, safeReport.missing_w9_count]);
  const rgRedactedCount = asNumber(safeReport.rg_redacted_count, 0);
  const totalReportableUsd = asNumber(safeReport.total_reportable_usd, 0);

  const openRecordW9Dialog = (rec) => {
    setActiveRecipient(rec);
    setTinInput('');
    setTinError('');
    setSavingTin(false);
  };

  const closeRecordW9Dialog = () => {
    if (savingTin) return;
    setActiveRecipient(null);
    setTinInput('');
    setTinError('');
  };

  const handleSaveRecipientW9 = async (e) => {
    e.preventDefault();
    if (!activeRecipient || savingTin) return;
    const digits = String(tinInput || '').replace(/\D+/g, '').slice(0, 9);
    if (digits.length !== 9 || digits === '000000000') {
      setTinError('Enter A Valid 9-Digit W-9 SSN, ITIN, Or EIN');
      return;
    }
    setSavingTin(true);
    setTinError('');
    try {
      const targetYear = Number(year) || new Date().getFullYear();
      const res = await commanderFetch('/api/commander/tax/w9-tin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          year: targetYear,
          member_id: activeRecipient.member_id || null,
          player_id: activeRecipient.player_id || null,
          player_name: activeRecipient.player_name || 'Member',
          w9_tin: digits,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Could Not Save Encrypted W-9 Taxpayer ID');
        setTinError(msg);
        return;
      }
      const d = apiData(json);
      const last4 = d?.tin_last4 || digits.slice(-4);
      setRecordedTins((prev) => ({
        ...prev,
        [activeRecipient.recipient_key]: { tin_last4: last4 },
      }));
      if (typeof onToast === 'function') {
        onToast({
          type: 'success',
          msg: `Encrypted W-9 Recorded For ${activeRecipient.player_name} (***-**-${last4})`,
        });
      }
      if (typeof onRecorded === 'function') {
        onRecorded(d);
      }
      setActiveRecipient(null);
      setTinInput('');
    } catch {
      setTinError('Network Error Saving Encrypted W-9 Taxpayer ID');
    } finally {
      setSavingTin(false);
    }
  };

  const visibleRecipients = useMemo(() => {
    const q = String(search || '').trim().toLowerCase();
    const base = scope === 'all'
      ? allRecipients
      : allRecipients.filter((r) => Boolean(r?.requires_1099_misc));
    if (!q) return base;
    return base.filter((r) =>
      String(r?.player_name || '').toLowerCase().includes(q)
      || String(r?.member_number || '').toLowerCase().includes(q)
    );
  }, [allRecipients, scope, search]);

  const triggerBrowserCsvDownload = (csvText, targetYear) => {
    const blob = new Blob([`\uFEFF${csvText}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `irs-1099-misc-promos-${targetYear}.csv`;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }, 1000);
  };

  const handleExport1099MiscCsv = async () => {
    if (exportingCsv) return;
    const targetYear = Number(year) || new Date().getFullYear();
    setExportingCsv(true);
    try {
      if (venueId) {
        const params = new URLSearchParams({
          venue_id: String(venueId),
          year: String(targetYear),
          format: '1099-misc-csv',
        });
        const res = await commanderFetch(`/api/commander/tax/w2g?${params.toString()}`);
        if (res.ok) {
          const text = await res.text();
          triggerBrowserCsvDownload(text, targetYear);
          if (typeof onToast === 'function') {
            onToast({ type: 'success', msg: `Form 1099-MISC Promotional CSV Exported For ${targetYear}` });
          }
          return;
        }
        const errJson = await readJson(res);
        const errMsg = typeof errJson?.error?.message === 'string'
          ? errJson.error.message
          : 'Could Not Export Form 1099-MISC CSV From Server';
        if (typeof onToast === 'function') onToast({ type: 'error', msg: errMsg });
        return;
      }

      const fallbackCsv = buildVenue1099MiscCsv({
        year: targetYear,
        payerName,
        payerEin,
        recipients: allRecipients,
      });
      triggerBrowserCsvDownload(fallbackCsv, targetYear);
      if (typeof onToast === 'function') {
        onToast({ type: 'success', msg: `Form 1099-MISC Promotional CSV Exported For ${targetYear}` });
      }
    } catch {
      if (typeof onToast === 'function') {
        onToast({ type: 'error', msg: 'Could Not Download Form 1099-MISC CSV' });
      }
    } finally {
      setExportingCsv(false);
    }
  };

  return (
    <SatinPanel
      depth="raised"
      data-testid="promo-1099-misc-panel"
      className="p-4 space-y-4 bg-[#0D192E] border border-[#1E3A5F] rounded-xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h2 className="text-sm font-bold text-[#F2F7FF] flex items-center gap-2">
            <FileSpreadsheet className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
            1099-MISC Cumulative Promotional Winnings (600 USD Or More YTD)
          </h2>
          <p className="text-xs text-[#BDD0E2]">
            Deduplicated Calendar-Year High Hands, Splash Pots, Bad Beats, Hot Seats, Drawings, Mystery Draws, And Zero-Buy-In Freerolls With Pre-Payout Encrypted W-9 Verification.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SatinChip
            selected={scope === 'reportable'}
            onClick={() => setScope('reportable')}
            className="min-h-[44px] px-3.5 text-xs font-semibold"
          >
            {`Reportable 600 USD Plus (${reportableCount})`}
          </SatinChip>
          <SatinChip
            selected={scope === 'all'}
            onClick={() => setScope('all')}
            className="min-h-[44px] px-3.5 text-xs font-semibold"
          >
            {`All Promotional Winners (${allRecipients.length})`}
          </SatinChip>
          <SatinButton
            variant="primary"
            size="sm"
            disabled={exportingCsv}
            onClick={handleExport1099MiscCsv}
            data-testid="export-1099-misc-csv-btn"
            className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
          >
            {exportingCsv ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="w-4 h-4" aria-hidden="true" />
            )}
            Export 1099-MISC CSV
          </SatinButton>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <SatinPanel depth="inset" className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
          <div className="text-xs text-[#BDD0E2]">1099-MISC Recipients</div>
          <div className="text-lg font-bold text-[#F2F7FF] mt-0.5">{reportableCount}</div>
        </SatinPanel>
        <SatinPanel depth="inset" className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
          <div className="text-xs text-[#BDD0E2]">Missing Encrypted W-9</div>
          <div className={`text-lg font-bold mt-0.5 ${missingW9Count > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
            {missingW9Count}
          </div>
        </SatinPanel>
        <SatinPanel depth="inset" className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
          <div className="text-xs text-[#BDD0E2]">Reportable Box 3 Total</div>
          <div className="text-lg font-bold text-[#F2F7FF] mt-0.5">{formatUsd(totalReportableUsd)}</div>
        </SatinPanel>
        <SatinPanel depth="inset" className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
          <div className="text-xs text-[#BDD0E2]">RG Marketing Redacted</div>
          <div className="text-lg font-bold text-[#F2F7FF] mt-0.5">{rgRedactedCount}</div>
        </SatinPanel>
      </div>

      {visibleRecipients.length === 0 ? (
        <SatinPanel depth="inset" className="p-5 text-center text-xs text-[#BDD0E2] bg-[#040D18] border border-[#1E3A5F] rounded-lg">
          {scope === 'reportable'
            ? 'Zero Members Have Reached 600.00 USD In Cumulative Promotional Winnings For This Calendar Year.'
            : 'No Promotional Payouts Recorded For This Calendar Year.'}
        </SatinPanel>
      ) : (
        <div className="space-y-2">
          {visibleRecipients.map((rec) => {
            const bk = asObject(rec.breakdown);
            const hasTin = Boolean(rec.tin_on_file);
            return (
              <SatinPanel
                key={rec.recipient_key}
                depth="row"
                data-testid="promo-1099-recipient-row"
                className="p-3.5 rounded-xl bg-[#040D18] border border-[#1E3A5F] space-y-2 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-sm text-[#F2F7FF]">{rec.player_name}</span>
                    {rec.member_number && (
                      <span className="px-2 py-0.5 rounded bg-[#102238] border border-[#1E3A5F] text-[#BDD0E2] font-mono">
                        #{rec.member_number}
                      </span>
                    )}
                    {hasTin ? (
                      <span
                        data-testid="w9-status-verified"
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#0C55C0] text-[#F2F7FF] font-bold"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Verified v1: Encrypted{rec.tin_last4 ? ` (***-**-${rec.tin_last4})` : ''}
                      </span>
                    ) : (
                      <>
                        <span
                          data-testid="w9-status-missing"
                          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444] text-[#EF4444] font-bold"
                        >
                          <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                          Missing W-9
                        </span>
                        {(rec.member_id || rec.player_id) && (
                          <SatinButton
                            type="button"
                            variant="secondary"
                            size="sm"
                            data-testid="record-w9-tin-btn"
                            onClick={() => openRecordW9Dialog(rec)}
                            className="min-h-[44px] px-3 text-xs font-bold inline-flex items-center gap-1.5"
                          >
                            <FileCheck2 className="w-3.5 h-3.5" aria-hidden="true" />
                            Record W-9 TIN
                          </SatinButton>
                        )}
                      </>
                    )}
                    {rec.rg_self_excluded && (
                      <span
                        data-testid="rg-marketing-redacted-badge"
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#102238] border border-[#1E3A5F] text-[#BDD0E2] font-semibold"
                      >
                        <ShieldAlert className="w-3.5 h-3.5 text-[#EF4444]" aria-hidden="true" />
                        RG Marketing Redacted
                      </span>
                    )}
                  </div>
                  <div className="text-right">
                    <div className="font-bold text-sm text-[#F2F7FF]">{formatUsd(rec.ytd_usd)} YTD</div>
                    <div className="text-[#BDD0E2]">
                      {rec.payout_count} Payout{rec.payout_count === 1 ? '' : 's'}
                      {rec.requires_1099_misc ? ' / 1099-MISC Required' : ' / Below 600 USD Threshold'}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-[#BDD0E2]">
                  {asNumber(bk.high_hand_cents) > 0 && (
                    <span>High Hands: <strong className="text-[#F2F7FF]">{formatUsd(bk.high_hand_usd)}</strong></span>
                  )}
                  {asNumber(bk.splash_pot_cents) > 0 && (
                    <span>Splash Pots: <strong className="text-[#F2F7FF]">{formatUsd(bk.splash_pot_usd)}</strong></span>
                  )}
                  {asNumber(bk.bad_beat_cents) > 0 && (
                    <span>Bad Beats: <strong className="text-[#F2F7FF]">{formatUsd(bk.bad_beat_usd)}</strong></span>
                  )}
                  {asNumber(bk.hot_seat_cents) > 0 && (
                    <span>Hot Seats: <strong className="text-[#F2F7FF]">{formatUsd(bk.hot_seat_usd)}</strong></span>
                  )}
                  {asNumber(bk.drawing_cents) > 0 && (
                    <span>Drawings: <strong className="text-[#F2F7FF]">{formatUsd(bk.drawing_usd)}</strong></span>
                  )}
                  {asNumber(bk.mystery_draw_cents) > 0 && (
                    <span>Mystery Draws: <strong className="text-[#F2F7FF]">{formatUsd(bk.mystery_draw_usd)}</strong></span>
                  )}
                  {asNumber(bk.freeroll_cents) > 0 && (
                    <span>Freerolls: <strong className="text-[#F2F7FF]">{formatUsd(bk.freeroll_usd)}</strong></span>
                  )}
                  {asNumber(bk.other_promo_cents) > 0 && (
                    <span>Other Promotions: <strong className="text-[#F2F7FF]">{formatUsd(bk.other_promo_usd)}</strong></span>
                  )}
                  {!rec.rg_self_excluded && (rec.contact_email || rec.contact_phone) && (
                    <span className="ml-auto inline-flex items-center gap-1 text-[#BDD0E2]">
                      <ShieldCheck className="w-3.5 h-3.5 text-[#0C55C0]" aria-hidden="true" />
                      Tax Contact Verified
                    </span>
                  )}
                </div>
              </SatinPanel>
            );
          })}
        </div>
      )}

      {activeRecipient && (
        <SatinDialog
          id="promo-1099-record-w9-tin"
          open={Boolean(activeRecipient)}
          onDismiss={savingTin ? undefined : closeRecordW9Dialog}
          labelledBy="promo-1099-record-w9-title"
          sheetClassName="w-full max-w-md p-5 space-y-4"
        >
          <div className="flex items-start justify-between gap-3 border-b border-[#2A4560] pb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-xl bg-[#1054AE]/20 border border-[#0C55C0] flex items-center justify-center shrink-0">
                <FileCheck2 className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
              </div>
              <div>
                <h3 id="promo-1099-record-w9-title" className="text-base font-bold text-[#F2F7FF]">
                  Record Encrypted Form W-9 TIN
                </h3>
                <p className="text-xs text-[#BDD0E2]">
                  {`${activeRecipient.player_name} (${formatUsd(activeRecipient.ytd_usd)} YTD)`}
                </p>
              </div>
            </div>
            <SatinButton
              type="button"
              variant="ghost"
              size="sm"
              onClick={closeRecordW9Dialog}
              disabled={savingTin}
              aria-label="Close Record W-9 Dialog"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </SatinButton>
          </div>

          <p className="text-xs text-[#BDD0E2]">
            Enter The Verified 9-Digit SSN, ITIN, Or EIN From The Signed Form W-9. Encrypted Server-Side With AES-256-GCM (v1:) For Year-End IRS FIRE Export.
          </p>

          {tinError && (
            <div
              role="alert"
              data-testid="promo-1099-record-w9-error"
              className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs font-semibold text-[#FCA5A5] flex items-center gap-2"
            >
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{tinError}</span>
            </div>
          )}

          <form className="space-y-4" onSubmit={handleSaveRecipientW9}>
            <div>
              <label htmlFor="promo-1099-w9-digits" className="block text-xs font-semibold text-[#BDD0E2] mb-1.5">
                9-Digit Taxpayer Identification Number
              </label>
              <input
                id="promo-1099-w9-digits"
                data-testid="promo-1099-w9-digits"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={11}
                value={tinInput}
                onChange={(e) => setTinInput(e.target.value.replace(/\D+/g, '').slice(0, 9))}
                placeholder="Enter 9-Digit SSN Or EIN"
                autoFocus
                className="cmd-input w-full min-h-[44px] px-3 text-center tracking-[0.25em] text-base font-mono"
              />
            </div>

            <div className="flex gap-3">
              <SatinButton
                type="button"
                variant="secondary"
                onClick={closeRecordW9Dialog}
                disabled={savingTin}
                className="flex-1 min-h-[44px] text-sm font-semibold"
              >
                Cancel
              </SatinButton>
              <SatinButton
                type="submit"
                variant="primary"
                disabled={savingTin || tinInput.replace(/\D+/g, '').length !== 9}
                data-testid="promo-1099-w9-save-btn"
                className="flex-1 min-h-[44px] text-sm font-bold flex items-center justify-center gap-2"
              >
                {savingTin ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <FileCheck2 className="w-4 h-4" aria-hidden="true" />
                )}
                Save Encrypted W-9
              </SatinButton>
            </div>
          </form>
        </SatinDialog>
      )}
    </SatinPanel>
  );
}
