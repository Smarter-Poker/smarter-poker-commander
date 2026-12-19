import { useConfirmationClub } from '../../../lib/commander/clubConfirmation';
/**
 * Unified Cage Operation Modal: Cash-Out, Table Chip Fill, and Table Credit
 * Lazy-loaded via next/dynamic on /commander/cashier.
 * Uses canonical payment methods from src/lib/commander/paymentMethods.
 */
import { useState, useEffect } from 'react';
import { Banknote, DollarSign, Users, Layers, ArrowDownLeft, ArrowUpRight, Lock, CheckCircle2, Loader2, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import dlg from './CashierDialogs.module.css';
import { CASH_TX_PAYMENT_METHOD_OPTIONS } from '../../../lib/commander/paymentMethods';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { realMemberId } from '../../../lib/commander/cashierFlow';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';

const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';
const STATION_ART_ROOT = `${ASSET_PREFIX}/images/commander/cashier-station`;

const CASH_OUT_QUICK_AMOUNTS = [100, 200, 300, 500, 1000, 2000];
const TABLE_CHIP_QUICK_AMOUNTS = [500, 1000, 2000, 5000, 10000, 25000];

const MODE_CONFIG = {
  cash_out: {
    title: 'Cash-Out Chips',
    subtitle: 'Record Player Chip Cash-Out',
    submitPrefix: 'Record Cash-Out',
    color: '#EF4444',
    Icon: ArrowUpRight,
    quickAmounts: CASH_OUT_QUICK_AMOUNTS,
    defaultMethod: 'cash',
    isTableOp: false,
    art: 'tool-cash-out-chips.webp',
  },
  chip_fill: {
    title: 'Table Chip Fill',
    subtitle: 'Transfer Chips From Cage To Table',
    submitPrefix: 'Record Chip Fill',
    color: '#0C55C0',
    Icon: Layers,
    quickAmounts: TABLE_CHIP_QUICK_AMOUNTS,
    defaultMethod: 'chips',
    isTableOp: true,
    art: 'daily-cage-drawer.webp',
  },
  table_credit: {
    title: 'Table Chip Credit',
    subtitle: 'Return Excess Chips From Table To Cage',
    submitPrefix: 'Record Table Credit',
    color: '#F2F7FF',
    Icon: ArrowDownLeft,
    quickAmounts: TABLE_CHIP_QUICK_AMOUNTS,
    defaultMethod: 'chips',
    isTableOp: true,
    art: 'daily-cage-drawer.webp',
  },
};

export default function CageOperationModal({
  mode,
  venueId,
  selectedPlayer,
  onFindPlayer,
  onClose,
  onSubmit,
  actionLoading = false,
  isPinCached = false,
  verifiedStaff = null,
  onLockPin,
}) {
  const club = useConfirmationClub();
  const cfg = MODE_CONFIG[mode] || MODE_CONFIG.cash_out;

  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState(cfg.defaultMethod);
  const [tableNumber, setTableNumber] = useState('');
  const [runnerName, setRunnerName] = useState('');
  const [notes, setNotes] = useState('');
  const [tables, setTables] = useState([]);

  useEffect(() => {
    setAmount('');
    setPaymentMethod(cfg.defaultMethod);
    setNotes('');
    setRunnerName('');
  }, [mode, cfg.defaultMethod]);

  useEffect(() => {
    if (!venueId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await commanderFetch(`/api/commander/tables?venue_id=${venueId}`, {});
        if (!res.ok) return;
        const json = await readJson(res);
        const list = Array.isArray(json?.data) ? json.data : asArray(apiData(json).tables);
        if (!cancelled) {
          setTables([...list].sort((a, b) => (a.table_number || 0) - (b.table_number || 0)));
        }
      } catch { /* optional quick table selector */ }
    })();
    return () => { cancelled = true; };
  }, [venueId]);

  const parsedAmount = parseFloat(amount);
  const parsedTable = parseInt(tableNumber, 10);
  const canSubmit = Number.isFinite(parsedAmount) && parsedAmount > 0 && (!cfg.isTableOp || (Number.isInteger(parsedTable) && parsedTable > 0));

  const handleConfirm = () => {
    if (!canSubmit || actionLoading) return;
    const playerOrTarget = cfg.isTableOp
      ? (runnerName.trim() ? `Table #${parsedTable} (${runnerName.trim()})` : `Table #${parsedTable}`)
      : (selectedPlayer?.player_name || 'Walk-Up');

    onSubmit({
      type: mode,
      amount: parsedAmount,
      payment_method: cfg.isTableOp ? 'chips' : paymentMethod,
      table_number: Number.isInteger(parsedTable) && parsedTable > 0 ? parsedTable : null,
      player_name: playerOrTarget,
      // The member card the name above belongs to, by id. Never for a table
      // operation, a walk-up or a waitlist-only row: those have no member card.
      ...(!cfg.isTableOp && realMemberId(selectedPlayer) ? { member_id: realMemberId(selectedPlayer) } : {}),
      notes: notes.trim() || null,
    });
  };

  return (
    <SatinDialog
      id="cashier-cage-operation"
      onDismiss={onClose}
      disableEscape
      label={cfg.title}
      className={`fixed inset-0 ${dlg.scrim}`}
      sheetClassName={`${dlg.sheet} ${dlg.sheetWide}`}
    >
      <div className={dlg.head}>
        <div className={dlg.headText}>
          <img
            src={`${STATION_ART_ROOT}/${cfg.art}`}
            alt=""
            aria-hidden="true"
            width="46"
            height="46"
            decoding="async"
            className={dlg.headArt}
            style={{ mixBlendMode: 'screen' }}
          />
          <div>
            <h3 className={dlg.title}>{cfg.title}</h3>
            <p className={dlg.subtitle}>{cfg.subtitle}</p><p className={`normal-case ${dlg.subtitle}`}>{club.name}</p>
          </div>
        </div>
        <SatinButton variant="secondary" size="lg" onClick={onClose} aria-label="Close Modal" className={dlg.close}>
          <X size={20} aria-hidden="true" />
        </SatinButton>
      </div>

        <div className={`${dlg.body} ${dlg.split}`}>
          <div className={`${dlg.stack} ${dlg.splitLead}`}>
            {/* Player Strip (Cash-Out) or Table Picker (Fill / Credit) */}
            {!cfg.isTableOp ? (
              <SatinPanel depth="inset" className={dlg.player}>
                <span className={dlg.avatar} aria-hidden="true"><Users className="w-5 h-5" /></span>
                <div className={dlg.playerCopy}>
                  <span className={dlg.playerName}>
                    {selectedPlayer?.player_name || 'Walk-Up Player'}
                  </span>
                </div>
                <SatinButton variant="secondary" onClick={onFindPlayer} className={dlg.touch}>
                  {selectedPlayer ? 'Change Player' : 'Find Player'}
                </SatinButton>
              </SatinPanel>
            ) : (
              <div className={dlg.group}>
                <p className={dlg.label}>
                  Select Table Number
                </p>
                {tables.length > 0 && (
                  <div className={dlg.chipGrid}>
                    {tables.slice(0, 16).map(t => (
                      <SatinChip
                        key={t.id || t.table_number}
                        selected={tableNumber === String(t.table_number)}
                        onClick={() => setTableNumber(String(t.table_number))}
                        className={dlg.chip}
                      >
                        Table {t.table_number}
                      </SatinChip>
                    ))}
                  </div>
                )}
                <div className={dlg.fieldPair}>
                  <SatinInput
                    type="number"
                    min="1"
                    value={tableNumber}
                    onChange={e => setTableNumber(e.target.value)}
                    placeholder="Table Number"
                    aria-label="Table Number"
                    className={dlg.field}
                  />
                  <SatinInput
                    type="text"
                    value={runnerName}
                    onChange={e => setRunnerName(e.target.value)}
                    placeholder="Runner Or Floor Name"
                    aria-label="Runner Or Floor Name"
                    className={dlg.field}
                  />
                </div>
              </div>
            )}

            {/* Optional Table # for Cash-Out */}
            {!cfg.isTableOp && (
              <div className={dlg.fieldLabel}>
                <label htmlFor="cashout-table-num" className={dlg.label}>
                  Table Number (Optional)
                </label>
                <SatinInput
                  id="cashout-table-num"
                  type="number"
                  min="1"
                  value={tableNumber}
                  onChange={e => setTableNumber(e.target.value)}
                  placeholder="Optional Table #"
                  className={dlg.field}
                />
              </div>
            )}

            {/* Quick Amounts */}
            <div className={dlg.group}>
              <p className={dlg.label}>
                Select Amount
              </p>
              <div className={dlg.tiles}>
                {cfg.quickAmounts.map(qa => (
                  <SatinButton
                    key={qa}
                    variant="secondary"
                    size="lg"
                    pressed={amount === String(qa)}
                    onClick={() => setAmount(String(qa))}
                    className={dlg.tile}
                  >
                    ${qa.toLocaleString()}
                  </SatinButton>
                ))}
              </div>

              <div className={dlg.fieldIcon}>
                <DollarSign className="w-5 h-5" aria-hidden="true" />
                <SatinInput
                  type="number"
                  min="0"
                  step="0.01"
                  value={amount}
                  onChange={e => setAmount(e.target.value)}
                  placeholder="Custom Amount"
                  aria-label="Custom Amount"
                  className={`${dlg.field} ${dlg.fieldLarge}`}
                />
              </div>
            </div>
          </div>

          {/* Payout Method (Cash-Out only; Fill/Credit are always Chips) */}
          {!cfg.isTableOp && (
            <div className={dlg.group}>
              <p className={dlg.label}>
                Payout Method
              </p>
              <div className={dlg.methods}>
                {CASH_TX_PAYMENT_METHOD_OPTIONS.map(opt => (
                  <SatinChip
                    key={opt.value}
                    selected={paymentMethod === opt.value}
                    onClick={() => setPaymentMethod(opt.value)}
                    className={dlg.method}
                  >
                    {opt.value === 'cash' && <Banknote className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                    {opt.label}
                  </SatinChip>
                ))}
              </div>
            </div>
          )}

          {/* Notes */}
          <div className={dlg.fieldLabel}>
            <label htmlFor="cage-op-notes" className={dlg.label}>
              Cage Notes (Optional)
            </label>
            <SatinInput
              id="cage-op-notes"
              type="text"
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="Denomination Breakdown Or Cage Note..."
              className={dlg.field}
            />
          </div>

          {/* PIN Cached Indicator & Submit */}
          <div className={dlg.submitBlock}>
            {isPinCached && (
              <SatinPanel depth="row" className={dlg.verified}>
                <div>
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    Verified As {verifiedStaff?.display_name || 'Staff'}
                  </span>
                </div>
                {onLockPin && (
                  <SatinButton variant="ghost" size="sm" onClick={onLockPin} className={dlg.touch}>
                    <Lock className="w-3.5 h-3.5" aria-hidden="true" /> Lock
                  </SatinButton>
                )}
              </SatinPanel>
            )}

            <SatinButton
              variant={mode === 'cash_out' ? 'danger' : 'primary'}
              size="lg"
              onClick={handleConfirm}
              disabled={!canSubmit || actionLoading}
              className={dlg.submit}
            >
              {actionLoading ? (
                <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
              ) : (
                !isPinCached && <Lock className="w-4 h-4" aria-hidden="true" />
              )}
              {cfg.submitPrefix}
              {Number.isFinite(parsedAmount) && parsedAmount > 0 ? ` - $${parsedAmount.toLocaleString()}` : ''}
            </SatinButton>
          </div>
        </div>
    </SatinDialog>
  );
}
