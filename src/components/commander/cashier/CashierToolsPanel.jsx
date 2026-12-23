/**
 * More Cashier Tools, grouped by the job they belong to (2026-12-18). It was one
 * grid of ten equal keys. The page owns every window these open; this file owns
 * only the keys, so it loads when the section is first opened.
 */
import { useState } from 'react';
import dynamic from 'next/dynamic';
import { ArrowDownLeft, Armchair, Banknote, ClipboardList, Coins, GraduationCap, Layers, ListOrdered, MonitorCheck, Nfc, Printer, ShieldAlert, TicketX, Trophy, Vault } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import styles from './CobaltCashier.module.css';

const ChipPreorderQueuePanel = dynamic(() => import('./ChipPreorderQueuePanel'), { ssr: false, loading: () => null });
const CashierStationCheckModal = dynamic(() => import('./CashierStationCheckModal'), { ssr: false, loading: () => null });
const CageLeagueEscrowPanel = dynamic(() => import('./CageLeagueEscrowPanel'), { ssr: false, loading: () => null });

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
  return (
    <>
      <ChipPreorderQueuePanel venueId={venueId} member={selectedPlayer} />
      <ToolGroup title="Chips" tools={[
        { label: 'Table Chip Fill', Icon: Layers, onClick: on.chipFill },
        { label: 'Table Chip Credit', Icon: ArrowDownLeft, onClick: on.tableCredit },
        { label: 'Chip Fills', Icon: Coins, onClick: on.fills, pressed: open.fills },
      ]} />
      <ToolGroup title="Players And Tournaments" tools={[
        { label: 'Seat In Cash Game', Icon: Armchair, onClick: on.seatCash },
        { label: 'Cancel A Registration', Icon: TicketX, onClick: on.cancelRegistration },
        { label: 'League Escrow & Dues', Icon: Trophy, onClick: on.leagues, pressed: open.leagues },
      ]} />
      {open.leagues && <CageLeagueEscrowPanel venueId={venueId} onClose={on.leagues} />}
      <ToolGroup title="Cage And Compliance" tools={[
        { label: 'Cashier Drawers', Icon: Banknote, onClick: on.drawers, pressed: open.drawers },
        { label: 'Vault & Markers', Icon: Vault, onClick: on.vault, pressed: open.vault },
        { label: 'Cage Tools & Title 31', Icon: ShieldAlert, onClick: on.compliance, pressed: open.compliance, badge: alertCount },
        { label: 'Open Drawer (No Sale)', Icon: Vault, onClick: onOpenDrawer, disabled: actionLoading, 'data-testid': 'cashier-open-drawer-no-sale-btn' },
        // A full page load, both ways: nothing half finished crosses between the rooms.
        ...(window.__cashierPractice ? [] : [{ label: 'Practice Cashier', Icon: GraduationCap, onClick: () => window.location.assign('/commander/cashier/practice'), disabled: actionLoading }]),
        // Paper rows written while the cage was offline (manager entry). Not in the practice room.
        ...(window.__cashierPractice ? [] : [{ label: 'Cage Down Slips', Icon: ClipboardList, onClick: () => window.location.assign('/commander/cashier/cage-down'), disabled: actionLoading }]),
        { label: open.log ? 'Hide Transaction Log' : 'Transaction Log', Icon: ListOrdered, onClick: on.log, pressed: open.log },
      ]} />
      <ToolGroup title="Cards And Printing" tools={[
        { label: 'Print New Card', Icon: Printer, onClick: on.printCard },
        { label: nfcListening ? 'Listening NFC...' : 'NFC Tap', Icon: Nfc, onClick: onNfcTap, pressed: nfcListening },
        { label: thermalConnected ? 'Thermal Print Ready' : 'Thermal Print', Icon: Printer, onClick: onThermalPrint, pressed: thermalConnected },
        // The practice room has no real station to check.
        ...(window.__cashierPractice ? [] : [{ label: 'Station Check', Icon: MonitorCheck, onClick: () => setChecking(true), pressed: checking }]),
      ]} />
      {checking && <CashierStationCheckModal venueId={venueId} venueName={venueName} emitCustomerDisplay={emitCustomerDisplay} onClose={() => setChecking(false)} />}
      <SatinPanel depth="inset" className={styles.scanPreference}>
        <label htmlFor="cashier-station-scan-mode">Station QR Scan Default</label>
        <select id="cashier-station-scan-mode" data-testid="cashier-station-scan-mode" value={scanMode}
          onChange={event => onScanMode(event.target.value)} className="px-3 py-2 text-sm">
          <option value="register_tournament">Tournament Registration</option>
          <option value="seat_cash">Cash Game Seating</option>
          <option value="buy_in">Cash Game Buy-In</option>
          <option value="cash_out">Chip Cash-Out</option>
          <option value="profile_only">Pull Account Only</option>
        </select>
      </SatinPanel>
    </>
  );
}
