/**
 * Print Station Quick-Print Modals (Phase-5 P5-06 monolith modularization).
 * Reusable lazy-loaded modals for Cash Game Seat Slip, Member Club Card QR,
 * and IRS Form W-2G Tax Receipt quick-printing from `/commander/print-station`.
 */
import { Loader2, X } from 'lucide-react';
import { SatinButton } from '../shared/Satin';

export default function PrintStationQuickModals({
  quickModal,
  setQuickModal,
  quickLoading,
  cashForm,
  setCashForm,
  handlePrintCashSeat,
  memberSearch,
  setMemberSearch,
  filteredMembers,
  handlePrintMemberCard,
  taxEvents,
  handlePrintW2G,
}) {
  if (quickModal === 'cash_seat') {
    return (
      <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4" onClick={() => setQuickModal(null)}>
        <form
          onSubmit={handlePrintCashSeat}
          onClick={(e) => e.stopPropagation()}
          className="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-md p-5 space-y-3"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-white">Print Cash Game Seat Slip</h2>
            <button type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="text-[#BDD0E2] min-w-[44px] min-h-[44px] flex items-center justify-center">
              <X className="w-5 h-5" />
            </button>
          </div>
          <div>
            <label className="block text-xs font-bold text-[#BDD0E2] mb-1">Player Name</label>
            <input
              type="text"
              value={cashForm.player_name}
              onChange={(e) => setCashForm((f) => ({ ...f, player_name: e.target.value }))}
              placeholder="Player Name"
              className="w-full min-h-[44px] rounded-xl bg-[#040D18] border border-[#445E77] px-3 text-sm text-white"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-bold text-[#BDD0E2] mb-1">Game Type</label>
              <input
                type="text"
                value={cashForm.game_type}
                onChange={(e) => setCashForm((f) => ({ ...f, game_type: e.target.value }))}
                placeholder="NLH"
                className="w-full min-h-[44px] rounded-xl bg-[#040D18] border border-[#445E77] px-3 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#BDD0E2] mb-1">Stakes</label>
              <input
                type="text"
                value={cashForm.stakes}
                onChange={(e) => setCashForm((f) => ({ ...f, stakes: e.target.value }))}
                placeholder="$1/$2"
                className="w-full min-h-[44px] rounded-xl bg-[#040D18] border border-[#445E77] px-3 text-sm text-white"
              />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-xs font-bold text-[#BDD0E2] mb-1">Table</label>
              <input
                type="text"
                value={cashForm.table_number}
                onChange={(e) => setCashForm((f) => ({ ...f, table_number: e.target.value }))}
                className="w-full min-h-[44px] rounded-xl bg-[#040D18] border border-[#445E77] px-3 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#BDD0E2] mb-1">Seat</label>
              <input
                type="text"
                value={cashForm.seat_number}
                onChange={(e) => setCashForm((f) => ({ ...f, seat_number: e.target.value }))}
                className="w-full min-h-[44px] rounded-xl bg-[#040D18] border border-[#445E77] px-3 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#BDD0E2] mb-1">Buy-In ($)</label>
              <input
                type="text"
                value={cashForm.buyin_amount}
                onChange={(e) => setCashForm((f) => ({ ...f, buyin_amount: e.target.value }))}
                placeholder="300"
                className="w-full min-h-[44px] rounded-xl bg-[#040D18] border border-[#445E77] px-3 text-sm text-white"
              />
            </div>
          </div>
          <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold">
            Print 80mm Cash Seat Receipt
          </SatinButton>
        </form>
      </div>
    );
  }

  if (quickModal === 'member_card') {
    return (
      <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4" onClick={() => setQuickModal(null)}>
        <div
          onClick={(e) => e.stopPropagation()}
          className="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-md p-5 space-y-3 max-h-[85vh] flex flex-col"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-white">Print Member Club Card With QR</h2>
            <button type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="text-[#BDD0E2] min-w-[44px] min-h-[44px] flex items-center justify-center">
              <X className="w-5 h-5" />
            </button>
          </div>
          <input
            type="text"
            value={memberSearch}
            onChange={(e) => setMemberSearch(e.target.value)}
            placeholder="Search Member Name Or Number..."
            className="w-full min-h-[44px] rounded-xl bg-[#040D18] border border-[#445E77] px-3 text-sm text-white"
          />
          <div className="flex-1 overflow-y-auto space-y-2">
            {quickLoading ? (
              <div className="py-8 text-center"><Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin mx-auto" /></div>
            ) : filteredMembers.length === 0 ? (
              <p className="text-sm text-[#BDD0E2] text-center py-6">No Members Found</p>
            ) : (
              filteredMembers.slice(0, 25).map((m) => (
                <div key={m.id} className="bg-[#040D18] border border-[#445E77] rounded-xl p-3 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-white truncate">{`${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Member'}</p>
                    <p className="text-xs text-[#BDD0E2]">#{m.member_number || m.id} · {m.membership_tier || 'Member'}</p>
                  </div>
                  <SatinButton
                    variant="primary"
                    onClick={() => handlePrintMemberCard(m.id)}
                    className="px-3 py-2 min-h-[44px] rounded-lg text-white text-xs font-bold shrink-0"
                  >
                    Print Card
                  </SatinButton>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    );
  }

  if (quickModal === 'w2g') {
    return (
      <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4" onClick={() => setQuickModal(null)}>
        <div
          onClick={(e) => e.stopPropagation()}
          className="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-md p-5 space-y-3 max-h-[85vh] flex flex-col"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-white">Print IRS Form W-2G Tax Receipt</h2>
            <button type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="text-[#BDD0E2] min-w-[44px] min-h-[44px] flex items-center justify-center">
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto space-y-2">
            {quickLoading ? (
              <div className="py-8 text-center"><Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin mx-auto" /></div>
            ) : taxEvents.length === 0 ? (
              <p className="text-sm text-[#BDD0E2] text-center py-6">No Reportable W-2G Tax Events Found</p>
            ) : (
              taxEvents.map((ev) => (
                <div key={ev.id} className="bg-[#040D18] border border-[#445E77] rounded-xl p-3 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-white truncate">{ev.player_name || 'Player'}</p>
                    <p className="text-xs text-[#BDD0E2]">
                      {ev.event_date || ''} · Net ${Number(ev.net_amount || 0).toLocaleString()}
                    </p>
                  </div>
                  <SatinButton
                    variant="primary"
                    onClick={() => handlePrintW2G(ev)}
                    className="px-3 py-2 min-h-[44px] rounded-lg text-white text-xs font-bold shrink-0"
                  >
                    Print W-2G
                  </SatinButton>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    );
  }

  return null;
}
