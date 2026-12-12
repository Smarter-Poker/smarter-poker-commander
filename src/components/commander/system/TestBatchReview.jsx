import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';

const BATCH_NAME = /^[a-zA-Z0-9_-]{1,100}$/;
function titleCase(text) {
  return String(text ?? '').replace(/[_-]+/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/**
 * Owner-only review of one labelled test batch. The server answers owners
 * only, reads this club only, and retires nothing without the fingerprint of
 * the preview the owner just read; records that are not in the named batch
 * are never listed and never touched.
 */
export default function TestBatchReview({ staff }) {
  const [batch, setBatch] = useState('commander-test-week-20261210');
  const [preview, setPreview] = useState(null);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const batchValid = BATCH_NAME.test(batch);

  async function review(confirm) {
    if (!batchValid || busy) return;
    if (confirm && !preview?.fingerprint) return;
    setBusy(true);
    setError('');
    const input = { venue_id: staff.venue_id, batch };
    try {
      const response = await commanderFetch('/api/commander/test-batches' + (confirm ? '' : '?' + new URLSearchParams(input)), confirm ? {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, confirm: preview.fingerprint }),
      } : {});
      const result = await response.json().catch(() => null);
      const data = apiData(result);
      if (!response.ok || !Array.isArray(data.records)) {
        throw new Error(result?.error?.message || (typeof result?.error === 'string' ? result.error : '') || 'Batch Review Unavailable');
      }
      setPreview({ ...data, records: asArray(data.records) });
    } catch (e) {
      setError(e.message || 'Batch Review Unavailable');
      setPreview(null);
    } finally {
      setBusy(false);
    }
  }

  const records = preview ? preview.records.filter((r) => !filter || r.kind === filter) : [];

  return (
    <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden" aria-labelledby="test-batch-title" data-test-batch-review>
      <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="test-batch-title" className="font-semibold text-white">Test Data</h2>
          <p className="text-xs text-[#BDD0E2]">Review And Retire One Labelled Batch Of Practice Records In {staff.venue_name || 'This Club'}. Owner Only.</p>
        </div>
        <span className="px-2.5 py-1 rounded-full text-xs font-semibold border bg-[#132A42] border-[#445E77] text-[#F2F7FF]">Real Records Are Never Included</span>
      </div>

      <div className="p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-end gap-2">
          <div className="flex-1 min-w-0">
            <label htmlFor="test-batch-name" className="block text-xs text-[#BDD0E2] mb-1">Batch Name</label>
            <input
              id="test-batch-name"
              type="text"
              className="cmd-input w-full text-sm font-mono disabled:opacity-50"
              value={batch}
              disabled={busy}
              maxLength={100}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!batchValid}
              onChange={(e) => { setBatch(e.target.value.trim()); setPreview(null); setError(''); }}
            />
          </div>
          <button
            type="button"
            disabled={busy || !batchValid}
            onClick={() => review(false)}
            className="cmd-btn cmd-btn-secondary min-h-[44px] px-4 text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : null}
            Preview Records
          </button>
        </div>
        {!batchValid && <p className="text-xs font-semibold text-[#FCA5A5]">Use Letters, Numbers, Dashes And Underscores Only.</p>}
        {error && <p role="alert" className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-sm text-[#FCA5A5]">{error}</p>}

        {preview && (
          <div className="space-y-3 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-[#F2F7FF]">
                {preview.records.length} Record{preview.records.length === 1 ? '' : 's'} In This Batch
              </p>
              <label className="flex items-center gap-2 text-xs text-[#BDD0E2]">
                Show
                <select className="cmd-input text-sm" value={filter} onChange={(e) => setFilter(e.target.value)}>
                  {['', 'Tournament', 'Cash game', 'Member card'].map((kind) => <option key={kind} value={kind}>{kind ? `${titleCase(kind)}s` : 'All Test Records'}</option>)}
                </select>
              </label>
            </div>

            {records.length > 0 && (
              <ul className="rounded-xl border border-[#2A4560] bg-[#040D18] divide-y divide-[#132A42] max-h-72 overflow-y-auto">
                {records.map((r) => (
                  <li key={r.kind + r.id} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="min-w-0">
                      <span className="text-[#F2F7FF] text-xs font-semibold mr-2">{titleCase(r.kind)}</span>
                      <span className="text-white break-words">
                        {r.label} · <span className="capitalize text-[#BDD0E2]">{String(r.state ?? '').replace(/_/g, ' ')}</span>
                      </span>
                    </span>
                    <span className="flex items-center gap-2 shrink-0">
                      {r.unsafe && <span className="px-2 py-0.5 rounded-full text-xs font-bold border bg-[#2A0A0A] border-red-500/40 text-red-400">Requires Attention</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            {preview.retired ? (
              <p className="text-sm font-semibold text-[#F2F7FF]">Batch Retired</p>
            ) : !preview.records.length ? (
              <p className="text-sm text-[#BDD0E2]">No Records In This Club.</p>
            ) : (
              <div className="rounded-xl border border-[#445E77] bg-[#040D18]/60 p-3 space-y-3">
                <p className="text-xs text-[#BDD0E2] leading-relaxed">
                  Retiring Cancels Upcoming Free Test Tournaments And Suspends Active Test Cards. Balances, Entries And Transactions Are Preserved.
                </p>
                {preview.blocked && (
                  <p className="text-xs font-semibold text-[#F2F7FF]">Finish Open Cash Games And Resolve Records Marked For Attention Before Retiring.</p>
                )}
                <button
                  type="button"
                  disabled={busy || preview.blocked}
                  onClick={() => review(true)}
                  className="min-h-[44px] px-4 rounded-lg bg-[#B91C1C] border border-[#EF4444] text-white text-sm font-bold inline-flex items-center gap-2 disabled:opacity-50"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : null}
                  Confirm Retirement In {staff.venue_name}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
