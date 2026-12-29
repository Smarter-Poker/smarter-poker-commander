/**
 * Virtual Drawings panel (Promotions > Drawings tab).
 * Table Captain parity, QA 2026-12-07 O-11. Entries per member (manual or
 * earned from seat time), a fair cryptographic draw recorded with its seed,
 * the time and who drew it, and the winner paid through the award Pay path
 * (which records the cage payout).
 */
import { useState, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { Ticket, Shuffle, Trash2, Loader2, Plus, Clock, DollarSign, Printer } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { useConfirmAction } from '../shared/ConfirmModal';
import { SatinButton } from '../shared/Satin';
import { reasonFor } from '../../../lib/commander/promotionRoles';
import {
  extractDualCustodyThreshold,
  isDualCustodyRequired,
  makeIdempotencyKey,
  printPromoPayoutSlip,
} from '../../../lib/commander/promoPayoutSlip';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../../lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../lib/commander/scanFeedback';
import DrawingRecordModal from './DrawingRecordModal';
import usePromoIdExpiredStop, { idOverridePayload } from './usePromoIdExpiredStop';
import usePromoW9TinGate, { w9GatePayload } from '../../../lib/commander/usePromoW9TinGate';

const PromoDualCustodyModal = dynamic(
  () => import('./PromoDualCustodyModal'),
  { ssr: false }
);

function errText(json, fallback) {
  const e = json?.error;
  if (typeof e === 'string') return e;
  return e?.message || fallback;
}

function money(n) {
  const v = Number(n) || 0;
  return `$${v.toLocaleString('en-US')}`;
}

// Role permissions live in src/lib/commander/promotionRoles.js (owner, manager, admin).
const DRAWING_PAY_REASON = reasonFor('drawing.pay');

export default function DrawingPanel({ promotions = [], venueId, canDraw = false, canPay = false, onChanged }) {
  const drawings = promotions.filter((p) => p.promotion_type === 'drawing');
  const [selectedId, setSelectedId] = useState('');
  const [state, setState] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [walkInName, setWalkInName] = useState('');
  const [tickets, setTickets] = useState('1');
  const [awards, setAwards] = useState([]);
  const [rulesDraft, setRulesDraft] = useState({ hours: '1', excludeWinners: true });
  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  // View Drawing Record (2026-12-11): the draw whose record is open.
  const [recordDraw, setRecordDraw] = useState(null);
  const [dualCustodyChallenge, setDualCustodyChallenge] = useState(null);
  const idStop = usePromoIdExpiredStop();
  const w9Gate = usePromoW9TinGate();
  const [dualCustodyError, setDualCustodyError] = useState('');

  // The rules form follows what the server last returned for this drawing.
  const serverHours = state?.hours_per_ticket;
  const serverExclude = state?.exclude_previous_winners;
  useEffect(() => {
    if (serverHours === undefined) return;
    setRulesDraft({ hours: String(serverHours), excludeWinners: serverExclude !== false });
  }, [serverHours, serverExclude]);

  useEffect(() => {
    if (!selectedId && drawings.length > 0) setSelectedId(drawings[0].id);
  }, [drawings, selectedId]);

  const load = useCallback(async () => {
    if (!selectedId) return;
    setLoading(true);
    try {
      const [res, awRes] = await Promise.all([
        commanderFetch(`/api/commander/promotions/${selectedId}/drawing`),
        commanderFetch(`/api/commander/promotions/${selectedId}/awards?limit=50`),
      ]);
      const json = await readJson(res);
      if (!res.ok || !json?.success) throw new Error(errText(json, 'Could Not Load The Drawing'));
      setState(apiData(json));
      const awJson = await readJson(awRes);
      setAwards(awRes.ok ? asArray(apiData(awJson).awards) : []);
    } catch (e) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => { load(); }, [load]);

  // Direct Member QR Scan -> Immediately Add Drawing Ticket Entry For Scanned Player
  useEffect(() => {
    if (!selectedId || !venueId) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: venueId, record_visit: false }),
        });
        const json = await readJson(res);
        const member = apiData(json).member;
        if (!res.ok || !json?.success || !member?.id) {
          playScanTone('error');
          setMsg({ ok: false, text: errText(json, 'Member Card Not Recognized') });
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Player';
        const ticketCount = Math.max(1, parseInt(tickets, 10) || 1);
        const addRes = await commanderFetch(`/api/commander/promotions/${selectedId}/drawing`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'add_entry',
            member_id: member.id,
            player_name: fullName,
            tickets: ticketCount,
          }),
        });
        const addJson = await readJson(addRes);
        if (!addRes.ok || !addJson?.success) {
          playScanTone('error');
          setMsg({ ok: false, text: errText(addJson, 'Could Not Add Drawing Entry') });
          return;
        }
        playScanTone('success');
        setMsg({ ok: true, text: `Added ${ticketCount} Drawing Ticket${ticketCount === 1 ? '' : 's'} For ${fullName}` });
        recordScanTelemetry({
          venueId,
          eventType: 'promo_voucher_claim',
          message: `Drawing QR Entry: ${fullName} (+${ticketCount})`,
          memberId: member.id,
        });
        load();
        onChanged?.();
      } catch {
        playScanTone('error');
        setMsg({ ok: false, text: 'Network Error Adding Drawing Entry' });
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [selectedId, venueId, tickets, load, onChanged]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2 || !venueId) { setResults([]); return undefined; }
    const t = setTimeout(async () => {
      try {
        const res = await commanderFetch(`/api/commander/members/search?q=${encodeURIComponent(q)}&limit=8&venue_id=${encodeURIComponent(venueId)}`);
        const json = await readJson(res);
        setResults(asArray(apiData(json)).filter((m) => !m._is_staff));
      } catch { setResults([]); }
    }, 300);
    return () => clearTimeout(t);
  }, [query, venueId]);

  const act = async (action, body = {}, label = action) => {
    setBusy(label);
    setMsg(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (action === 'draw') headers['Idempotency-Key'] = makeIdempotencyKey();
      const res = await commanderFetch(`/api/commander/promotions/${selectedId}/drawing`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action, ...body }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) throw new Error(errText(json, 'Drawing Action Failed'));
      setState(apiData(json));
      setMsg({ ok: true, text: json.message || 'Saved' });
      if (action === 'draw') { await load(); onChanged?.(); }
      return true;
    } catch (e) {
      setMsg({ ok: false, text: e.message });
      return false;
    } finally {
      setBusy('');
    }
  };

  const drawWinner = async () => {
    const ok = await requestConfirm({
      title: 'Draw A Winner',
      message: `Draw One Winner From ${state?.total_tickets || 0} ${state?.total_tickets === 1 ? 'Ticket' : 'Tickets'} Now? The Draw Is Recorded And Cannot Be Undone.`,
      confirmLabel: 'Draw Winner',
    });
    if (!ok) return;
    await act('draw', {}, 'draw');
  };

  const saveRules = async () => {
    const hours = Number(rulesDraft.hours);
    if (!Number.isFinite(hours) || hours <= 0 || hours > 24) {
      setMsg({ ok: false, text: 'Hours Per Ticket Must Be More Than 0 And At Most 24' });
      return;
    }
    await act('set_rules', { hours_per_ticket: hours, exclude_previous_winners: rulesDraft.excludeWinners }, 'rules');
  };

  const executePayAward = async (awardId, winnerName, prizeValue, { idempotencyKey, approverPin, idOverride, w9Resolution } = {}) => {
    const key = idempotencyKey || makeIdempotencyKey();
    setBusy(`pay-${awardId}`);
    setMsg(null);
    setDualCustodyError('');
    try {
      const payload = { action: 'pay' };
      if (approverPin) payload.approver_pin = approverPin;
      Object.assign(payload, idOverridePayload(idOverride), w9GatePayload(w9Resolution));
      const res = await commanderFetch(`/api/commander/promotions/${selectedId}/awards/${awardId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
        },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (idStop.ask(json, { detail: `Pay ${money(prizeValue)} To ${winnerName || 'Winner'}`, retry: (ov) => executePayAward(awardId, winnerName, prizeValue, { idempotencyKey: key, approverPin, idOverride: ov, w9Resolution }) })) return;
      if (w9Gate.ask(json, { detail: `Pay ${money(prizeValue)} To ${winnerName || 'Winner'}`, recipientName: winnerName || 'Winner', retry: (w9) => executePayAward(awardId, winnerName, prizeValue, { idempotencyKey: key, approverPin, idOverride, w9Resolution: w9 }) })) return;
      if (isDualCustodyRequired(res, json)) {
        setDualCustodyChallenge({
          awardId,
          winnerName,
          prizeValue,
          idempotencyKey: key,
          idOverride,
          w9Resolution,
          threshold: extractDualCustodyThreshold(json),
        });
        return;
      }
      if (!res.ok || !json?.success) {
        const message = errText(json, 'Payout Failed');
        if (approverPin) {
          setDualCustodyError(message);
          return;
        }
        if (w9Gate.active && w9Resolution) {
          w9Gate.fail(message);
          return;
        }
        if (idOverride) {
          idStop.fail(message);
          return;
        }
        throw new Error(message);
      }
      setDualCustodyChallenge(null);
      setDualCustodyError('');
      idStop.close();
      w9Gate.close();
      setMsg({ ok: true, text: 'Winner Paid And Recorded In The Cage' });
      await load();
      onChanged?.();
    } catch (e) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setBusy('');
    }
  };

  const payAward = async (awardId, winnerName, prizeValue) => {
    const ok = await requestConfirm({
      title: 'Pay Winner',
      message: `Pay ${money(prizeValue)} To ${winnerName || 'The Winner'}? This Records A Cage Payout.`,
      confirmLabel: 'Pay Winner',
    });
    if (!ok) return;
    await executePayAward(awardId, winnerName, prizeValue, { idempotencyKey: makeIdempotencyKey() });
  };

  if (drawings.length === 0) {
    return (
      <div className="cmd-panel p-6 text-center text-[#BDD0E2]">
        <Ticket className="w-8 h-8 mx-auto mb-2 text-[#F2F7FF]" aria-hidden="true" />
        <p className="text-sm">No Drawing Promotions Yet. Create A Promotion With The Type Drawing To Run One Here.</p>
      </div>
    );
  }

  const awardById = Object.fromEntries(awards.map((a) => [a.id, a]));
  const lastDraw = state?.draws?.[0] || null;

  return (
    <div className="space-y-4">
      <div className="cmd-panel p-4 space-y-3">
        <label htmlFor="drawing-select" className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider">Drawing</label>
        <select
          id="drawing-select"
          value={selectedId}
          onChange={(e) => { setSelectedId(e.target.value); setState(null); setMsg(null); }}
          className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm"
        >
          {drawings.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        {state && (
          <div className="flex flex-wrap gap-2 text-xs">
            <span className="px-2.5 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">{`${state.entries.length} ${state.entries.length === 1 ? 'Entry' : 'Entries'}`}</span>
            <span className="px-2.5 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">{`${state.total_tickets} ${state.total_tickets === 1 ? 'Ticket' : 'Tickets'}`}</span>
            <span className="px-2.5 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">{`Prize ${money(state.promotion?.prize_value)}`}</span>
          </div>
        )}
      </div>

      {msg && (
        <div role={msg.ok ? 'status' : 'alert'} className={`rounded-xl p-3 text-sm border ${msg.ok ? 'bg-[#0C55C0]/10 border-[#1054AE]/40 text-[#F2F7FF]' : 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#FCA5A5]'}`}>{msg.text}</div>
      )}

      {loading && !state ? (
        <div className="flex justify-center py-8"><Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" /></div>
      ) : state && (
        <>
          <div className="cmd-panel p-4 space-y-3">
            <h3 className="text-sm font-bold text-[#F2F7FF]">Add Entries</h3>
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_96px] gap-2">
              <input
                aria-label="Search Member"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search Member By Name, Phone Or Member Number"
                className="px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm placeholder-[#93A9C0]"
              />
              <input
                aria-label="Tickets"
                type="number"
                min="1"
                value={tickets}
                onChange={(e) => setTickets(e.target.value)}
                className="px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm"
              />
            </div>
            {results.length > 0 && (
              <ul className="space-y-1">
                {results.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      disabled={!!busy}
                      onClick={async () => { if (await act('add_entry', { member_id: m.id, tickets: Number(tickets) || 1 }, 'add')) { setQuery(''); setResults([]); } }}
                      className="w-full min-h-[44px] text-left px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF] hover:border-[#1054AE] disabled:opacity-50"
                    >
                      {`${m.first_name || ''} ${m.last_name || ''}`.trim() || m.name || 'Member'}
                      {m.member_number ? <span className="text-[#9FB3C8]">{` - ${m.member_number}`}</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2">
              <input
                aria-label="Walk-In Player Name"
                value={walkInName}
                onChange={(e) => setWalkInName(e.target.value)}
                placeholder="Or Type A Walk-In Player Name"
                className="px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm placeholder-[#93A9C0]"
              />
              <button
                type="button"
                disabled={!!busy || !walkInName.trim()}
                onClick={async () => { if (await act('add_entry', { player_name: walkInName.trim(), tickets: Number(tickets) || 1 }, 'add')) setWalkInName(''); }}
                className="cmd-btn cmd-btn-secondary min-h-[44px] px-4 text-sm inline-flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <Plus className="w-4 h-4" aria-hidden="true" /> Add Tickets
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={!!busy}
                onClick={() => act('add_qualifying', {}, 'qualify')}
                className="cmd-btn cmd-btn-secondary min-h-[44px] px-4 text-sm inline-flex items-center gap-2 disabled:opacity-50"
              >
                {busy === 'qualify' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Clock className="w-4 h-4" aria-hidden="true" />}
                Add Tickets From Seat Time
              </button>
              <span className="text-xs text-[#9FB3C8]">{`One Ticket Per ${state.hours_per_ticket} ${Number(state.hours_per_ticket) === 1 ? 'Hour' : 'Hours'} Played In The Drawing Window`}</span>
            </div>
          </div>

          {canDraw && (
            <div className="cmd-panel p-4 space-y-3">
              <h3 className="text-sm font-bold text-[#F2F7FF]">Drawing Rules</h3>
              <div className="flex flex-wrap items-end gap-3">
                <label className="text-xs text-[#BDD0E2]">
                  <span className="block mb-1">Hours Played Per Ticket</span>
                  <input
                    aria-label="Hours Played Per Ticket"
                    type="number"
                    min="0.25"
                    max="24"
                    step="0.25"
                    value={rulesDraft.hours}
                    onChange={(e) => setRulesDraft((r) => ({ ...r, hours: e.target.value }))}
                    className="w-28 px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm"
                  />
                </label>
                <label className="flex items-center gap-2 min-h-[44px] text-sm text-[#F2F7FF] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rulesDraft.excludeWinners}
                    onChange={(e) => setRulesDraft((r) => ({ ...r, excludeWinners: e.target.checked }))}
                    className="w-4 h-4"
                  />
                  A Previous Winner Cannot Win Again
                </label>
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={saveRules}
                  className="cmd-btn cmd-btn-secondary min-h-[44px] px-4 text-sm inline-flex items-center gap-2 disabled:opacity-50"
                >
                  {busy === 'rules' ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  Save Rules
                </button>
              </div>
            </div>
          )}

          <div className="cmd-panel p-4">
            <h3 className="text-sm font-bold text-[#F2F7FF] mb-2">Entries</h3>
            {state.entries.length === 0 ? (
              <p className="text-sm text-[#9FB3C8]">No Entries Yet.</p>
            ) : (
              <ul className="divide-y divide-[#2A4560]">
                {state.entries.map((e) => (
                  <li key={e.key} className="flex items-center justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <p className="text-sm text-[#F2F7FF] truncate">{e.player_name}</p>
                      <p className="text-xs text-[#9FB3C8]">{`${e.tickets} ${e.tickets === 1 ? 'Ticket' : 'Tickets'} (${e.manual_tickets || 0} Added, ${e.qualifying_tickets || 0} From Seat Time)${e.member_id ? '' : ' - Walk-In'}`}</p>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove ${e.player_name}`}
                      disabled={!!busy}
                      onClick={() => act('remove_entry', { key: e.key }, `rm-${e.key}`)}
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-[#FCA5A5] hover:bg-[#EF4444]/10 disabled:opacity-50"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="cmd-panel p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#F2F7FF]">Draw A Winner</h3>
              <button
                type="button"
                disabled={!!busy || !canDraw || state.total_tickets === 0}
                onClick={drawWinner}
                className="min-h-[44px] px-4 rounded-xl bg-[#0C55C0] text-[#F2F7FF] text-sm font-bold inline-flex items-center gap-2 disabled:opacity-50"
              >
                {busy === 'draw' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shuffle className="w-4 h-4" aria-hidden="true" />}
                Draw Winner
              </button>
            </div>
            {!canDraw && <p className="text-xs text-[#9FB3C8]">An Owner Or Manager Draws The Winner.</p>}
            {canDraw && state.total_tickets === 0 && <p className="text-xs text-[#9FB3C8]">Add At Least One Ticket To Draw A Winner.</p>}
            {lastDraw && (
              <div className="rounded-xl border border-[#1054AE]/40 bg-[#0C55C0]/10 p-4 text-center">
                <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">Latest Winner</p>
                <p className="text-2xl font-bold text-[#F2F7FF] mt-1">{lastDraw.winner?.player_name}</p>
                <p className="text-sm text-[#BDD0E2] mt-1">{`${money(lastDraw.prize_value)} - Ticket ${lastDraw.ticket_index + 1} Of ${lastDraw.total_tickets}`}</p>
                <button
                  type="button"
                  onClick={() => setRecordDraw(state.draws.find((d) => d.id === lastDraw.id) || lastDraw)}
                  className="cmd-btn cmd-btn-secondary min-h-[44px] px-4 mt-2 text-sm"
                >
                  View Drawing Record
                </button>
              </div>
            )}
            {state.draws.length > 0 && (
              <ul className="divide-y divide-[#2A4560]">
                {state.draws.map((d) => {
                  const award = d.award_id ? awardById[d.award_id] : null;
                  const paid = award?.status === 'paid';
                  return (
                    <li key={d.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm text-[#F2F7FF]">{`${d.winner?.player_name} - ${money(d.prize_value)}`}</p>
                        <p className="text-[11px] text-[#9FB3C8] break-all">
                          {`Drawn ${new Date(d.drawn_at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })} By ${d.drawn_by_name} - Ticket ${d.ticket_index + 1} Of ${d.total_tickets} - Seed ${d.seed}`}
                        </p>
                        <button
                          type="button"
                          onClick={() => setRecordDraw(d)}
                          className="cmd-btn cmd-btn-secondary mt-1 min-h-[44px] px-3 text-xs"
                        >
                          View Drawing Record
                        </button>
                      </div>
                      {award && (paid ? (
                        <div className="flex items-center gap-2">
                          <span className="text-xs px-2.5 py-1 rounded-full bg-[#0C55C0]/15 text-[#F2F7FF] font-semibold">Paid</span>
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            onClick={() => printPromoPayoutSlip({
                              venueId: venueId,
                              title: 'Drawing Payout Slip',
                              playerName: d.winner?.player_name || 'Winner',
                              amount: d.prize_value,
                              prizeDescription: state?.promotion?.name || 'Drawing Winner',
                              approverName: award?.metadata?.dual_custody?.display_name || award?.metadata?.dual_custody?.approver_name || '',
                              referenceId: award.id ? `AW-${award.id}` : '',
                              paidAt: award.paid_at,
                              paidBy: award.metadata?.receipt_paid_by_name,
                              approverMethod: award.metadata?.dual_custody?.authorization_method,
                              verificationToken: d.verification_token || award?.verification_token || award?.metadata?.verification_token || '',
                              verificationUrl: d.verification_url || award?.verification_url || award?.metadata?.verification_url || '',
                              verificationQrDataUrl: d.verification_qr_data_url || award?.verification_qr_data_url || '',
                            })}
                            className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1"
                          >
                            <Printer className="w-3.5 h-3.5" aria-hidden="true" /> Print Slip
                          </SatinButton>
                        </div>
                      ) : award.status === 'void' ? (
                        <span className="text-xs px-2.5 py-1 rounded-full bg-[#132A42] text-[#9FB3C8] font-semibold">Voided</span>
                      ) : canDraw ? (
                        <span className="inline-flex flex-col items-end gap-1">
                          <SatinButton
                            variant="primary"
                            size="sm"
                            disabled={!!busy || !canPay}
                            title={canPay ? undefined : DRAWING_PAY_REASON}
                            onClick={() => payAward(award.id, d.winner?.player_name, d.prize_value)}
                            className="min-h-[44px] px-3 text-xs font-bold inline-flex items-center gap-1.5"
                          >
                            <DollarSign className="w-4 h-4" aria-hidden="true" /> Pay Winner
                          </SatinButton>
                          {!canPay && <span className="text-[11px] text-[#9FB3C8]">{DRAWING_PAY_REASON}</span>}
                        </span>
                      ) : null)}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      )}
      {recordDraw && (
        <DrawingRecordModal
          draw={recordDraw}
          promotionName={state?.promotion?.name}
          onClose={() => setRecordDraw(null)}
        />
      )}
      {idStop.modal}
      {w9Gate.modal}
      {dualCustodyChallenge && (
        <PromoDualCustodyModal
          open={Boolean(dualCustodyChallenge)}
          title="Approve Drawing Winner Payout"
          detail={`Pay ${money(dualCustodyChallenge.prizeValue)} To ${dualCustodyChallenge.winnerName || 'Winner'}`}
          amount={dualCustodyChallenge.prizeValue}
          threshold={dualCustodyChallenge.threshold}
          busy={Boolean(busy)}
          error={dualCustodyError}
          onSubmitPin={(pin) => executePayAward(
            dualCustodyChallenge.awardId,
            dualCustodyChallenge.winnerName,
            dualCustodyChallenge.prizeValue,
            {
              idempotencyKey: dualCustodyChallenge.idempotencyKey,
              approverPin: pin,
              idOverride: dualCustodyChallenge.idOverride,
              w9Resolution: dualCustodyChallenge.w9Resolution,
            }
          )}
          onCancel={() => { setDualCustodyChallenge(null); setDualCustodyError(''); }}
        />
      )}
      <ConfirmDialog />
    </div>
  );
}
