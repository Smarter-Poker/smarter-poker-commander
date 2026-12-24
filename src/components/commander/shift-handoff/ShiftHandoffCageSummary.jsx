/**
 * 3D Cobalt & Satin Cage Snapshot Card + Drawer Variance Entry for Shift Handoff.
 * Links directly back to /commander/cashier (Open Cashier Station).
 */
import { DollarSign, Printer } from 'lucide-react';
import { asArray } from '../../../lib/commander/apiShape';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import { drawerLine, formatMoney } from './shiftHandoffUtils';

const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';
const CAGE_DRAWER_ART = `${ASSET_PREFIX}/images/commander/cashier-station/daily-cage-drawer.webp`;

export default function ShiftHandoffCageSummary({
  livePreview,
  liveCage,
  expectedDrawer,
  devicePending,
  showCountInputs = false,
  cashDrawerCount = '',
  setCashDrawerCount,
  chipRackCount = '',
  setChipRackCount,
  hasCashCount = false,
  liveCashVariance = null,
  cashDrawerLabel = 'Cash Drawer Count ($ Optional)',
  chipRackLabel = 'Chip Rack Count ($ Optional)',
  onOpenCashier,
  onPrintThermalZTape,
}) {
  return (
    <div className="space-y-3">
      {/* 3D Cobalt Cage Snapshot Visual Banner with 1-Tap Cashier Station Link */}
      <SatinPanel
        depth="raised"
        data-testid="shift-handoff-cage-station-card"
        className="rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <img
            src={CAGE_DRAWER_ART}
            alt=""
            aria-hidden="true"
            width="56"
            height="56"
            decoding="async"
            className="w-12 h-12 sm:w-14 sm:h-14 object-contain shrink-0"
            style={{ mixBlendMode: 'screen' }}
          />
          <div className="min-w-0">
            <h2 className="text-sm font-extrabold text-[#F2F7FF]">Cage Snapshot</h2>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#BDD0E2] mt-1">
              <span>
                Opening Bank:{' '}
                <strong className="text-[#F2F7FF] font-mono">
                  {liveCage?.opening_bank_recorded ? formatMoney(liveCage.opening_bank) : 'Unrecorded'}
                </strong>
              </span>
              <span>
                Net Drop:{' '}
                <strong className="text-[#F2F7FF] font-mono">{formatMoney(liveCage?.net_drop)}</strong>
              </span>
              <span>
                Expected Cash Drawer:{' '}
                <strong className="text-[#F2F7FF] font-mono">{formatMoney(expectedDrawer)}</strong>
              </span>
            </div>
          </div>
        </div>
        <SatinButton
          variant="primary"
          size="sm"
          data-testid="shift-handoff-open-cashier-btn"
          onClick={onOpenCashier}
          className="min-h-[44px] px-4 text-xs font-bold shrink-0 justify-center"
        >
          Open Cashier Station
        </SatinButton>
      </SatinPanel>

      {showCountInputs && livePreview && (
        <SatinPanel as="section" depth="inset" className="rounded-xl p-3.5 space-y-2 text-xs text-[#BDD0E2]" aria-label="Handoff Reconciliation">
          <p>
            Opening Bank {liveCage.opening_bank_recorded ? formatMoney(liveCage.opening_bank) : 'Unrecorded'} · Cash In {formatMoney(liveCage.cash_in)} · Cash Paid Out {formatMoney(liveCage.cash_out_cash)} · Promotions Paid In Cash {formatMoney(liveCage.promo_payout_cash)}
          </p>
          {asArray(liveCage.drawers).map((d, i) => (
            <p key={`${d.staff_name}-${i}`} data-testid="handoff-drawer">
              {d.staff_name}: {drawerLine(d)}
            </p>
          ))}
          <p>
            {liveCage.outstanding_card_minutes} Outstanding Card Minutes · {livePreview.tables_count} Open Tables · {devicePending ?? 'Unknown'} Pending Actions On This Device
          </p>
          <nav aria-label="Review Handoff Details" className="flex flex-wrap gap-4 underline text-[#F2F7FF] font-semibold">
            <a href="/commander/cashier" className="min-h-[44px] inline-flex items-center">Cash Transactions</a>
            <a href="/commander/members" className="min-h-[44px] inline-flex items-center">Member Cards</a>
            <a href="/commander/tables" className="min-h-[44px] inline-flex items-center">Tables</a>
            <a href="/commander/system-info#offline-actions" className="min-h-[44px] inline-flex items-center">This Device’s Offline Actions</a>
          </nav>
        </SatinPanel>
      )}

      {showCountInputs && (
        <SatinPanel depth="raised" className="rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <DollarSign size={16} className="text-[#F2F7FF]" />
              <span className="text-xs font-bold uppercase tracking-wider text-white">Cage Bankroll &amp; Drawer Snapshot</span>
            </div>
            <SatinButton
              variant="secondary"
              size="sm"
              data-testid="shift-handoff-print-ztape-btn"
              onClick={() => onPrintThermalZTape(null)}
              className="px-2.5 py-1 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1"
            >
              <Printer size={12} /> Print Cage Z-Tape
            </SatinButton>
          </div>

          {livePreview && (
            <div className="grid grid-cols-3 gap-2 text-center">
              <SatinPanel depth="inset" className="rounded-lg p-2">
                <div className="text-xs text-[#9FB3C8]">Buy-Ins</div>
                <div className="text-sm font-bold text-[#F2F7FF]">{formatMoney(liveCage.total_buy_ins)}</div>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-lg p-2">
                <div className="text-xs text-[#9FB3C8]">Cash-Outs</div>
                <div className="text-sm font-bold text-[#EF4444]">{formatMoney(liveCage.total_cash_outs)}</div>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-lg p-2">
                <div className="text-xs text-[#9FB3C8]">Expected Cash</div>
                <div className="text-sm font-bold text-[#F2F7FF]">{formatMoney(expectedDrawer)}</div>
              </SatinPanel>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="handoff-cash-drawer-count" className="text-xs text-[#BDD0E2] font-semibold block mb-1">
                {cashDrawerLabel}
              </label>
              <SatinInput
                id="handoff-cash-drawer-count"
                type="number"
                step="0.01"
                value={cashDrawerCount}
                onChange={(e) => setCashDrawerCount(e.target.value)}
                placeholder="Physical Cash Count..."
                className="w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="handoff-chip-rack-count" className="text-xs text-[#BDD0E2] font-semibold block mb-1">
                {chipRackLabel}
              </label>
              <SatinInput
                id="handoff-chip-rack-count"
                type="number"
                step="0.01"
                value={chipRackCount}
                onChange={(e) => setChipRackCount(e.target.value)}
                placeholder="Cage Chip Rack Value..."
                className="w-full px-3 py-2 text-sm"
              />
            </div>
          </div>

          {hasCashCount && (
            <div
              className={`flex items-center justify-between px-3 py-2 rounded-lg border text-xs font-bold ${
                liveCashVariance >= 0
                  ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                  : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
              }`}
            >
              <span>{liveCashVariance === 0 ? 'Cash Drawer Balanced' : liveCashVariance > 0 ? 'Drawer Over' : 'Drawer Short'}</span>
              <span>{liveCashVariance > 0 ? '+' : ''}{formatMoney(liveCashVariance)}</span>
            </div>
          )}
        </SatinPanel>
      )}
    </div>
  );
}
