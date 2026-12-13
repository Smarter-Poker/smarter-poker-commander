/**
 * MemberQuickReprintStrip (Lazy-Loaded Member Profile Quick Print Actions)
 *
 * Mounted dynamically (`ssr: false`) inside `/commander/members/[id]` so staff
 * clicking any player's framed box on `/commander/members` can immediately:
 *  - Reprint Last Receipt (latest time/buy-in/cashier receipt for this player)
 *  - Print Member QR Card (direct thermal / Brother QL sticker)
 *  - Print Seat Slip (quick player identification / seat card)
 */
import { useState } from 'react';
import { Printer, QrCode, RotateCcw, Ticket } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import {
  autoPrintReceipt,
  buildActionReceiptsHtml,
  buildThermalReceiptsForJob,
} from '../../../lib/commander/receiptTemplates';

export default function MemberQuickReprintStrip({
  member,
  venueName = 'Club Commander',
  venueLogoUrl = '',
  latestReceipt = null,
  onPrintMemberQr,
  onPrintLastReceipt,
  onToast,
}) {
  const [busyKey, setBusyKey] = useState('');
  if (!member) return null;

  const playerName = [member.first_name, member.last_name].filter(Boolean).join(' ').trim()
    || member.display_name
    || member.name
    || 'Member';
  const memberNum = String(member.member_number || member.qr_code || '').trim();

  const handleQuickReprint = async () => {
    if (typeof onPrintLastReceipt === 'function' && latestReceipt) {
      setBusyKey('last');
      try {
        await onPrintLastReceipt(latestReceipt);
      } finally {
        setBusyKey('');
      }
      return;
    }
    setBusyKey('last');
    try {
      const payload = {
        venue_name: venueName,
        venue_logo_url: venueLogoUrl,
        action_type: 'Member Receipt',
        tournament_name: 'Account Activity',
        player_name: playerName,
        member_number: memberNum,
        amount: Number(latestReceipt?.amount || latestReceipt?.total_amount || 0) || 0,
        timestamp: latestReceipt?.created_at || new Date().toISOString(),
        lines: [
          ...(memberNum ? [{ label: 'Member #', value: memberNum }] : []),
          { label: 'Tier', value: String(member.membership_tier || 'Standard').toUpperCase() },
        ],
      };
      const html = buildActionReceiptsHtml([payload], { title: `Reprint Receipt - ${playerName}` });
      const thermal = buildThermalReceiptsForJob({ job_type: 'custom', payload: { receipts: [payload] } }, { venueName });
      const res = await autoPrintReceipt({
        html,
        thermalReceipts: thermal,
        title: `Reprint Receipt - ${playerName}`,
        playerName,
        memberId: String(member.id || ''),
        isReprint: true,
        dedupeKey: `member-reprint:${member.id}:${latestReceipt?.id || 'latest'}`,
      });
      onToast?.({
        type: res?.printed ? 'success' : 'error',
        text: res?.printed ? 'Member Receipt Sent To Thermal Printer.' : 'Could Not Print Member Receipt.',
      });
    } finally {
      setBusyKey('');
    }
  };

  const handleQuickSeatCard = async () => {
    setBusyKey('seat');
    try {
      const payload = {
        venue_name: venueName,
        venue_logo_url: venueLogoUrl,
        action_type: 'Seat Card',
        tournament_name: 'Floor Check-In Slip',
        player_name: playerName,
        member_number: memberNum,
        timestamp: new Date().toISOString(),
        lines: [
          ...(memberNum ? [{ label: 'Member #', value: memberNum }] : []),
          { label: 'Status', value: String(member.membership_status || 'Active').toUpperCase() },
        ],
      };
      const html = buildActionReceiptsHtml([payload], { title: `Seat Card - ${playerName}` });
      const thermal = buildThermalReceiptsForJob({ job_type: 'custom', payload: { receipts: [payload] } }, { venueName });
      const res = await autoPrintReceipt({
        html,
        thermalReceipts: thermal,
        title: `Seat Card - ${playerName}`,
        playerName,
        memberId: String(member.id || ''),
        dedupeKey: `member-seat-card:${member.id}`,
      });
      onToast?.({
        type: res?.printed ? 'success' : 'error',
        text: res?.printed ? 'Member Seat Card Sent To Thermal Printer.' : 'Could Not Print Seat Card.',
      });
    } finally {
      setBusyKey('');
    }
  };

  return (
    <div
      data-testid="member-quick-reprint-strip"
      className="rounded-xl border border-[#445E77] bg-[#0A1829]/90 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 mb-4"
    >
      <div className="flex items-center gap-2 text-xs font-semibold text-[#BDD0E2]">
        <Printer className="w-4 h-4 text-[#F2F7FF]" />
        <span>Quick Thermal Print</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={handleQuickReprint}
          disabled={busyKey !== ''}
          data-testid="member-quick-reprint-last-btn"
        >
          <RotateCcw className="w-3.5 h-3.5 mr-1" />
          Reprint Last Receipt
        </SatinButton>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={handleQuickSeatCard}
          disabled={busyKey !== ''}
          data-testid="member-quick-seat-card-btn"
        >
          <Ticket className="w-3.5 h-3.5 mr-1" />
          Reprint Seat Card
        </SatinButton>
        {typeof onPrintMemberQr === 'function' && (
          <SatinButton
            variant="primary"
            size="sm"
            onClick={onPrintMemberQr}
            disabled={busyKey !== ''}
            data-testid="member-quick-qr-btn"
          >
            <QrCode className="w-3.5 h-3.5 mr-1" />
            Reprint Member QR
          </SatinButton>
        )}
      </div>
    </div>
  );
}
