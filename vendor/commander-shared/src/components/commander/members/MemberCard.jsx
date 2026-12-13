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

function splitClubLines(venueName) {
    const words = String(venueName || 'Club Commander').trim().split(/\s+/).filter(Boolean);
    if (words.length <= 1) return words.length ? words : ['CLUB'];
    if (words.length <= 3) return words;
    return [words[0], words.slice(1, -1).join(' '), words[words.length - 1]];
}

function pickNameFontVw(name) {
    const len = String(name || '').trim().length;
    if (len <= 14) return '10.5vw';
    if (len <= 20) return '7.8vw';
    return '6.2vw';
}

function pickClubFontVw(lines) {
    const maxLen = Math.max(...lines.map((w) => w.length), 1);
    if (maxLen <= 5) return '7.2vw';
    if (maxLen <= 8) return '5.2vw';
    return '4.1vw';
}

function pickTierFontVw(tier) {
    const len = String(tier || '').trim().length;
    if (len <= 6) return '4.8vw';
    if (len <= 9) return '3.8vw';
    return '3.2vw';
}

function pickIdFontVw(id) {
    const len = String(id || '').trim().length;
    if (len <= 14) return '8.2vw';
    if (len <= 18) return '7.0vw';
    return '5.5vw';
}

function normalizeCardTheme(theme) {
    return String(theme || '').trim().toLowerCase() === 'dark' ? 'dark' : 'light';
}

/**
 * Build the redesigned full-bleed landscape centered-QR member sticker HTML.
 *
 * Uses 100% of the printed sticker width & height (`100vw x 100vh`) locked to
 * `62mm 48mm` (matching Brother QL-820NWB 62mm continuous DK-2205 tape width
 * with 48mm auto-cut height and 3.2mm/2mm hardware-safe margins so zero ink
 * clips on thermal heads), zero filler footer text, giant full-width member
 * name & ID, bold flanking club name & tier badge, and a large centered QR
 * code in the middle.
 *
 * Supports per-account `theme`:
 *  - `'light'` (default): White background, black letters/dividers, black QR.
 *  - `'dark'`: Solid black background, crisp white letters/dividers, with a
 *    crisp white QR tile so optical & camera scanners read instantaneously.
 */
