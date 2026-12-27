import { AlertTriangle, CheckCircle2, Loader2, RotateCcw, Trophy, UserX, X } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import TabletClockDial from './TabletClockDial';
import {
  computeColorUpRaceOff,
  formatTournamentCurrency,
} from '../../../lib/commander/tournamentAnalytics';
import { readCompactDealerBagPhotoProof } from '../../../lib/commander/dealerTabletHelpers';

export default function DealerTabletSecondaryModals(props) {
  const { section } = props;

  if (section === 'shot_clock') {
    const {
      tableNumber,
      secs,
      scDuration,
      tbSeconds,
      isExpired,
      dealerClock,
      setDealerShotClockCollapsed,
      startDealerShotClock,
      stopDealerShotClock,
      effectiveDealerTimeBankChips,
      dealerGlobalTimeBankBonus,
      activeSeats,
      maxSeats,
      getDealerSeatTimeBanksLeft,
      resolveSeatBountyValue,
      dealerActiveTimeBankSeat,
      spendDealerSeatTimeBank,
      tournamentCurrency,
    } = props;
    return (
      <>
        <div className="text-center mb-3">
          <p id="dealer-shot-clock-title" className="text-xs font-extrabold uppercase tracking-[0.2em] text-[#9FB3C8]">
            Table {tableNumber} Action Clock
          </p>
          <p className="text-xl font-black uppercase tracking-widest text-white mt-0.5">
            {isExpired ? "Time's Up" : 'Shot Clock'}
          </p>
        </div>
        <TabletClockDial seconds={secs} duration={dealerClock.totalSeconds} paused={dealerClock.phase === 'paused'} label="Shot Clock" />

        <div className="mt-4 flex items-center justify-center gap-3 flex-wrap">
          {secs > 0 && (
            <SatinButton
              variant="secondary"
              size="md"
              style={{ minHeight: 44 }}
              onClick={dealerClock.phase === 'paused' ? dealerClock.resume : dealerClock.pause}
            >
              {dealerClock.phase === 'paused' ? 'Resume' : 'Pause'}
            </SatinButton>
          )}
          <SatinButton
            variant="secondary"
            size="md"
            style={{ minHeight: 44 }}
            onClick={() => setDealerShotClockCollapsed(true)}
          >
            Minimize
          </SatinButton>
          <SatinButton
            variant="primary"
            size="md"
            style={{ minHeight: 44 }}
            onClick={() => startDealerShotClock(scDuration)}
          >
            Next Player ({scDuration}s)
          </SatinButton>
          <SatinButton
            variant="danger"
            size="md"
            style={{ minHeight: 44 }}
            onClick={stopDealerShotClock}
          >
            Stop
          </SatinButton>
        </div>

        {effectiveDealerTimeBankChips > 0 && (
          <div className="mt-5 w-full max-w-xl bg-[#0D192E] border border-[#445E77] rounded-2xl p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-extrabold uppercase tracking-wider text-[#F2F7FF]">
                Per-Seat Time Bank (+{tbSeconds}s Per Chip){dealerGlobalTimeBankBonus > 0 ? ` · +${dealerGlobalTimeBankBonus} TD Refill` : ''}
              </span>
              <span className="text-[11px] font-semibold text-[#A9BDD1]">
                Tap Seat To Spend 1 Time-Bank Chip
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {(activeSeats.length > 0
                ? activeSeats
                : Array.from({ length: maxSeats }, (_, idx) => ({ seat_number: idx + 1, player_name: `Seat ${idx + 1}` }))
              ).map((seatPl) => {
                const sNum = Number(seatPl.seat_number);
                const rem = getDealerSeatTimeBanksLeft(sNum);
                const liveBounty = resolveSeatBountyValue(seatPl);
                const isActiveSeat = dealerActiveTimeBankSeat === sNum;
                return (
                  <SatinButton
                    key={sNum}
                    variant={isActiveSeat ? 'primary' : 'secondary'}
                    size="sm"
                    disabled={rem <= 0}
                    onClick={() => spendDealerSeatTimeBank(sNum, seatPl.player_name)}
                    style={{ minHeight: 54 }}
                    className="flex flex-col items-start justify-center px-3 py-1.5 text-left disabled:opacity-45"
                  >
                    <div className="w-full flex items-center justify-between gap-1">
                      <span className="text-xs font-extrabold text-white">S{sNum}</span>
                      <span className={`text-[11px] font-extrabold ${rem > 0 ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
                        +{tbSeconds}s ({rem}x)
                      </span>
                    </div>
                    <span className="text-[11px] text-[#A9BDD1] truncate w-full">
                      {seatPl.player_name || `Seat ${sNum}`}
                    </span>
                    {liveBounty > 0 && (
                      <span className="text-[10px] font-bold text-[#F2F7FF]">
                        Bounty {formatTournamentCurrency(liveBounty, tournamentCurrency)}
                      </span>
                    )}
                  </SatinButton>
                );
              })}
            </div>
          </div>
        )}
      </>
    );
  }

  if (section === 'color_up_raceoff') {
    const {
      tableNumber,
      displayPlayers,
      maxSeats,
      raceOffInputs,
      setRaceOffInputs,
      raceOffFromDenom,
      setRaceOffFromDenom,
      raceOffToDenom,
      setRaceOffToDenom,
      setColorUpRaceOffOpen,
    } = props;
    const activeSeats = [...displayPlayers]
      .filter((pl) => pl && pl.status !== 'eliminated')
      .sort((a, b) => (Number(a.seat_number) || 0) - (Number(b.seat_number) || 0));
    const rosterSeats = activeSeats.length > 0
      ? activeSeats
      : Array.from({ length: maxSeats }, (_, idx) => ({ seat_number: idx + 1, player_name: `Seat ${idx + 1}` }));
    const seatPayloads = rosterSeats.map((pl) => {
      const sNum = Number(pl.seat_number);
      const entry = raceOffInputs[sNum] || { count: 0, hasLarger: true };
      return {
        seat_number: sNum,
        player_name: pl.player_name || `Seat ${sNum}`,
        small_chips_count: Math.max(0, Number(entry.count) || 0),
        has_larger_chips: entry.hasLarger !== false,
      };
    });
    const raceResult = computeColorUpRaceOff(seatPayloads, {
      fromDenom: raceOffFromDenom,
      toDenom: raceOffToDenom,
    });
    const updateSeatRace = (seatNum, patch) => {
      setRaceOffInputs((prev) => {
        const cur = prev[seatNum] || { count: 0, hasLarger: true };
        return { ...prev, [seatNum]: { ...cur, ...patch } };
      });
    };
    return (
      <>
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-extrabold text-[#F2F7FF]">
              TDA #24 Color-Up Race-Off · Table {tableNumber}
            </h2>
            <p className="text-xs text-[#A9BDD1]">
              Enter Odd Small Chips Per Seat. TDA Rule #24 Protects Any Short Stack With No Larger Chips From Elimination.
            </p>
          </div>
          <SatinButton
            variant="ghost"
            size="sm"
            aria-label="Close Color-Up Race-Off"
            onClick={() => setColorUpRaceOffOpen(false)}
            style={{ minHeight: 44, minWidth: 44 }}
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </SatinButton>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {[
            { from: 25, to: 100, label: '25 To 100' },
            { from: 100, to: 500, label: '100 To 500' },
            { from: 500, to: 1000, label: '500 To 1K' },
            { from: 1000, to: 5000, label: '1K To 5K' },
          ].map((preset) => {
            const selected = raceOffFromDenom === preset.from && raceOffToDenom === preset.to;
            return (
              <SatinButton
                key={preset.label}
                variant={selected ? 'primary' : 'secondary'}
                size="sm"
                pressed={selected}
                onClick={() => {
                  setRaceOffFromDenom(preset.from);
                  setRaceOffToDenom(preset.to);
                }}
                style={{ minHeight: 44 }}
                className="px-3 text-xs font-extrabold"
              >
                {preset.label}
              </SatinButton>
            );
          })}
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={() => setRaceOffInputs({})}
            style={{ minHeight: 44 }}
            className="ml-auto px-3 text-xs font-bold"
          >
            Reset Counts
          </SatinButton>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-2.5 text-center">
            <p className="text-[10px] uppercase tracking-wider text-[#A9BDD1] font-bold">Total New ({raceResult.toDenom})</p>
            <p className="text-xl font-black text-[#F2F7FF] tabular-nums">{raceResult.totalNewChipsToIssue}</p>
          </div>
          <div className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-2.5 text-center">
            <p className="text-[10px] uppercase tracking-wider text-[#A9BDD1] font-bold">Guaranteed</p>
            <p className="text-xl font-black text-[#F2F7FF] tabular-nums">{raceResult.totalGuaranteedNew}</p>
          </div>
          <div className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-2.5 text-center">
            <p className="text-[10px] uppercase tracking-wider text-[#A9BDD1] font-bold">Race-Off Pool</p>
            <p className="text-xl font-black text-[#F2F7FF] tabular-nums">{raceResult.raceOffPoolChips}</p>
          </div>
          <div className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-2.5 text-center">
            <p className="text-[10px] uppercase tracking-wider text-[#A9BDD1] font-bold">High Cards</p>
            <p className="text-xl font-black text-[#F2F7FF] tabular-nums">{raceResult.totalOddCards}</p>
          </div>
        </div>

        <div className="space-y-2">
          {raceResult.seats.map((row) => {
            const sNum = Number(row.seat_number);
            const cur = raceOffInputs[sNum] || { count: 0, hasLarger: true };
            return (
              <div
                key={sNum}
                className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] px-3 py-2 flex items-center justify-between gap-2 flex-wrap"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-[#F2F7FF] truncate">
                    S{sNum} · {row.player_name}
                  </p>
                  <div className="flex items-center gap-2 flex-wrap mt-0.5 text-[11px] font-bold">
                    <span className="text-[#A9BDD1]">
                      Guaranteed: <strong className="text-[#F2F7FF]">{row.guaranteed_new_chips}</strong>
                    </span>
                    {row.protected_by_tda_24 ? (
                      <span className="px-2 py-0.5 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF]">
                        TDA #24 Min-1 Protected
                      </span>
                    ) : row.race_off_cards > 0 ? (
                      <span className="px-2 py-0.5 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF]">
                        Deal {row.race_off_cards} Race Card{row.race_off_cards === 1 ? '' : 's'}
                      </span>
                    ) : (
                      <span className="text-[#A9BDD1]">No Race Cards</span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    aria-label={`Decrease Seat ${sNum} Small Chips`}
                    onClick={() => updateSeatRace(sNum, { count: Math.max(0, (Number(cur.count) || 0) - 1) })}
                    style={{ minHeight: 44, minWidth: 44 }}
                  >
                    -
                  </SatinButton>
                  <input
                    type="number"
                    min="0"
                    aria-label={`Seat ${sNum} ${raceOffFromDenom} Chips Count`}
                    value={cur.count}
                    onChange={(e) => updateSeatRace(sNum, { count: Math.max(0, parseInt(e.target.value, 10) || 0) })}
                    className="w-16 text-center min-h-[44px] rounded-lg bg-[#0A1829] border border-[#445E77] text-sm font-bold text-[#F2F7FF] tabular-nums"
                  />
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    aria-label={`Increase Seat ${sNum} Small Chips`}
                    onClick={() => updateSeatRace(sNum, { count: (Number(cur.count) || 0) + 1 })}
                    style={{ minHeight: 44, minWidth: 44 }}
                  >
                    +
                  </SatinButton>
                  <SatinButton
                    variant={cur.hasLarger === false ? 'primary' : 'ghost'}
                    size="sm"
                    pressed={cur.hasLarger === false}
                    onClick={() => updateSeatRace(sNum, { hasLarger: cur.hasLarger === false })}
                    style={{ minHeight: 44 }}
                    className="px-2 text-[10px] font-extrabold"
                    title="Toggle When Player Has No Larger Denomination Chips (TDA #24 Protection)"
                  >
                    {cur.hasLarger === false ? 'No Larger' : 'Has Larger'}
                  </SatinButton>
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex justify-end">
          <SatinButton
            variant="primary"
            size="md"
            onClick={() => setColorUpRaceOffOpen(false)}
            style={{ minHeight: 44 }}
          >
            Done
          </SatinButton>
        </div>
      </>
    );
  }

  if (section === 'bag_photo_proof') {
    const {
      tableNumber,
      displayPlayers,
      bagProofEntryId,
      setBagProofEntryId,
      bagProofSeal,
      setBagProofSeal,
      bagProofChips,
      setBagProofChips,
      bagProofPhotoRef,
      setBagProofPhotoRef,
      bagProofDealerBadge,
      setBagProofDealerBadge,
      bagProofDealerPin,
      setBagProofDealerPin,
      bagProofPlayerPin,
      setBagProofPlayerPin,
      bagProofSubmitting,
      setBagPhotoProofOpen,
    } = props;
    return (
      <>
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
            style={{ minHeight: 44, minWidth: 44 }}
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
            className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm font-bold text-[#F2F7FF]"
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
              className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-[#F2F7FF]"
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
              className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm font-mono text-[#F2F7FF]"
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
            className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-xs font-mono text-[#F2F7FF]"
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
              className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-[#F2F7FF]"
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
              className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm font-mono text-[#F2F7FF]"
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
              className="w-full min-h-[44px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm font-mono text-[#F2F7FF]"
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
      </>
    );
  }

  if (section === 'confirm_remove_all') {
    const { seatedCount, tableNumber, removingAll, onCancel, onConfirm } = props;
    return (
      <div className="bg-[#0A1829] rounded-2xl w-full max-w-sm p-6 text-center" onClick={(e) => e.stopPropagation()}>
        <div className="w-16 h-16 rounded-full bg-[#EF4444]/10 flex items-center justify-center mx-auto mb-4">
          <UserX className="w-8 h-8 text-[#EF4444]" />
        </div>
        <h3 className="text-xl font-bold text-white mb-2">Remove All Players?</h3>
        <p className="text-sm text-[#BDD0E2] mb-6">
          This Will End Sessions For All {seatedCount} Player{seatedCount !== 1 ? 's' : ''} At Table {tableNumber}. Their Time Will Stop Counting Down.
        </p>
        <div className="flex gap-3">
          <SatinButton
            variant="secondary"
            onClick={onCancel}
            className="flex-1 min-h-[44px] py-3 rounded-xl text-[#F2F7FF] font-semibold active:bg-[#1B3753]"
          >
            Cancel
          </SatinButton>
          <SatinButton
            variant="danger"
            onClick={onConfirm}
            disabled={removingAll}
            className="flex-1 min-h-[44px] py-3 rounded-xl text-white font-semibold disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {removingAll ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserX className="w-4 h-4" />}
            {removingAll ? 'Removing...' : 'Remove All'}
          </SatinButton>
        </div>
      </div>
    );
  }

  if (section === 'cash_move_seat') {
    const { player, seatedPlayers, maxSeats, tableNumber, cashActionBusy, onMoveToSeat, onClose } = props;
    const takenSeats = new Set(seatedPlayers.map((p) => p.seat_number));
    const openSeats = Array.from({ length: maxSeats }, (_, i) => i + 1).filter((s) => !takenSeats.has(s));
    return (
      <div className="bg-[#0A1829] rounded-t-2xl w-full max-w-lg p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-lg font-bold text-white">Move {player.player_name} (S{player.seat_number})</h3>
        {openSeats.length === 0 ? (
          <p className="text-sm text-[#BDD0E2]">No Open Seats At Table {tableNumber}.</p>
        ) : (
          <div className="grid grid-cols-5 gap-2">
            {openSeats.map((s) => (
              <SatinButton
                variant="primary"
                key={s}
                onClick={() => onMoveToSeat(s)}
                disabled={cashActionBusy !== ''}
                className="min-h-[44px] px-1.5 py-3 rounded-xl text-white font-bold text-sm active:bg-[#0A4AA8] disabled:opacity-50 justify-center"
              >
                S{s}
              </SatinButton>
            ))}
          </div>
        )}
        <SatinButton
          variant="secondary"
          onClick={onClose}
          className="w-full min-h-[44px] py-3 rounded-xl text-[#BDD0E2] text-sm font-semibold justify-center"
        >
          Cancel
        </SatinButton>
      </div>
    );
  }

  if (section === 'high_hand') {
    const {
      hhPlayerName,
      setHhPlayerName,
      hhDescription,
      setHhDescription,
      hhSubmitting,
      onSubmit,
      onClose,
    } = props;
    return (
      <div className="bg-[#0A1829] border-2 border-[#1054AE]/40 rounded-2xl w-full max-w-sm p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold text-white flex items-center gap-2">
            <Trophy className="w-5 h-5 text-[#F2F7FF]" /> High Hand Alert
          </h3>
          <SatinButton
            variant="secondary"
            onClick={onClose}
            aria-label="Close"
            style={{ minWidth: 44, minHeight: 44 }}
            className="p-1.5 rounded-lg text-[#BDD0E2]"
          >
            <X className="w-4 h-4" />
          </SatinButton>
        </div>
        <div>
          <label className="text-xs font-semibold text-[#BDD0E2] block mb-1">Player Name *</label>
          <input
            type="text"
            value={hhPlayerName}
            onChange={(e) => setHhPlayerName(e.target.value)}
            placeholder="Seated Player Name"
            className="w-full min-h-[44px] px-3 py-3 rounded-xl bg-[#040D18] border border-[#445E77] text-white text-sm focus:outline-none focus:border-[#1054AE]"
          />
        </div>
        <div>
          <label className="text-xs font-semibold text-[#BDD0E2] block mb-1">Hand Description *</label>
          <input
            type="text"
            value={hhDescription}
            onChange={(e) => setHhDescription(e.target.value)}
            placeholder="Aces Full Of Kings, Quad Jacks..."
            className="w-full min-h-[44px] px-3 py-3 rounded-xl bg-[#040D18] border border-[#445E77] text-white text-sm focus:outline-none focus:border-[#1054AE]"
          />
        </div>
        <div className="flex gap-2.5">
          <SatinButton
            variant="secondary"
            onClick={onClose}
            className="flex-1 min-h-[44px] py-3 rounded-xl text-[#BDD0E2] text-sm font-semibold justify-center"
          >
            Cancel
          </SatinButton>
          <SatinButton
            variant="primary"
            onClick={onSubmit}
            disabled={hhSubmitting || !hhPlayerName.trim() || !hhDescription.trim()}
            className="flex-1 min-h-[44px] py-3 rounded-xl text-white text-sm font-bold disabled:opacity-50 flex items-center justify-center gap-1.5"
          >
            {hhSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
            Submit Alert
          </SatinButton>
        </div>
      </div>
    );
  }

  if (section === 'tournament_move_seat') {
    const { player, tablesList, tableNumber, tdBusy, onMovePlayerToSeat, onClose } = props;
    return (
      <div className="bg-[#0A1829] rounded-t-2xl w-full max-w-lg p-5 space-y-3 max-h-[85vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-lg font-bold text-white">Move {player.player_name}</h3>
        <p className="text-sm text-[#BDD0E2]">Pick An Open Seat</p>
        {tablesList.length === 0 && (
          <p className="text-sm text-[#93A9C0]">No Tables Are Reporting Yet. Refresh And Try Again.</p>
        )}
        {tablesList.map((t) => {
          const taken = new Set((t.players || []).map((pl) => pl.seat_number));
          const tableMax = t.max_seats || 9;
          const openSeats = Array.from({ length: tableMax }, (_, i) => i + 1)
            .filter((s) => !taken.has(s))
            .filter((s) => !(String(t.table_number) === String(tableNumber) && s === player.seat_number));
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
                    <SatinButton
                      variant="primary"
                      key={s}
                      onClick={() => onMovePlayerToSeat(player, t.table_number, s)}
                      disabled={tdBusy !== ''}
                      className="min-h-[44px] px-1.5 py-2.5 rounded-lg text-[#F2F7FF] text-sm font-semibold disabled:opacity-50 justify-center"
                    >
                      S{s}
                    </SatinButton>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        <SatinButton
          variant="secondary"
          onClick={onClose}
          className="w-full min-h-[44px] py-3 rounded-xl text-[#BDD0E2] text-sm font-medium active:bg-[#1B3753] justify-center"
        >
          Cancel
        </SatinButton>
      </div>
    );
  }

  if (section === 'restore_confirm') {
    const { restoreConfirm, tdBusy, onCancel, onConfirm } = props;
    return (
      <div className="bg-[#0A1829] rounded-2xl w-full max-w-sm p-6 text-center" onClick={(e) => e.stopPropagation()}>
        <div className="w-14 h-14 rounded-full bg-[#1054AE]/10 flex items-center justify-center mx-auto mb-3">
          <AlertTriangle className="w-7 h-7 text-[#F2F7FF]" />
        </div>
        <h3 className="text-lg font-bold text-white mb-2">Payout Already Recorded</h3>
        <p className="text-sm text-[#BDD0E2] mb-5">{restoreConfirm.message}</p>
        <div className="flex gap-3">
          <SatinButton
            variant="secondary"
            onClick={onCancel}
            className="flex-1 min-h-[44px] py-3 rounded-xl text-[#F2F7FF] font-semibold active:bg-[#1B3753] justify-center"
          >
            Cancel
          </SatinButton>
          <SatinButton
            variant="danger"
            onClick={onConfirm}
            disabled={tdBusy !== ''}
            className="flex-1 min-h-[44px] py-3 rounded-xl text-white font-semibold disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {tdBusy === 'restore' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />} Undo Anyway
          </SatinButton>
        </div>
      </div>
    );
  }

  if (section === 'chip_entry') {
    const { player, chipEntryValue, setChipEntryValue, savingChips, isPreview, onSave, onCancel } = props;
    return (
      <div className="bg-[#0A1829] rounded-t-2xl w-full max-w-lg p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-lg font-bold text-white">
          S{player.seat_number}, {player.player_name}
        </h3>
        <p className="text-sm text-[#BDD0E2]">
          Current: <span className="font-mono font-bold text-white">
            {Number(player.current_chips) > 0 ? Number(player.current_chips).toLocaleString() : 'Not Set'}
          </span>
        </p>
        <input
          type="number"
          inputMode="numeric"
          min={0}
          max={2000000000}
          step={1}
          disabled={savingChips}
          value={chipEntryValue}
          onChange={(e) => setChipEntryValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && chipEntryValue) onSave(); }}
          placeholder="Enter Chip Count"
          autoFocus
          className="w-full px-4 py-4 bg-[#040D18] border-2 border-[#445E77] rounded-xl text-2xl font-mono font-bold text-white text-center focus:border-[#1054AE] focus:outline-none"
        />
        <div className="flex gap-3">
          <SatinButton
            variant="secondary"
            onClick={onCancel}
            className="flex-1 min-h-[44px] py-3 rounded-xl text-[#F2F7FF] font-medium active:bg-[#1B3753] justify-center"
          >
            Cancel
          </SatinButton>
          <SatinButton
            variant="primary"
            onClick={onSave}
            disabled={isPreview || savingChips || !chipEntryValue}
            className="flex-1 min-h-[44px] py-3 rounded-xl text-white font-semibold disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {savingChips ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
            {savingChips ? 'Saving...' : 'Save Chips'}
          </SatinButton>
        </div>
      </div>
    );
  }

  if (section === 'kiosk_dim') {
    const { clubName, tableNumber, timerNowMs, nextTournament, dimDriftOffset, wakeKioskDim } = props;
    return (
      <div
        role="button"
        tabIndex={0}
        aria-label="Wake Dimmed Dealer Tablet"
        data-testid="dealer-kiosk-dim-overlay"
        data-dark-surface="true"
        onClick={wakeKioskDim}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') wakeKioskDim(); }}
        style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 55,
          background: 'rgba(4,13,24,0.96)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          cursor: 'pointer',
        }}
      >
        <div style={{
          transform: `translate(${dimDriftOffset.x}px, ${dimDriftOffset.y}px)`,
          transition: 'transform 1.2s ease-in-out',
          textAlign: 'center',
          padding: 24,
        }}>
          <p className="text-xs font-bold uppercase tracking-widest text-[#9FB3C8]">
            {clubName || 'Poker Room'} · Table {tableNumber}
          </p>
          <p className="text-5xl font-mono font-black text-[#BDD0E2] mt-2">
            {timerNowMs ? new Date(timerNowMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '--:--'}
          </p>
          {nextTournament && (
            <p className="text-sm font-bold text-[#BDD0E2] mt-4">
              Next Event: {nextTournament.name || 'Tournament'}
            </p>
          )}
          <p className="text-xs text-[#93A9C0] mt-4">Tap Anywhere To Wake Display</p>
        </div>
      </div>
    );
  }

  return null;
}
