/** Cage Compliance drawer, Player Chip Vault: deposits, withdrawals, closing a box and the custody receipt. */
import { ArrowDownLeft, Loader2, Plus, ArrowUpRight, Lock, Printer } from 'lucide-react';
import { formatCurrency } from './cashierUtils';
import { isNameOnlyRecord, UNCONFIRMED_SAME_NAME } from './cageMemberIdentity';

export default function CagePlayerChipVaultTab({
  boxesLoading, boxesError, totalVaultBalance, vaultBusy, showClosedBoxes, setShowClosedBoxes, depositBoxNumber,
  setDepositBoxNumber, depositPlayerName, setDepositPlayerName, depositAmount, setDepositAmount, depositNote,
  setDepositNote, withdrawTargetId, setWithdrawTargetId, identityConfirmedBoxId, setIdentityConfirmedBoxId,
  withdrawAmount, setWithdrawAmount, withdrawNote, setWithdrawNote, confirmCloseBoxId, setConfirmCloseBoxId,
  vaultPlayerScan, setVaultPlayerScan, vaultStaffBadge, setVaultStaffBadge, handleVaultDeposit,
  handleVaultWithdraw, handleVaultCloseBox, handlePrintCustodyReceipt, activeBoxes, displayedBoxes,
}) {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2.5">
        <div className="p-3.5 rounded-xl bg-[#0A1829] border border-[#1054AE]/50">
          <p className="text-xs text-[#BDD0E2]">Total Vault Balance</p>
          <p className="text-2xl font-black text-[#F2F7FF] mt-0.5">{formatCurrency(totalVaultBalance)}</p>
        </div>
        <div className="p-3.5 rounded-xl bg-[#0A1829] border border-[#445E77] flex items-center justify-between">
          <div>
            <p className="text-xs text-[#BDD0E2]">Active Safety Boxes</p>
            <p className="text-2xl font-black text-[#F2F7FF] mt-0.5">{activeBoxes.length}</p>
          </div>
          <button
            type="button"
            onClick={() => setShowClosedBoxes((v) => !v)}
            className="px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF]"
          >
            {showClosedBoxes ? 'Hide Closed' : 'Show Closed'}
          </button>
        </div>
      </div>

      {/* 2-Scan Player Box Dual-Custody Verification Strip */}
      <div
        data-testid="player-box-dual-custody-strip"
        className="p-3 rounded-xl bg-[#0A1829] border border-[#2A4560] flex flex-wrap items-center justify-between gap-2"
      >
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className={`px-2 py-1 rounded-lg border font-bold ${vaultPlayerScan ? 'bg-[#1054AE]/25 border-[#1054AE] text-[#F2F7FF]' : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'}`}>
            {vaultPlayerScan ? `1. Player QR: ${vaultPlayerScan.name}` : '1. Scan Player Card QR'}
          </span>
          <span className={`px-2 py-1 rounded-lg border font-bold ${vaultStaffBadge ? 'bg-[#1054AE]/25 border-[#1054AE] text-[#F2F7FF]' : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'}`}>
            {vaultStaffBadge ? `2. Staff Badge: ${vaultStaffBadge.name}` : '2. Scan Cashier Badge QR'}
          </span>
        </div>
        {(vaultPlayerScan || vaultStaffBadge) && (
          <button
            type="button"
            onClick={() => { setVaultPlayerScan(null); setVaultStaffBadge(null); }}
            className="px-2 py-1 rounded-lg bg-[#132A42] border border-[#445E77] text-[11px] font-semibold text-[#BDD0E2]"
          >
            Clear Custody
          </button>
        )}
      </div>

      {/* Deposit / Open Box Form */}
      <form onSubmit={handleVaultDeposit} className="p-4 rounded-xl bg-[#0A1829] border border-[#445E77] space-y-3">
        <h3 className="text-sm font-bold text-[#F2F7FF] flex items-center gap-1.5">
          <ArrowDownLeft className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          Deposit To Safety Box
        </h3>
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label htmlFor="vault-box-num" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
              Box Number
            </label>
            <input
              id="vault-box-num"
              type="text"
              value={depositBoxNumber}
              onChange={(e) => setDepositBoxNumber(e.target.value)}
              placeholder="Box # (E.G. 12)"
              className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-xs font-bold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
            />
          </div>
          <div>
            <label htmlFor="vault-player-name" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
              Player Name
            </label>
            <input
              id="vault-player-name"
              type="text"
              value={depositPlayerName}
              onChange={(e) => setDepositPlayerName(e.target.value)}
              placeholder="Player Full Name"
              className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-xs font-bold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label htmlFor="vault-deposit-amt" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
              Deposit Amount
            </label>
            <input
              id="vault-deposit-amt"
              type="number"
              min="0.01"
              step="0.01"
              value={depositAmount}
              onChange={(e) => setDepositAmount(e.target.value)}
              placeholder="Amount ($)"
              className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-xs font-bold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
            />
          </div>
          <div>
            <label htmlFor="vault-deposit-note" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
              Custody Notes
            </label>
            <input
              id="vault-deposit-note"
              type="text"
              value={depositNote}
              onChange={(e) => setDepositNote(e.target.value)}
              placeholder="Chip Breakdown Or Note"
              className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-xs text-[#F2F7FF] outline-none focus:border-[#1054AE]"
            />
          </div>
        </div>
        <button
          type="submit"
          disabled={vaultBusy}
          className="w-full py-2.5 rounded-xl bg-[#0C55C0] text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
        >
          {vaultBusy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Plus className="w-4 h-4" aria-hidden="true" />}
          Record Vault Deposit
        </button>
      </form>

      {boxesError && (
        <div className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#EF4444] font-semibold">
          {boxesError}
        </div>
      )}

      {boxesLoading ? (
        <div className="py-10 flex items-center justify-center">
          <Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin" aria-hidden="true" />
        </div>
      ) : displayedBoxes.length === 0 ? (
        <div className="p-6 rounded-xl bg-[#0A1829] border border-[#2A4560] text-center">
          <p className="text-sm font-semibold text-[#F2F7FF]">No Active Player Boxes</p>
          <p className="text-xs text-[#9FB3C8] mt-1">
            Deposit Front-Money Or Safety Box Chips Above To Track Custody.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {displayedBoxes.map((box) => {
            const isClosed = box.status === 'closed';
            const isWithdrawing = withdrawTargetId === box.id;
            const isConfirmingClose = confirmCloseBoxId === box.id;
            return (
              <div
                key={box.id || box.box_number}
                className="p-3.5 rounded-xl bg-[#0A1829] border border-[#445E77] space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#F2F7FF]">
                        Box #{box.box_number}
                      </span>
                      <p className="text-sm font-bold text-[#F2F7FF]">{box.player_name}</p>
                      {!isClosed && isNameOnlyRecord(box) && (
                        <span data-testid="box-name-only" className="text-xs font-semibold text-[#EF4444]">
                          {UNCONFIRMED_SAME_NAME}
                        </span>
                      )}
                      {isClosed && (
                        <span className="px-2 py-0.5 rounded bg-[#EF4444]/15 text-[#EF4444] text-xs font-bold">
                          Closed
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#9FB3C8] mt-1">
                      Updated By {box.updated_by || 'Staff'}
                      {box.updated_at ? ` • ${new Date(box.updated_at).toLocaleString()}` : ''}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs text-[#9FB3C8]">Box Balance</p>
                    <p className="text-lg font-black text-[#F2F7FF]">{formatCurrency(box.balance || 0)}</p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!isClosed && isNameOnlyRecord(box) && (
                    <label className="flex items-center gap-2 min-h-[44px] text-xs font-semibold text-[#EF4444]">
                      <input
                        type="checkbox"
                        checked={identityConfirmedBoxId === box.id}
                        onChange={(e) => setIdentityConfirmedBoxId(e.target.checked ? box.id : null)}
                      />
                      I Confirmed This Player&apos;s Identity
                    </label>
                  )}
                  {!isClosed && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setWithdrawTargetId(isWithdrawing ? null : box.id);
                          setWithdrawAmount('');
                          setWithdrawNote('');
                          setConfirmCloseBoxId(null);
                        }}
                        className="px-3 py-1.5 rounded-lg bg-[#0C55C0] text-[#F2F7FF] text-xs font-bold inline-flex items-center gap-1"
                      >
                        <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                        Withdraw
                      </button>
                      {isConfirmingClose ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={vaultBusy}
                            onClick={() => handleVaultCloseBox(box)}
                            className="px-3 py-1.5 rounded-lg bg-[#EF4444] text-[#F2F7FF] text-xs font-bold"
                          >
                            Confirm Close Box
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmCloseBoxId(null)}
                            className="px-2.5 py-1.5 rounded-lg bg-[#132A42] text-[#BDD0E2] text-xs font-semibold"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmCloseBoxId(box.id);
                            setWithdrawTargetId(null);
                          }}
                          className="px-3 py-1.5 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#EF4444] text-xs font-bold inline-flex items-center gap-1"
                        >
                          <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                          Close Box
                        </button>
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => handlePrintCustodyReceipt(box)}
                    className="px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF] text-xs font-bold inline-flex items-center gap-1 ml-auto"
                  >
                    <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                    Print Custody Receipt
                  </button>
                </div>

                {isWithdrawing && !isClosed && (
                  <div className="pt-2.5 border-t border-[#2A4560] grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="number"
                      min="0.01"
                      max={box.balance || 0}
                      step="0.01"
                      value={withdrawAmount}
                      onChange={(e) => setWithdrawAmount(e.target.value)}
                      placeholder="Withdrawal Amount"
                      aria-label="Withdrawal Amount"
                      className="bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-xs font-bold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                    />
                    <input
                      type="text"
                      value={withdrawNote}
                      onChange={(e) => setWithdrawNote(e.target.value)}
                      placeholder="Withdrawal Note"
                      aria-label="Withdrawal Note"
                      className="bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-xs text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                    />
                    <button
                      type="button"
                      disabled={vaultBusy}
                      onClick={() => handleVaultWithdraw(box)}
                      className="py-2 px-3 rounded-lg bg-[#1054AE] text-white text-xs font-extrabold disabled:opacity-50"
                    >
                      Confirm Withdrawal
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
