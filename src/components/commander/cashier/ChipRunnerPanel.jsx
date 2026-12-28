/**
 * Cash-Game Chip-Runner Custody Pipeline Panel (P5-11)
 *
 * Displays active chip-runner tickets across the 4-state custody workflow:
 *   requested -> picked_up (Runner PIN) -> cage_filled (cash_transaction_id) -> delivered
 * plus audited cancellations.
 */
import { useState, useEffect, useCallback } from 'react';
import { RefreshCw, CheckCircle2, XCircle, Loader2, Coins } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { SatinButton } from '../shared/Satin';

const STATUS_BADGES = {
  requested: 'bg-[#132A42] text-[#F2F7FF] border-[#445E77]',
  picked_up: 'bg-[#1054AE]/25 text-[#F2F7FF] border-[#1054AE]',
  cage_filled: 'bg-[#1054AE]/40 text-[#F2F7FF] border-[#445E77]',
  delivered: 'bg-[#0F2236] text-[#F2F7FF] border-[#445E77]',
  cancelled: 'bg-red-500/20 text-red-200 border-red-400/40',
};

export default function ChipRunnerPanel({ venueId }) {
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [busyId, setBusyId] = useState('');

  // New request form
  const [tableNumber, setTableNumber] = useState('');
  const [seatNumber, setSeatNumber] = useState('');
  const [amount, setAmount] = useState('');
  const [runnerPin, setRunnerPin] = useState('');
  const [cashTxId, setCashTxId] = useState('');

  const loadTickets = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(`/api/commander/cashier/chip-runner?venue_id=${encodeURIComponent(venueId)}`);
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg('Could Not Load Chip Runner Queue');
        setTickets([]);
        return;
      }
      const payload = apiData(json);
      setTickets(asArray(payload.tickets));
    } catch {
      setErrorMsg('Could Not Load Chip Runner Queue');
      setTickets([]);
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => { loadTickets(); }, [loadTickets]);

  async function handleCreateTicket(e) {
    e.preventDefault();
    setErrorMsg('');
    const idempotencyKey = `cr-${venueId}-${tableNumber}-${seatNumber}-${Date.now()}`;
    try {
      const res = await commanderFetch('/api/commander/cashier/chip-runner', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-idempotency-key': idempotencyKey,
        },
        body: JSON.stringify({
          venue_id: Number(venueId),
          table_number: Number(tableNumber),
          seat_number: Number(seatNumber),
          amount: Number(amount),
          idempotency_key: idempotencyKey,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(json?.error?.message || 'Could Not Create Chip Runner Ticket');
        return;
      }
      setTableNumber('');
      setSeatNumber('');
      setAmount('');
      await loadTickets();
    } catch {
      setErrorMsg('Network Error Creating Chip Runner Ticket');
    }
  }

  async function advanceTicket(ticketId, nextStatus, extra = {}) {
    setBusyId(ticketId);
    setErrorMsg('');
    try {
      const res = await commanderFetch('/api/commander/cashier/chip-runner', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticket_id: ticketId,
          next_status: nextStatus,
          ...extra,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(json?.error?.message || `Could Not Transition Ticket To ${nextStatus}`);
        return;
      }
      await loadTickets();
    } catch {
      setErrorMsg('Network Error Updating Chip Runner Ticket');
    } finally {
      setBusyId('');
    }
  }

  return (
    <div className="rounded-xl border border-[#445E77] bg-[#0A1829] p-4 space-y-4 text-sm text-[#F2F7FF]">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Coins className="w-4 h-4 text-[#F2F7FF]" />
          <h3 className="font-bold text-white">Chip-Runner Custody Pipeline</h3>
        </div>
        <SatinButton variant="secondary" onClick={loadTickets} disabled={loading} className="px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5">
          {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
          Refresh
        </SatinButton>
      </div>

      <form onSubmit={handleCreateTicket} className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <input
          type="number"
          min="1"
          placeholder="Table #"
          value={tableNumber}
          onChange={(e) => setTableNumber(e.target.value)}
          required
          className="rounded bg-[#132A42] border border-[#445E77] px-3 py-2 text-white"
        />
        <input
          type="number"
          min="1"
          max="10"
          placeholder="Seat #"
          value={seatNumber}
          onChange={(e) => setSeatNumber(e.target.value)}
          required
          className="rounded bg-[#132A42] border border-[#445E77] px-3 py-2 text-white"
        />
        <input
          type="number"
          min="1"
          step="1"
          placeholder="Amount ($)"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          required
          className="rounded bg-[#132A42] border border-[#445E77] px-3 py-2 text-white"
        />
        <SatinButton type="submit" variant="primary" className="px-3 py-2 text-xs font-semibold">
          Request Runner
        </SatinButton>
      </form>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input
          type="password"
          placeholder="Runner PIN (For Pickup)"
          value={runnerPin}
          onChange={(e) => setRunnerPin(e.target.value)}
          className="rounded bg-[#132A42] border border-[#445E77] px-3 py-1.5 text-xs text-white"
        />
        <input
          type="text"
          placeholder="Cage Cash Tx ID (For Fill)"
          value={cashTxId}
          onChange={(e) => setCashTxId(e.target.value)}
          className="rounded bg-[#132A42] border border-[#445E77] px-3 py-1.5 text-xs text-white"
        />
      </div>

      {errorMsg && (
        <div className="rounded border border-red-400/40 bg-red-500/15 px-3 py-2 text-xs text-red-200">{errorMsg}</div>
      )}

      <div className="space-y-2">
        {tickets.length === 0 && !loading && !errorMsg && (
          <div className="text-xs text-[#9FB3C8] py-4 text-center">No Active Chip-Runner Tickets</div>
        )}
        {tickets.map((t) => (
          <div key={t.id} className="rounded-lg border border-white/10 bg-white/5 p-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-semibold text-white">
                Table {t.table_number} / Seat {t.seat_number} - ${Number(t.amount || 0).toLocaleString()}
              </div>
              <span className={`inline-block mt-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase ${STATUS_BADGES[t.status] || 'bg-white/10 text-white'}`}>
                {String(t.status || '').replace(/_/g, ' ')}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {t.status === 'requested' && (
                <>
                  <SatinButton
                    variant="secondary"
                    disabled={busyId === t.id}
                    onClick={() => advanceTicket(t.id, 'picked_up', { runner_pin: runnerPin })}
                    className="px-3 py-1.5 text-xs font-semibold"
                  >
                    Mark Picked Up
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    disabled={busyId === t.id}
                    onClick={() => advanceTicket(t.id, 'cancelled', { cancel_reason: 'Cancelled By Staff' })}
                    className="px-3 py-1.5 text-xs font-semibold flex items-center gap-1"
                  >
                    <XCircle className="w-3.5 h-3.5" /> Cancel
                  </SatinButton>
                </>
              )}
              {t.status === 'picked_up' && (
                <SatinButton
                  variant="primary"
                  disabled={busyId === t.id}
                  onClick={() => advanceTicket(t.id, 'cage_filled', { cash_transaction_id: cashTxId })}
                  className="px-3 py-1.5 text-xs font-semibold"
                >
                  Record Cage Fill
                </SatinButton>
              )}
              {t.status === 'cage_filled' && (
                <SatinButton
                  variant="primary"
                  disabled={busyId === t.id}
                  onClick={() => advanceTicket(t.id, 'delivered')}
                  className="px-3 py-1.5 text-xs font-semibold flex items-center gap-1"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" /> Confirm Delivered
                </SatinButton>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
