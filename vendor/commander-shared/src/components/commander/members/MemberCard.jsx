/**
 * Printable Member Card Component
 *
 * Redesigned centered-QR layout:
 * - Large, high-contrast QR code centered in the middle of the card and printout
 * - Venue name & tier badge at top
 * - Member full name & card number clearly readable beneath the QR code
 * - Member since date & Club Commander footer
 * - Zero tiny popups: prints via hidden iframe (waiting for QR image decode)
 *   or delegates to parent `onPrint` (Star TSP100III direct / auto-print pipeline)
 *
 * NO EMOJIS — Lucide icons only (per /no-emoji-commander)
 */
import { useMemo, useRef } from 'react';
import { getMemberCardQrPayload } from '../../../lib/commander/memberCardQrPayload.js';
import { qrImageUrl } from '../../../lib/commander/qrSymbol.js';
import { Printer } from 'lucide-react';
import { legibleText } from '../../../lib/commander/sdBlue';

const TIER_COLORS = {
    daily: { bg: '#0A1829', text: '#F2F7FF', accent: '#1054AE' },
    weekly: { bg: '#0A1829', text: '#F2F7FF', accent: '#1054AE' },
    monthly: { bg: '#0A1829', text: '#F2F7FF', accent: '#1054AE' },
    yearly: { bg: '#0A1829', text: '#F2F7FF', accent: '#1054AE' },
    standard: { bg: '#0A1829', text: '#F2F7FF', accent: '#1054AE' },
    gold: { bg: '#0A1829', text: '#F2F7FF', accent: '#1054AE' },
    platinum: { bg: '#132A42', text: '#F2F7FF', accent: '#A9BDD1' },
    vip: { bg: '#0B1E3A', text: '#F2F7FF', accent: '#1054AE' },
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

/**
 * Build the redesigned centered-QR member card HTML document.
 *
 * - Default `'80mm'`: full-width 80mm thermal printout (72mm printable width),
 *   pure black on white, with a large 52mm x 52mm QR code centered in the middle.
 * - `'cr80'`: standard 86mm x 54mm card-stock layout with a large 32mm x 32mm
 *   QR code centered in the middle.
 */
export function buildPrintableMemberCardHtml(member, venueName, resolvedQrUrl, options = {}) {
    if (!member) return '';
    const format = options.format === 'cr80' ? 'cr80' : '80mm';
    const safeVenue = escapeHtml(venueName || 'Club Commander');
    const rawFullName = member.name || `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
    const safeFullName = escapeHtml(rawFullName);
    const safeTier = escapeHtml(String(member.membership_tier || 'Member').toUpperCase());
    const safeMemberNumber = escapeHtml(member.member_number || getMemberCardQrPayload(member) || '');
    const safeMemberSince = escapeHtml(formatMemberSince(member.created_at));
    const safeQrSrc = sanitizeImageUrl(resolvedQrUrl);
    const qrMarkup = safeQrSrc ? `<img src="${safeQrSrc}" alt="Member QR Code" />` : '';

    if (format === 'cr80') {
        return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Member Card - ${safeFullName}</title>
    <style>
      @page { size: 86mm 54mm; margin: 0; }
      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body { width: 86mm; height: 54mm; margin: 0; padding: 0; background: #fff; color: #000; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif; }
      .card { width: 86mm; height: 54mm; padding: 2.5mm 4mm; display: flex; flex-direction: column; align-items: center; justify-content: space-between; text-align: center; border: 1.5px solid #000; }
      .header { width: 100%; display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #000; padding-bottom: 1mm; }
      .venue { font-size: 9pt; font-weight: 900; text-transform: uppercase; letter-spacing: 0.4px; }
      .tier { font-size: 6.5pt; font-weight: 800; text-transform: uppercase; letter-spacing: 0.8px; padding: 1px 5px; border: 1px solid #000; border-radius: 2px; }
      .middle { display: flex; flex-direction: column; align-items: center; justify-content: center; flex: 1; }
      .name { font-size: 10pt; font-weight: 900; text-transform: uppercase; line-height: 1.1; margin-bottom: 1mm; }
      .qr { width: 29mm; height: 29mm; background: #fff; padding: 1mm; display: flex; align-items: center; justify-content: center; }
      .qr img { width: 100%; height: 100%; display: block; image-rendering: pixelated; }
      .member-number { font-size: 7.5pt; font-weight: 800; font-family: monospace; letter-spacing: 0.5px; margin-top: 0.5mm; }
      .footer { width: 100%; display: flex; justify-content: space-between; font-size: 6pt; font-weight: 700; border-top: 1px solid #000; padding-top: 1mm; }
    </style>
  </head>
  <body>
    <div class="card">
      <div class="header">
        <div class="venue">${safeVenue}</div>
        <div class="tier">${safeTier}</div>
      </div>
      <div class="middle">
        <div class="name">${safeFullName}</div>
        <div class="qr">${qrMarkup}</div>
        <div class="member-number">${safeMemberNumber}</div>
      </div>
      <div class="footer">
        <span>Member Since ${safeMemberSince}</span>
        <span>CLUB COMMANDER</span>
      </div>
    </div>
  </body>
</html>`;
    }

    return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Member Card - ${safeFullName}</title>
    <style>
      @page { size: 80mm auto; margin: 0; }
      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body { margin: 0; padding: 0; background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; }
      .card { width: 72mm; margin: 0 auto; padding: 5mm 3mm 6mm; text-align: center; }
      .venue { font-size: 20px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.8px; line-height: 1.15; }
      .tier-wrap { margin: 2mm 0 2.5mm; }
      .tier { display: inline-block; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 1.2px; padding: 2px 8px; border: 1.5px solid #000; border-radius: 3px; }
      .divider { border-top: 1.5px solid #000; margin: 2.5mm 0; }
      .name { font-size: 19px; font-weight: 900; text-transform: uppercase; line-height: 1.15; margin: 2mm 0 1mm; word-break: break-word; }
      .qr { width: 52mm; height: 52mm; margin: 3mm auto; padding: 2mm; background: #fff; border: 1.5px solid #000; display: flex; align-items: center; justify-content: center; }
      .qr img { width: 100%; height: 100%; display: block; image-rendering: pixelated; }
      .member-number { font-size: 14px; font-weight: 800; font-family: monospace; letter-spacing: 0.6px; margin: 2mm 0 1mm; }
      .meta { font-size: 11px; font-weight: 700; margin-top: 1mm; }
      .scan-note { font-size: 10px; font-weight: 700; margin-top: 2mm; line-height: 1.3; }
      .footer { display: flex; justify-content: space-between; font-size: 10px; font-weight: 700; margin-top: 2.5mm; padding-top: 2mm; border-top: 1px dashed #000; }
    </style>
  </head>
  <body>
    <div class="card">
      <div class="venue">${safeVenue}</div>
      <div class="tier-wrap"><span class="tier">${safeTier}</span></div>
      <div class="divider"></div>
      <div class="name">${safeFullName}</div>
      <div class="qr">${qrMarkup}</div>
      <div class="member-number">${safeMemberNumber}</div>
      <div class="meta">Valid At ${safeVenue} Only</div>
      <div class="scan-note">Scan At Desk, Cashier, Tables &amp; Tournaments</div>
      <div class="footer">
        <span>Member Since ${safeMemberSince}</span>
        <span>CLUB COMMANDER</span>
      </div>
    </div>
  </body>
</html>`;
}

export default function MemberCard({
    member,
    venueName,
    qrCodeUrl,
    onPrint,
    buttonLabel = 'Reprint Card',
    printFormat = '80mm',
}) {
    const cardRef = useRef(null);
    const colors = TIER_COLORS[String(member?.membership_tier || '').toLowerCase()] || TIER_COLORS.standard;
    const token = getMemberCardQrPayload(member);
    const resolvedQrUrl = useMemo(() => {
        if (!token) return String(qrCodeUrl || '').trim();
        try { return qrImageUrl(token); } catch { return ''; }
    }, [token, qrCodeUrl]);
    const memberSinceText = formatMemberSince(member?.created_at);

    const handlePrint = async () => {
        if (onPrint) {
            onPrint(resolvedQrUrl, { member, venueName, token, format: printFormat });
            return;
        }
        if (!member || typeof window === 'undefined' || typeof document === 'undefined') return;

        const html = buildPrintableMemberCardHtml(member, venueName, resolvedQrUrl, { format: printFormat });
        if (!html) return;

        // Zero-popup hidden iframe print (eliminates tiny 400x300 popup windows and popup-blocker errors)
        const iframe = document.createElement('iframe');
        iframe.setAttribute('aria-hidden', 'true');
        iframe.setAttribute('data-commander-card-print-frame', '1');
        iframe.style.position = 'fixed';
        iframe.style.right = '0';
        iframe.style.bottom = '0';
        iframe.style.width = '0';
        iframe.style.height = '0';
        iframe.style.border = '0';
        iframe.style.visibility = 'hidden';
        iframe.style.pointerEvents = 'none';
        document.body.appendChild(iframe);

        let cleaned = false;
        const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            try { iframe.remove(); } catch { /* ignore */ }
        };

        try {
            const frameWin = iframe.contentWindow;
            const frameDoc = iframe.contentDocument || frameWin?.document;
            if (!frameWin || !frameDoc) {
                cleanup();
                return;
            }
            frameDoc.open();
            frameDoc.write(html);
            frameDoc.close();
            try { frameWin.addEventListener('afterprint', cleanup, { once: true }); } catch { /* ignore */ }
            const image = frameDoc.querySelector('.qr img');
            if (image && typeof image.decode === 'function') {
                await image.decode();
            }
            frameWin.focus();
            frameWin.print();
            setTimeout(cleanup, 60000);
        } catch {
            cleanup();
        }
    };

    if (!member) return null;
    if (!resolvedQrUrl) {
        return <p role="status">Member Card Requires A Valid QR Code Or Member Number.</p>;
    }

    const displayName = member.name || `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
    const displayNumber = member.member_number || token;

    return (
        <div className="inline-block w-full max-w-[300px]">
            {/* Redesigned Card Preview — Large Centered QR Code In The Middle */}
            <div
                ref={cardRef}
                className="w-full rounded-xl overflow-hidden shadow-2xl border border-[#445E77] p-4 flex flex-col items-center text-center"
                style={{ background: colors.bg }}
            >
                {/* Header */}
                <div className="w-full flex items-center justify-between gap-2 pb-2.5 border-b border-[#445E77]/60">
                    <div className="text-xs font-extrabold uppercase tracking-wide truncate" style={{ color: legibleText(colors.text) }}>
                        {venueName || 'Club Commander'}
                    </div>
                    <div
                        className="text-[10px] font-bold uppercase tracking-widest px-2 py-0.5 rounded border shrink-0"
                        style={{ borderColor: colors.accent, color: legibleText(colors.text) }}
                    >
                        {member.membership_tier || 'Member'}
                    </div>
                </div>

                {/* Member Name */}
                <div className="mt-3 text-base font-extrabold uppercase tracking-wide truncate w-full" style={{ color: legibleText(colors.text) }}>
                    {displayName}
                </div>

                {/* Large Centered QR Code */}
                <div className="my-3 w-[176px] h-[176px] bg-white rounded-lg p-2 flex items-center justify-center shadow-inner">
                    <img
                        src={resolvedQrUrl}
                        alt="Member QR Code"
                        className="w-full h-full block"
                        style={{ imageRendering: 'pixelated' }}
                    />
                </div>

                {/* Member Number */}
                <div className="text-xs font-mono font-bold tracking-wider" style={{ color: legibleText(colors.text) }}>
                    {displayNumber}
                </div>

                {/* Footer */}
                <div className="w-full mt-3 pt-2 border-t border-[#445E77]/60 flex items-center justify-between text-[9px] text-[#BDD0E2]">
                    <span>Member Since {memberSinceText}</span>
                    <span className="font-bold tracking-wider">CLUB COMMANDER</span>
                </div>
            </div>

            {/* Print Button */}
            <button
                type="button"
                onClick={handlePrint}
                className="mt-3 w-full flex items-center justify-center gap-2 py-2.5 bg-[#0C55C0] hover:bg-[#0A4AA8] text-white rounded-lg text-sm font-semibold transition-colors"
            >
                <Printer className="w-4 h-4" />
                {buttonLabel}
            </button>
        </div>
    );
}
