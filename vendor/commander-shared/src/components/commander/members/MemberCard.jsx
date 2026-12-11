/**
 * Printable Member Card Component
 * Renders a credit-card-sized (3.375" x 2.125") player card with:
 * - Venue name/branding
 * - Member name, number, tier
 * - QR code for scanning
 * - Member since date
 *
 * Uses @media print CSS for clean output
 * NO EMOJIS — Lucide icons only (per /no-emoji-commander)
 */
import { useRef } from 'react';
import { Printer } from 'lucide-react';
import { legibleText } from '../../../lib/commander/sdBlue';

const TIER_COLORS = {
    standard: { bg: '#2A4560', text: '#F2F7FF', accent: '#2D53D3' },
    gold: { bg: '#78350F', text: '#E0F2FE', accent: '#2D53D3' },
    platinum: { bg: '#1E293B', text: '#F1F5F9', accent: '#A9BDD1' },
    vip: { bg: '#0B1E3A', text: '#F3E8FF', accent: '#2D53D3' },
};

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function sanitizeImageUrl(url) {
    const trimmed = String(url || '').trim();
    if (!trimmed) return '';
    if (/^(https?:\/\/|data:image\/|\/)/i.test(trimmed)) {
        return escapeHtml(trimmed);
    }
    return '';
}

function formatMemberSince(createdAt) {
    if (!createdAt) return '--';
    const d = new Date(createdAt);
    if (Number.isNaN(d.getTime())) return '--';
    return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

function buildQrUrl(member, providedUrl) {
    const trimmed = String(providedUrl || '').trim();
    if (trimmed) return trimmed;
    const qrPayload = member?.qr_code || member?.member_number || '';
    if (!qrPayload) return '';
    return `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(qrPayload)}&bgcolor=ffffff&color=000000`;
}

export default function MemberCard({ member, venueName, qrCodeUrl, onPrint }) {
    const cardRef = useRef(null);
    const colors = TIER_COLORS[member?.membership_tier] || TIER_COLORS.standard;
    const resolvedQrUrl = buildQrUrl(member, qrCodeUrl);
    const memberSinceText = formatMemberSince(member?.created_at);

    const handlePrint = () => {
        if (onPrint) {
            onPrint();
            return;
        }
        if (!member || typeof window === 'undefined') return;

        // Fallback: open print dialog with sanitized card content
        const printWindow = window.open('', '_blank', 'width=400,height=300');
        if (!printWindow) return;

        const safeVenue = escapeHtml(venueName || 'Club Commander');
        const safeFirst = escapeHtml(member.first_name || '');
        const safeLast = escapeHtml(member.last_name || '');
        const safeFullName = `${safeFirst} ${safeLast}`.trim();
        const safeTier = escapeHtml((member.membership_tier || 'standard').toUpperCase());
        const safeMemberNumber = escapeHtml(member.member_number || '');
        const safeMemberSince = escapeHtml(memberSinceText);
        const safeQrSrc = sanitizeImageUrl(resolvedQrUrl);
        const qrMarkup = safeQrSrc ? `<img src="${safeQrSrc}" alt="QR" />` : '';

        printWindow.document.open();
        printWindow.document.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>Member Card — ${safeFullName}</title>
          <style>
            @page { size: 3.375in 2.125in; margin: 0; }
            body { margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
            .card { width: 3.375in; height: 2.125in; background: ${colors.bg}; color: ${colors.text}; padding: 0.15in; box-sizing: border-box; display: flex; flex-direction: column; justify-content: space-between; }
            .header { display: flex; justify-content: space-between; align-items: flex-start; }
            .venue { font-size: 9pt; font-weight: 700; letter-spacing: 0.5px; color: ${colors.accent}; }
            .tier { font-size: 6pt; text-transform: uppercase; letter-spacing: 1px; padding: 2px 6px; border: 1px solid ${colors.accent}; border-radius: 3px; color: ${colors.accent}; }
            .body { display: flex; align-items: center; gap: 0.12in; }
            .qr { width: 0.85in; height: 0.85in; background: white; padding: 3px; border-radius: 4px; }
            .qr img { width: 100%; height: 100%; }
            .info { flex: 1; }
            .name { font-size: 11pt; font-weight: 700; line-height: 1.2; }
            .member-number { font-size: 8pt; color: ${colors.accent}; font-family: monospace; margin-top: 3px; }
            .footer { display: flex; justify-content: space-between; font-size: 6pt; opacity: 0.7; }
          </style>
        </head>
        <body>
          <div class="card">
            <div class="header">
              <div class="venue">${safeVenue}</div>
              <div class="tier">${safeTier}</div>
            </div>
            <div class="body">
              <div class="qr">${qrMarkup}</div>
              <div class="info">
                <div class="name">${safeFullName}</div>
                <div class="member-number">${safeMemberNumber}</div>
              </div>
            </div>
            <div class="footer">
              <span>Member Since ${safeMemberSince}</span>
              <span>Powered By CLUB COMMANDER</span>
            </div>
          </div>
        </body>
      </html>
    `);
        printWindow.document.close();
        setTimeout(() => {
            try {
                printWindow.focus();
                printWindow.print();
            } catch { /* print window closed by user */ }
        }, 500);
    };

    if (!member) return null;

    return (
        <div className="inline-block">
            {/* Card Preview (screen version) */}
            <div ref={cardRef} className="w-[324px] h-[204px] rounded-xl overflow-hidden shadow-2xl relative"
                style={{ background: colors.bg }}>

                <div className="absolute inset-0 p-3 flex flex-col justify-between">
                    {/* Header */}
                    <div className="flex items-start justify-between">
                        <div className="text-xs font-bold tracking-wide" style={{ color: legibleText(colors.accent) }}>
                            {venueName || 'Club Commander'}
                        </div>
                        <div className="text-[9px] uppercase tracking-widest px-2 py-0.5 rounded border"
                            style={{ borderColor: colors.accent, color: legibleText(colors.accent) }}>
                            {member.membership_tier}
                        </div>
                    </div>

                    {/* Body */}
                    <div className="flex items-center gap-3">
                        {/* QR Code */}
                        <div className="w-[82px] h-[82px] bg-white rounded-md p-1 flex-shrink-0">
                            {resolvedQrUrl ? (
                                <img src={resolvedQrUrl} alt="QR Code" className="w-full h-full" />
                            ) : (
                                <div className="w-full h-full bg-gray-200 rounded animate-pulse" />
                            )}
                        </div>

                        {/* Member Info */}
                        <div className="flex-1 min-w-0">
                            <div className="text-base font-bold truncate" style={{ color: legibleText(colors.text) }}>
                                {member.first_name} {member.last_name}
                            </div>
                            <div className="text-xs font-mono mt-0.5" style={{ color: legibleText(colors.accent) }}>
                                {member.member_number}
                            </div>
                        </div>
                    </div>

                    {/* Footer */}
                    <div className="flex items-center justify-between text-[8px] opacity-60" style={{ color: legibleText(colors.text) }}>
                        <span>Member Since {memberSinceText}</span>
                        <span>CLUB COMMANDER</span>
                    </div>
                </div>
            </div>

            {/* Print Button */}
            <button type="button" onClick={handlePrint}
                className="mt-3 w-full flex items-center justify-center gap-2 py-2.5 bg-[#0C55C0] hover:bg-[#0A4AA8] text-white rounded-lg text-sm font-medium transition-colors">
                <Printer className="w-4 h-4" />
                Print Card
            </button>
        </div>
    );
}
