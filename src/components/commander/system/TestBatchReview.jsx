import { useState } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';

export default function TestBatchReview({ staff }) {
  const [batch, setBatch] = useState('commander-test-week-20261210');
  const [preview, setPreview] = useState(null);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function review(confirm) {
    setBusy(true);
    setError('');
    const input = { venue_id: staff.venue_id, batch };
    try {
      const response = await commanderFetch('/api/commander/test-batches' + (confirm ? '' : '?' + new URLSearchParams(input)), confirm ? {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, confirm: preview.fingerprint }),
      } : {});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || result.error || 'Request Failed');
      setPreview(result.data);
    } catch (e) { setError(e.message); setPreview(null); }
    finally { setBusy(false); }
  }
  return <section className="space-y-3 rounded-xl border border-[#445E77] p-4">
    <h2>Test Data · {staff.venue_name}</h2>
    <label>Batch <input className="bg-transparent border rounded p-1" value={batch} disabled={busy} onChange={e => { setBatch(e.target.value); setPreview(null); }} /></label>
    <button type="button" disabled={busy} onClick={() => review(false)}>Preview Records</button>
    {error && <p role="alert">{error}</p>}
    {preview && <>
      <label>Show <select className="bg-[#0A1829]" value={filter} onChange={e => setFilter(e.target.value)}>
        {['', 'Tournament', 'Cash game', 'Member card'].map(kind => <option key={kind} value={kind}>{kind || 'All Test Records'}</option>)}
      </select></label>
      <ul>{preview.records.filter(r => !filter || r.kind === filter).map(r => <li key={r.kind+r.id}>{r.kind} · {r.label} · {r.state}{r.unsafe ? ' · Requires Attention' : ''}</li>)}</ul>
      {preview.retired ? <p>Batch Retired</p> : !preview.records.length ? <p>No Records In This Club.</p> : <>
        <p>Retiring cancels upcoming free test tournaments and suspends active test cards. Balances, entries and transactions are preserved.</p>
        {preview.blocked && <p>Finish Open Cash Games And Resolve Records Marked For Attention Before Retiring.</p>}
        <button type="button" disabled={busy || preview.blocked} onClick={() => review(true)}>Confirm Retirement In {staff.venue_name}</button>
      </>}
    </>}
  </section>;
}
