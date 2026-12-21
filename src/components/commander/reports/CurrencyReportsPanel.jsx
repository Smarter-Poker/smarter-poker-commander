/**
 * Currency Reports (FinCEN Title 31) for Close Day and Daily Summary.
 *
 * Reads GET /api/commander/reports/title31 for the business day's per-player
 * CTR / MTL / Structuring Review flags, and GET /api/commander/reports/ctr-filings
 * for every CTR not yet filed (overdue ones first). A manager records the
 * FinCEN BSA ID of a filed report here (POST ctr-filings).
 *
 * A failed or malformed read shows Unavailable, never a zero. A CTR due blocks
 * nothing on Close Day; it is listed so it cannot be forgotten.
 */
import { useState, useEffect, useCallback } from 'react';
import { Landmark, Loader2, Download, AlertTriangle } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, apiError, asArray, readJson } from '../../../lib/commander/apiShape';
import { formatDateKey } from '../../../lib/commander/businessDate';
import { SatinButton } from '../shared/Satin';

function fmtMoney(v) {
  const n = Number(v);
  const safe = Number.isFinite(n) ? n : 0;
  return '$' + safe.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtDay(key) {
  try { return formatDateKey(key, { month: 'short', day: 'numeric', year: 'numeric' }) || key; } catch { return key; }
}

const isCount = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** Read the Title 31 day payload; null when it is not a real report. */
export function readTitle31Day(json) {
  const d = apiData(json);
  if (!isCount(d.ctr_count) || !isCount(d.mtl_count) || !isCount(d.structuring_count) || !Array.isArray(d.players)) return null;
  return {
    businessDate: typeof d.business_date === 'string' ? d.business_date : '',
    ctr: d.ctr_count,
    mtl: d.mtl_count,
    structuring: d.structuring_count,
    players: asArray(d.players),
    trackingOk: d.ctr_tracking?.ok !== false,
  };
}

/** Read the open CTR list; null when it is not a real list. */
export function readCtrFilings(json) {
  const d = apiData(json);
  if (!Array.isArray(d.filings) || !isCount(d.overdue_count)) return null;
  const filings = asArray(d.filings).filter((f) => f && f.id && f.status !== 'filed')
    .sort((a, b) => (a.status === 'overdue' ? 0 : 1) - (b.status === 'overdue' ? 0 : 1) || String(a.due_date).localeCompare(String(b.due_date)));
  const warning = isCount(d.warning_count)
    ? d.warning_count
    : filings.filter((f) => f.escalation_status === 'warning_day_12').length;
  return { filings, overdue: d.overdue_count, warning, open: filings.length };
}

export function currencyReportsDetail(day, open) {
  if (!day) return 'Unavailable';
  const parts = [
    `${day.ctr} CTR`,
    `${day.mtl} MTL`,
    `${day.structuring} Structuring ${day.structuring === 1 ? 'Review' : 'Reviews'}`,
  ];
  if (open) {
    if (open.overdue > 0) parts.push(`${open.overdue} Overdue CTR`);
    else if (open.warning > 0) parts.push(`${open.warning} Day 12 Warning CTR`);
    else parts.push(`${open.open} Open CTR`);
  } else {
    parts.push('CTR Filings Unavailable');
  }
  return parts.join(', ');
}

function FilingRow({ filing, venueId, onFiled }) {
  const [editing, setEditing] = useState(false);
  const [bsaId, setBsaId] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const overdue = filing.status === 'overdue' || filing.escalation_status === 'overdue_day_15';
  const warningDay12 = !overdue && filing.escalation_status === 'warning_day_12';
  const inputId = `ctr-bsa-${filing.id}`;
  const notesId = `ctr-notes-${filing.id}`;

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const res = await commanderFetch('/api/commander/reports/ctr-filings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, id: filing.id, bsa_id: bsaId.trim(), notes: notes.trim() }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setError(apiError(res, json, 'Record Filing'));
        return;
      }
      setEditing(false);
      onFiled();
    } catch {
      setError('Could Not Record The Filing. Try Again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-ctr-filing={filing.status}
      data-ctr-escalation={filing.escalation_status || (overdue ? 'overdue_day_15' : 'on_track')}
      className={`px-3 py-2.5 rounded-lg border ${
        overdue
          ? 'bg-[#EF4444]/10 border-[#EF4444]/35'
          : warningDay12
            ? 'bg-[#1054AE]/10 border-[#1054AE]/40'
            : 'bg-[#040D18] border-[#445E77]/60'
      }`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <p className="text-sm font-semibold text-white truncate">{filing.player_name}</p>
            {overdue && (
              <span className="text-xs px-2 py-0.5 rounded border font-semibold bg-[#EF4444]/15 text-[#EF4444] border-[#EF4444]/40">
                Day 15 Overdue
              </span>
            )}
            {warningDay12 && (
              <span className="text-xs px-2 py-0.5 rounded border font-semibold bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/40">
                Day 12 Warning
              </span>
            )}
          </div>
          <p className="text-xs text-[#BDD0E2]">
            Business Day {fmtDay(filing.business_date)} - In {fmtMoney(filing.total_cash_in)} / Out {fmtMoney(filing.total_cash_out)}
          </p>
          <p className={`text-xs font-semibold ${overdue ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
            {overdue
              ? `Overdue Since ${fmtDay(filing.due_date)}`
              : warningDay12 && typeof filing.days_until_due === 'number'
                ? (filing.days_until_due === 0 ? `Due Today (${fmtDay(filing.due_date)})` : `Due ${fmtDay(filing.due_date)} (${filing.days_until_due} Days Left)`)
                : `Due ${fmtDay(filing.due_date)}`}
          </p>
        </div>
        {!editing && (
          <SatinButton
            variant="primary"
            size="sm"
            onClick={() => setEditing(true)}
            className="min-h-[44px] px-3 py-1.5 text-xs font-semibold flex-shrink-0"
          >
            Record Filing
          </SatinButton>
        )}
      </div>
      {editing && (
        <div className="mt-2 space-y-2">
          <div>
            <label htmlFor={inputId} className="block text-xs font-semibold text-[#BDD0E2] mb-1">BSA ID</label>
            <input
              id={inputId}
              value={bsaId}
              onChange={(e) => setBsaId(e.target.value)}
              maxLength={40}
              inputMode="numeric"
              placeholder="BSA ID From FinCEN"
              className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-white"
            />
          </div>
          <div>
            <label htmlFor={notesId} className="block text-xs font-semibold text-[#BDD0E2] mb-1">Notes (Optional)</label>
            <input
              id={notesId}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              maxLength={1000}
              className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-white"
            />
          </div>
          {error && <p role="alert" className="text-xs font-semibold text-[#EF4444]">{error}</p>}
          <div className="flex gap-2">
            <SatinButton
              variant="primary"
              size="sm"
              onClick={save}
              disabled={saving || !bsaId.trim()}
              className="min-h-[44px] px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Save Filing
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => { setEditing(false); setError(''); }}
              className="min-h-[44px] px-3 py-1.5 text-xs font-semibold"
            >
              Cancel
            </SatinButton>
          </div>
        </div>
      )}
    </div>
  );
}

function FlagChip({ children, tone }) {
  const tones = {
    ctr: 'bg-[#EF4444]/15 text-[#EF4444] border-[#EF4444]/40',
    mtl: 'bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/40',
    review: 'bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/40',
  };
  return <span className={`text-xs px-2 py-0.5 rounded border font-semibold ${tones[tone]}`}>{children}</span>;
}

export default function CurrencyReportsPanel({ venueId, date = 'today', variant = 'checklist', refreshKey = 0 }) {
  const [loading, setLoading] = useState(true);
  const [day, setDay] = useState(null);
  const [open, setOpen] = useState(null);
  const [reload, setReload] = useState(0);
  const [exportingFormat, setExportingFormat] = useState('');
  const [escalating, setEscalating] = useState(false);
  const [actionNotice, setActionNotice] = useState('');
  const [actionError, setActionError] = useState('');

  const load = useCallback(async (signal) => {
    if (!venueId) return;
    const opts = signal ? { signal } : {};
    try {
      const [dayRes, openRes] = await Promise.all([
        commanderFetch(`/api/commander/reports/title31?venue_id=${encodeURIComponent(venueId)}&date=${encodeURIComponent(date || 'today')}`, opts)
          .catch((err) => { if (err?.name === 'AbortError') throw err; return null; }),
        commanderFetch(`/api/commander/reports/ctr-filings?venue_id=${encodeURIComponent(venueId)}&status=open`, opts)
          .catch((err) => { if (err?.name === 'AbortError') throw err; return null; }),
      ]);
      if (signal?.aborted) return;
      const [dayJson, openJson] = await Promise.all([
        dayRes ? readJson(dayRes) : null,
        openRes ? readJson(openRes) : null,
      ]);
      if (signal?.aborted) return;
      setDay(dayRes && !apiFailed(dayRes, dayJson) ? readTitle31Day(dayJson) : null);
      setOpen(openRes && !apiFailed(openRes, openJson) ? readCtrFilings(openJson) : null);
      setLoading(false);
    } catch (err) {
      if (err?.name === 'AbortError') return;
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, date]);

  // A new day or venue shows Loading; a refresh of the same day keeps what is
  // on screen until the new answer arrives.
  useEffect(() => { setLoading(true); }, [venueId, date]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).catch((err) => {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      setLoading(false);
    });
    return () => controller.abort();
  }, [load, refreshKey, reload]);

  const refresh = () => setReload((n) => n + 1);
  const filings = open ? open.filings : [];
  const hasEscalations = Boolean(open && (open.overdue > 0 || open.warning > 0));
  const attention = !day || !open || day.ctr > 0 || day.structuring > 0 || filings.length > 0;

  const handleFincenExport = async (fmt) => {
    if (!venueId || exportingFormat) return;
    setExportingFormat(fmt);
    setActionNotice('');
    setActionError('');
    try {
      const res = await commanderFetch(
        `/api/commander/reports/ctr-filings?venue_id=${encodeURIComponent(venueId)}&status=open&format=${encodeURIComponent(fmt)}`
      );
      if (!res.ok) {
        const errJson = await readJson(res).catch(() => null);
        setActionError(apiError(res, errJson, 'FinCEN Batch Export'));
        return;
      }
      const text = await res.text();
      const isXml = fmt === 'fincen-xml';
      const blob = new Blob([isXml ? text : `\uFEFF${text}`], {
        type: isXml ? 'application/xml;charset=utf-8;' : 'text/csv;charset=utf-8;',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = isXml ? 'fincen-ctr-batch.xml' : 'fincen-ctr-batch.csv';
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
      setActionNotice(isXml ? 'FinCEN CTR XML Exported' : 'FinCEN CTR CSV Exported');
    } catch {
      setActionError('Could Not Export FinCEN CTR Batch');
    } finally {
      setExportingFormat('');
    }
  };

  const handleEscalateOverdue = async () => {
    if (!venueId || escalating) return;
    setEscalating(true);
    setActionNotice('');
    setActionError('');
    try {
      const res = await commanderFetch('/api/commander/reports/ctr-filings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, action: 'escalate_overdue' }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setActionError(apiError(res, json, 'CTR Escalation Alerts'));
        return;
      }
      const d = apiData(json);
      const created = Number(d.escalated_count) || 0;
      setActionNotice(created > 0 ? 'CTR Escalation Alerts Logged' : 'CTR Escalation Alerts Already Logged');
    } catch {
      setActionError('Could Not Log CTR Escalation Alerts');
    } finally {
      setEscalating(false);
    }
  };

  if (variant === 'checklist') {
    return (
      <div data-currency-reports={loading ? 'loading' : (day ? 'ready' : 'unavailable')} className="space-y-2">
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border ${
            !attention ? 'bg-[#0A1829] border-[#445E77]' : 'bg-[#1054AE]/10 border-[#1054AE]/35'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <Landmark className={`w-5 h-5 flex-shrink-0 ${!attention ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`} />
            <div className="min-w-0">
              <p className={`text-sm font-semibold ${!attention ? 'text-white' : 'text-[#F2F7FF]'}`}>Currency Reports</p>
              <p className="text-xs text-[#BDD0E2]">{loading ? 'Loading...' : currencyReportsDetail(day, open)}</p>
            </div>
          </div>
        </div>
        {!loading && filings.length > 0 && (
          <div className="space-y-2 pl-2" aria-label="CTR Filings Not Yet Recorded">
            <div className="flex flex-wrap items-center gap-2">
              <SatinButton
                variant="secondary"
                size="sm"
                className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                disabled={Boolean(exportingFormat)}
                onClick={() => handleFincenExport('fincen-csv')}
              >
                {exportingFormat === 'fincen-csv' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                FinCEN CSV
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                disabled={Boolean(exportingFormat)}
                onClick={() => handleFincenExport('fincen-xml')}
              >
                {exportingFormat === 'fincen-xml' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                FinCEN XML
              </SatinButton>
              {hasEscalations && (
                <SatinButton
                  variant="danger"
                  size="sm"
                  className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                  disabled={escalating}
                  onClick={handleEscalateOverdue}
                >
                  {escalating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <AlertTriangle className="w-3.5 h-3.5" />}
                  Log Escalation Alerts
                </SatinButton>
              )}
            </div>
            {actionNotice && <p role="status" className="text-xs font-semibold text-[#F2F7FF]">{actionNotice}</p>}
            {actionError && <p role="alert" className="text-xs font-semibold text-[#EF4444]">{actionError}</p>}
            {filings.slice(0, 10).map((f) => (
              <FilingRow key={f.id} filing={f} venueId={venueId} onFiled={refresh} />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <section
      data-currency-reports={loading ? 'loading' : (day ? 'ready' : 'unavailable')}
      className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4 space-y-3"
      aria-labelledby="currency-reports-heading"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="currency-reports-heading" className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider flex items-center gap-1.5">
          <Landmark className="w-4 h-4 text-[#F2F7FF]" /> Currency Reports (Title 31)
        </h2>
        {loading && <Loader2 className="w-4 h-4 text-[#F2F7FF] animate-spin" />}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {[
          ['CTR Required', day?.ctr],
          ['MTL Entries', day?.mtl],
          ['Structuring Reviews', day?.structuring],
        ].map(([label, value]) => (
          <div key={label} data-currency-count={label} className="flex flex-wrap items-center justify-between gap-2 sm:block bg-[#040D18] rounded-lg p-3 border border-[#445E77]/60">
            <p className="text-xs text-[#BDD0E2] mb-1">{label}</p>
            <p className="text-lg font-bold text-white">{loading ? '...' : (day ? value : 'Unavailable')}</p>
          </div>
        ))}
      </div>
      {!loading && day && !day.trackingOk && (
        <p className="text-xs font-semibold text-[#F2F7FF]">CTR Tracking Unavailable. The Flags Above Are Current.</p>
      )}
      {!loading && day && day.players.length > 0 && (
        <div className="space-y-1.5">
          {day.players.map((p) => (
            <div key={p.player_key} className="flex items-center justify-between gap-3 bg-[#040D18] rounded-lg px-3 py-2">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white truncate">{p.player_name}</p>
                <p className="text-xs text-[#93A9C0]">Cash In {fmtMoney(p.cash_in)} / Cash Out {fmtMoney(p.cash_out)}</p>
              </div>
              <div className="flex flex-wrap gap-1 justify-end">
                {p.ctr && <FlagChip tone="ctr">CTR</FlagChip>}
                {p.mtl && <FlagChip tone="mtl">MTL</FlagChip>}
                {p.structuring_review && <FlagChip tone="review">Structuring Review</FlagChip>}
              </div>
            </div>
          ))}
        </div>
      )}
      {!loading && day && day.players.length === 0 && (
        <p className="text-sm text-[#BDD0E2]">No Player Reached $3,000 Cash In Or Cash Out This Day</p>
      )}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold text-[#BDD0E2]">CTR Filings Not Yet Recorded</p>
          {!loading && open && (
            <div className="flex flex-wrap items-center gap-2">
              <SatinButton
                variant="secondary"
                size="sm"
                className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                disabled={Boolean(exportingFormat) || filings.length === 0}
                onClick={() => handleFincenExport('fincen-csv')}
              >
                {exportingFormat === 'fincen-csv' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                FinCEN CSV
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                disabled={Boolean(exportingFormat) || filings.length === 0}
                onClick={() => handleFincenExport('fincen-xml')}
              >
                {exportingFormat === 'fincen-xml' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                FinCEN XML
              </SatinButton>
              {hasEscalations && (
                <SatinButton
                  variant="danger"
                  size="sm"
                  className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                  disabled={escalating}
                  onClick={handleEscalateOverdue}
                >
                  {escalating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <AlertTriangle className="w-3.5 h-3.5" />}
                  Log Escalation Alerts
                </SatinButton>
              )}
            </div>
          )}
        </div>
        {actionNotice && <p role="status" className="text-xs font-semibold text-[#F2F7FF]">{actionNotice}</p>}
        {actionError && <p role="alert" className="text-xs font-semibold text-[#EF4444]">{actionError}</p>}
        {loading ? null : !open ? (
          <p className="text-sm text-[#BDD0E2]">Unavailable</p>
        ) : filings.length === 0 ? (
          <p className="text-sm text-[#BDD0E2]">None Open</p>
        ) : (
          filings.map((f) => <FilingRow key={f.id} filing={f} venueId={venueId} onFiled={refresh} />)
        )}
      </div>
      <p className="text-xs text-[#93A9C0]">
        CTR: Cash In Or Cash Out Over $10,000 For One Player In One Business Day, Filed Within 15 Days. MTL: A Side Of $3,000 Or More.
      </p>
    </section>
  );
}