export function buildPrintableMemberCardHtml(member, venueName, resolvedQrUrl, options = {}) {
    if (!member) return '';
    const format = options.format === 'cr80' ? 'cr80' : '80mm';
    const theme = normalizeCardTheme(options.theme);
    const isDark = theme === 'dark';
    const pageSize = format === 'cr80' ? '86mm 54mm' : '62mm 48mm';
    const rawVenue = String(venueName || 'Club Commander').trim();
    const clubLines = splitClubLines(rawVenue);
    const rawFullName = member.name || `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
    const safeFullName = escapeHtml(rawFullName);
    const rawTier = String(member.membership_tier || 'MEMBER').replace(/_/g, ' ').trim().toUpperCase() || 'MEMBER';
    const safeTier = escapeHtml(rawTier);
    const rawMemberNumber = String(member.member_number || getMemberCardQrPayload(member) || '').trim();
    const safeMemberNumber = escapeHtml(rawMemberNumber);
    const safeQrSrc = sanitizeImageUrl(resolvedQrUrl);
    const qrMarkup = safeQrSrc ? `<img src="${safeQrSrc}" alt="Member QR Code" />` : '';
    const clubMarkup = clubLines.map((word) => `<div class="club-word">${escapeHtml(word)}</div>`).join('');

    const nameSize = pickNameFontVw(rawFullName);
    const clubSize = pickClubFontVw(clubLines);
    const tierSize = pickTierFontVw(rawTier);
    const idSize = pickIdFontVw(rawMemberNumber);

    const bg = isDark ? '#000' : '#fff';
    const fg = isDark ? '#fff' : '#000';
    const qrPaddingCss = isDark ? 'padding: 0.8mm; border-radius: 1.5mm;' : '';
    const colorAdjustCss = isDark ? '-webkit-print-color-adjust: exact !important; print-color-adjust: exact !important;' : '';

    return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Member Card - ${safeFullName}</title>
    <style>
      @page { size: ${pageSize}; margin: 0; }
      * { box-sizing: border-box; margin: 0; padding: 0; ${colorAdjustCss} }
      html, body { width: 100%; height: 100%; margin: 0; padding: 0; background: ${bg}; color: ${fg}; font-family: Arial, Helvetica, sans-serif; overflow: hidden; }
      .card { width: 100vw; height: 100vh; padding: 3.2mm 2mm; display: flex; flex-direction: column; justify-content: space-between; text-align: center; background: ${bg}; color: ${fg}; overflow: hidden; }
      .top-name { font-size: ${nameSize}; font-weight: 900; text-transform: uppercase; line-height: 0.96; letter-spacing: 0.2px; color: ${fg}; border-bottom: 2px solid ${fg}; padding-bottom: 1mm; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .mid-row { flex: 1; min-height: 0; width: 100%; display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; justify-items: center; gap: 1.2mm; padding: 0.8mm 0; }
      .flank-left { width: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; }
      .club-word { font-size: ${clubSize}; font-weight: 900; text-transform: uppercase; line-height: 0.98; letter-spacing: -0.2px; color: ${fg}; }
      .qr { width: 52vh; height: 52vh; max-width: 46vw; max-height: 100%; background: #fff; ${qrPaddingCss} display: flex; align-items: center; justify-content: center; }
      .qr img { width: 100%; height: 100%; display: block; image-rendering: pixelated; }
      .flank-right { width: 100%; display: flex; align-items: center; justify-content: center; }
      .tier { display: inline-block; width: 100%; font-size: ${tierSize}; font-weight: 900; text-transform: uppercase; letter-spacing: 0.2px; line-height: 1; padding: 1.5mm 0.8mm; border: 2px solid ${fg}; border-radius: 2.5px; background: ${bg}; color: ${fg}; text-align: center; }
      .member-number { font-family: 'Courier New', Courier, monospace; font-size: ${idSize}; font-weight: 900; line-height: 1; letter-spacing: 0.4px; color: ${fg}; border-top: 2px solid ${fg}; padding-top: 1mm; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    </style>
  </head>
  <body>
    <div class="card">
      <div class="top-name">${safeFullName}</div>
      <div class="mid-row">
        <div class="flank-left">${clubMarkup}</div>
        <div class="qr">${qrMarkup}</div>
        <div class="flank-right"><div class="tier">${safeTier}</div></div>
      </div>
      <div class="member-number">${safeMemberNumber}</div>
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
    cardTheme = 'light',
}) {
    const cardRef = useRef(null);
    const colors = TIER_COLORS[String(member?.membership_tier || '').toLowerCase()] || TIER_COLORS.standard;
    const token = getMemberCardQrPayload(member);
    const resolvedTheme = normalizeCardTheme(cardTheme);
    const resolvedQrUrl = useMemo(() => {
        if (!token) return String(qrCodeUrl || '').trim();
        try { return qrImageUrl(token); } catch { return ''; }
    }, [token, qrCodeUrl]);
    const printQrUrl = useMemo(() => {
        if (!token) return String(qrCodeUrl || '').trim();
        try { return qrImageUrl(token, { quietZone: resolvedTheme === 'dark' ? 2 : 1 }); } catch { return resolvedQrUrl; }
    }, [token, qrCodeUrl, resolvedQrUrl, resolvedTheme]);
    const memberSinceText = formatMemberSince(member?.created_at);

    const handlePrint = async () => {
        if (onPrint) {
            onPrint(printQrUrl || resolvedQrUrl, { member, venueName, token, format: printFormat, theme: resolvedTheme });
            return;
        }
        if (!member || typeof window === 'undefined' || typeof document === 'undefined') return;

        const html = buildPrintableMemberCardHtml(member, venueName, printQrUrl || resolvedQrUrl, { format: printFormat, theme: resolvedTheme });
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
                        alt="QR Code"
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
