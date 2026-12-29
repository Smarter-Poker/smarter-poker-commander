/**
 * More Cashier Tools, grouped by the job they belong to (2026-12-18). It was one
 * grid of ten equal keys. The page owns every window these open; this file owns
 * only the keys, so it loads when the section is first opened.
 */
import { useState } from 'react';
import dynamic from 'next/dynamic';
import { ArrowDownLeft, ClipboardList, Coins, CreditCard, Gift, GraduationCap, Layers, ListOrdered, MonitorCheck, Nfc, Printer, ShieldAlert, TicketX, Trophy, Vault } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { useRoomReceiptCopies } from '../../../hooks/useRoomReceiptCopies';
import { FINANCIAL_RECEIPT_COPIES, MIN_RECEIPT_COPIES } from '../../../lib/commander/receiptCopyPolicy';
import styles from './CobaltCashier.module.css';

const ChipPreorderQueuePanel = dynamic(() => import('./ChipPreorderQueuePanel'), { ssr: false, loading: () => null });
const CashierStationCheckModal = dynamic(() => import('./CashierStationCheckModal'), { ssr: false, loading: () => null });
const CageLeagueEscrowPanel = dynamic(() => import('./CageLeagueEscrowPanel'), { ssr: false, loading: () => null });
const GiftPassesPanel = dynamic(() => import('../members/GiftPassesPanel'), { ssr: false, loading: () => null });
const StripeTerminalTapModal = dynamic(() => import('./StripeTerminalTapModal'), { ssr: false, loading: () => null });

const COPIES_TEXT = { 2: '2 · Player Copy And Dealer Copy', 3: '3 · Player, Dealer And Cashier / Casino Copy' };

function ToolGroup({ title, tools }) {
  return (
    <section className={styles.toolGroup} aria-label={title}>
      <h3>{title}</h3>
      <div className={styles.secondaryGrid}>
        {tools.map(({ label, Icon, onClick, pressed, badge, ...rest }) => (
          <SatinButton key={label} variant="secondary" className={styles.secondaryAction} onClick={onClick} pressed={pressed} {...rest}>
            <Icon size={20} aria-hidden="true" /><span>{label}</span>{badge > 0 && <span className={styles.alertCount}>{badge}</span>}
          </SatinButton>
        ))}
      </div>
    </section>
  );
}

