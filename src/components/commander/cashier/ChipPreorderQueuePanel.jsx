/**
 * Pre-Order Chips / Digital Rebuy Queue Panel
 * Lazy-loaded inside /commander/cashier via next/dynamic({ ssr: false }).
 */
import { useState, useEffect, useCallback } from 'react';
import { Coins, Plus, CheckCircle2, PackageCheck, XCircle, Loader2, RefreshCw } from 'lucide-react';
import { cageFetch as commanderFetch } from '../../../lib/commander/cageFetch';
import { apiData } from '../../../lib/commander/apiShape';

const MEMBER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `member` (optional) is the member selected at the cashier. When it is a
 * real member record the new order is recorded for that member by id, so the
 * pickup banner finds it by id and not by a shared name.
 */
export default function ChipPreorderQueuePanel({ venueId, member = null } = {}) {
  const memberId = member && MEMBER_ID_RE.test(String(member.id || '')) ? String(member.id) : null;
  const memberName = memberId
    ? String(member.player_name || `${member.first_name || ''} ${member.last_name || ''}`).trim()
    : '';
  const [linkMember, setLinkMember] = useState(true);
  const [orders, setOrders] = useState([]);
  const [summary, setSummary] = useState({ requested_count: 0, racked_count: 0, total_value: 0 });
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [notice, setNotice] = useState(null);

  const [playerName, setPlayerName] = useState('');
  const [tableNumber, setTableNumber] = useState('');
  const [seatNumber, setSeatNumber] = useState('');
  const [chips5, setChips5] = useState(20);
  const [chips25, setChips25] = useState(8);
  const [chips100, setChips100] = useState(2);
  const [submitting, setSubmitting] = useState(false);

  // Selecting another member starts from that member, linked.
  useEffect(() => {
    setLinkMember(true);
    if (memberId && memberName) setPlayerName(memberName);
  }, [memberId, memberName]);
  const sendMemberId = memberId && linkMember ? memberId : null;

  const loadOrders = useCallback(async () => {
    setLoading(true);
    try {
      const res = await commanderFetch('/api/commander/cashier/chip-preorder');
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success) {
        const d = apiData(json) || {};
        setOrders(Array.isArray(d.orders) ? d.orders : []);
        setSummary(d.summary || { requested_count: 0, racked_count: 0, total_value: 0 });
      } else {
        setNotice({ type: 'error', text: 'Could Not Load Chip Pre-Orders' });
      }
    } catch {
      setNotice({ type: 'error', text: 'Connection Error Loading Chip Pre-Orders' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  const previewTotal =
    (Math.max(0, Number(chips5) || 0) * 5) +
    (Math.max(0, Number(chips25) || 0) * 25) +
    (Math.max(0, Number(chips100) || 0) * 100);

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!playerName.trim() || previewTotal <= 0) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await commanderFetch('/api/commander/cashier/chip-preorder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          player_name: playerName.trim(),
          ...(sendMemberId ? { member_id: sendMemberId } : {}),
          table_number: tableNumber ? Number(tableNumber) : 0,
          seat_number: seatNumber ? Number(seatNumber) : null,
          denominations: {
            '5': Math.max(0, Number(chips5) || 0),
            '25': Math.max(0, Number(chips25) || 0),
            '100': Math.max(0, Number(chips100) || 0),
          },
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        setNotice({ type: 'error', text: json?.error?.message || 'Failed To Create Chip Pre-Order' });
        return;
      }
      setPlayerName('');
      setTableNumber('');
      setSeatNumber('');
      setShowForm(false);
      setNotice({ type: 'success', text: 'Chip Pre-Order Queued For Rack' });
      await loadOrders();
    } catch {
      setNotice({ type: 'error', text: 'Connection Error Creating Chip Pre-Order' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleTransition = async (orderId, nextStage) => {
    setBusyId(orderId);
    setNotice(null);
    try {
      const res = await commanderFetch('/api/commander/cashier/chip-preorder', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, id: orderId, stage: nextStage }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        setNotice({ type: 'error', text: json?.error?.message || 'Could Not Update Order Stage' });
        return;
      }
      await loadOrders();
    } catch {
      setNotice({ type: 'error', text: 'Connection Error Updating Chip Pre-Order' });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="rounded-2xl bg-[#0A1829] border border-[#445E77] p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#1054AE]/15 flex items-center justify-center">
            <Coins className="w-4 h-4 text-[#F2F7FF]" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-white">Pre-Order Chips &amp; Digital Rebuy Queue</h2>
            <p className="text-xs text-[#BDD0E2]">
              {summary.requested_count || 0} Requested, {summary.racked_count || 0} Racked (${(summary.total_value || 0).toLocaleString()} Active)
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadOrders}
            disabled={loading}
            className="px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="px-3 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#1054AE] text-xs font-bold text-white flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" />
            New Chip Pre-Order
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`rounded-xl px-3 py-2 text-xs font-semibold border ${
            notice.type === 'success'
              ? 'bg-[#0C55C0]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              : 'bg-[#2A0A0A] border-[#EF4444]/40 text-[#EF4444]'
          }`}
        >
          {notice.text}
        </div>
      )}

      {showForm && (
        <form onSubmit={handleCreate} className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3.5 space-y-3">
          <div className="grid sm:grid-cols-3 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-[#9FB3C8] mb-1">Player Name</label>
              <input
                type="text"
                value={playerName}
                onChange={(e) => setPlayerName(e.target.value)}
                placeholder="Player Full Name"
                required
                className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#9FB3C8] mb-1">Table Number</label>
              <input
                type="number"
                min={0}
                value={tableNumber}
                onChange={(e) => setTableNumber(e.target.value)}
                placeholder="0 For Waitlist"
                className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#9FB3C8] mb-1">Seat Number</label>
              <input
                type="number"
                min={1}
                max={10}
                value={seatNumber}
                onChange={(e) => setSeatNumber(e.target.value)}
                placeholder="Optional"
                className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
              />
            </div>
          </div>
          {memberId && (
            <label className="flex items-center gap-2 text-xs font-semibold text-[#F2F7FF]">
              <input
                type="checkbox"
                checked={linkMember}
                onChange={(e) => setLinkMember(e.target.checked)}
                className="w-4 h-4 accent-[#0C55C0]"
              />
              Record This Order For {memberName || 'The Selected Member'}
            </label>
          )}
          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-[#9FB3C8] mb-1">$5 Chips</label>
              <input
                type="number"
                min={0}
                value={chips5}
                onChange={(e) => setChips5(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#9FB3C8] mb-1">$25 Chips</label>
              <input
                type="number"
                min={0}
                value={chips25}
                onChange={(e) => setChips25(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#9FB3C8] mb-1">$100 Chips</label>
              <input
                type="number"
                min={0}
                value={chips100}
                onChange={(e) => setChips100(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
              />
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-[#F2F7FF]">
              Rack Total: ${previewTotal.toLocaleString()}
            </span>
            <button
              type="submit"
              disabled={submitting || previewTotal <= 0}
              className="px-4 py-2 rounded-lg bg-[#0C55C0] hover:bg-[#285681] text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
            >
              {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              Queue Rack Order
            </button>
          </div>
        </form>
      )}

      {orders.length === 0 ? (
        <p className="text-xs text-[#9FB3C8] py-2">No Active Chip Pre-Orders In Queue.</p>
      ) : (
        <div className="space-y-2">
          {orders.map((order) => (
            <div
              key={order.id}
              className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-white">{order.player_name}</span>
                  <span className="text-xs font-bold text-[#F2F7FF]">
                    ${Number(order.total_amount || 0).toLocaleString()}
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-[#132A42] text-[#F2F7FF] border border-[#1054AE]/30">
                    {order.stage === 'racked' ? 'Racked' : 'Requested'}
                  </span>
                  {!order.member_id && (
                    <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-[#132A42] text-[#BDD0E2] border border-[#445E77]">
                      Name Only
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#9FB3C8] mt-0.5">
                  {order.table_number ? `Table ${order.table_number}` : 'Waitlist Pickup'}
                  {order.seat_number ? ` Seat ${order.seat_number}` : ''} | $5x{order.denominations?.['5'] || 0}, $25x{order.denominations?.['25'] || 0}, $100x{order.denominations?.['100'] || 0}
                </p>
              </div>

              <div className="flex items-center gap-1.5">
                {order.stage === 'requested' && (
                  <button
                    type="button"
                    disabled={busyId === order.id}
                    onClick={() => handleTransition(order.id, 'racked')}
                    className="px-3 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#1054AE] text-white text-xs font-semibold flex items-center gap-1 disabled:opacity-50"
                  >
                    <PackageCheck className="w-3.5 h-3.5" />
                    Mark Racked
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyId === order.id}
                  onClick={() => handleTransition(order.id, 'delivered')}
                  className="px-3 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#285681] text-white text-xs font-semibold flex items-center gap-1 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Deliver
                </button>
                <button
                  type="button"
                  disabled={busyId === order.id}
                  onClick={() => handleTransition(order.id, 'cancelled')}
                  className="px-2.5 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#EF4444]/20 border border-[#445E77] text-[#EF4444] text-xs font-semibold flex items-center gap-1 disabled:opacity-50"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  Cancel
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
