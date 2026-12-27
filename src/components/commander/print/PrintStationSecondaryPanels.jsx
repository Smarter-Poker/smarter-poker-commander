import { X } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import {
  buildTaxComplianceFormsSummary,
  translatePublicTournamentLabel,
} from '../../../lib/commander/tournamentAnalytics';
import { generateQrSvg } from '../../../lib/commander/qrSvg';
import { isReportable } from '../../../lib/commander/w2gRules';

export default function PrintStationSecondaryPanels({
  quickModal,
  setQuickModal,
  venueName,
  structurePrintLang,
  setStructurePrintLang,
  handlePrintTournamentThermalSlip,
  seatAddonForm,
  setSeatAddonForm,
  bagTagForm,
  setBagTagForm,
  voucherForm,
  setVoucherForm,
  payoutSlipForm,
  setPayoutSlipForm,
  satVoucherForm,
  setSatVoucherForm,
  vaultManifestForm,
  setVaultManifestForm,
  wristbandForm,
  setWristbandForm,
  expressPassForm,
  setExpressPassForm,
  tax5754Form,
  setTax5754Form,
  stationTournaments,
  selectedStationTournamentId,
  setSelectedStationTournamentId,
  structurePrintForm,
  setStructurePrintForm,
  ftDealForm,
  setFtDealForm,
  preRegTicketForm,
  setPreRegTicketForm,
  winLossForm,
  setWinLossForm,
  winnerPressForm,
  setWinnerPressForm,
}) {
  return (
    <>
      <div
        data-testid="print-station-bilingual-toggle-bar"
        className="flex items-center justify-between gap-2 flex-wrap rounded-xl bg-[#0D192E] border border-[#1E3A5F] px-3 py-2"
      >
        <span className="text-xs font-bold text-[#A9BDD1]">
          Bilingual Print Language ({translatePublicTournamentLabel('Official Structure Sheet', structurePrintLang)})
        </span>
        <div className="flex items-center gap-1.5">
          <SatinButton
            variant={structurePrintLang === 'en' ? 'primary' : 'secondary'}
            size="sm"
            type="button"
            pressed={structurePrintLang === 'en'}
            data-testid="print-station-lang-en-btn"
            onClick={() => setStructurePrintLang('en')}
            className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-extrabold"
          >
            EN
          </SatinButton>
          <SatinButton
            variant={structurePrintLang === 'es' ? 'primary' : 'secondary'}
            size="sm"
            type="button"
            pressed={structurePrintLang === 'es'}
            data-testid="print-station-lang-es-btn"
            onClick={() => setStructurePrintLang('es')}
            className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-extrabold"
          >
            ES
          </SatinButton>
        </div>
      </div>

      {quickModal === 'tournament_seat_addon' && (
        <form onSubmit={(e) => handlePrintTournamentThermalSlip('tournament_seat_addon', e)} className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-white">Tournament Seat + Dealer Add-On Receipt (80mm)</h2>
            <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="min-h-[44px] min-w-[44px] p-1.5 justify-center text-[#A9BDD1]">
              <X className="w-5 h-5" />
            </SatinButton>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2.5">
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Player Name</label>
                <input type="text" value={seatAddonForm.player_name} onChange={(e) => setSeatAddonForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Player Name" className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament</label>
                  <input type="text" value={seatAddonForm.tournament_name} onChange={(e) => setSeatAddonForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Flight</label>
                  <input type="text" value={seatAddonForm.flight_label} onChange={(e) => setSeatAddonForm((f) => ({ ...f, flight_label: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Table #</label>
                  <input type="text" value={seatAddonForm.table_number} onChange={(e) => setSeatAddonForm((f) => ({ ...f, table_number: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Seat #</label>
                  <input type="text" value={seatAddonForm.seat_number} onChange={(e) => setSeatAddonForm((f) => ({ ...f, seat_number: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Buy-In ($)</label>
                  <input type="number" value={seatAddonForm.buyin_amount} onChange={(e) => setSeatAddonForm((f) => ({ ...f, buyin_amount: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Entry Fee ($)</label>
                  <input type="number" value={seatAddonForm.buyin_fee} onChange={(e) => setSeatAddonForm((f) => ({ ...f, buyin_fee: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Start Chips</label>
                  <input type="number" value={seatAddonForm.starting_chips} onChange={(e) => setSeatAddonForm((f) => ({ ...f, starting_chips: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Add-On ($)</label>
                  <input type="number" value={seatAddonForm.dealer_addon_cost} onChange={(e) => setSeatAddonForm((f) => ({ ...f, dealer_addon_cost: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Add-On Chips</label>
                  <input type="number" value={seatAddonForm.dealer_addon_chips} onChange={(e) => setSeatAddonForm((f) => ({ ...f, dealer_addon_chips: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
              </div>
            </div>
            <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
              <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
              <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">Tournament Seat &amp; Dealer Add-On</p>
              <p className="text-center font-bold">{seatAddonForm.tournament_name}{seatAddonForm.flight_label ? ` · ${seatAddonForm.flight_label}` : ''}</p>
              <p className="text-center font-black text-base uppercase">{seatAddonForm.player_name || 'PLAYER NAME'}</p>
              <div className="grid grid-cols-2 gap-3 px-4">
                <div className="border-2 border-black text-center py-1"><div className="text-[10px] font-bold uppercase">Table</div><div className="text-xl font-black">{seatAddonForm.table_number || '--'}</div></div>
                <div className="border-2 border-black text-center py-1"><div className="text-[10px] font-bold uppercase">Seat</div><div className="text-xl font-black">{seatAddonForm.seat_number || '--'}</div></div>
              </div>
              <div className="border-t border-dashed border-black pt-1.5 space-y-1">
                <div className="flex justify-between"><span>Buy-In + Fee:</span><span className="font-bold">${(Number(seatAddonForm.buyin_amount || 0) + Number(seatAddonForm.buyin_fee || 0)).toLocaleString()}</span></div>
                <div className="flex justify-between"><span>Dealer Add-On:</span><span className="font-bold">${Number(seatAddonForm.dealer_addon_cost || 0).toLocaleString()} (+{Number(seatAddonForm.dealer_addon_chips || 0).toLocaleString()})</span></div>
                <div className="flex justify-between font-black border-t border-black pt-1"><span>Total Paid:</span><span>${(Number(seatAddonForm.buyin_amount || 0) + Number(seatAddonForm.buyin_fee || 0) + Number(seatAddonForm.dealer_addon_cost || 0)).toLocaleString()}</span></div>
                <div className="flex justify-between font-bold"><span>Total Stack:</span><span>{(Number(seatAddonForm.starting_chips || 0) + Number(seatAddonForm.dealer_addon_chips || 0)).toLocaleString()} Chips</span></div>
              </div>
            </div>
          </div>
          <SatinButton variant="primary" type="submit" className="w-full px-2 min-h-[44px] rounded-xl text-white text-sm font-bold justify-center">
            Print 80mm Tournament Seat + Dealer Add-On Receipt
          </SatinButton>
        </form>
      )}

      {quickModal === 'bag_and_tag' && (
        <form onSubmit={(e) => handlePrintTournamentThermalSlip('bag_and_tag', e)} className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-white">Bag &amp; Tag Chip-Bag Label (80mm)</h2>
            <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="min-h-[44px] min-w-[44px] p-1.5 justify-center text-[#A9BDD1]">
              <X className="w-5 h-5" />
            </SatinButton>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2.5">
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Player Name</label>
                <input type="text" value={bagTagForm.player_name} onChange={(e) => setBagTagForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Player Name" className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament</label>
                  <input type="text" value={bagTagForm.tournament_name} onChange={(e) => setBagTagForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Flight</label>
                  <input type="text" value={bagTagForm.flight_label} onChange={(e) => setBagTagForm((f) => ({ ...f, flight_label: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Exact Chips</label>
                  <input type="number" value={bagTagForm.exact_chips} onChange={(e) => setBagTagForm((f) => ({ ...f, exact_chips: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Bag # (Optional)</label>
                  <input type="text" value={bagTagForm.bag_number} onChange={(e) => setBagTagForm((f) => ({ ...f, bag_number: e.target.value }))} placeholder="104" className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Day 2 Table</label>
                  <input type="text" value={bagTagForm.day2_table} onChange={(e) => setBagTagForm((f) => ({ ...f, day2_table: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Day 2 Seat</label>
                  <input type="text" value={bagTagForm.day2_seat} onChange={(e) => setBagTagForm((f) => ({ ...f, day2_seat: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Day 2 Resume Time</label>
                <input type="text" value={bagTagForm.resume_time} onChange={(e) => setBagTagForm((f) => ({ ...f, resume_time: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
            </div>
            <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
              <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
              <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">Bag &amp; Tag Chip-Bag Label</p>
              <p className="text-center font-bold">{bagTagForm.tournament_name} · {bagTagForm.flight_label}</p>
              <p className="text-center font-black text-base uppercase">{bagTagForm.player_name || 'PLAYER NAME'}</p>
              <div className="border-y border-black py-1.5 text-center">
                <div className="text-[10px] font-bold uppercase">Exact Bagged Chips</div>
                <div className="text-2xl font-mono font-black">{Number(bagTagForm.exact_chips || 0).toLocaleString()}</div>
              </div>
              <div className="grid grid-cols-2 gap-3 px-4">
                <div className="border-2 border-black text-center py-1"><div className="text-[10px] font-bold uppercase">Day 2 Table</div><div className="text-lg font-black">{bagTagForm.day2_table || 'TBD'}</div></div>
                <div className="border-2 border-black text-center py-1"><div className="text-[10px] font-bold uppercase">Day 2 Seat</div><div className="text-lg font-black">{bagTagForm.day2_seat || 'TBD'}</div></div>
              </div>
              <div className="pt-2 space-y-3">
                <div className="border-b border-black pt-3 text-[10px] font-bold uppercase">Player Verification Signature</div>
                <div className="border-b border-black pt-3 text-[10px] font-bold uppercase">Dealer / Floor Verification Signature</div>
              </div>
            </div>
          </div>
          <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold justify-center">
            Print 80mm Bag &amp; Tag Chip-Bag Label
          </SatinButton>
        </form>
      )}

      {quickModal === 'bounty_reentry_voucher' && (
        <form onSubmit={(e) => handlePrintTournamentThermalSlip('bounty_reentry_voucher', e)} className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-white">Bounty / Re-Entry Voucher (80mm)</h2>
            <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="min-h-[44px] min-w-[44px] p-1.5 justify-center text-[#A9BDD1]">
              <X className="w-5 h-5" />
            </SatinButton>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2.5">
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Voucher Type</label>
                <select value={voucherForm.voucher_type} onChange={(e) => setVoucherForm((f) => ({ ...f, voucher_type: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white">
                  <option value="bounty">Bounty Knockout Voucher</option>
                  <option value="mystery_bounty">Mystery Bounty Pull Ticket</option>
                  <option value="reentry">Tournament Re-Entry Voucher</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Player Name</label>
                <input type="text" value={voucherForm.player_name} onChange={(e) => setVoucherForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Player Name" className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament</label>
                <input type="text" value={voucherForm.tournament_name} onChange={(e) => setVoucherForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Table #</label>
                  <input type="text" value={voucherForm.table_number} onChange={(e) => setVoucherForm((f) => ({ ...f, table_number: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Seat #</label>
                  <input type="text" value={voucherForm.seat_number} onChange={(e) => setVoucherForm((f) => ({ ...f, seat_number: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Value ($)</label>
                  <input type="number" value={voucherForm.amount} onChange={(e) => setVoucherForm((f) => ({ ...f, amount: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Quantity</label>
                  <input type="number" min="1" value={voucherForm.quantity} onChange={(e) => setVoucherForm((f) => ({ ...f, quantity: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
              </div>
            </div>
            <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
              <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
              <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">
                {voucherForm.voucher_type === 'reentry' ? 'Tournament Re-Entry Voucher' : voucherForm.voucher_type === 'mystery_bounty' ? 'Mystery Bounty Pull Ticket' : 'Bounty Knockout Voucher'}
              </p>
              <p className="text-center font-bold">{voucherForm.tournament_name}</p>
              <p className="text-center font-black text-base uppercase">{voucherForm.player_name || 'PLAYER NAME'}</p>
              <div className="border-t border-dashed border-black pt-2 space-y-1">
                <div className="flex justify-between"><span>Table / Seat:</span><span className="font-bold">Table {voucherForm.table_number || '--'} · Seat {voucherForm.seat_number || '--'}</span></div>
                <div className="flex justify-between"><span>Quantity:</span><span className="font-bold">{Number(voucherForm.quantity || 1)} × Voucher</span></div>
                {Number(voucherForm.amount || 0) > 0 && (
                  <div className="flex justify-between font-black text-sm"><span>Voucher Value:</span><span>${Number(voucherForm.amount || 0).toLocaleString()}</span></div>
                )}
              </div>
              <div className="border-b border-black pt-5 text-[10px] font-bold uppercase">Floor / Cashier Authorization</div>
            </div>
          </div>
          <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold justify-center">
            Print 80mm Bounty / Re-Entry Voucher
          </SatinButton>
        </form>
      )}

      {quickModal === 'payout_w2g_slip' && (() => {
        const grossVal = Number(payoutSlipForm.gross_payout || 0);
        const buyinVal = Number(payoutSlipForm.buyin_amount || 0);
        const withheldVal = Number(payoutSlipForm.federal_withheld || 0);
        const netVal = Math.max(0, grossVal - buyinVal);
        const w2gFlag = isReportable('tournament_win', netVal);
        return (
          <form onSubmit={(e) => handlePrintTournamentThermalSlip('payout_w2g_slip', e)} className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-white">Payout &amp; IRS W-2G Compliance Slip (80mm)</h2>
              <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="min-h-[44px] min-w-[44px] p-1.5 justify-center text-[#A9BDD1]">
                <X className="w-5 h-5" />
              </SatinButton>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2.5">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Winner Name</label>
                  <input type="text" value={payoutSlipForm.player_name} onChange={(e) => setPayoutSlipForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Winner Name" className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament</label>
                    <input type="text" value={payoutSlipForm.tournament_name} onChange={(e) => setPayoutSlipForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Place</label>
                    <input type="number" min="1" value={payoutSlipForm.finish_position} onChange={(e) => setPayoutSlipForm((f) => ({ ...f, finish_position: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Gross ($)</label>
                    <input type="number" value={payoutSlipForm.gross_payout} onChange={(e) => setPayoutSlipForm((f) => ({ ...f, gross_payout: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Buy-In ($)</label>
                    <input type="number" value={payoutSlipForm.buyin_amount} onChange={(e) => setPayoutSlipForm((f) => ({ ...f, buyin_amount: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Withheld ($)</label>
                    <input type="number" value={payoutSlipForm.federal_withheld} onChange={(e) => setPayoutSlipForm((f) => ({ ...f, federal_withheld: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                </div>
                {w2gFlag && (
                  <div className="rounded-xl bg-[#EF4444]/15 border border-[#EF4444] p-3 text-xs font-bold text-[#F2F7FF]">
                    Auto-Flagged: Net Profit (${netVal.toLocaleString()}) Exceeds $5,000 IRS Form W-2G Threshold.
                  </div>
                )}
              </div>
              <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
                <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
                <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">Tournament Payout &amp; Tax Slip</p>
                <p className="text-center font-bold">{payoutSlipForm.tournament_name} · #{payoutSlipForm.finish_position || '--'}</p>
                <p className="text-center font-black text-base uppercase">{payoutSlipForm.player_name || 'WINNER NAME'}</p>
                <div className="border-t border-dashed border-black pt-1.5 space-y-1">
                  <div className="flex justify-between"><span>Gross Payout:</span><span className="font-bold">${grossVal.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span></div>
                  <div className="flex justify-between"><span>Less Buy-In:</span><span>${buyinVal.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span></div>
                  <div className="flex justify-between font-bold"><span>Net Profit:</span><span>${netVal.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span></div>
                  <div className="flex justify-between font-black border-t border-black pt-1 text-sm"><span>Disbursement:</span><span>${Math.max(0, grossVal - withheldVal).toLocaleString('en-US', { minimumFractionDigits: 2 })}</span></div>
                </div>
                {w2gFlag ? (
                  <div className="border-2 border-black p-1.5 text-center font-black text-[11px] uppercase">
                    IRS Form W-2G Required · Net &gt; $5,000
                  </div>
                ) : (
                  <p className="text-center text-[10px]">Below $5,000 W-2G Reporting Threshold</p>
                )}
                <div className="border-b border-black pt-3 text-[10px] font-bold uppercase">Winner Signature</div>
                <div className="border-b border-black pt-3 text-[10px] font-bold uppercase">Cage / Director Signature</div>
              </div>
            </div>
            <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold justify-center">
              Print 80mm Payout &amp; W-2G Compliance Slip
            </SatinButton>
          </form>
        );
      })()}

      {quickModal === 'satellite_voucher' && (() => {
        const previewCode = satVoucherForm.voucher_code.trim() || 'SAT-PREVIEW';
        let previewQrUrl = '';
        try {
          const svg = generateQrSvg(`CMD-SAT:${previewCode}:${satVoucherForm.target_event_name || 'TARGET'}`, {
            size: 112,
            quietZone: 3,
            fg: '#0A1829',
            bg: '#FFFFFF',
            title: 'Satellite Seat Award Voucher QR',
          });
          previewQrUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        } catch {
          previewQrUrl = '';
        }
        return (
          <form onSubmit={(e) => handlePrintTournamentThermalSlip('satellite_voucher', e)} className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-white">Satellite Seat Award Voucher (80mm + QR)</h2>
              <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="min-h-[44px] min-w-[44px] p-1.5 justify-center text-[#A9BDD1]">
                <X className="w-5 h-5" />
              </SatinButton>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2.5">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Seat Winner Name</label>
                  <input type="text" value={satVoucherForm.player_name} onChange={(e) => setSatVoucherForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Winner Name" className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Satellite Event</label>
                  <input type="text" value={satVoucherForm.tournament_name} onChange={(e) => setSatVoucherForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Awarded Target Event</label>
                  <input type="text" value={satVoucherForm.target_event_name} onChange={(e) => setSatVoucherForm((f) => ({ ...f, target_event_name: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Seat Value ($)</label>
                    <input type="number" value={satVoucherForm.seat_value} onChange={(e) => setSatVoucherForm((f) => ({ ...f, seat_value: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Odd-Chip Cash ($)</label>
                    <input type="number" value={satVoucherForm.odd_chip_cash} onChange={(e) => setSatVoucherForm((f) => ({ ...f, odd_chip_cash: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Voucher Code (Opt.)</label>
                    <input type="text" value={satVoucherForm.voucher_code} onChange={(e) => setSatVoucherForm((f) => ({ ...f, voucher_code: e.target.value }))} placeholder="Auto-Generated" className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Valid Through</label>
                    <input type="text" value={satVoucherForm.expiration_label} onChange={(e) => setSatVoucherForm((f) => ({ ...f, expiration_label: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                </div>
              </div>
              <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
                <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
                <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">Satellite Seat Award Voucher</p>
                <p className="text-center font-bold">{satVoucherForm.tournament_name}</p>
                <p className="text-center font-black text-base uppercase">{satVoucherForm.player_name || 'WINNER NAME'}</p>
                <div className="border-2 border-black p-2 text-center">
                  <div className="text-[10px] font-bold uppercase">Awarded Target Seat</div>
                  <div className="font-black text-sm">{satVoucherForm.target_event_name}</div>
                  <div className="font-black text-xs mt-0.5">${Number(satVoucherForm.seat_value || 0).toLocaleString()} Seat Value</div>
                </div>
                {previewQrUrl && (
                  <img src={previewQrUrl} alt="Satellite Voucher QR Preview" width={104} height={104} className="mx-auto block" />
                )}
                <p className="text-center font-mono font-bold text-[11px]">{previewCode}</p>
              </div>
            </div>
            <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold justify-center">
              Print 80mm Satellite Seat Award Voucher (+ QR)
            </SatinButton>
          </form>
        );
      })()}

      {quickModal === 'vault_bag_manifest' && (() => {
        const previewBags = String(vaultManifestForm.bags_text || '')
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line, idx) => {
            const parts = line.split(',').map((s) => s.trim());
            return {
              bag_number: parts[0] || String(idx + 1).padStart(3, '0'),
              player_name: parts[1] || `Bag #${idx + 1}`,
              exact_chips: Number(String(parts[2] || '0').replace(/[^0-9]/g, '')) || 0,
              day2_table: parts[3] || 'TBD',
              day2_seat: parts[4] || 'TBD',
            };
          });
        const totalPreviewChips = previewBags.reduce((s, b) => s + b.exact_chips, 0);
        const expectedPreview = Number(vaultManifestForm.expected_chips || 0) || totalPreviewChips;
        const previewVariance = totalPreviewChips - expectedPreview;
        return (
          <form onSubmit={(e) => handlePrintTournamentThermalSlip('vault_bag_manifest', e)} className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-white">End-Of-Day Master Vault Bag Manifest</h2>
              <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="min-h-[44px] min-w-[44px] p-1.5 justify-center text-[#A9BDD1]">
                <X className="w-5 h-5" />
              </SatinButton>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2.5">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament</label>
                    <input type="text" value={vaultManifestForm.tournament_name} onChange={(e) => setVaultManifestForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Flight / Day</label>
                    <input type="text" value={vaultManifestForm.flight_label} onChange={(e) => setVaultManifestForm((f) => ({ ...f, flight_label: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Director Name</label>
                    <input type="text" value={vaultManifestForm.director_name} onChange={(e) => setVaultManifestForm((f) => ({ ...f, director_name: e.target.value }))} placeholder="Tournament Director" className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Expected Chips In Play</label>
                    <input type="number" value={vaultManifestForm.expected_chips} onChange={(e) => setVaultManifestForm((f) => ({ ...f, expected_chips: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">
                    Bagged Entries (1 Per Line: Bag #, Player Name, Chips, Day 2 Table, Seat)
                  </label>
                  <textarea
                    rows={5}
                    value={vaultManifestForm.bags_text}
                    placeholder={"001, Alex Rivera, 245000, 4, 2\n002, Jordan Patel, 205000, 4, 7"}
                    onChange={(e) => setVaultManifestForm((f) => ({ ...f, bags_text: e.target.value }))}
                    className="w-full rounded-xl bg-[#0D192E] border border-[#445E77] p-2.5 text-xs font-mono text-white"
                  />
                </div>
              </div>
              <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
                <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
                <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">Master Vault Bag Manifest</p>
                <p className="text-center font-bold">{vaultManifestForm.tournament_name} · {vaultManifestForm.flight_label}</p>
                <div className="grid grid-cols-2 gap-2 text-center border-b border-black pb-2">
                  <div><span className="block text-[10px] uppercase font-bold">Total Bags</span><span className="text-base font-black">{previewBags.length}</span></div>
                  <div><span className="block text-[10px] uppercase font-bold">Bagged Chips</span><span className="text-base font-black">{totalPreviewChips.toLocaleString()}</span></div>
                </div>
                <div className="space-y-1 max-h-36 overflow-y-auto">
                  {previewBags.map((b, i) => (
                    <div key={i} className="flex justify-between gap-2 border-b border-dashed border-black/30 pb-0.5">
                      <span className="font-bold truncate">#{b.bag_number} {b.player_name}</span>
                      <span className="font-mono font-bold">{b.exact_chips.toLocaleString()}</span>
                    </div>
                  ))}
                </div>
                <div className={`text-center font-bold text-[11px] pt-1 ${previewVariance !== 0 ? 'text-[#EF4444]' : 'text-[#0A1829]'}`}>
                  Audit Variance: {previewVariance === 0 ? '0 (Balanced)' : `${previewVariance > 0 ? '+' : ''}${previewVariance.toLocaleString()}`}
                </div>
              </div>
            </div>
            <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold justify-center">
              Print End-Of-Day Master Vault Bag Manifest
            </SatinButton>
          </form>
        );
      })()}

      {quickModal === 'wristband_slip' && (() => {
        const previewCode = wristbandForm.wristband_code.trim() || 'WB-PREVIEW';
        let previewQrUrl = '';
        try {
          const svg = generateQrSvg(`CMD-WB:${previewCode}:${wristbandForm.table_number || '1'}-${wristbandForm.seat_number || '1'}`, {
            size: 108,
            quietZone: 3,
            fg: '#0A1829',
            bg: '#FFFFFF',
            title: 'Festival Wristband QR',
          });
          previewQrUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        } catch {
          previewQrUrl = '';
        }
        return (
          <form onSubmit={(e) => handlePrintTournamentThermalSlip('wristband_slip', e)} className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-white">Festival Entry Wristband (Thermal + QR)</h2>
              <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="min-h-[44px] min-w-[44px] p-1.5 justify-center text-[#A9BDD1]">
                <X className="w-5 h-5" />
              </SatinButton>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2.5">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Player Name</label>
                  <input type="text" value={wristbandForm.player_name} onChange={(e) => setWristbandForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Player Name" className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Festival Event</label>
                    <input type="text" value={wristbandForm.tournament_name} onChange={(e) => setWristbandForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Flight</label>
                    <input type="text" value={wristbandForm.flight_label} onChange={(e) => setWristbandForm((f) => ({ ...f, flight_label: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Table #</label>
                    <input type="text" value={wristbandForm.table_number} onChange={(e) => setWristbandForm((f) => ({ ...f, table_number: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Seat #</label>
                    <input type="text" value={wristbandForm.seat_number} onChange={(e) => setWristbandForm((f) => ({ ...f, seat_number: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Starting Chips</label>
                    <input type="number" value={wristbandForm.starting_chips} onChange={(e) => setWristbandForm((f) => ({ ...f, starting_chips: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Wristband Code (Opt.)</label>
                    <input type="text" value={wristbandForm.wristband_code} onChange={(e) => setWristbandForm((f) => ({ ...f, wristband_code: e.target.value }))} placeholder="Auto-Generated" className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                </div>
              </div>
              <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
                <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
                <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">Festival Entry Wristband</p>
                <p className="text-center font-bold">{wristbandForm.tournament_name}{wristbandForm.flight_label ? ` · ${wristbandForm.flight_label}` : ''}</p>
                <p className="text-center font-black text-base uppercase">{wristbandForm.player_name || 'PLAYER NAME'}</p>
                <div className="grid grid-cols-2 gap-3 px-4">
                  <div className="border-2 border-black text-center py-1"><div className="text-[10px] font-bold uppercase">Table</div><div className="text-xl font-black">{wristbandForm.table_number || '--'}</div></div>
                  <div className="border-2 border-black text-center py-1"><div className="text-[10px] font-bold uppercase">Seat</div><div className="text-xl font-black">{wristbandForm.seat_number || '--'}</div></div>
                </div>
                {previewQrUrl && (
                  <img src={previewQrUrl} alt="Wristband QR Preview" width={100} height={100} className="mx-auto block" />
                )}
                <p className="text-center font-mono font-bold text-[11px]">{previewCode}</p>
              </div>
            </div>
            <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold justify-center">
              Print Festival Entry Wristband (Thermal + QR)
            </SatinButton>
          </form>
        );
      })()}

      {quickModal === 'express_payout_pass' && (() => {
        const grossVal = Number(expressPassForm.gross_payout || 0);
        const buyinVal = Number(expressPassForm.buyin_amount || 0);
        const netVal = Math.max(0, grossVal - buyinVal);
        const w2gFlag = isReportable('tournament_win', netVal);
        const previewCode = expressPassForm.pass_code.trim() || 'PAY-PREVIEW';
        let previewQrUrl = '';
        try {
          const svg = generateQrSvg(`CMD-PAY:${previewCode}:${grossVal}`, {
            size: 108,
            quietZone: 3,
            fg: '#0A1829',
            bg: '#FFFFFF',
            title: 'ITM Express Payout Pass QR',
          });
          previewQrUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        } catch {
          previewQrUrl = '';
        }
        return (
          <form onSubmit={(e) => handlePrintTournamentThermalSlip('express_payout_pass', e)} className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-white">ITM Express Payout Pass (80mm + QR)</h2>
              <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="min-h-[44px] min-w-[44px] p-1.5 justify-center text-[#A9BDD1]">
                <X className="w-5 h-5" />
              </SatinButton>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2.5">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Player Name</label>
                  <input type="text" value={expressPassForm.player_name} onChange={(e) => setExpressPassForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Finisher Name" className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament</label>
                    <input type="text" value={expressPassForm.tournament_name} onChange={(e) => setExpressPassForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Finish #</label>
                    <input type="number" min="1" value={expressPassForm.finish_position} onChange={(e) => setExpressPassForm((f) => ({ ...f, finish_position: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Gross Payout ($)</label>
                    <input type="number" value={expressPassForm.gross_payout} onChange={(e) => setExpressPassForm((f) => ({ ...f, gross_payout: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Buy-In Basis ($)</label>
                    <input type="number" value={expressPassForm.buyin_amount} onChange={(e) => setExpressPassForm((f) => ({ ...f, buyin_amount: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Express Pass Code (Opt.)</label>
                  <input type="text" value={expressPassForm.pass_code} onChange={(e) => setExpressPassForm((f) => ({ ...f, pass_code: e.target.value }))} placeholder="Auto-Generated" className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
              </div>
              <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
                <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
                <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">ITM Express Cage Payout Pass</p>
                <p className="text-center font-bold">{expressPassForm.tournament_name} · #{expressPassForm.finish_position || 'ITM'}</p>
                <p className="text-center font-black text-base uppercase">{expressPassForm.player_name || 'FINISHER NAME'}</p>
                <div className="border-2 border-black p-2 text-center">
                  <div className="text-[10px] font-bold uppercase">Verified Gross Payout</div>
                  <div className="text-xl font-black">${grossVal.toLocaleString()}</div>
                </div>
                <p className="text-center font-bold text-[10px] uppercase">
                  {w2gFlag ? 'IRS Form W-2G Required · Bring Photo ID & TIN' : 'Express Cage Lane Eligible · Bring Photo ID'}
                </p>
                {previewQrUrl && (
                  <img src={previewQrUrl} alt="Express Payout Pass QR Preview" width={100} height={100} className="mx-auto block" />
                )}
                <p className="text-center font-mono font-bold text-[11px]">{previewCode}</p>
              </div>
            </div>
            <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold justify-center">
              Print 80mm ITM Express Payout Pass (+ QR)
            </SatinButton>
          </form>
        );
      })()}

      {quickModal === 'tax_forms_5754' && (() => {
        const parsedRecipients = String(tax5754Form.recipients_text || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .map((line, idx) => {
            const parts = line.split(',').map((s) => s.trim());
            return {
              recipient_name: parts[0] || `Recipient ${idx + 1}`,
              share_pct: Number(parts[1] || 0) || 0,
              tin_provided: !/^(no|false|0|missing)$/i.test(String(parts[2] || 'yes')),
              is_foreign: /^(yes|true|1|foreign)$/i.test(String(parts[3] || 'no')),
            };
          });
        const previewTax = buildTaxComplianceFormsSummary({
          grossPayout: Number(tax5754Form.gross_payout || 0),
          buyinCost: Number(tax5754Form.buyin_cost || 0),
          splitRecipients: parsedRecipients,
        });
        return (
          <form onSubmit={(e) => handlePrintTournamentThermalSlip('tax_forms_5754', e)} className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-white">IRS W-2G / 1042-S / Form 5754 Tax Sheet</h2>
              <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="min-h-[44px] min-w-[44px] p-1.5 justify-center text-[#A9BDD1]">
                <X className="w-5 h-5" />
              </SatinButton>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2.5">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament</label>
                    <input type="text" value={tax5754Form.tournament_name} onChange={(e) => setTax5754Form((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Director Name</label>
                    <input type="text" value={tax5754Form.director_name} onChange={(e) => setTax5754Form((f) => ({ ...f, director_name: e.target.value }))} placeholder="Director" className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Gross Payout ($)</label>
                    <input type="number" value={tax5754Form.gross_payout} onChange={(e) => setTax5754Form((f) => ({ ...f, gross_payout: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Buy-In Basis ($)</label>
                    <input type="number" value={tax5754Form.buyin_cost} onChange={(e) => setTax5754Form((f) => ({ ...f, buyin_cost: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">
                    Split Recipients (Name, Share %, TIN Yes/No, Foreign Yes/No)
                  </label>
                  <textarea
                    rows={4}
                    placeholder="Player One, 60, Yes, No"
                    value={tax5754Form.recipients_text}
                    onChange={(e) => setTax5754Form((f) => ({ ...f, recipients_text: e.target.value }))}
                    className="w-full rounded-xl bg-[#0D192E] border border-[#445E77] p-2.5 text-xs font-mono text-white"
                  />
                </div>
              </div>
              <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
                <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
                <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">
                  IRS W-2G / 1042-S / Form 5754
                </p>
                <div className="flex justify-between font-bold">
                  <span>Net Taxable: ${previewTax.totalNetWinnings.toLocaleString()}</span>
                  <span>{previewTax.requiresForm5754 ? 'Form 5754 Required' : 'Single Recipient'}</span>
                </div>
                <div className="space-y-1 max-h-32 overflow-y-auto border-t border-black pt-1.5">
                  {previewTax.recipients.map((r, i) => (
                    <div key={i} className="flex justify-between gap-2 border-b border-dashed border-black/30 pb-0.5">
                      <span className="font-bold truncate">{r.recipient_name} ({r.share_pct}%)</span>
                      <span className="font-mono font-bold">{r.form_type} · ${r.net_disbursement_to_player.toLocaleString()}</span>
                    </div>
                  ))}
                </div>
                <div className="flex justify-between font-black border-t border-black pt-1">
                  <span>Withheld: ${previewTax.totalWithholding.toLocaleString()}</span>
                  <span>Disbursed: ${previewTax.totalNetDisbursed.toLocaleString()}</span>
                </div>
              </div>
            </div>
            <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold justify-center">
              Print IRS W-2G / 1042-S / Form 5754 Tax Sheet
            </SatinButton>
          </form>
        );
      })()}

      {quickModal === 'bilingual_structure' && (
        <form onSubmit={(e) => handlePrintTournamentThermalSlip('bilingual_structure', e)} className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-white">
              {translatePublicTournamentLabel('Official Structure Sheet', structurePrintLang)} ({structurePrintLang.toUpperCase()})
            </h2>
            <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="min-h-[44px] min-w-[44px] p-1.5 justify-center text-[#A9BDD1]">
              <X className="w-5 h-5" />
            </SatinButton>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2.5">
              {stationTournaments.length > 0 && (
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Live / Scheduled Tournament</label>
                  <select
                    value={selectedStationTournamentId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSelectedStationTournamentId(nextId);
                      const match = stationTournaments.find((t) => String(t?.id) === nextId);
                      if (match) {
                        setStructurePrintForm((f) => ({
                          ...f,
                          tournament_name: match.name || f.tournament_name,
                          buyin_amount: match.buyin_amount != null ? String(match.buyin_amount) : f.buyin_amount,
                          buyin_fee: match.buyin_fee != null ? String(match.buyin_fee) : f.buyin_fee,
                          starting_chips: match.starting_chips != null ? String(match.starting_chips) : f.starting_chips,
                          late_registration_levels: match.late_registration_levels != null ? String(match.late_registration_levels) : f.late_registration_levels,
                        }));
                      }
                    }}
                    className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white"
                  >
                    <option value="">Custom Structure</option>
                    {stationTournaments.map((t) => (
                      <option key={t.id} value={String(t.id)}>
                        {t.name || 'Tournament'}{Array.isArray(t.blind_structure) && t.blind_structure.length > 0 ? ` (${t.blind_structure.length} Levels)` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament Name</label>
                <input type="text" value={structurePrintForm.tournament_name} onChange={(e) => setStructurePrintForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Buy-In ($)</label>
                  <input type="number" value={structurePrintForm.buyin_amount} onChange={(e) => setStructurePrintForm((f) => ({ ...f, buyin_amount: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Fee ($)</label>
                  <input type="number" value={structurePrintForm.buyin_fee} onChange={(e) => setStructurePrintForm((f) => ({ ...f, buyin_fee: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">{translatePublicTournamentLabel('Starting Stack', structurePrintLang)}</label>
                  <input type="number" value={structurePrintForm.starting_chips} onChange={(e) => setStructurePrintForm((f) => ({ ...f, starting_chips: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">{translatePublicTournamentLabel('Late Registration', structurePrintLang)} (Lvl)</label>
                  <input type="number" value={structurePrintForm.late_registration_levels} onChange={(e) => setStructurePrintForm((f) => ({ ...f, late_registration_levels: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
                </div>
              </div>
            </div>
            <div className="bg-white text-black rounded-xl p-4 font-sans text-xs space-y-2 border-2 border-[#445E77]">
              <p className="text-center font-black uppercase text-sm">{venueName || 'Poker Room'}</p>
              <p className="text-center font-extrabold uppercase border-y-2 border-black py-1">
                {translatePublicTournamentLabel('Official Structure Sheet', structurePrintLang)}
              </p>
              <p className="text-center font-bold">{structurePrintForm.tournament_name}</p>
              <div className="space-y-1 border-t border-black pt-1.5">
                <div className="flex justify-between"><span>{translatePublicTournamentLabel('Starting Stack', structurePrintLang)}:</span><span className="font-bold">{Number(structurePrintForm.starting_chips || 0).toLocaleString()}</span></div>
                <div className="flex justify-between"><span>{translatePublicTournamentLabel('Late Registration', structurePrintLang)}:</span><span className="font-bold">L{structurePrintForm.late_registration_levels || 0}</span></div>
                <div className="flex justify-between"><span>{translatePublicTournamentLabel('Blind Structure', structurePrintLang)}:</span><span className="font-bold">{structurePrintLang.toUpperCase()}</span></div>
              </div>
            </div>
          </div>
          <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold justify-center">
            Print {translatePublicTournamentLabel('Official Structure Sheet', structurePrintLang)} ({structurePrintLang.toUpperCase()})
          </SatinButton>
        </form>
      )}

      {quickModal === 'final_table_deal_receipt' && (
        <form onSubmit={(e) => handlePrintTournamentThermalSlip('final_table_deal_receipt', e)} className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-white">Final-Table Deal Agreement Receipt</h2>
            <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="min-h-[44px] min-w-[44px] p-1.5 justify-center text-[#A9BDD1]">
              <X className="w-5 h-5" />
            </SatinButton>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament Name</label>
              <input type="text" value={ftDealForm.tournament_name} onChange={(e) => setFtDealForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Director Name</label>
              <input type="text" value={ftDealForm.director_name} onChange={(e) => setFtDealForm((f) => ({ ...f, director_name: e.target.value }))} placeholder="Tournament Director" className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Deal Method</label>
              <select value={ftDealForm.deal_method} onChange={(e) => setFtDealForm((f) => ({ ...f, deal_method: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white">
                <option value="icm">ICM (Malmuth-Harville)</option>
                <option value="chip_chop">Chip Chop</option>
                <option value="hybrid">Hybrid (ICM + Chip Chop)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Left To Play (%)</label>
              <input type="number" min="0" max="50" value={ftDealForm.left_to_play_pct} onChange={(e) => setFtDealForm((f) => ({ ...f, left_to_play_pct: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
            </div>
          </div>
          <div>
            <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Remaining Payouts (Comma-Separated Dollars)</label>
            <input type="text" value={ftDealForm.remaining_payouts} onChange={(e) => setFtDealForm((f) => ({ ...f, remaining_payouts: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
          </div>
          <div>
            <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Finalists (One Per Line: Player Name, Chips)</label>
            <textarea rows={4} value={ftDealForm.players_text} onChange={(e) => setFtDealForm((f) => ({ ...f, players_text: e.target.value }))} className="w-full rounded-xl bg-[#0D192E] border border-[#445E77] p-3 text-sm text-white font-mono" />
          </div>
          <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold justify-center">
            Print Final-Table Deal Agreement Receipt
          </SatinButton>
        </form>
      )}

      {quickModal === 'fast_track_prereg' && (
        <form onSubmit={(e) => handlePrintTournamentThermalSlip('fast_track_prereg', e)} className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-white">Fast-Track Pre-Reg Check-In Ticket (80mm + QR)</h2>
            <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="min-h-[44px] min-w-[44px] p-1.5 justify-center text-[#A9BDD1]">
              <X className="w-5 h-5" />
            </SatinButton>
          </div>
          {stationTournaments.length > 0 && (
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Live / Scheduled Tournament</label>
              <select
                value={selectedStationTournamentId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setSelectedStationTournamentId(nextId);
                  const match = stationTournaments.find((t) => String(t?.id) === nextId);
                  if (match) {
                    setPreRegTicketForm((f) => ({
                      ...f,
                      tournament_name: match.name || f.tournament_name,
                      flight_label: match.flight_label || match.settings?.flight_label || f.flight_label,
                      buyin_amount: match.buyin_amount != null ? String(match.buyin_amount) : f.buyin_amount,
                    }));
                  }
                }}
                className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white"
              >
                {stationTournaments.map((t) => (
                  <option key={t.id} value={String(t.id)}>
                    {t.name || 'Tournament'}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Player Name</label>
              <input type="text" required value={preRegTicketForm.player_name} onChange={(e) => setPreRegTicketForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Player Full Name" className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament Name</label>
              <input type="text" value={preRegTicketForm.tournament_name} onChange={(e) => setPreRegTicketForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Flight Label</label>
              <input type="text" value={preRegTicketForm.flight_label} onChange={(e) => setPreRegTicketForm((f) => ({ ...f, flight_label: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Buy-In ($)</label>
              <input type="number" min="0" value={preRegTicketForm.buyin_amount} onChange={(e) => setPreRegTicketForm((f) => ({ ...f, buyin_amount: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs font-bold text-[#F2F7FF]">
            <input type="checkbox" checked={Boolean(preRegTicketForm.waiver_accepted)} onChange={(e) => setPreRegTicketForm((f) => ({ ...f, waiver_accepted: e.target.checked }))} />
            Digital Media Waiver Signed ({preRegTicketForm.waiver_version})
          </label>
          <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold justify-center">
            Print Fast-Track Pre-Reg Check-In Ticket
          </SatinButton>
        </form>
      )}

      {quickModal === 'annual_win_loss' && (
        <form onSubmit={(e) => handlePrintTournamentThermalSlip('annual_win_loss', e)} className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-white">Annual Player Win/Loss Statement</h2>
            <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="min-h-[44px] min-w-[44px] p-1.5 justify-center text-[#A9BDD1]">
              <X className="w-5 h-5" />
            </SatinButton>
          </div>
          {stationTournaments.length > 0 && (
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Live / Scheduled Tournament</label>
              <select
                value={selectedStationTournamentId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setSelectedStationTournamentId(nextId);
                  const match = stationTournaments.find((t) => String(t?.id) === nextId);
                  if (match) {
                    setPreRegTicketForm((f) => ({
                      ...f,
                      tournament_name: match.name || f.tournament_name,
                      flight_label: match.flight_label || match.settings?.flight_label || f.flight_label,
                      buyin_amount: match.buyin_amount != null ? String(match.buyin_amount) : f.buyin_amount,
                    }));
                  }
                }}
                className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white"
              >
                {stationTournaments.map((t) => (
                  <option key={t.id} value={String(t.id)}>
                    {t.name || 'Tournament'}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Player Name</label>
              <input type="text" required value={winLossForm.player_name} onChange={(e) => setWinLossForm((f) => ({ ...f, player_name: e.target.value }))} placeholder="Player Full Name" className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tax Year</label>
              <input type="number" min="2020" max="2035" value={winLossForm.tax_year} onChange={(e) => setWinLossForm((f) => ({ ...f, tax_year: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
            </div>
          </div>
          <div>
            <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Event Rows (Event Name, Buy-In, Rebuy, Add-On, Payout, Bounties)</label>
            <textarea rows={4} value={winLossForm.entries_text} onChange={(e) => setWinLossForm((f) => ({ ...f, entries_text: e.target.value }))} className="w-full rounded-xl bg-[#0D192E] border border-[#445E77] p-3 text-sm text-white font-mono" />
          </div>
          <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold justify-center">
            Print Annual Player Win/Loss Statement
          </SatinButton>
        </form>
      )}

      {quickModal === 'winner_press_results' && (
        <form onSubmit={(e) => handlePrintTournamentThermalSlip('winner_press_results', e)} className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-white">Official Winner Press &amp; Results Sheet</h2>
            <SatinButton variant="ghost" size="sm" type="button" onClick={() => setQuickModal(null)} aria-label="Close" className="min-h-[44px] min-w-[44px] p-1.5 justify-center text-[#A9BDD1]">
              <X className="w-5 h-5" />
            </SatinButton>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Tournament Name</label>
              <input type="text" value={winnerPressForm.tournament_name} onChange={(e) => setWinnerPressForm((f) => ({ ...f, tournament_name: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Total Entries</label>
              <input type="number" min="1" value={winnerPressForm.total_entries} onChange={(e) => setWinnerPressForm((f) => ({ ...f, total_entries: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Prize Pool ($)</label>
              <input type="number" min="0" value={winnerPressForm.prize_pool} onChange={(e) => setWinnerPressForm((f) => ({ ...f, prize_pool: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Duration (Minutes)</label>
              <input type="number" min="0" value={winnerPressForm.duration_minutes} onChange={(e) => setWinnerPressForm((f) => ({ ...f, duration_minutes: e.target.value }))} className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-white" />
            </div>
          </div>
          <div>
            <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Official Results (One Per Line: Place, Player Name, Payout)</label>
            <textarea rows={4} value={winnerPressForm.payouts_text} onChange={(e) => setWinnerPressForm((f) => ({ ...f, payouts_text: e.target.value }))} className="w-full rounded-xl bg-[#0D192E] border border-[#445E77] p-3 text-sm text-white font-mono" />
          </div>
          <SatinButton variant="primary" type="submit" className="w-full min-h-[44px] rounded-xl text-white text-sm font-bold justify-center">
            Print Official Winner Press &amp; Results Sheet
          </SatinButton>
        </form>
      )}
    </>
  );
}
