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
import { Landmark, Loader2 } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, apiError, asArray, readJson } from '../../../lib/commander/apiShape';
import { formatDateKey } from '../../../lib/commander/businessDate';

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
  return { filings, overdue: d.overdue_count, open: filings.length };
}

export function currencyReportsDetail(day, open) {
  if (!day) return 'Unavailable';
  const parts = [
    `${day.ctr} CTR`,
    `${day.mtl} MTL`,
    `${day.structuring} Structuring ${day.structuring === 1 ? 'Review' : 'Reviews'}`,
  ];
  if (open) {
    parts.push(open.overdue > 0 ? `${open.overdue} Overdue CTR` : `${open.open} Open CTR`);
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
  const overdue = filing.status === 'overdue';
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
      className={`px-3 py-2.5 rounded-lg border ${overdue ? 'bg-[#EF4444]/10 border-[#EF4444]/35' : 'bg-[#040D18] border-[#445E77]/60'}`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-white truncate">{filing.player_name}</p>
          <p className="text-xs text-[#BDD0E2]">
            Business Day {fmtDay(filing.business_date)} - In {fmtMoney(filing.total_cash_in)} / Out {fmtMoney(filing.total_cash_out)}
          </p>
          <p className={`text-xs font-semibold ${overdue ? 'text-[#EF4444]' : 'text-[#22D3EE]'}`}>
            {overdue ? `Overdue Since ${fmtDay(filing.due_date)}` : `Due ${fmtDay(filing.due_date)}`}
          </p>
        </div>
        {!editing && (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="px-3 py-1.5 rounded-lg bg-[#0C55C0] text-white text-xs font-semibold flex-shrink-0 hover:bg-[#0A4AA8]"
          >
            Record Filing
          </button>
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
            <button
              type="button"
              onClick={save}
              disabled={saving || !bsaId.trim()}
              className="px-3 py-1.5 rounded-lg bg-[#0C55C0] text-white text-xs font-semibold hover:bg-[#0A4AA8] disabled:opacity-50 flex items-center gap-1.5"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Save Filing
            </button>
            <button
              type="button"
              onClick={() => { setEditing(false); setError(''); }}
              className="px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] hover:bg-[#1B3753]"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function FlagChip({ children, tone }) {
  const tones = {
    ctr: 'bg-[#EF4444]/15 text-[#EF4444] border-[#EF4444]/40',
    mtl: 'bg-[#22D3EE]/15 text-[#22D3EE] border-[#22D3EE]/40',
    review: 'bg-[#1981EC]/15 text-[#86DAFF] border-[#1981EC]/40',
  };
  return <span className={`text-xs px-2 py-0.5 rounded border font-semibold ${tones[tone]}`}>{children}</span>;
}

export default function CurrencyReportsPanel({ venueId, date = 'today', variant = 'checklist', refreshKey = 0 }) {
  const [loading, setLoading] = useState(true);
  const [day, setDay] = useState(null);
  const [open, setOpen] = useState(null);
  const [reload, setReload] = useState(0);

  const load = useCallback(async (signal) => {
    if (!venueId) return;
    const opts = signal ? { signal } : {};
    const [dayRes, openRes] = await Promise.all([
      commanderFetch(`/api/commander/reports/title31?venue_id=${encodeURIComponent(venueId)}&date=${encodeURIComponent(date || 'today')}`, opts).catch(() => null),
      commanderFetch(`/api/commander/reports/ctr-filings?venue_id=${encodeURIComponent(venueId)}&status=open`, opts).catch(() => null),
    ]);
    if (signal?.aborted) return;
    const [dayJson, openJson] = await Promise.all([
      dayRes ? readJson(dayRes).catch(() => null) : null,
      openRes ? readJson(openRes).catch(() => null) : null,
    ]);
    if (signal?.aborted) return;
    setDay(dayRes && !apiFailed(dayRes, dayJson) ? readTitle31Day(dayJson) : null);
    setOpen(openRes && !apiFailed(openRes, openJson) ? readCtrFilings(openJson) : null);
    setLoading(false);
  }, [venueId, date]);

  // A new day or venue shows Loading; a refresh of the same day keeps what is
  // on screen until the new answer arrives.
  useEffect(() => { setLoading(true); }, [venueId, date]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).catch(() => setLoading(false));
    return () => controller.abort();
  }, [load, refreshKey, reload]);

  const refresh = () => setReload((n) => n + 1);
  const filings = open ? open.filings : [];
  const attention = !day || !open || day.ctr > 0 || day.structuring > 0 || filings.length > 0;

  if (variant === 'checklist') {
    return (
      <div data-currency-reports={loading ? 'loading' : (day ? 'ready' : 'unavailable')} className="space-y-2">
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border ${
            !attention ? 'bg-[#0A1829] border-[#445E77]' : 'bg-[#22D3EE]/10 border-[#22D3EE]/35'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <Landmark className={`w-5 h-5 flex-shrink-0 ${!attention ? 'text-[#5AA9FF]' : 'text-[#22D3EE]'}`} />
            <div className="min-w-0">
              <p className={`text-sm font-semibold ${!attention ? 'text-white' : 'text-[#22D3EE]'}`}>Currency Reports</p>
              <p className="text-xs text-[#BDD0E2]">{loading ? 'Loading...' : currencyReportsDetail(day, open)}</p>
            </div>
          </div>
        </div>
        {!loading && filings.length > 0 && (
          <div className="space-y-1.5 pl-2" aria-label="CTR Filings Not Yet Recorded">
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
          <Landmark className="w-4 h-4 text-[#86DAFF]" /> Currency Reports (Title 31)
        </h2>
        {loading && <Loader2 className="w-4 h-4 text-[#86DAFF] animate-spin" />}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {[
          ['CTR Required', day?.ctr],
          ['MTL Entries', day?.mtl],
          ['Structuring Reviews', day?.structuring],
        ].map(([label, value]) => (
          <div key={label} data-currency-count={label} className="bg-[#040D18] rounded-lg p-3 border border-[#445E77]/60">
            <p className="text-xs text-[#BDD0E2] mb-1">{label}</p>
            <p className="text-lg font-bold text-white">{loading ? '...' : (day ? value : 'Unavailable')}</p>
          </div>
        ))}
      </div>
      {!loading && day && !day.trackingOk && (
        <p className="text-xs font-semibold text-[#22D3EE]">CTR Tracking Unavailable. The Flags Above Are Current.</p>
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
        <p className="text-xs font-semibold text-[#BDD0E2]">CTR Filings Not Yet Recorded</p>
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
