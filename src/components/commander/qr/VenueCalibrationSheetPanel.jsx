/**
 * VenueCalibrationSheetPanel
 * Printable Venue Emergency & Calibration Sheet for Front Desk / Cage / TD Binder:
 *  - Socket Mobile S740 Code 128B Command Barcodes (Factory Reset, Basic HID, Manual Trigger, Auto Stand)
 *  - Multi-Symbology Calibration Targets (Member, Staff, Sandbox Excluded, Seat Plaque)
 *  - Venue Emergency Fallback QR Codes (Lobby Self-Check-In Kiosk, Public Board, Staff Recovery)
 */
import { useMemo } from 'react';
import { Printer, ShieldAlert, Wrench } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { buildCode128DataUrl } from '../../../lib/commander/code128Svg';
import { useQrImage } from '../../../lib/commander/useQrImage';

export const VENUE_S740_COMMAND_BARCODES = Object.freeze([
  { id: 'factory_reset', label: '1. Factory Reset', code: '#FNB00F0#', note: 'Clears Stale Bluetooth Pairings (3 Beeps, Powers Off)' },
  { id: 'basic_hid', label: '2. Basic Keyboard (HID)', code: '#FNB00F40001#', note: 'Standard USB/Bluetooth Keyboard Wedge For Mac, Windows & iPad' },
  { id: 'manual_trigger', label: '3. Manual Trigger Mode', code: '#FNB 41FBA50000#', note: 'Handheld Trigger Press For Front Desk & Cage' },
  { id: 'auto_stand', label: '4. Auto-Stand Hands-Free', code: '#FNB 41FBA50003#', note: 'Continuous Presentation Scanning In Desk Cradle' },
]);

function CalibrationQrCard({ title, code, caption }) {
  const src = useQrImage(code);
  return (
    <div className="rounded-xl border border-[#2A4560] bg-[#0A1829] p-3 flex flex-col items-center text-center">
      <p className="text-xs font-bold text-[#F2F7FF]">{title}</p>
      <div className="mt-2 rounded-lg bg-white p-2">
        {src ? <img src={src} alt={title} className="w-28 h-28" /> : <div className="w-28 h-28 bg-[#132A42]" />}
      </div>
      <p className="mt-1.5 text-[10px] font-mono text-[#BDD0E2] break-all">{code}</p>
      <p className="mt-0.5 text-[10px] text-[#9FB3C8]">{caption}</p>
    </div>
  );
}

export default function VenueCalibrationSheetPanel({ venueId, venueName = 'Poker Room' }) {
  const s740Barcodes = useMemo(
    () => VENUE_S740_COMMAND_BARCODES.map((b) => ({
      ...b,
      dataUrl: buildCode128DataUrl(b.code, { barHeight: 46, moduleWidth: 2, quietModules: 10 }),
    })),
    [],
  );

  const safeVenue = encodeURIComponent(String(venueId || '1'));
  const lobbyKioskUrl = `https://commander.smarter.poker/commander/kiosk?mode=lobby_checkin&lock=1&venue=${safeVenue}`;
  const lobbyBoardUrl = `https://commander.smarter.poker/hub/commander/venue/${safeVenue}/lobby`;
  const staffLoginUrl = 'https://commander.smarter.poker/commander/login';

  return (
    <div
      data-testid="venue-calibration-sheet-panel"
      className="rounded-2xl border border-[#2A4560] bg-[#0D1E31] p-5 text-[#F2F7FF] space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#1054AE]/25 border border-[#1054AE] flex items-center justify-center">
            <Wrench className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div>
            <h2 className="text-base font-extrabold text-[#F2F7FF]">
              {venueName} - Printable Emergency &amp; Calibration Sheet
            </h2>
            <p className="text-xs text-[#9FB3C8]">
              Laminate At Front Desk, Cage &amp; TD Desk For 10-Second S740 Resets, Sandbox Training, And Offline Fallback.
            </p>
          </div>
        </div>
        <SatinButton type="button" variant="primary" size="sm" onClick={() => typeof window !== 'undefined' && window.print()}>
          <Printer className="w-4 h-4 mr-1.5" />
          Print Calibration Binder Sheet
        </SatinButton>
      </div>

      <div>
        <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#BDD0E2] mb-2.5">
          Socket Mobile S740 Command Barcodes (Code 128B)
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {s740Barcodes.map((item) => (
            <div key={item.id} className="rounded-xl border border-[#2A4560] bg-[#0A1829] p-3">
              <p className="text-xs font-bold text-[#F2F7FF]">{item.label}</p>
              <div className="mt-2 rounded-lg bg-white p-2 flex justify-center">
                <img src={item.dataUrl} alt={item.label} className="max-h-14 w-auto" />
              </div>
              <p className="mt-1.5 text-[11px] text-[#9FB3C8]">{item.note}</p>
            </div>
          ))}
        </div>
      </div>

      <div>
        <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#BDD0E2] mb-2.5">
          Multi-Symbology Calibration &amp; Sandbox Drill QRs
        </h3>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <CalibrationQrCard title="Diagnostic Member QR" code="CMD-DIAG-TEST-0001" caption="Verifies HID Speed & Sound" />
          <CalibrationQrCard title="Test Staff Badge QR" code="STAFF-CALIB-0001" caption="Verifies Staff/Dealer Badge Path" />
          <CalibrationQrCard title="Sandbox Hard-Stop QR" code="CMD-SANDBOX-EXCLUDED" caption="Tests Red Compliance Interlock" />
          <CalibrationQrCard title="Seat Plaque Move QR" code={`SEAT-${venueId || 1}-4-6`} caption="Tests 2-Scan Table Move" />
        </div>
      </div>

      <div>
        <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#F2F7FF] mb-2.5 flex items-center gap-1.5">
          <ShieldAlert className="w-4 h-4" />
          Venue Emergency Fallback &amp; Recovery QRs
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <CalibrationQrCard title="Lobby Self-Check-In Kiosk" code={lobbyKioskUrl} caption="Unattended iPad Check-In Mode" />
          <CalibrationQrCard title="Public Lobby Board" code={lobbyBoardUrl} caption="Live Waitlists & Open Tables" />
          <CalibrationQrCard title="Staff Recovery Login" code={staffLoginUrl} caption="Quick Station Re-Authentication" />
        </div>
      </div>
    </div>
  );
}
