/**
 * Printable Cage Down Slip (2026-12-22)
 * /commander/cashier/cage-down-slip[?count=N]
 *
 * The paper the cage writes on while the internet is down. Print a stack
 * ahead of time and keep it at the window: each sheet has its own serial
 * (CD-YYMMDD-XXXX, made here when the page opens, so two print runs never
 * share one), numbered rows and the venue name. A manager enters each sheet
 * afterwards on Cage Down Slips (/commander/cashier/cage-down), where serial
 * and row make every paper row one ledger row.
 *
 * Needs no network once open: the venue name comes from the staff session on
 * this device. Black on white for printing.
 */
import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../../components/seo/SEOHead';
import InlineStyle from '../../../components/commander/shared/InlineStyle';
import { SatinButton } from '../../../components/commander/shared/Satin';
import { getStaffSession } from '../../../lib/commander/clientAuth';
import { CAGE_DOWN_ROWS_PER_SLIP, newCageDownSerial } from '../../../lib/commander/cashier/cageDownSlip';

const MAX_SHEETS = 20;

const PRINT_CSS = `
        @page { size: letter; margin: 0.4in; }
        @media print { .no-print { display: none !important; } body { background: #fff !important; } }
        .cage-down-print { background: #fff; font-family: Inter, Arial, sans-serif; min-height: 100vh; padding: 0.25in; }
        .cage-down-sheet { color: #000; }
        .cage-down-sheet { max-width: 7.7in; margin: 0 auto 0.4in; break-after: page; page-break-after: always; }
        .cage-down-sheet:last-child { break-after: auto; page-break-after: auto; }
        .cage-down-sheet h1 { font-size: 20pt; font-weight: 800; margin: 0; }
        .cage-down-sheet .serial { font-family: 'Courier New', monospace; font-size: 15pt; font-weight: 800; border: 2px solid #000; padding: 2pt 8pt; white-space: nowrap; }
        .cage-down-sheet .form-frame { overflow-x: auto; -webkit-overflow-scrolling: touch; }
        .cage-down-sheet table { width: 100%; min-width: 6.4in; table-layout: fixed; border-collapse: collapse; font-size: 9.5pt; margin-top: 6pt; }
        .cage-down-sheet th { border: 1px solid #000; padding: 3pt 4pt; text-align: left; background: #fff; font-weight: 700; }
        .cage-down-sheet td { border: 1px solid #000; height: 0.42in; padding: 0 4pt; }
        .cage-down-sheet .meta { display: flex; flex-wrap: wrap; gap: 6pt 18pt; font-size: 10.5pt; margin-top: 6pt; }
        .cage-down-sheet .line { display: inline-block; min-width: min(1.4in, 40vw); border-bottom: 1px solid #000; }
        .cage-down-sheet .small { font-size: 8.5pt; margin: 4pt 0 0; }
`;

export default function CageDownSlipSheet() {
  const router = useRouter();
  const [venueName, setVenueName] = useState('');
  const [serials, setSerials] = useState([]);
  const [printedOn, setPrintedOn] = useState('');

  useEffect(() => {
    if (!router.isReady) return;
    try {
      const parsed = JSON.parse(getStaffSession() || 'null');
      setVenueName(parsed?.venue_name || '');
    } catch {
      setVenueName('');
    }
    const requested = parseInt(String(router.query.count || '1'), 10);
    const count = Number.isInteger(requested) ? Math.min(Math.max(requested, 1), MAX_SHEETS) : 1;
    const today = new Date();
    setPrintedOn(today.toLocaleDateString());
    setSerials(Array.from({ length: count }, () => newCageDownSerial(today)));
  }, [router.isReady, router.query.count]);

  const rows = Array.from({ length: CAGE_DOWN_ROWS_PER_SLIP }, (_, i) => i + 1);

  return (
    <main className="cage-down-print" data-testid="cage-down-slip">
      <SEOHead title="Cage Down Slip" noindex={true} />
      <InlineStyle css={PRINT_CSS} />
      <div className="no-print" style={{ display: 'flex', gap: 8, maxWidth: '7.7in', margin: '0 auto 12px' }}>
        <SatinButton className="px-4 py-2" variant="primary" onClick={() => window.print()}>Print Slips</SatinButton>
        <SatinButton className="px-4 py-2" onClick={() => router.push('/commander/cashier/cage-down')}>Enter Cage Down Slips</SatinButton>
      </div>

      {serials.map((serial) => (
        <section key={serial} className="cage-down-sheet" data-paper-sheet aria-label="Cage Down Slip">
          <header style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
            <div>
              <h1>Cage Down Slip</h1>
              <p style={{ margin: '2pt 0 0', fontSize: '12pt', fontWeight: 700 }}>{venueName || 'Venue'}</p>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div className="serial">{serial}</div>
              <p className="small">Slip Serial</p>
            </div>
          </header>
          <div className="meta">
            <span>Date <span className="line" /></span>
            <span>Cashier <span className="line" /></span>
            <span>Station <span className="line" /></span>
          </div>
          <p className="small">
            Type: BI Buy-In, AO Add-On, CO Cash Out, TP Time Purchase. Tender: Cash Or Write The Other Tender.
          </p>
          <div className="form-frame">
          <table>
            <thead>
              <tr>
                <th style={{ width: '4%' }}>#</th>
                <th style={{ width: '10%' }}>Time</th>
                <th style={{ width: '27%' }}>Member Card Number Or Name</th>
                <th style={{ width: '7%' }}>Type</th>
                <th style={{ width: '12%' }}>Amount</th>
                <th style={{ width: '11%' }}>Cash Or Other</th>
                <th style={{ width: '8%' }}>Initials</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row}>
                  <td style={{ fontWeight: 700 }}>{row}</td>
                  <td /><td /><td /><td /><td /><td /><td />
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          <div className="meta" style={{ marginTop: '10pt' }}>
            <span>Entered By <span className="line" /></span>
            <span>Entered On <span className="line" /></span>
          </div>
          <p className="small">
            One Transaction Per Row. When The Cage Is Back, A Manager Enters This Slip On Cashier, More Tools, Cage Down Slips. Printed {printedOn}.
          </p>
        </section>
      ))}
    </main>
  );
}
