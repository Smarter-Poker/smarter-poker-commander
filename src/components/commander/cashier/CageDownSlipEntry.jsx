/**
 * Enter Cage Down Slips (2026-12-22)
 * /commander/cashier/cage-down
 *
 * Manager-only. While the internet was down the cage wrote each transaction on
 * a printed Cage Down Slip (/commander/cashier/cage-down-slip). Here a manager
 * types each paper row in: slip serial, row number, the real time it happened,
 * the member (scan or search), type, amount and tender. Each row is written by
 * the cashier POST itself (POST /api/commander/cashier/cage-down), so the row
 * carries the member tag, a [CAGE DOWN <serial>#<row>] marker, its real time
 * as created_at, and a key from venue + serial + row: entering the same row
 * twice records it once. The slip summary below the form is the screen to
 * reconcile against the paper.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../../components/seo/SEOHead';
import { SatinButton, SatinPanel } from '../../../components/commander/shared/Satin';
import { SatinInput, SatinSelect } from '../../../components/commander/shared/SatinForms';
import { getStaffSession } from '../../../lib/commander/clientAuth';
import { cageFetch as commanderFetch } from '../../../lib/commander/cageFetch';
import { readJson } from '../../../lib/commander/apiShape';
import { MANAGER_ROLES, hasRole } from '../../../lib/commander/roleGuard';
import {
  CAGE_DOWN_MAX_ROW, CAGE_DOWN_TYPES, CAGE_DOWN_TYPE_LABELS, cageDownMethodsFor, normalizeCageDownSerial,
} from '../../../lib/commander/cashier/cageDownSlip';

const METHOD_LABELS = { cash: 'Cash', card: 'Card', chips: 'Chips', transfer: 'Transfer', other: 'Other' };
const SERIAL_EXAMPLE = 'CD-261222-ABCD';
const money = (n) => `$${(Number(n) || 0).toFixed(2)}`;

function errorText(json, fallback) {
  if (typeof json?.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

function memberLabel(m) {
  const name = [m?.first_name, m?.last_name].filter(Boolean).join(' ').trim() || m?.name || '';
  return m?.member_number ? `${name} (${m.member_number})` : name;
}

const emptyRow = { row: '', occurredAt: '', type: 'buy_in', amount: '', method: 'cash', playerName: '', initials: '', notes: '' };

export default function CageDownSlipEntry() {
  const router = useRouter();
  const [staff, setStaff] = useState(null);
  const [serialInput, setSerialInput] = useState('');
  const [serial, setSerial] = useState('');
  const [form, setForm] = useState(emptyRow);
  const [member, setMember] = useState(null);
  const [memberQuery, setMemberQuery] = useState('');
  const [memberResults, setMemberResults] = useState([]);
  const [memberSearchError, setMemberSearchError] = useState('');
  const [summary, setSummary] = useState(null);
  const [summaryError, setSummaryError] = useState('');
  const [message, setMessage] = useState(null);
  const [saving, setSaving] = useState(false);
  const searchSeq = useRef(0);

  useEffect(() => {
    try {
      const parsed = JSON.parse(getStaffSession() || 'null');
      if (!parsed?.venue_id) {
        router.push('/commander/login').catch(() => {});
        return;
      }
      setStaff(parsed);
    } catch {
      router.push('/commander/login').catch(() => {});
    }
  }, [router]);

  const venueId = staff?.venue_id || null;
  const isManager = hasRole(staff, MANAGER_ROLES);

  const loadSummary = useCallback(async (slipSerial) => {
    if (!venueId || !slipSerial) return;
    setSummaryError('');
    try {
      const res = await commanderFetch(`/api/commander/cashier/cage-down?venue_id=${encodeURIComponent(venueId)}&serial=${encodeURIComponent(slipSerial)}`);
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setSummary(null);
        setSummaryError(errorText(json, 'Could Not Load This Slip'));
        return;
      }
      setSummary(json.data);
      const next = (json.data?.rows || []).reduce((max, r) => Math.max(max, r.row), 0) + 1;
      setForm((prev) => ({ ...prev, row: next <= CAGE_DOWN_MAX_ROW ? String(next) : '' }));
    } catch {
      setSummary(null);
      setSummaryError('Could Not Load This Slip');
    }
  }, [venueId]);

  const openSlip = () => {
    const clean = normalizeCageDownSerial(serialInput);
    if (!clean) {
      setMessage({ tone: 'error', text: 'Enter The Slip Serial Exactly As Printed' });
      return;
    }
    setMessage(null);
    setSerial(clean);
    setSerialInput(clean);
    loadSummary(clean);
  };

  useEffect(() => {
    const term = memberQuery.trim();
    if (!venueId || term.length < 2 || member) {
      setMemberResults([]);
      return undefined;
    }
    const seq = searchSeq.current + 1;
    searchSeq.current = seq;
    const timer = setTimeout(async () => {
      try {
        const res = await commanderFetch(`/api/commander/members/search?q=${encodeURIComponent(term)}&venue_id=${encodeURIComponent(venueId)}&limit=8`);
        const json = await readJson(res);
        if (seq !== searchSeq.current) return;
        if (!res.ok || !json?.success) {
          setMemberResults([]);
          setMemberSearchError('Member Search Failed, Try Again');
          return;
        }
        setMemberSearchError('');
        setMemberResults((Array.isArray(json.data) ? json.data : []).filter((m) => m && m.id && !String(m.id).startsWith('wl-')));
      } catch {
        if (seq === searchSeq.current) setMemberSearchError('Member Search Failed, Try Again');
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [memberQuery, venueId, member]);

  const set = (key) => (e) => setForm((prev) => ({ ...prev, [key]: e.target.value }));

  const playerName = member ? memberLabel(member).replace(/\s*\([^)]*\)$/, '') : form.playerName.trim();

  const record = async () => {
    if (saving) return;
    const when = form.occurredAt ? new Date(form.occurredAt) : null;
    if (!serial) { setMessage({ tone: 'error', text: 'Open A Slip By Its Serial First' }); return; }
    if (!when || Number.isNaN(when.getTime())) { setMessage({ tone: 'error', text: 'Enter The Time The Transaction Happened' }); return; }
    if (!playerName) { setMessage({ tone: 'error', text: 'Select A Member Or Type The Name On The Slip' }); return; }
    setSaving(true);
    setMessage(null);
    try {
      const res = await commanderFetch('/api/commander/cashier/cage-down', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          type: form.type,
          amount: form.amount,
          payment_method: form.method,
          player_name: playerName,
          ...(member ? { member_id: member.id } : {}),
          notes: form.notes.trim() || undefined,
          cage_down: { serial, row: form.row, occurred_at: when.toISOString(), initials: form.initials.trim() || undefined },
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const text = json?.code === 'IDEMPOTENCY_KEY_REUSED'
          ? 'This Slip Row Was Already Entered With Different Details. Check The Summary Below'
          : errorText(json, 'Could Not Record This Slip Row');
        setMessage({ tone: 'error', text });
        return;
      }
      setMessage({
        tone: 'ok',
        text: json.replayed ? `Row ${form.row} Was Already Recorded. Nothing Was Added` : json.rg_flag ? `Row ${form.row} Recorded And Flagged For Responsible Gaming Review` : json.id_flag ? `Row ${form.row} Recorded And Flagged: The Member's ID Has Expired` : `Row ${form.row} Recorded`,
      });
      setForm((prev) => ({ ...emptyRow, type: prev.type, method: prev.method, initials: prev.initials }));
      setMember(null);
      setMemberQuery('');
      await loadSummary(serial);
    } catch {
      setMessage({ tone: 'error', text: 'Network Error. The Row May Not Be Recorded: Press Record Row Again, It Will Not Post Twice' });
    } finally {
      setSaving(false);
    }
  };

  const typeTotals = useMemo(() => Object.entries(summary?.by_type || {}), [summary]);
  const methodTotals = useMemo(() => Object.entries(summary?.by_method || {}), [summary]);

  return (
    <>
      <SEOHead title="Commander - Cage Down Slips" description="Club Commander Poker Room Management Tool." noindex={true} />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans p-4 md:p-6" data-testid="cage-down-entry">
        <div className="mx-auto max-w-5xl flex flex-col gap-4">
          <SatinPanel className="p-4 flex flex-col gap-2">
            <h1 className="text-xl font-bold">Enter Cage Down Slips</h1>
            <p className="text-sm text-[#BDD0E2]">
              Type In Each Row From A Paper Slip. Every Row Is Recorded At The Time It Happened And Marked As Entered From The Slip.
            </p>
            <div>
              <SatinButton className="px-4 py-2" size="sm" onClick={() => router.push('/commander/cashier/cage-down-slip?count=5')}>Print Blank Slips</SatinButton>
            </div>
          </SatinPanel>

          {staff && !isManager && (
            <SatinPanel className="p-4" role="alert">Cage Down Slip Entry Is For Managers</SatinPanel>
          )}

          {staff && isManager && (
            <>
              <SatinPanel className="p-4 flex flex-wrap items-end gap-3">
                <label className="flex flex-col gap-1 text-sm">
                  Slip Serial
                  <SatinInput value={serialInput} onChange={(e) => setSerialInput(e.target.value)} placeholder={SERIAL_EXAMPLE} autoComplete="off" />
                </label>
                <SatinButton className="px-4 py-2" variant="primary" onClick={openSlip}>Open Slip</SatinButton>
              </SatinPanel>

              {message && (
                <SatinPanel className="p-3" role={message.tone === 'error' ? 'alert' : 'status'}>
                  <span style={{ color: message.tone === 'error' ? '#F87171' : '#F2F7FF' }}>{message.text}</span>
                </SatinPanel>
              )}

              {serial && (
                <SatinPanel className="p-4 grid gap-3 md:grid-cols-4">
                  <label className="flex flex-col gap-1 text-sm">
                    Row Number
                    <SatinInput inputMode="numeric" value={form.row} onChange={set('row')} />
                  </label>
                  <label className="flex flex-col gap-1 text-sm md:col-span-2">
                    Time It Happened
                    <SatinInput type="datetime-local" value={form.occurredAt} onChange={set('occurredAt')} />
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    Cashier Initials
                    <SatinInput value={form.initials} onChange={set('initials')} maxLength={6} autoComplete="off" />
                  </label>

                  <div className="flex flex-col gap-1 text-sm md:col-span-4">
                    <span>Member</span>
                    {member ? (
                      <div className="flex items-center gap-3">
                        <strong>{memberLabel(member)}</strong>
                        <SatinButton className="px-4 py-2" size="sm" onClick={() => { setMember(null); setMemberQuery(''); }}>Change Member</SatinButton>
                      </div>
                    ) : (
                      <>
                        <SatinInput value={memberQuery} onChange={(e) => setMemberQuery(e.target.value)} placeholder="Scan The Card Or Search By Name Or Member Number" autoComplete="off" />
                        {memberSearchError && <span style={{ color: '#F87171' }}>{memberSearchError}</span>}
                        {memberResults.length > 0 && (
                          <div className="flex flex-wrap gap-2">
                            {memberResults.map((m) => (
                              <SatinButton className="px-4 py-2" key={m.id} size="sm" onClick={() => { setMember(m); setMemberResults([]); }}>{memberLabel(m)}</SatinButton>
                            ))}
                          </div>
                        )}
                        <label className="flex flex-col gap-1">
                          No Card: Name On The Slip
                          <SatinInput value={form.playerName} onChange={set('playerName')} autoComplete="off" />
                        </label>
                      </>
                    )}
                  </div>

                  <label className="flex flex-col gap-1 text-sm">
                    Type
                    <SatinSelect value={form.type} onChange={(e) => { const type = e.target.value; setForm((prev) => ({ ...prev, type, method: cageDownMethodsFor(type).includes(prev.method) ? prev.method : 'cash' })); }}>
                      {CAGE_DOWN_TYPES.map((t) => <option key={t} value={t}>{CAGE_DOWN_TYPE_LABELS[t]}</option>)}
                    </SatinSelect>
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    Amount
                    <SatinInput inputMode="decimal" value={form.amount} onChange={set('amount')} placeholder="0.00" />
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    Tender
                    <SatinSelect value={form.method} onChange={set('method')}>
                      {cageDownMethodsFor(form.type).map((m) => <option key={m} value={m}>{METHOD_LABELS[m]}</option>)}
                    </SatinSelect>
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    Notes
                    <SatinInput value={form.notes} onChange={set('notes')} maxLength={300} autoComplete="off" />
                  </label>
                  <div className="md:col-span-4">
                    <SatinButton className="px-4 py-2" variant="primary" disabled={saving} onClick={record}>{saving ? 'Recording...' : 'Record Row'}</SatinButton>
                  </div>
                </SatinPanel>
              )}

              {serial && (
                <SatinPanel className="p-4 flex flex-col gap-3" data-testid="cage-down-summary">
                  <h2 className="text-lg font-bold">Slip Summary: {serial}</h2>
                  {summaryError && <span style={{ color: '#F87171' }} role="alert">{summaryError}</span>}
                  {summary && summary.rows.length === 0 && <p className="text-sm">No Rows Entered From This Slip Yet</p>}
                  {summary && summary.rows.length > 0 && (
                    <>
                      <table className="cmd-satin-table w-full text-sm">
                        <thead>
                          <tr><th className="text-left p-2">Row</th><th className="text-left p-2">Time</th><th className="text-left p-2">Player</th><th className="text-left p-2">Type</th><th className="text-left p-2">Tender</th><th className="text-right p-2">Amount</th><th className="text-left p-2">Status</th></tr>
                        </thead>
                        <tbody>
                          {summary.rows.map((r) => (
                            <tr key={r.id}>
                              <td className="p-2">{r.row}</td>
                              <td className="p-2">{r.occurred_at ? new Date(r.occurred_at).toLocaleString() : ''}</td>
                              <td className="p-2">{r.player_name}</td>
                              <td className="p-2">{CAGE_DOWN_TYPE_LABELS[r.type] || r.type}</td>
                              <td className="p-2">{METHOD_LABELS[r.payment_method] || r.payment_method}</td>
                              <td className="p-2 text-right">{money(r.amount)}</td>
                              <td className="p-2">{r.voided ? 'Voided' : 'Recorded'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <div className="flex flex-wrap gap-6 text-sm">
                        <div>
                          <strong>Totals By Type</strong>
                          {typeTotals.map(([t, v]) => <div key={t}>{CAGE_DOWN_TYPE_LABELS[t] || t}: {money(v)}</div>)}
                        </div>
                        <div>
                          <strong>Totals By Tender</strong>
                          {methodTotals.map(([m, v]) => <div key={m}>{METHOD_LABELS[m] || m}: {money(v)}</div>)}
                        </div>
                        <div>
                          <strong>Rows Recorded</strong>
                          <div>{summary.live_count} Of {summary.row_count}</div>
                          <strong>Net In, All Tenders</strong>
                          <div>{money(summary.net_in)}</div>
                        </div>
                      </div>
                    </>
                  )}
                </SatinPanel>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}
