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

const DARK_TIER_NAMES = new Set([
    'yearly', 'annual', 'vip', 'platinum', 'gold', 'founding', 'founder',
    'lifetime', 'staff', 'owner', 'manager', 'floor', 'dealer', 'dualrate',
]);

export function normalizeCardThemePref(theme) {
    const t = String(theme || '').trim().toLowerCase();
    if (t === 'dark' || t === 'by_tier') return t;
    return 'light';
}

export function normalizeCardDensity(density) {
    const d = String(density || '').trim().toLowerCase();
    if (d === 'normal' || d === 'bold') return d;
    return 'crisp';
}

export function resolveEffectiveCardTheme(member, themePref = 'light') {
    const pref = normalizeCardThemePref(themePref);
    if (pref === 'dark') return 'dark';
    if (pref === 'light') return 'light';
    const rawTier = String(member?.membership_tier || member?.role || '').trim().toLowerCase().replace(/\s+/g, '_');
    return DARK_TIER_NAMES.has(rawTier) ? 'dark' : 'light';
}

function clampCopies(copies) {
    const n = Number(copies);
    if (!Number.isFinite(n)) return 1;
    return Math.max(1, Math.min(5, Math.round(n)));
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
 * Supports:
 *  - `theme`: `'light'` (White BG / Black Text), `'dark'` (Black BG / White Text + white QR tile),
 *             or `'by_tier'` (Black for Yearly/VIP/Gold/Platinum/Staff, White for Daily/Weekly/Monthly).
 *  - `density`: `'normal'` | `'crisp'` (default) | `'bold'` — stroke compensation on dark stickers
 *               so white monospace characters remain razor-sharp under thermal heat.
 *  - `copies`: `1..5` (default `1`) — renders clean page-broken sticker copies.
 */
export function buildPrintableMemberCardHtml(member, venueName, resolvedQrUrl, options = {}) {
    if (!member) return '';
    const format = options.format === 'cr80' ? 'cr80' : '80mm';
    const resolvedTheme = resolveEffectiveCardTheme(member, options.theme);
    const isDark = resolvedTheme === 'dark';
    const density = normalizeCardDensity(options.density);
    const copies = clampCopies(options.copies);
    const pageSize = format === 'cr80' ? '86mm 54mm' : '62mm 48mm';
    const rawVenue = String(venueName || 'Club Commander').trim();
    const clubLines = splitClubLines(rawVenue);
    const rawFullName = member.name || `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
    const safeFullName = escapeHtml(rawFullName);
    const rawTier = String(member.membership_tier || member.role || 'MEMBER').replace(/_/g, ' ').trim().toUpperCase() || 'MEMBER';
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
    const strokeCss = isDark
        ? (density === 'bold' ? '-webkit-text-stroke: 0.45px #fff;' : (density === 'crisp' ? '-webkit-text-stroke: 0.22px #fff;' : ''))
        : (density === 'bold' ? '-webkit-text-stroke: 0.35px #000;' : '');
    const idLetterSpacing = isDark && density === 'bold' ? '0.7px' : '0.4px';

    const cardMarkup = `<div class="card">
      <div class="top-name">${safeFullName}</div>
      <div class="mid-row">
        <div class="flank-left">${clubMarkup}</div>
        <div class="qr">${qrMarkup}</div>
        <div class="flank-right"><div class="tier">${safeTier}</div></div>
      </div>
      <div class="member-number">${safeMemberNumber}</div>
    </div>`;
    const bodyCards = Array.from({ length: copies }, () => cardMarkup).join('\n');

    return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Member Card - ${safeFullName}</title>
    <style>
      @page { size: ${pageSize}; margin: 0; }
      * { box-sizing: border-box; margin: 0; padding: 0; ${colorAdjustCss} }
      html, body { width: 100%; height: 100%; margin: 0; padding: 0; background: ${bg}; color: ${fg}; font-family: Arial, Helvetica, sans-serif; }
      .card { width: 100vw; height: 100vh; padding: 3.2mm 2mm; display: flex; flex-direction: column; justify-content: space-between; text-align: center; background: ${bg}; color: ${fg}; overflow: hidden; page-break-after: always; break-after: page; }
      .card:last-child { page-break-after: auto; break-after: auto; }
      .top-name { font-size: ${nameSize}; font-weight: 900; text-transform: uppercase; line-height: 0.96; letter-spacing: 0.2px; color: ${fg}; ${strokeCss} border-bottom: 2px solid ${fg}; padding-bottom: 1mm; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .mid-row { flex: 1; min-height: 0; width: 100%; display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; justify-items: center; gap: 1.2mm; padding: 0.8mm 0; }
      .flank-left { width: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; }
      .club-word { font-size: ${clubSize}; font-weight: 900; text-transform: uppercase; line-height: 0.98; letter-spacing: -0.2px; color: ${fg}; ${strokeCss} }
      .qr { width: 52vh; height: 52vh; max-width: 46vw; max-height: 100%; background: #fff; ${qrPaddingCss} display: flex; align-items: center; justify-content: center; }
      .qr img { width: 100%; height: 100%; display: block; image-rendering: pixelated; }
      .flank-right { width: 100%; display: flex; align-items: center; justify-content: center; }
      .tier { display: inline-block; width: 100%; font-size: ${tierSize}; font-weight: 900; text-transform: uppercase; letter-spacing: 0.2px; line-height: 1; padding: 1.5mm 0.8mm; border: 2px solid ${fg}; border-radius: 2.5px; background: ${bg}; color: ${fg}; ${strokeCss} text-align: center; }
      .member-number { font-family: 'Courier New', Courier, monospace; font-size: ${idSize}; font-weight: 900; line-height: 1; letter-spacing: ${idLetterSpacing}; color: ${fg}; ${strokeCss} border-top: 2px solid ${fg}; padding-top: 1mm; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    </style>
  </head>
  <body>
    ${bodyCards}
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
    cardDensity = 'crisp',
    copies = 1,
}) {
    const cardRef = useRef(null);
    const token = getMemberCardQrPayload(member);
    const resolvedTheme = resolveEffectiveCardTheme(member, cardTheme);
    const isDark = resolvedTheme === 'dark';
    const resolvedDensity = normalizeCardDensity(cardDensity);
    const resolvedCopies = clampCopies(copies);
    const resolvedQrUrl = useMemo(() => {
        if (!token) return String(qrCodeUrl || '').trim();
        try { return qrImageUrl(token); } catch { return ''; }
    }, [token, qrCodeUrl]);
    const printQrUrl = useMemo(() => {
        if (!token) return String(qrCodeUrl || '').trim();
        try { return qrImageUrl(token, { quietZone: isDark ? 2 : 1 }); } catch { return resolvedQrUrl; }
    }, [token, qrCodeUrl, resolvedQrUrl, isDark]);

    const handlePrint = async () => {
        if (onPrint) {
            onPrint(printQrUrl || resolvedQrUrl, {
                member,
                venueName,
                token,
                format: printFormat,
                theme: cardTheme,
                effectiveTheme: resolvedTheme,
                density: resolvedDensity,
                copies: resolvedCopies,
            });
            return;
        }
        if (!member || typeof window === 'undefined' || typeof document === 'undefined') return;

        const html = buildPrintableMemberCardHtml(member, venueName, printQrUrl || resolvedQrUrl, {
            format: printFormat,
            theme: cardTheme,
            density: resolvedDensity,
            copies: resolvedCopies,
        });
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
    const clubLines = splitClubLines(venueName || 'Club Commander');
    const displayTier = String(member.membership_tier || member.role || 'Member').replace(/_/g, ' ').toUpperCase();
    const previewBg = isDark ? '#000000' : '#FFFFFF';
    const previewFg = isDark ? '#FFFFFF' : '#000000';

    return (
        <div className="inline-block w-full max-w-[340px]">
            {/* WYSIWYG 62x48mm Centered-QR Sticker Preview (matches exact physical printout) */}
            <div
                ref={cardRef}
                data-card-theme={resolvedTheme}
                className="w-full aspect-[62/48] rounded-xl overflow-hidden shadow-2xl border-2 border-[#445E77] px-3 py-3 flex flex-col justify-between text-center"
                style={{ background: previewBg, color: previewFg, fontFamily: 'Arial, Helvetica, sans-serif' }}
            >
                {/* Full-Width Member Name */}
                <div
                    className="w-full text-[22px] font-black uppercase leading-none tracking-tight truncate pb-1.5"
                    style={{ borderBottom: `2px solid ${previewFg}` }}
                >
                    {displayName}
                </div>

                {/* Middle Row: Flanking Club Name | Large Centered QR | Flanking Tier */}
                <div className="flex-1 min-h-0 w-full grid grid-cols-[1fr_auto_1fr] items-center justify-items-center gap-2 py-1.5">
                    <div className="w-full flex flex-col items-center justify-center text-center">
                        {clubLines.map((word, idx) => (
                            <div key={`${word}-${idx}`} className="text-[16px] font-black uppercase leading-tight tracking-tight">
                                {word}
                            </div>
                        ))}
                    </div>

                    <div
                        className="w-[122px] h-[122px] bg-white flex items-center justify-center shrink-0"
                        style={isDark ? { padding: '4px', borderRadius: '6px' } : undefined}
                    >
                        <img
                            src={printQrUrl || resolvedQrUrl}
                            alt="QR Code"
                            className="w-full h-full block"
                            style={{ imageRendering: 'pixelated' }}
                        />
                    </div>

                    <div className="w-full flex items-center justify-center">
                        <div
                            className="w-full text-[11px] font-black uppercase tracking-wide py-1.5 px-1 rounded text-center truncate"
                            style={{ border: `2px solid ${previewFg}`, color: previewFg }}
                        >
                            {displayTier}
                        </div>
                    </div>
                </div>

                {/* Full-Width Member Number */}
                <div
                    className="w-full text-[17px] font-mono font-black leading-none tracking-wider truncate pt-1.5"
                    style={{ borderTop: `2px solid ${previewFg}` }}
                >
                    {displayNumber}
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
