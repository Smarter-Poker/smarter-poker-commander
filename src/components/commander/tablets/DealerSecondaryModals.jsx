/**
 * Secondary below-the-fold modals extracted from `pages/commander/dealer/[tableNumber].js`
 * for First-Load JS reduction (P3-07):
 *   - Bag-And-Tag Photo Proof & Dual-PIN Sign-Off Dialog
 *   - Remove All Players Confirmation
 *   - Cash Move Seat Modal
 *   - High Hand Alert Modal
 *   - Tournament Move Player Modal
 *   - Undo Bust Payout Confirmation
 *   - Tournament Chip Entry Modal
 */
import { AlertTriangle, CheckCircle2, Loader2, RotateCcw, Trophy, UserX, X } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';

export default function DealerSecondaryModals({
  isPreview,
  tableNumber,
  tournamentMode,
  displayPlayers,
  seatedPlayers,
  maxSeats,
  bagPhotoProofOpen,
  setBagPhotoProofOpen,
  bagProofSubmitting,
  bagProofDealerBadge,
  setBagProofDealerBadge,
  bagProofDealerPin,
  setBagProofDealerPin,
  bagProofPlayerPin,
  setBagProofPlayerPin,
  bagProofEntryId,
  setBagProofEntryId,
  bagProofSeal,
  setBagProofSeal,
  bagProofChips,
  setBagProofChips,
  bagProofPhotoRef,
  setBagProofPhotoRef,
  readCompactDealerBagPhotoProof,
  onSubmitBagPhotoProof,
  confirmRemoveAll,
  setConfirmRemoveAll,
  removeAllPlayers,
  removingAll,
  cashMoveSeatFor,
  setCashMoveSeatFor,
  handleCashSessionAction,
  cashActionBusy,
  highHandModal,
  setHighHandModal,
  hhPlayerName,
  setHhPlayerName,
  hhDescription,
  setHhDescription,
  submitHighHandAlert,
  hhSubmitting,
  movePlayerFor,
  setMovePlayerFor,
  movePlayerToSeat,
  tdBusy,
  restoreConfirm,
  setRestoreConfirm,
  restoreEntry,
  chipEntryPlayer,
  setChipEntryPlayer,
  chipEntryValue,
  setChipEntryValue,
  savingChips,
  updatePlayerChips,
}) {
  return (
    <>
      {tournamentMode && bagPhotoProofOpen && (
        <SatinDialog
          id="dealer-bag-photo-proof"
          open={bagPhotoProofOpen}
          onDismiss={() => !bagProofSubmitting && setBagPhotoProofOpen(false)}
          label="Bag-And-Tag Photo Proof And Dual-PIN Sign-Off"
          sheetClassName="w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 bg-[#0A1829] border border-[#445E77] rounded-2xl space-y-4"
        >
          <form
            className="space-y-3.5"
            onSubmit={onSubmitBagPhotoProof}
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-extrabold text-[#F2F7FF]">
                  Bag-And-Tag Photo Proof &amp; Dual-PIN · Table {tableNumber}
                </h2>
                <p className="text-xs text-[#A9BDD1]">
                  Attach Seal Photo Reference, Verify Chip Count, And Confirm With Dealer Badge + Player 4-Digit PIN.
                </p>
              </div>
              <SatinButton
                variant="ghost"
                size="sm"
                type="button"
                aria-label="Close Bag Photo Proof"
                onClick={() => setBagPhotoProofOpen(false)}
                style={{ minHeight: 40, minWidth: 40 }}
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </SatinButton>
            </div>

            <div>
              <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Seated Player</label>
              <select
                value={bagProofEntryId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setBagProofEntryId(nextId);
                  const found = displayPlayers.find((pl) => String(pl?.entry_id || pl?.id) === nextId);
                  if (found?.current_chips) setBagProofChips(String(found.current_chips));
                }}
                className="w-full min-h-[42px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm font-bold text-[#F2F7FF]"
              >
                <option value="">Select Seated Player...</option>
                {displayPlayers
                  .filter((pl) => pl && pl.status !== 'eliminated' && (pl.entry_id || pl.id))
                  .map((pl) => (
                    <option key={pl.entry_id || pl.id} value={String(pl.entry_id || pl.id)}>
                      S{pl.seat_number} · {pl.player_name || 'Player'} ({Number(pl.current_chips || 0).toLocaleString()} Chips)
                    </option>
                  ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Bag Seal / Tag #</label>
                <input
                  type="text"
                  value={bagProofSeal}
                  onChange={(e) => setBagProofSeal(e.target.value)}
                  placeholder="SEAL-104"
                  className="w-full min-h-[42px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-[#F2F7FF]"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Verified Bagged Chips</label>
                <input
                  type="number"
                  min="0"
                  value={bagProofChips}
                  onChange={(e) => setBagProofChips(e.target.value)}
                  placeholder="145000"
                  className="w-full min-h-[42px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm font-mono text-[#F2F7FF]"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-[#A9BDD1]">
                Compact Bag Photo Reference (Tablet Camera Or Seal Ref)
              </label>
              <input
                type="file"
                accept="image/*"
                capture="environment"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const proof = await readCompactDealerBagPhotoProof(file, tableNumber);
                  setBagProofPhotoRef(proof);
                }}
                className="block w-full text-xs text-[#A9BDD1]"
              />
              <input
                type="text"
                value={bagProofPhotoRef}
                onChange={(e) => setBagProofPhotoRef(e.target.value)}
                placeholder={`BAGPHOTO-T${tableNumber}-SEAL`}
                className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-xs font-mono text-[#F2F7FF]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Dealer Badge / Staff Code</label>
                <input
                  type="text"
                  value={bagProofDealerBadge}
                  onChange={(e) => setBagProofDealerBadge(e.target.value)}
                  placeholder="DLR-204"
                  className="w-full min-h-[42px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-[#F2F7FF]"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Dealer / Staff PIN</label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={8}
                  value={bagProofDealerPin}
                  onChange={(e) => setBagProofDealerPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                  placeholder="Staff PIN"
                  className="w-full min-h-[42px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm font-mono text-[#F2F7FF]"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Player 4-Digit Confirmation</label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  value={bagProofPlayerPin}
                  onChange={(e) => setBagProofPlayerPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="4 Digits"
                  className="w-full min-h-[42px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm font-mono text-[#F2F7FF]"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <SatinButton
                variant="secondary"
                size="md"
                type="button"
                disabled={bagProofSubmitting}
                onClick={() => setBagPhotoProofOpen(false)}
                style={{ minHeight: 44 }}
              >
                Cancel
              </SatinButton>
              <SatinButton
                variant="primary"
                size="md"
                type="submit"
                disabled={bagProofSubmitting}
                data-testid="dealer-bag-photo-submit-btn"
                style={{ minHeight: 44 }}
              >
                {bagProofSubmitting ? 'Recording...' : 'Confirm Bag & Sign-Off'}
              </SatinButton>
            </div>
          </form>
        </SatinDialog>
      )}

      {confirmRemoveAll && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center px-4" onClick={() => setConfirmRemoveAll(false)}>
          <div className="bg-[#0A1829] rounded-2xl w-full max-w-sm p-6 text-center" onClick={(e) => e.stopPropagation()}>
            <div className="w-16 h-16 rounded-full bg-[#EF4444]/10 flex items-center justify-center mx-auto mb-4">
              <UserX className="w-8 h-8 text-[#EF4444]" />
            </div>
            <h3 className="text-xl font-bold text-white mb-2">Remove All Players?</h3>
            <p className="text-sm text-[#BDD0E2] mb-6">
              This Will End Sessions For All {seatedPlayers.length} Player{seatedPlayers.length !== 1 ? 's' : ''} At Table {tableNumber}. Their Time Will Stop Counting Down.
            </p>
            <div className="flex gap-3">
              <SatinButton variant="secondary" onClick={() => setConfirmRemoveAll(false)}
                className="flex-1 py-3 rounded-xl text-[#F2F7FF] font-semibold active:bg-[#1B3753]">Cancel</SatinButton>
              <button onClick={removeAllPlayers} disabled={removingAll}
                data-tone="danger" className="cmd-device-key flex-1 py-3 rounded-xl text-white font-semibold disabled:opacity-50 flex items-center justify-center gap-2">
                {removingAll ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserX className="w-4 h-4" />}
                {removingAll ? 'Removing...' : 'Remove All'}
              </button>
            </div>
          </div>
        </div>
      )}

      {cashMoveSeatFor && (() => {
        const takenSeats = new Set(seatedPlayers.map((p) => p.seat_number));
        const openSeats = Array.from({ length: maxSeats }, (_, i) => i + 1).filter((s) => !takenSeats.has(s));
        return (
          <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/75 flex items-end justify-center" onClick={() => setCashMoveSeatFor(null)}>
            <div className="bg-[#0A1829] rounded-t-2xl w-full max-w-lg p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
              <h3 className="text-lg font-bold text-white">Move {cashMoveSeatFor.player_name} (S{cashMoveSeatFor.seat_number})</h3>
              {openSeats.length === 0 ? (
                <p className="text-sm text-[#BDD0E2]">No Open Seats At Table {tableNumber}.</p>
              ) : (
                <div className="grid grid-cols-5 gap-2">
                  {openSeats.map((s) => (
                    <SatinButton variant="primary" key={s} onClick={() => handleCashSessionAction(cashMoveSeatFor, 'move', { target_seat: s })}
                      disabled={cashActionBusy !== ''}
                      className="px-1.5 py-3 rounded-xl text-white font-bold text-sm active:bg-[#0A4AA8] disabled:opacity-50">
                      S{s}
                    </SatinButton>
                  ))}
                </div>
              )}
              <SatinButton variant="secondary" onClick={() => setCashMoveSeatFor(null)} className="w-full py-3 rounded-xl text-[#BDD0E2] text-sm font-semibold">Cancel</SatinButton>
            </div>
          </div>
        );
      })()}

      {highHandModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setHighHandModal(false)}>
          <div className="bg-[#0A1829] border-2 border-[#1054AE]/40 rounded-2xl w-full max-w-sm p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-white flex items-center gap-2">
                <Trophy className="w-5 h-5 text-[#F2F7FF]" /> High Hand Alert
              </h3>
              <SatinButton variant="secondary" onClick={() => setHighHandModal(false)} aria-label="Close" style={{ minWidth: 44, minHeight: 44 }} className="p-1.5 rounded-lg text-[#BDD0E2]">
                <X className="w-4 h-4" />
              </SatinButton>
            </div>
            <div>
              <label className="text-xs font-semibold text-[#BDD0E2] block mb-1">Player Name *</label>
              <input type="text" value={hhPlayerName} onChange={(e) => setHhPlayerName(e.target.value)}
                placeholder="Seated Player Name"
                className="w-full px-3 py-3 rounded-xl bg-[#040D18] border border-[#445E77] text-white text-sm focus:outline-none focus:border-[#1054AE]" />
            </div>
            <div>
              <label className="text-xs font-semibold text-[#BDD0E2] block mb-1">Hand Description *</label>
              <input type="text" value={hhDescription} onChange={(e) => setHhDescription(e.target.value)}
                placeholder="Aces Full Of Kings, Quad Jacks..."
                className="w-full px-3 py-3 rounded-xl bg-[#040D18] border border-[#445E77] text-white text-sm focus:outline-none focus:border-[#1054AE]" />
            </div>
            <div className="flex gap-2.5">
              <SatinButton variant="secondary" onClick={() => setHighHandModal(false)} className="flex-1 py-3 rounded-xl text-[#BDD0E2] text-sm font-semibold">Cancel</SatinButton>
              <SatinButton variant="primary" onClick={submitHighHandAlert} disabled={hhSubmitting || !hhPlayerName.trim() || !hhDescription.trim()}
                className="flex-1 py-3 rounded-xl text-white text-sm font-bold disabled:opacity-50 flex items-center justify-center gap-1.5">
                {hhSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                Submit Alert
              </SatinButton>
            </div>
          </div>
        </div>
      )}

      {tournamentMode && movePlayerFor && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/70 flex items-end justify-center" onClick={() => setMovePlayerFor(null)}>
          <div className="bg-[#0A1829] rounded-t-2xl w-full max-w-lg p-5 space-y-3 max-h-[85vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-white">Move {movePlayerFor.player_name}</h3>
            <p className="text-sm text-[#BDD0E2]">Pick An Open Seat</p>
            {(tournamentMode.tables || []).length === 0 && (
              <p className="text-sm text-[#93A9C0]">No Tables Are Reporting Yet. Refresh And Try Again.</p>
            )}
            {(tournamentMode.tables || []).map((t) => {
              const taken = new Set((t.players || []).map((pl) => pl.seat_number));
              const tableMax = t.max_seats || 9;
              const openSeats = Array.from({ length: tableMax }, (_, i) => i + 1)
                .filter((s) => !taken.has(s))
                .filter((s) => !(String(t.table_number) === String(tableNumber) && s === movePlayerFor.seat_number));
              return (
                <div key={t.table_number} className="bg-[#040D18] rounded-xl p-3">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-sm font-bold text-white">Table {t.table_number}</p>
                    <p className="text-xs text-[#BDD0E2]">{Number(t.player_count || 0).toLocaleString()} / {Number(tableMax).toLocaleString()} Seated</p>
                  </div>
                  {openSeats.length === 0 ? (
                    <p className="text-xs text-[#93A9C0]">No Open Seats</p>
                  ) : (
                    <div className="grid grid-cols-5 gap-2">
                      {openSeats.map((s) => (
                        <SatinButton variant="primary" key={s} onClick={() => movePlayerToSeat(movePlayerFor, t.table_number, s)} disabled={tdBusy !== ''}
                          className="px-1.5 py-2.5 rounded-lg text-[#F2F7FF] text-sm font-semibold active:bg-[#0C55C0] disabled:opacity-50">
                          S{s}
                        </SatinButton>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            <SatinButton variant="secondary" onClick={() => setMovePlayerFor(null)}
              className="w-full py-3 rounded-xl text-[#BDD0E2] text-sm font-medium active:bg-[#1B3753]">
              Cancel
            </SatinButton>
          </div>
        </div>
      )}

      {restoreConfirm && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center px-4" onClick={() => setRestoreConfirm(null)}>
          <div className="bg-[#0A1829] rounded-2xl w-full max-w-sm p-6 text-center" onClick={(e) => e.stopPropagation()}>
            <div className="w-14 h-14 rounded-full bg-[#1054AE]/10 flex items-center justify-center mx-auto mb-3">
              <AlertTriangle className="w-7 h-7 text-[#F2F7FF]" />
            </div>
            <h3 className="text-lg font-bold text-white mb-2">Payout Already Recorded</h3>
            <p className="text-sm text-[#BDD0E2] mb-5">{restoreConfirm.message}</p>
            <div className="flex gap-3">
              <SatinButton variant="secondary" onClick={() => setRestoreConfirm(null)}
                className="flex-1 py-3 rounded-xl text-[#F2F7FF] font-semibold active:bg-[#1B3753]">Cancel</SatinButton>
              <button onClick={() => restoreEntry(restoreConfirm.entry_id, restoreConfirm.player_name, true)} disabled={tdBusy !== ''}
                data-tone="danger" className="cmd-device-key flex-1 py-3 rounded-xl text-white font-semibold disabled:opacity-50 flex items-center justify-center gap-2">
                {tdBusy === 'restore' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />} Undo Anyway
              </button>
            </div>
          </div>
        </div>
      )}

      {chipEntryPlayer && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/70 flex items-end justify-center" onClick={() => setChipEntryPlayer(null)}>
          <div className="bg-[#0A1829] rounded-t-2xl w-full max-w-lg p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-white">
              S{chipEntryPlayer.seat_number}, {chipEntryPlayer.player_name}
            </h3>
            <p className="text-sm text-[#BDD0E2]">
              Current: <span className="font-mono font-bold text-white">
                {Number(chipEntryPlayer.current_chips) > 0 ? Number(chipEntryPlayer.current_chips).toLocaleString() : 'Not Set'}
              </span>
            </p>
            <input
              type="number"
              inputMode="numeric"
              min={0} max={2000000000} step={1} disabled={savingChips}
              value={chipEntryValue}
              onChange={(e) => setChipEntryValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && chipEntryValue) updatePlayerChips(); }}
              placeholder="Enter Chip Count"
              autoFocus
              className="w-full px-4 py-4 bg-[#040D18] border-2 border-[#445E77] rounded-xl text-2xl font-mono font-bold text-white text-center focus:border-[#1054AE] focus:outline-none"
            />
            <div className="flex gap-3">
              <SatinButton variant="secondary" onClick={() => { setChipEntryPlayer(null); setChipEntryValue(''); }}
                className="flex-1 py-3 rounded-xl text-[#F2F7FF] font-medium active:bg-[#1B3753]">Cancel</SatinButton>
              <SatinButton variant="primary" onClick={updatePlayerChips} disabled={isPreview || savingChips || !chipEntryValue}
                className="flex-1 py-3 rounded-xl text-white font-semibold active:bg-[#22558D] disabled:opacity-50 flex items-center justify-center gap-2">
                {savingChips ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                {savingChips ? 'Saving...' : 'Save Chips'}
              </SatinButton>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
