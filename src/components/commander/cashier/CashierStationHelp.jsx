import { HelpCircle } from 'lucide-react';
import PageHelp from '../shared/PageHelp';
import styles from './CobaltCashier.module.css';

const CASHIER_HELP_SUMMARY =
  'Run Every Poker Room Cage Operation From One Station. Scan Or Find A Player Card First, Choose A Primary Cage Tool, Reconcile Your Drawer Against The Recorded Opening Bank, And Open More Cashier Tools For Logs, Fills, Vault, And Title 31 Compliance.';

const CASHIER_HELP_STEPS = [
  {
    title: 'Live Tournaments',
    body: 'Every Tournament In Play Or Starting Today Is Listed At The Top. Register, Rebuy Or Cash Out Players From There.',
    target: '[data-cashier-part="live-tournaments"]',
  },
  {
    title: '01 Scan Player Card',
    body: 'Scan A Member Card Or Mobile Pass With The Card Reader At Any Time, Or Press Find Player To Search By Name Or Card Number.',
    target: '[data-cashier-part="scan-card"]',
  },
  {
    title: 'Primary Cage Tools',
    body: 'Issue Cash Game Chips, Redeem Cash-Outs, Sell Seat Time And Memberships, Register Tournament Entries, Or Pay Tournament Prizes.',
    target: '[data-cashier-part="tool-heading"]',
  },
  {
    title: 'Daily Cage Drawer',
    body: 'Track Live Expected Cash, Personal Cashier Drawers Versus Main Bank, Manager Opening Bank, Shift Handoff, And Close Day Reconciliation.',
    target: '[data-cashier-part="drawer"]',
  },
  {
    title: 'More Cashier Tools',
    body: 'Open Full Transaction Log With Shift CSV Export, Chip Pre-Orders, Chip Runner Fills, Vault Markers, Title 31 Compliance, And Station Check.',
    target: '[data-cashier-part="more-tools"]',
  },
];

export default function CashierStationHelp() {
  return (
    <PageHelp
      inline
      Icon={HelpCircle}
      className={styles.stationHelp}
      title="Cashier Station"
      summary={CASHIER_HELP_SUMMARY}
      steps={CASHIER_HELP_STEPS}
    />
  );
}