export default function CashierToolsPanel({
  venueId, venueName, emitCustomerDisplay, selectedPlayer, nfcListening, onNfcTap, thermalConnected, onThermalPrint, onOpenDrawer, actionLoading,
  scanMode, onScanMode, alertCount, open, on,
}) {
  const [checking, setChecking] = useState(false);
  const [giftPassesOpen, setGiftPassesOpen] = useState(false);
  const [terminalTapOpen, setTerminalTapOpen] = useState(false);
  // One choice for the room: registrations, rebuys, buy-ins and cash-outs on every computer.
  const { copies, save, saving, error: copiesError } = useRoomReceiptCopies();
  return (
    <>
      <ChipPreorderQueuePanel venueId={venueId} member={selectedPlayer} />
      <ToolGroup title="Chips" tools={[
        { label: 'Table Chip Fill', Icon: Layers, onClick: on.chipFill },
        { label: 'Table Chip Credit', Icon: ArrowDownLeft, onClick: on.tableCredit },
        { label: 'Chip Fills', Icon: Coins, onClick: on.fills, pressed: open.fills },
        ...(on.chipRunner ? [{ label: 'Chip-Runner Queue', Icon: Coins, onClick: on.chipRunner, pressed: open.chipRunner, 'data-testid': 'cashier-chip-runner-btn' }] : []),
      ]} />
      <ToolGroup title="Players And Tournaments" tools={[
        { label: 'Cancel A Registration', Icon: TicketX, onClick: on.cancelRegistration },
        { label: 'League Escrow & Dues', Icon: Trophy, onClick: on.leagues, pressed: open.leagues },
        ...(window.__cashierPractice || !on.unclaimedEscrow ? [] : [{ label: 'Unclaimed Prize Escrow', Icon: Vault, onClick: on.unclaimedEscrow, pressed: open.unclaimedEscrow, 'data-testid': 'cashier-unclaimed-escrow-btn' }]),
        ...(window.__cashierPractice ? [] : [{ label: 'Gift Membership Passes', Icon: Gift, onClick: () => setGiftPassesOpen((v) => !v), pressed: giftPassesOpen }]),
      ]} />
      {open.leagues && <CageLeagueEscrowPanel venueId={venueId} onClose={on.leagues} />}
      {giftPassesOpen && <GiftPassesPanel venueId={venueId} selectedPlayer={selectedPlayer} onClose={() => setGiftPassesOpen(false)} />}
      <ToolGroup title="Cage And Compliance" tools={[
        { label: 'Vault & Markers', Icon: Vault, onClick: on.vault, pressed: open.vault },
        ...(on.frontMoney ? [{ label: 'Front-Money & FX Cage', Icon: CreditCard, onClick: on.frontMoney, pressed: open.frontMoney, 'data-testid': 'cashier-front-money-btn' }] : []),
        ...(on.blindShiftCount ? [{ label: 'Blind Shift Count', Icon: ClipboardList, onClick: on.blindShiftCount, pressed: open.blindShiftCount, 'data-testid': 'cashier-blind-shift-count-btn' }] : []),
        { label: 'Cage Tools & Title 31', Icon: ShieldAlert, onClick: on.compliance, pressed: open.compliance, badge: alertCount },
        ...(window.__cashierPractice || !on.emergencySheet ? [] : [{ label: 'Emergency Paper Sheet', Icon: Printer, onClick: on.emergencySheet, pressed: open.emergencySheet, 'data-testid': 'cashier-emergency-paper-sheet-btn' }]),
        { label: 'Open Drawer (No Sale)', Icon: Vault, onClick: onOpenDrawer, disabled: actionLoading, 'data-testid': 'cashier-open-drawer-no-sale-btn' },
        // A full page load, both ways: nothing half finished crosses between the rooms.
        ...(window.__cashierPractice ? [] : [{ label: 'Practice Cashier', Icon: GraduationCap, onClick: () => window.location.assign('/commander/cashier/practice'), disabled: actionLoading }]),
        // Paper rows written while the cage was offline (manager entry). Not in the practice room.
        ...(window.__cashierPractice ? [] : [{ label: 'Cage Down Slips', Icon: ClipboardList, onClick: () => window.location.assign('/commander/cashier/cage-down'), disabled: actionLoading }]),
        { label: open.log ? 'Hide Transaction Log' : 'Transaction Log', Icon: ListOrdered, onClick: on.log, pressed: open.log },
      ]} />
      <ToolGroup title="Cards And Printing" tools={[
        { label: 'Print New Card', Icon: Printer, onClick: on.printCard },
        // Only an Android phone or tablet can read a tapped card; a cashier computer never can.
        ...('NDEFReader' in window ? [{ label: nfcListening ? 'Listening NFC...' : 'NFC Tap', Icon: Nfc, onClick: onNfcTap, pressed: nfcListening }] : []),
        { label: thermalConnected ? 'Thermal Print Ready' : 'Thermal Print', Icon: Printer, onClick: onThermalPrint, pressed: thermalConnected },
        ...(window.__cashierPractice ? [] : [{ label: 'Card Reader Tap-To-Pay', Icon: CreditCard, onClick: () => setTerminalTapOpen(true), pressed: terminalTapOpen, 'data-testid': 'cashier-stripe-terminal-tap-btn' }]),
        // The practice room has no real station to check.
        ...(window.__cashierPractice ? [] : [{ label: 'Station Check', Icon: MonitorCheck, onClick: () => setChecking(true), pressed: checking }]),
      ]} />
      {terminalTapOpen && <StripeTerminalTapModal venueId={venueId} selectedPlayer={selectedPlayer} onClose={() => setTerminalTapOpen(false)} />}
      {checking && <CashierStationCheckModal venueId={venueId} venueName={venueName} emitCustomerDisplay={emitCustomerDisplay} onClose={() => setChecking(false)} />}
      <SatinPanel depth="inset" className={styles.scanPreference}>
        <label htmlFor="cashier-station-scan-mode">Station QR Scan Default</label>
        <select id="cashier-station-scan-mode" data-testid="cashier-station-scan-mode" value={scanMode}
          onChange={event => onScanMode(event.target.value)} className="px-3 py-2 text-sm">
          <option value="profile_only">Show The Player</option>
          <option value="register_tournament">Tournament Registration</option>
          <option value="buy_in">Cash Game Buy-In</option>
          <option value="cash_out">Chip Cash-Out</option>
        </select>
      </SatinPanel>
      <SatinPanel depth="inset" className={styles.scanPreference}>
        <label htmlFor="cashier-receipt-copies">Receipt Copies To Print In This Room</label>
        <select id="cashier-receipt-copies" data-testid="cashier-receipt-copies" value={copies} className="px-3 py-2 text-sm" disabled={saving} onChange={(event) => save(Number(event.target.value))}>
          {FINANCIAL_RECEIPT_COPIES.map((_, i) => i + 1 >= MIN_RECEIPT_COPIES && (
            <option key={i} value={i + 1}>{COPIES_TEXT[i + 1]}</option>
          ))}
        </select>
        {copiesError && <p role="alert">{copiesError}</p>}
      </SatinPanel>
    </>
  );
}
