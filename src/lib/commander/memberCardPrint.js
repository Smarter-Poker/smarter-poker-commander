/**
 * Member Card Print & "Set Once" Auto-Print Engine
 *
 * Single authoritative builder for printing Club Commander member cards across:
 *   - Member Profile (/commander/members/[id])
 *   - Members Directory / MemberDetailPanel (/commander/members)
 *   - Cashier Cage (PrintMemberCardModal / cashierUtils)
 *   - Print Station (/commander/print-station)
 *
 * Design:
 *   - Large, crisp, centered QR code right in the middle of the printout
 *     (52mm x 52mm on 80mm thermal paper; 29mm x 29mm on CR80 card stock;
 *     ~340-384 dots centered in Star Graphic Mode 576-dot raster).
 *   - Pure black-on-white thermal print CSS (high optical scanner contrast and
 *     compliant with printPlain.law.test.js).
 *   - "Set Once" preferences saved in localStorage:
 *       format: '80mm' (default Star TSP100III / 80mm thermal) | 'cr80' (86mm x 54mm card stock)
 *       mode:   'auto' (direct Star TSP100III / ESC-POS -> hidden-iframe fallback)
 *             | 'print_station' (silent queue to Print Station, zero dialog)
 *             | 'browser' (hidden-iframe browser auto-print)
 *   - Zero tiny popups (never calls window.open(..., 'width=420,height=300')).
 */
import { getMemberCardQrPayload } from './memberCardQr';
import { qrSymbol, qrImageUrl } from './qrSymbol';
import { escapeHtml, autoPrintReceipt } from './receiptTemplates';
import { isClubJaqkDemoBrowserSession, dispatchJaqkVirtualPrintPreview } from './clubJaqkDemoSession';
import {
  resolveEffectiveMemberPhoto,
  isDefaultHubAvatar,
  validateMemberPhotoUrl,
  normalizeHubAvatarUrl,
} from './clubAccountLink';

export const CARD_PRINT_PREFS_KEY = 'commander_card_print_prefs';
export const CARD_CR80_PHOTO_KEY = 'commander_card_cr80_photo';

const DARK_TIER_NAMES = new Set([
  'yearly', 'annual', 'vip', 'platinum', 'gold', 'founding', 'founder',
  'lifetime', 'staff', 'owner', 'manager', 'floor', 'dealer', 'dualrate',
  'dual_rate', 'brush', 'cashier', 'security',
]);

export function normalizeCardTheme(theme) {
  return String(theme || '').trim().toLowerCase() === 'dark' ? 'dark' : 'light';
}

function normalizeCardFormat(format, fallback = '80mm') {
  if (format === undefined || format === null || format === '') return fallback;
  return String(format).trim().toLowerCase() === 'cr80' ? 'cr80' : '80mm';
}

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

export function clampCardCopies(copies) {
  const n = Number(copies);
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.min(5, Math.round(n)));
}

export function resolveEffectiveCardTheme(member, themePref = 'light') {
  const pref = normalizeCardThemePref(themePref);
  if (pref === 'dark') return 'dark';
  if (pref === 'light') return 'light';
  const rawTier = String(member?.membership_tier || member?.role || '').trim().toLowerCase().replace(/\s+/g, '_');
  return DARK_TIER_NAMES.has(rawTier) ? 'dark' : 'light';
}

export function getCardPageSizeMicrons(format = '80mm') {
  return format === 'cr80'
    ? { width: 86000, height: 54000 }
    : { width: 62000, height: 48000 };
}

const DEFAULT_PREFS = {
  format: '80mm',
  mode: 'auto',
  theme: 'light',
  density: 'crisp',
  copies: 1,
  autoPrintOnEnroll: true,
};

export function getMemberCardPrintPrefs() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...DEFAULT_PREFS };
    }
    const raw = window.localStorage.getItem(CARD_PRINT_PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw);
    const format = normalizeCardFormat(parsed?.format, '80mm');
    const mode = parsed?.mode === 'print_station' || parsed?.mode === 'browser' ? parsed.mode : 'auto';
    const theme = normalizeCardThemePref(parsed?.theme);
    const density = normalizeCardDensity(parsed?.density);
    const copies = clampCardCopies(parsed?.copies);
    const autoPrintOnEnroll = parsed?.autoPrintOnEnroll !== false;
    return { format, mode, theme, density, copies, autoPrintOnEnroll };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

/**
 * Hydrate all 4 venue-level sticker defaults (`member_card_theme` preserving
 * `'light' | 'dark' | 'by_tier'`, `member_card_density`,
 * `member_card_default_copies`, and `member_card_auto_print_on_enroll`) from
 * `/api/commander/settings`, `/api/commander/members/card`, or
 * `/api/commander/members/enroll` into local print preferences.
 */
export function hydrateMemberCardPrefsFromSettings(settingsData) {
  if (!settingsData || typeof settingsData !== 'object') return getMemberCardPrintPrefs();
  const patch = {};
  if (settingsData.member_card_theme !== undefined && settingsData.member_card_theme !== null) {
    patch.theme = normalizeCardThemePref(settingsData.member_card_theme);
  }
  if (settingsData.member_card_density !== undefined && settingsData.member_card_density !== null) {
    patch.density = normalizeCardDensity(settingsData.member_card_density);
  }
  if (settingsData.member_card_default_copies !== undefined && settingsData.member_card_default_copies !== null) {
    patch.copies = clampCardCopies(settingsData.member_card_default_copies);
  }
  if (typeof settingsData.member_card_auto_print_on_enroll === 'boolean') {
    patch.autoPrintOnEnroll = settingsData.member_card_auto_print_on_enroll;
  }
  if (Object.keys(patch).length === 0) return getMemberCardPrintPrefs();
  return setMemberCardPrintPrefs(patch);
}

export function setMemberCardPrintPrefs(patch = {}) {
  const current = getMemberCardPrintPrefs();
  const patchFormatRaw = patch?.format !== undefined && patch?.format !== null
    ? String(patch.format).trim().toLowerCase()
    : '';
  const patchThemeRaw = patch?.theme !== undefined && patch?.theme !== null
    ? String(patch.theme).trim().toLowerCase()
    : '';
  const next = {
    format: patchFormatRaw === 'cr80' ? 'cr80' : (patchFormatRaw === '80mm' ? '80mm' : current.format),
    mode:
      patch.mode === 'print_station' || patch.mode === 'browser' || patch.mode === 'auto'
        ? patch.mode
        : current.mode,
    theme:
      patchThemeRaw === 'dark' || patchThemeRaw === 'light' || patchThemeRaw === 'by_tier'
        ? patchThemeRaw
        : current.theme,
    density:
      patch.density === 'normal' || patch.density === 'crisp' || patch.density === 'bold'
        ? patch.density
        : current.density,
    copies: patch.copies !== undefined ? clampCardCopies(patch.copies) : current.copies,
    autoPrintOnEnroll:
      typeof patch.autoPrintOnEnroll === 'boolean'
        ? patch.autoPrintOnEnroll
        : current.autoPrintOnEnroll,
  };
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(CARD_PRINT_PREFS_KEY, JSON.stringify(next));
    }
  } catch { /* ignore storage quota/privacy errors */ }
  return next;
}

export function getCardCr80PhotoPref() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return true;
    }
    return window.localStorage.getItem(CARD_CR80_PHOTO_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setCardCr80PhotoPref(enabled) {
  const next = enabled !== false;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(CARD_CR80_PHOTO_KEY, next ? 'true' : 'false');
    }
  } catch { /* ignore storage quota/privacy errors */ }
  return next;
}

function validateNormalizedPortrait(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  const trimmed = rawUrl.trim();
  const normalized = trimmed.startsWith('/') ? normalizeHubAvatarUrl(trimmed) : trimmed;
  if (!normalized || isDefaultHubAvatar(normalized)) return null;
  const check = validateMemberPhotoUrl(normalized);
  return check.ok && check.value ? check.value : null;
}

/**
 * Resolve a safe, non-default member portrait URL for CR80 card printing.
 * Prefers a fresh non-default `linked_profile.avatar_url` over potentially stale
 * `effective_photo_url`, then falls back to `effective_photo_url` and `photo_url`.
 * Normalizes relative `/avatars/...` paths, skips default Shadow Ninja / monogram
 * placeholders, and rejects any URL failing `validateMemberPhotoUrl`.
 */
export function resolvePrintableCardPhotoUrl(member) {
  if (!member || typeof member !== 'object') return null;

  const freshLinked = validateNormalizedPortrait(member.linked_profile?.avatar_url);
  if (freshLinked) return freshLinked;

  const effective = validateNormalizedPortrait(member.effective_photo_url);
  if (effective) return effective;

  const resolved = resolveEffectiveMemberPhoto(member.linked_profile?.avatar_url || null, member.photo_url);
  return validateNormalizedPortrait(resolved);
}
function formatTierLabel(tier) {
  const raw = String(tier || '').trim();
  if (!raw) return 'MEMBER';
  return raw.replace(/_/g, ' ').toUpperCase();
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

/**
 * Build inline `<svg>` QR markup directly (synchronous paint with zero Safari/WebKit
 * async `<img>` decode race) with tight quiet zone (`1` on white sticker stock,
 * `2` inside the white QR tile on dark black-background stickers) while preserving
 * the safe `data:image/svg+xml` URI.
 */
function buildInlineQrBlock(qrPayload, { quietZone = 1 } = {}) {
  const dataUri = qrImageUrl(qrPayload, { quietZone });
  try {
    if (typeof qrSymbol === 'function') {
      const sym = qrSymbol(qrPayload, { quietZone });
      if (sym && Number.isFinite(sym.width) && typeof sym.path === 'string' && sym.path) {
        const qz = Number.isInteger(sym.quietZone) ? sym.quietZone : quietZone;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-qz} ${-qz} ${sym.width} ${sym.width}" shape-rendering="crispEdges" role="img" aria-label="Member QR Code"><rect x="${-qz}" y="${-qz}" width="${sym.width}" height="${sym.width}" fill="#ffffff"/><path d="${sym.path}" fill="#000000"/></svg>`;
        return `<div class="qr" data-qr-uri="${escapeHtml(dataUri)}">${svg}</div>`;
      }
    }
  } catch { /* fall back to safe data URI img */ }
  return `<div class="qr"><img src="${escapeHtml(dataUri)}" alt="Member QR Code" /></div>`;
}

/**
 * Build the redesigned full-bleed landscape centered-QR printable sticker HTML.
 * Strictly encodes `getMemberCardQrPayload(member)` (`qr_code` or `member_number`)
 * and returns null if neither exists (NEVER encodes `member.id` UUID).
 *
 * Layout (Option 3 — Enlarged Centered-QR Hero, 62mm x 48mm Brother QL-820NWB):
 *   - 100vw x 100vh landscape page locked to `62mm 48mm` (matches Brother
 *     QL-820NWB 62mm continuous DK-2205 tape width x 48mm auto-cut height with
 *     3.2mm/2mm hardware-safe margins so zero ink clips at 100% scale).
 *   - Per-account `theme`:
 *       'light' (default): White background, black letters/dividers, black QR.
 *       'dark': Solid black background, crisp white letters/dividers, with a
 *         crisp white QR tile (`quietZone: 2`, `print-color-adjust: exact`)
 *         so optical/camera scanners read instantaneously.
 *   - Giant full-width member name across the top.
 *   - Middle row: bold stacked club name (left) | large centered QR (center)
 *     | heavy bordered tier badge (right).
 *   - Giant full-width monospace member ID across the bottom.
 *   - Zero filler lines (no "Valid At...", "Scan At...", "Member Since...",
 *     or "CLUB COMMANDER").
 *
 * @param {object} member
 * @param {object|string} [optionsOrVenue]
 * @returns {string|null}
 */
function resolvePrintableTierLabel(member, options = {}) {
  const earnedRaw = typeof options.earnedTierLabel === 'string'
    ? options.earnedTierLabel.trim()
    : (typeof member?.earned_tier_label === 'string' ? member.earned_tier_label.trim() : '');
  const baseRaw = options.badgeLabel || member?.membership_tier || member?.role;
  const baseTier = formatTierLabel(baseRaw);
  if (!earnedRaw) return baseTier;
  const earnedUpper = earnedRaw.toUpperCase();
  const baseNorm = String(baseRaw || '').trim().toLowerCase();
  if (!baseNorm || baseNorm === 'standard' || baseNorm === 'none' || baseTier === earnedUpper) {
    return earnedUpper;
  }
  return `${baseTier} · ${earnedUpper}`;
}

export function buildMemberCardPrintHtml(member, optionsOrVenue = {}) {
  if (!member || typeof member !== 'object') return null;
  const options = typeof optionsOrVenue === 'string'
    ? { venueName: optionsOrVenue }
    : (optionsOrVenue || {});

  const qrPayload = getMemberCardQrPayload(member);
  if (!qrPayload) return null;

  const format = normalizeCardFormat(options.format, '80mm');
  const theme = resolveEffectiveCardTheme(member, options.theme || member.card_theme || 'light');
  const density = normalizeCardDensity(options.density);
  const copies = clampCardCopies(options.copies);
  const isDark = theme === 'dark';
  const pageSize = format === 'cr80' ? '86mm 54mm' : '62mm 48mm';
  const venueName = options.venueName || member.venue_name || member.venue?.name || 'Club Commander';
  const rawName =
    member.member_name ||
    member.player_name ||
    member.display_name ||
    member.name ||
    `${member.first_name || ''} ${member.last_name || ''}`.trim() ||
    'Member';
  const displayId = String(member.member_number || qrPayload).trim();
  const tierLabel = resolvePrintableTierLabel(member, options);
  const clubLines = splitClubLines(venueName);

  const safeName = escapeHtml(rawName);
  const safeTier = escapeHtml(tierLabel);
  const safeDisplayId = escapeHtml(displayId);
  const clubMarkup = clubLines.map((word) => `<div class="club-word">${escapeHtml(word)}</div>`).join('');
  const isStaffBadge = Boolean(options.badgeLabel || /^(?:STAFF|DLR|EMP)-/i.test(qrPayload));
  const qrBlock = buildInlineQrBlock(qrPayload, {
    quietZone: isStaffBadge ? 4 : (isDark ? 2 : 1),
  });

  const includePhoto = format === 'cr80'
    && (options.includePhoto !== undefined ? options.includePhoto !== false : getCardCr80PhotoPref());
  const portraitUrl = includePhoto ? resolvePrintableCardPhotoUrl(member) : null;

  const nameSize = pickNameFontVw(rawName);
  const clubSize = pickClubFontVw(clubLines);
  const tierSize = pickTierFontVw(tierLabel);
  const idSize = pickIdFontVw(displayId);

  const bg = isDark ? '#000' : '#fff';
  const fg = isDark ? '#fff' : '#000';
  const qrPaddingCss = isStaffBadge
    ? 'padding: 1.2mm; border-radius: 1.5mm;'
    : (isDark ? 'padding: 0.8mm; border-radius: 1.5mm;' : '');
  const colorAdjustCss = isDark ? '-webkit-print-color-adjust: exact !important; print-color-adjust: exact !important;' : '';
  const darkStrokeCss = isDark && density === 'bold'
    ? '-webkit-text-stroke: 0.35px #fff;'
    : (isDark && density === 'crisp' ? '-webkit-text-stroke: 0.15px #fff;' : '');
  const darkIdStrokeCss = isDark && density === 'bold'
    ? '-webkit-text-stroke: 0.45px #fff;'
    : (isDark && density === 'crisp' ? '-webkit-text-stroke: 0.2px #fff;' : '');
  const portraitCss = portraitUrl
    ? `\n  .member-portrait { width: 100%; max-width: 22mm; height: 44vh; max-height: 24mm; object-fit: cover; border: 1.5px solid ${fg}; border-radius: 2px; background: ${bg}; display: block; }\n  .flank-right-stack { width: 100%; min-width: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1mm; }\n  .flank-right-stack .club-word { font-size: 3.4vw; }\n  .flank-right-stack .tier { font-size: 3.1vw; padding: 1mm 0.6mm; }`
    : '';
  const leftFlankMarkup = portraitUrl
    ? `<img class="member-portrait" src="${escapeHtml(portraitUrl)}" alt="" />`
    : clubMarkup;
  const rightFlankMarkup = portraitUrl
    ? `<div class="flank-right-stack">${clubMarkup}<div class="tier">${safeTier}</div></div>`
    : `<div class="tier">${safeTier}</div>`;

  const singleCardHtml = `<div class="card">
  <div class="top-name">${safeName}</div>
  <div class="mid-row">
    <div class="flank-left">${leftFlankMarkup}</div>
    ${qrBlock}
    <div class="flank-right">${rightFlankMarkup}</div>
  </div>
  <div class="member-number">${safeDisplayId}</div>
</div>`;
  const cardsMarkup = Array.from({ length: copies }, () => singleCardHtml).join('\n');

  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>Member Card - ${safeName}</title>
<style>
  @page { margin: 0; size: ${pageSize}; }
  * { box-sizing: border-box; margin: 0; padding: 0; ${colorAdjustCss} }
  html, body { width: 100%; height: auto; margin: 0; padding: 0; background: ${bg}; color: ${fg}; font-family: Arial, Helvetica, sans-serif; }
  .card { width: 100vw; height: 100vh; padding: 3.2mm 2mm; display: flex; flex-direction: column; justify-content: space-between; text-align: center; background: ${bg}; color: ${fg}; overflow: hidden; page-break-after: always; break-after: page; }
  .card:last-child { page-break-after: auto; break-after: auto; }
  .top-name { font-size: ${nameSize}; font-weight: 900; text-transform: uppercase; line-height: 0.96; letter-spacing: 0.2px; color: ${fg}; border-bottom: 2px solid ${fg}; padding-bottom: 1mm; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; ${darkStrokeCss} }
  .mid-row { flex: 1; min-height: 0; width: 100%; display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; justify-items: center; gap: 1.2mm; padding: 0.8mm 0; }
  .flank-left { width: 100%; height: 100%; min-width: 0; overflow: hidden; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; }
  .club-word { max-width: 100%; font-size: ${clubSize}; font-weight: 900; text-transform: uppercase; line-height: 0.98; letter-spacing: -0.2px; color: ${fg}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; ${darkStrokeCss} }
  .qr { width: 52vh; height: 52vh; max-width: 46vw; max-height: 100%; background: #fff; ${qrPaddingCss} display: flex; align-items: center; justify-content: center; }
  .qr svg, .qr img { width: 100%; height: 100%; display: block; image-rendering: pixelated; }
  .flank-right { width: 100%; min-width: 0; overflow: hidden; display: flex; align-items: center; justify-content: center; }
  .tier { display: inline-block; width: 100%; max-width: 100%; font-size: ${tierSize}; font-weight: 900; text-transform: uppercase; letter-spacing: 0.2px; line-height: 1; padding: 1.5mm 0.8mm; border: 2px solid ${fg}; border-radius: 2.5px; background: ${bg}; color: ${fg}; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; ${darkStrokeCss} }
  .member-number { font-family: 'Courier New', Courier, monospace; font-size: ${idSize}; font-weight: 900; line-height: 1; letter-spacing: 0.4px; color: ${fg}; border-top: 2px solid ${fg}; padding-top: 1mm; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; ${darkIdStrokeCss} }${portraitCss}
</style></head><body>
${cardsMarkup}
</body></html>`;
}

/**
 * Build the structured thermal receipt payload for direct Star TSP100III
 * (Star Graphic Mode 576-dot raster QR) and ESC/POS (native GS ( k QR).
 */
export function buildMemberCardThermalPayload(member, options = {}) {
  if (!member || typeof member !== 'object') return null;
  const qrPayload = getMemberCardQrPayload(member);
  if (!qrPayload) return null;

  const venueName = options.venueName || member.venue_name || member.venue?.name || 'Club Commander';
  const rawName =
    member.member_name ||
    member.player_name ||
    member.name ||
    `${member.first_name || ''} ${member.last_name || ''}`.trim() ||
    'Member';
  const displayId = member.member_number || qrPayload;
  const tierLabel = resolvePrintableTierLabel(member, options);

  return {
    venueName,
    subtitle: tierLabel,
    title: '',
    centeredName: rawName,
    qrCode: qrPayload,
    qrCaption: displayId,
    lines: [],
    footer: [],
  };
}

/**
 * Universal "Set Once" auto-print dispatcher for Member Cards.
 *
 * Uses the operator's saved preference (`commander_card_print_prefs`):
 *  - 'auto' (default): prints directly to a once-paired Star TSP100III / ESC-POS
 *    thermal printer (with native large centered QR, zero dialog, zero popup),
 *    falling back seamlessly to Club Commander Desktop Silent OS Print and then
 *    zero-popup hidden-iframe browser auto-print.
 *  - 'print_station': enqueues a `member_card` job directly to Print Station
 *    (zero local print dialog) if `queueFn` is supplied, else falls back to 'auto'.
 *  - 'browser': Desktop Silent OS Print -> hidden-iframe browser auto-print with
 *    saved format ('80mm' | 'cr80').
 */
export async function autoPrintMemberCard(member, options = {}) {
  // Practice: the card window goes on as if it printed, and the practice bar says it did not.
  if (typeof window !== 'undefined' && window.__cashierPractice) return { ...window.__cashierPractice.printOff(), error: '', printed: true, method: 'practice' };
  if (typeof window !== 'undefined' && isClubJaqkDemoBrowserSession()) {
    const previewFormat = normalizeCardFormat(options.format, '80mm');
    const previewTheme = resolveEffectiveCardTheme(
      member,
      normalizeCardThemePref(options.theme || member?.card_theme || 'dark'),
    );
    const previewHtml = buildMemberCardPrintHtml(member, {
      venueName: options.venueName || member?.venue_name || member?.venue?.name || 'Club JAQK',
      format: previewFormat,
      theme: previewTheme,
      density: normalizeCardDensity(options.density),
      copies: 1,
      ...(options.badgeLabel ? { badgeLabel: options.badgeLabel } : {}),
      ...(options.earnedTierLabel ? { earnedTierLabel: options.earnedTierLabel } : {}),
    });
    if (previewHtml) {
      dispatchJaqkVirtualPrintPreview({
        kind: 'member_card',
        title: options.title || (previewFormat === 'cr80' ? 'CR80 PVC Member Card' : 'Member Club Card'),
        html: previewHtml,
        format: previewFormat,
      });
    }
    return {
      printed: true,
      method: 'virtual-preview',
      error: '',
      format: options.format || '80mm',
      theme: options.theme || 'dark',
      copies: 1,
    };
  }
  const qrPayload = getMemberCardQrPayload(member);
  if (!qrPayload) {
    return { printed: false, method: 'none', error: 'Member Has No Scannable QR Code Or Member Number.' };
  }

  const saved = getMemberCardPrintPrefs();
  const format = normalizeCardFormat(options.format, saved.format || '80mm');
  const mode = options.mode || saved.mode || 'auto';
  const themePref = normalizeCardThemePref(options.theme || member?.card_theme || saved.theme);
  const theme = resolveEffectiveCardTheme(member, themePref);
  const density = normalizeCardDensity(options.density || saved.density);
  const copies = clampCardCopies(options.copies ?? saved.copies);
  const includePhoto = options.includePhoto !== undefined
    ? options.includePhoto !== false
    : getCardCr80PhotoPref();
  const venueName = options.venueName || member.venue_name || member.venue?.name || 'Club Commander';
  const queuedPhotoUrl = format === 'cr80' && includePhoto ? resolvePrintableCardPhotoUrl(member) : null;
  const pageSizeMicrons = getCardPageSizeMicrons(format);

  const resolvedTierLabel = resolvePrintableTierLabel(member, options);
  const tierForwardOptions = {
    ...(options.badgeLabel ? { badgeLabel: options.badgeLabel } : {}),
    ...(options.earnedTierLabel ? { earnedTierLabel: options.earnedTierLabel } : {}),
  };

  if (mode === 'print_station' && typeof options.queueFn === 'function') {
    const queued = await options.queueFn({
      receipt_kind: 'member_card',
      venue_name: venueName,
      member_id: member.id || null,
      member_name:
        member.member_name ||
        member.player_name ||
        member.display_name ||
        member.name ||
        `${member.first_name || ''} ${member.last_name || ''}`.trim() ||
        'Member',
      first_name: member.first_name || '',
      last_name: member.last_name || '',
      member_number: member.member_number || '',
      membership_tier: resolvedTierLabel,
      qr_code: member.qr_code || qrPayload,
      card_format: format,
      include_photo: includePhoto,
      photo_url: queuedPhotoUrl,
      card_theme: theme,
      card_density: density,
      copies,
      created_at: member.created_at || null,
      timestamp: new Date().toISOString(),
    });
    if (queued) {
      return { printed: true, method: 'print_station', format, theme, density, copies };
    }
  }

  // Zero-driver native Brother QL-820NWB ESC i TCP 9100 raster route when a
  // Brother QL LAN IP is configured on this workstation (62x48mm stickers only).
  if (format !== 'cr80' && mode !== 'browser' && typeof window !== 'undefined') {
    try {
      const { getSavedBrotherQlHost, printBrotherQlViaDesktop } = await import('./escposPrinter');
      const brotherHost = options.brotherHost || getSavedBrotherQlHost();
      if (brotherHost) {
        const directBrother = await printBrotherQlViaDesktop({
          host: brotherHost,
          port: 9100,
          memberName:
            member.member_name ||
            member.player_name ||
            member.display_name ||
            member.name ||
            `${member.first_name || ''} ${member.last_name || ''}`.trim() ||
            'Member',
          clubName: venueName,
          tier: resolvedTierLabel,
          memberNumber: String(member.member_number || qrPayload).trim(),
          qrCode: qrPayload,
          theme,
          density,
          copies,
        });
        if (directBrother?.printed) {
          return {
            printed: true,
            method: 'brother-ql-raster',
            host: directBrother.host,
            bytesWritten: directBrother.bytesWritten,
            format,
            theme,
            density,
            copies,
          };
        }
      }
    } catch { /* fall through cleanly to Desktop Silent OS / Thermal / Browser */ }
  }

  const html = buildMemberCardPrintHtml(member, {
    venueName,
    format,
    theme,
    density,
    copies,
    includePhoto,
    ...tierForwardOptions,
  });
  if (!html) {
    return { printed: false, method: 'none', error: 'Could Not Build Member Card Printout.' };
  }

  const isStickerFormat = format !== 'cr80';

  // CRITICAL: `buildMemberCardPrintHtml` already embeds `copies` `<div class="card">`
  // pages inside `html`. Pass `copies: 1` to `autoPrintReceipt` so Electron's
  // `webContents.print({ copies })` NEVER multiplies N HTML pages by N into N² stickers.
  if (mode === 'browser' || format === 'cr80') {
    const res = await autoPrintReceipt({
      html,
      thermalReceipts: null,
      title: options.title || 'Member Club Card',
      preferLabelPrinter: isStickerFormat,
      avoidThermalReceipt: !isStickerFormat,
      pageSizeMicrons,
      copies: 1,
    });
    return { ...res, format, theme, density, copies };
  }

  const thermalPayload = buildMemberCardThermalPayload(member, { venueName, ...tierForwardOptions });
  const thermalList = thermalPayload
    ? Array.from({ length: copies }, () => thermalPayload)
    : null;
  const res = await autoPrintReceipt({
    html,
    thermalReceipts: thermalList,
    title: options.title || 'Member Club Card',
    forceDirect: options.forceDirect === true,
    preferLabelPrinter: isStickerFormat,
    avoidThermalReceipt: !isStickerFormat,
    pageSizeMicrons,
    copies: 1,
  });
  return { ...res, format, theme, density, copies };
}

/**
 * Build a 1-click Test Sticker HTML printout for verifying Brother QL 62x48mm
 * roll alignment, white vs. black contrast, thermal darkness, and QR scanning.
 */
export function buildTestStickerHtml(options = {}) {
  const venueName = options.venueName || 'Club Commander';
  const theme = resolveEffectiveCardTheme({ membership_tier: 'yearly' }, options.theme || 'dark');
  const density = normalizeCardDensity(options.density);
  const format = normalizeCardFormat(options.format, '80mm');
  return buildMemberCardPrintHtml(
    {
      name: 'TEST STICKER',
      member_number: 'TEST-62X48MM',
      qr_code: 'TEST-62X48MM',
      membership_tier: theme === 'dark' ? 'DARK' : 'WHITE',
    },
    { venueName, format, theme, density, copies: 1 }
  );
}

/**
 * Print a 1-click Test Sticker using the exact saved Member Sticker Printer.
 */
export async function autoPrintTestSticker(options = {}) {
  const saved = getMemberCardPrintPrefs();
  const format = normalizeCardFormat(options.format, saved.format || '80mm');
  const themePref = normalizeCardThemePref(options.theme || saved.theme);
  const theme = resolveEffectiveCardTheme({ membership_tier: 'yearly' }, themePref);
  const density = normalizeCardDensity(options.density || saved.density);
  const venueName = options.venueName || 'Club Commander';

  if (format !== 'cr80' && typeof window !== 'undefined') {
    try {
      const { getSavedBrotherQlHost, printBrotherQlViaDesktop } = await import('./escposPrinter');
      const brotherHost = options.brotherHost || getSavedBrotherQlHost();
      if (brotherHost) {
        const directBrother = await printBrotherQlViaDesktop({
          host: brotherHost,
          port: 9100,
          memberName: 'TEST STICKER',
          clubName: venueName,
          tier: theme === 'dark' ? 'DARK' : 'WHITE',
          memberNumber: 'TEST-62X48MM',
          qrCode: 'TEST-62X48MM',
          theme,
          density,
          copies: 1,
        });
        if (directBrother?.printed) {
          return {
            printed: true,
            method: 'brother-ql-raster',
            host: directBrother.host,
            bytesWritten: directBrother.bytesWritten,
            format,
            theme,
            density,
          };
        }
      }
    } catch { /* fall through cleanly to OS silent / browser print */ }
  }

  const html = buildTestStickerHtml({
    venueName,
    format,
    theme,
    density,
  });
  if (!html) return { printed: false, method: 'none', error: 'Could Not Build Test Sticker.' };
  const res = await autoPrintReceipt({
    html,
    thermalReceipts: null,
    title: 'Brother QL Test Sticker',
    preferLabelPrinter: format !== 'cr80',
    avoidThermalReceipt: format === 'cr80',
    pageSizeMicrons: getCardPageSizeMicrons(format),
    copies: 1,
  });
  return { ...res, format, theme, density };
}

/**
 * Build a multi-page Batch Member Sticker HTML document so staff can print
 * cards for every unprinted or newly enrolled member in a single print job.
 */
export function buildBatchMemberCardsHtml(members = [], options = {}) {
  const list = Array.isArray(members) ? members.filter((m) => Boolean(getMemberCardQrPayload(m))) : [];
  if (list.length === 0) return null;

  const format = normalizeCardFormat(options.format, '80mm');
  const pageSize = format === 'cr80' ? '86mm 54mm' : '62mm 48mm';
  const themePref = normalizeCardThemePref(options.theme || 'light');
  const density = normalizeCardDensity(options.density);
  const venueName = options.venueName || 'Club Commander';

  const pages = list.map((member, idx) => {
    const singleHtml = buildMemberCardPrintHtml(member, {
      venueName: options.venueName || member.venue_name || venueName,
      format,
      theme: resolveEffectiveCardTheme(member, themePref),
      density,
      copies: 1,
      ...(options.includePhoto !== undefined ? { includePhoto: options.includePhoto } : {}),
    });
    if (!singleHtml) return null;
    const scope = `.batch-card-${idx}`;
    const css = scopeCssToContainer(extractStyleInner(singleHtml), scope);
    const body = extractBodyInner(singleHtml);
    return { scope, css, body };
  }).filter(Boolean);

  if (pages.length === 0) return null;

  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>Batch Member Cards (${pages.length})</title>
<style>
  @page { margin: 0; size: ${pageSize}; }
  * { box-sizing: border-box; margin: 0; padding: 0; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
  html, body { margin: 0; padding: 0; height: auto; }
  .batch-card-page { width: 100vw; height: 100vh; page-break-after: always; break-after: page; overflow: hidden; }
  .batch-card-page:last-child { page-break-after: auto; break-after: auto; }
  .batch-card-page .card { width: 100%; height: 100%; page-break-after: auto; break-after: auto; }
  ${pages.map((p) => p.css).join('\n  ')}
</style></head><body>
${pages.map((p, idx) => `<div class="batch-card-page batch-card-${idx}">${p.body}</div>`).join('\n')}
</body></html>`;
}

/**
 * Print a batch of member stickers (up to 50 per job) with zero dialogs when
 * Club Commander Desktop is running, or single hidden-iframe print in browser.
 */
export async function autoPrintBatchMemberCards(members = [], options = {}) {
  const list = Array.isArray(members) ? members.filter((m) => Boolean(getMemberCardQrPayload(m))).slice(0, 50) : [];
  if (list.length === 0) {
    return { printed: false, count: 0, method: 'none', error: 'No Members With Scannable QR Codes Selected.' };
  }
  const saved = getMemberCardPrintPrefs();
  const format = normalizeCardFormat(options.format, saved.format || '80mm');
  const themePref = normalizeCardThemePref(options.theme || saved.theme);
  const density = normalizeCardDensity(options.density || saved.density);
  const venueName = options.venueName || 'Club Commander';

  if (format !== 'cr80' && typeof window !== 'undefined') {
    try {
      const { getSavedBrotherQlHost, printBrotherQlViaDesktop } = await import('./escposPrinter');
      const brotherHost = options.brotherHost || getSavedBrotherQlHost();
      if (brotherHost) {
        const printedIds = [];
        for (const member of list) {
          const qrPayload = getMemberCardQrPayload(member);
          if (!qrPayload) continue;
          const res = await printBrotherQlViaDesktop({
            host: brotherHost,
            port: 9100,
            memberName:
              member.member_name ||
              member.player_name ||
              member.display_name ||
              member.name ||
              `${member.first_name || ''} ${member.last_name || ''}`.trim() ||
              'Member',
            clubName: options.venueName || member.venue_name || venueName,
            tier: resolvePrintableTierLabel(member, options),
            memberNumber: String(member.member_number || qrPayload).trim(),
            qrCode: qrPayload,
            theme: resolveEffectiveCardTheme(member, themePref),
            density,
            copies: 1,
          });
          if (!res?.printed) {
            if (printedIds.length > 0) {
              return {
                printed: true,
                partial: true,
                count: printedIds.length,
                memberIds: printedIds,
                method: 'brother-ql-raster',
                format,
                theme: themePref,
                error: res?.error || `Stopped After ${printedIds.length} Of ${list.length} Stickers`,
              };
            }
            break; // First sticker failed -> fall through cleanly to OS silent / browser
          }
          if (member.id) printedIds.push(member.id);
        }
        if (printedIds.length > 0) {
          return {
            printed: true,
            count: printedIds.length,
            memberIds: printedIds,
            method: 'brother-ql-raster',
            format,
            theme: themePref,
          };
        }
      }
    } catch { /* fall through cleanly to OS silent / browser print */ }
  }

  const html = buildBatchMemberCardsHtml(list, {
    venueName,
    format,
    theme: themePref,
    density,
    ...(options.includePhoto !== undefined ? { includePhoto: options.includePhoto } : {}),
  });
  if (!html) {
    return { printed: false, count: 0, method: 'none', error: 'Could Not Build Batch Printout.' };
  }
  const res = await autoPrintReceipt({
    html,
    thermalReceipts: null,
    title: `Batch Member Cards (${list.length})`,
    preferLabelPrinter: format !== 'cr80',
    avoidThermalReceipt: format === 'cr80',
    pageSizeMicrons: getCardPageSizeMicrons(format),
    copies: 1,
  });
  return { ...res, count: list.length, memberIds: list.map((m) => m.id).filter(Boolean), format, theme: themePref };
}

/**
 * Unified 62x48mm White/Black Sticker Printer for Staff & Dealer QR Badges
 * (replaces legacy 80mm-auto popup badge template in /commander/staff).
 */
export async function autoPrintStaffBadge(staffMember, options = {}) {
  if (!staffMember || typeof staffMember !== 'object') {
    return { printed: false, method: 'none', error: 'Staff Member Is Required.' };
  }
  const qrCode = String(staffMember.qr_code || staffMember.member_number || '').trim();
  if (!qrCode) {
    return { printed: false, method: 'none', error: 'Staff Member Has No QR Code Assigned.' };
  }
  const roleBadge = String(staffMember.role || 'STAFF').replace(/_/g, ' ').toUpperCase();
  const normalizedStaff = {
    name: staffMember.display_name || staffMember.name || 'Staff Member',
    member_number: staffMember.qr_code || qrCode,
    qr_code: qrCode,
    membership_tier: roleBadge,
    role: staffMember.role || 'staff',
  };
  return autoPrintMemberCard(normalizedStaff, {
    ...options,
    badgeLabel: roleBadge,
    title: `Staff Badge - ${normalizedStaff.name}`,
  });
}

/**
 * Extract the inner body + style content of an HTML document so two thermal
 * slips (Payment Receipt + Member QR Code Sticker) can print back-to-back in a
 * single browser print dialog without Chrome blocking a second window.print().
 */
function extractBodyInner(html) {
  const m = String(html || '').match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  return m ? m[1] : String(html || '');
}

function extractStyleInner(html) {
  const matches = [];
  for (const m of String(html || '').matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) {
    matches.push(m[1]);
  }
  return matches.join('\n');
}

/**
 * Scope an extracted stylesheet under a specific page wrapper selector so two
 * combined print pages never collide (e.g. Receipt Courier New + dashed divider
 * vs Card Arial + solid divider) and CR80 page constraints (`@page 86mm 54mm`,
 * `height: 54mm`) never truncate Page 1 (Payment Receipt).
 */
function scopeCssToContainer(css, scopeSelector) {
  const stripped = String(css || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@page\s*\{[^}]*\}/gi, '');
  const out = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = ruleRe.exec(stripped)) !== null) {
    const rawSelectors = match[1].trim();
    let body = match[2].trim();
    if (!rawSelectors || !body) continue;
    if (rawSelectors.startsWith('@')) continue;

    let targetsRoot = false;
    const scopedSelectors = [];
    for (const rawSel of rawSelectors.split(',')) {
      const sel = rawSel.trim();
      if (!sel) continue;
      if (/^(?:html|body)$/i.test(sel)) {
        targetsRoot = true;
        if (!scopedSelectors.includes(scopeSelector)) {
          scopedSelectors.push(scopeSelector);
        }
      } else if (sel === '*') {
        scopedSelectors.push(`${scopeSelector} *`);
      } else {
        scopedSelectors.push(`${scopeSelector} ${sel}`);
      }
    }
    if (scopedSelectors.length === 0) continue;

    if (targetsRoot) {
      body = body
        .replace(/(?:^|;)\s*(?:width|height)\s*:\s*[^;]+/gi, '')
        .replace(/^;\s*/, '')
        .trim();
    }
    body = body.replace(/\bheight\s*:\s*54mm\b/gi, 'min-height: 54mm');
    if (!body) continue;
    out.push(`${scopedSelectors.join(', ')} { ${body} }`);
  }
  return out.join('\n  ');
}

/**
 * Build a plain black-on-white 2-page thermal HTML document containing:
 *   Page 1: Membership Payment Receipt (with cut/page break)
 *   Page 2: Member QR Code Sticker
 */
export function buildEnrollmentCombinedPrintHtml(receiptHtml, qrCardHtml, memberName = 'Member') {
  const safeTitle = escapeHtml(`Receipt & QR Sticker - ${memberName}`);
  const receiptStyles = scopeCssToContainer(extractStyleInner(receiptHtml), '.enroll-receipt-page');
  const rawCardStyles = scopeCssToContainer(extractStyleInner(qrCardHtml), '.enroll-card-page');
  const cardStyles = rawCardStyles
    .replace(/\bwidth\s*:\s*100vw\b/gi, 'width: 62mm')
    .replace(/\bheight\s*:\s*100vh\b/gi, 'height: 48mm')
    .replace(/\bwidth\s*:\s*52vh\b/gi, 'width: 25mm')
    .replace(/\bheight\s*:\s*52vh\b/gi, 'height: 25mm')
    .replace(/\bheight\s*:\s*44vh\b/gi, 'height: 22mm');
  const receiptBody = extractBodyInner(receiptHtml);
  const cardBody = extractBodyInner(qrCardHtml);

  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>${safeTitle}</title>
<style>
  @page { margin: 0; size: 80mm auto; }
  html, body { margin: 0; padding: 0; background: #fff; color: #000; }
  .enroll-print-page { page-break-after: always; break-after: page; }
  .enroll-print-page:last-child { page-break-after: auto; break-after: auto; }
  .enroll-card-page { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  ${receiptStyles}
  ${cardStyles}
  .enroll-card-page .card { width: 62mm; height: 48mm; }
  .enroll-card-page .qr { width: 25mm; height: 25mm; max-width: 25mm; }
  .enroll-card-page .member-portrait { height: 22mm; max-height: 22mm; }
</style></head><body>
  <div class="enroll-print-page enroll-receipt-page">${receiptBody}</div>
  <div class="enroll-print-page enroll-card-page">${cardBody}</div>
</body></html>`;
}

/**
 * Print BOTH the Membership Payment Receipt (first) AND the Member QR Code
 * Sticker (second) immediately upon paid enrollment:
 *   - Print Station mode: enqueues Receipt + QR Sticker jobs back-to-back (when
 *     caller has queue permissions).
 *   - CR80 mode: prints the 80mm Payment Receipt and the 86x54mm CR80 Member
 *     Card as two separate print calls so CR80 portrait cards never get smashed
 *     onto an `80mm auto` receipt page or sent to a 62mm label printer.
 *   - Direct Star TSP100III / ESC-POS printer: prints Receipt (#1) then QR
 *     Sticker (#2) sequentially. If Receipt #1 already printed thermally and QR
 *     Sticker #2 fails, fallback prints ONLY QR Sticker #2 (never a duplicate
 *     Payment Receipt).
 *   - Desktop Silent OS Print / Browser fallback: prints Page 1 (Payment Receipt)
 *     + Page 2 (QR Code Sticker) via `autoPrintReceipt` so Club Commander Desktop
 *     prints silently with zero dialogs and browsers use a hidden iframe.
 */
export async function autoPrintEnrollmentDocs({
  receiptHtml,
  receiptThermal,
  member,
  venueName,
  queueFn,
  format: explicitFormat,
  theme: explicitTheme,
  includePhoto,
}) {
  const saved = getMemberCardPrintPrefs();
  const format = normalizeCardFormat(explicitFormat, saved.format || '80mm');
  const mode = saved.mode || 'auto';
  const themePref = normalizeCardThemePref(explicitTheme || member?.card_theme || saved.theme);
  const theme = resolveEffectiveCardTheme(member, themePref);
  const density = normalizeCardDensity(saved.density);
  const copies = clampCardCopies(saved.copies);
  const autoPrintCardEnabled = saved.autoPrintOnEnroll !== false;
  const resolvedIncludePhoto = includePhoto !== undefined ? includePhoto !== false : getCardCr80PhotoPref();
  const resolvedVenue = venueName || member?.venue_name || member?.venue?.name || 'Club Commander';
  const qrPayload = autoPrintCardEnabled ? getMemberCardQrPayload(member) : '';
  const queuedPhotoUrl = format === 'cr80' && resolvedIncludePhoto ? resolvePrintableCardPhotoUrl(member) : null;

  const qrCardHtml = qrPayload
    ? buildMemberCardPrintHtml(member, { venueName: resolvedVenue, format, theme, density, copies, includePhoto: resolvedIncludePhoto })
    : null;
  const qrCardThermal = qrPayload
    ? buildMemberCardThermalPayload(member, { venueName: resolvedVenue })
    : null;

  if (mode === 'print_station' && typeof queueFn === 'function') {
    let queuedReceipt = false;
    let queuedCard = false;
    if (receiptThermal) {
      queuedReceipt = await queueFn({
        receipt_kind: 'cashier_receipt',
        ...receiptThermal,
        venue_name: resolvedVenue,
        timestamp: new Date().toISOString(),
      });
    }
    if (qrPayload) {
      queuedCard = await queueFn({
        receipt_kind: 'member_card',
        venue_name: resolvedVenue,
        member_id: member?.id || null,
        member_name:
          member?.member_name ||
          `${member?.first_name || ''} ${member?.last_name || ''}`.trim() ||
          'Member',
        first_name: member?.first_name || '',
        last_name: member?.last_name || '',
        member_number: member?.member_number || '',
        membership_tier: member?.membership_tier || 'monthly',
        qr_code: member?.qr_code || qrPayload,
        card_format: format,
        include_photo: resolvedIncludePhoto,
        photo_url: queuedPhotoUrl,
        card_theme: theme,
        card_density: density,
        copies,
        created_at: member?.created_at || null,
        timestamp: new Date().toISOString(),
      });
    }
    if (queuedReceipt || queuedCard) {
      return {
        receiptPrinted: queuedReceipt,
        qrStickerPrinted: queuedCard,
        method: 'print_station',
        format,
      };
    }
  }

  const memberName = `${member?.first_name || ''} ${member?.last_name || ''}`.trim() || 'Member';

  // When printing an 86x54mm CR80 plastic card OR when a dedicated Brother QL
  // LAN/label printer is configured on this workstation, NEVER combine the
  // sticker into an `80mm auto` receipt document: dispatch the 80mm payment
  // receipt and the member card/sticker separately to their dedicated printers.
  let hasDedicatedStickerPrinter = false;
  if (format !== 'cr80' && mode !== 'browser' && qrPayload && typeof window !== 'undefined') {
    try {
      const escposMod = await import('./escposPrinter');
      hasDedicatedStickerPrinter = Boolean(
        (typeof escposMod.getSavedBrotherQlHost === 'function' && escposMod.getSavedBrotherQlHost()) ||
        (typeof escposMod.getSavedLabelPrinter === 'function' && escposMod.getSavedLabelPrinter())
      );
    } catch { /* ignore */ }
  }

  if (format === 'cr80' || hasDedicatedStickerPrinter) {
    const receiptRes = (receiptHtml || receiptThermal)
      ? await autoPrintReceipt({
          html: receiptHtml || '',
          thermalReceipts: mode === 'browser' ? null : (receiptThermal ? [receiptThermal] : null),
          title: `Payment Receipt - ${memberName}`,
          preferLabelPrinter: false,
          avoidThermalReceipt: false,
        })
      : { printed: false, method: 'none' };
    const cardRes = qrPayload
      ? await autoPrintMemberCard(member, {
          venueName: resolvedVenue,
          format,
          mode: mode === 'browser' ? 'browser' : 'auto',
          theme,
          density,
          copies,
          includePhoto: resolvedIncludePhoto,
        })
      : { printed: false, method: 'none' };
    return {
      receiptPrinted: Boolean(receiptRes?.printed),
      qrStickerPrinted: Boolean(cardRes?.printed),
      method: cardRes?.printed ? (cardRes.method || receiptRes?.method || 'none') : (receiptRes?.method || 'none'),
      format,
      copies,
    };
  }

  const combinedHtml = receiptHtml && qrCardHtml
    ? buildEnrollmentCombinedPrintHtml(receiptHtml, qrCardHtml, memberName)
    : (receiptHtml || qrCardHtml || '');

  if (mode === 'browser') {
    const res = combinedHtml
      ? await autoPrintReceipt({
          html: combinedHtml,
          thermalReceipts: null,
          title: `Receipt & QR Sticker - ${memberName}`,
        })
      : { printed: false, method: 'none' };
    return {
      receiptPrinted: Boolean(res?.printed && receiptHtml),
      qrStickerPrinted: Boolean(res?.printed && qrCardHtml),
      method: res?.method || 'none',
      format,
    };
  }

  // Direct thermal path: send Slip #1 (Payment Receipt) and Slip #2 (QR Sticker)
  // individually so a mid-job error on Slip #2 never causes fallback to reprint
  // a duplicate Payment Receipt.
  let directReceiptPrinted = false;
  let directQrPrinted = false;
  let directMeta = null;

  if (typeof navigator !== 'undefined' && (receiptThermal || qrCardThermal)) {
    try {
      const escposMod = await import('./escposPrinter');
      const safeOpt = (fnName, ...args) => {
        try {
          if (Object.prototype.hasOwnProperty.call(escposMod, fnName) && typeof escposMod[fnName] === 'function') {
            return escposMod[fnName](...args);
          }
        } catch { /* ignore in partial mocks */ }
        return undefined;
      };
      if (escposMod.isSilentAutoPrintEnabled()) {
        const posSettings = safeOpt('getPosPrintSettings');
        const shouldOpenDrawer = Boolean(posSettings?.cashDrawerKickCashier);
        if (receiptThermal) {
          const r1 = await escposMod.printReceiptsDirect([receiptThermal], {
            role: 'cage',
            openDrawer: shouldOpenDrawer,
          });
          if (r1?.printed) {
            directReceiptPrinted = true;
            directMeta = r1;
            safeOpt('recordPrintAudit', {
              kind: 'cashier',
              title: receiptThermal.title || 'Payment Receipt',
              playerName: memberName,
              amount: receiptThermal.total || '',
              printerName: r1.printer?.name || 'Star TSP100III',
              host: r1.printer?.host || '',
              transport: r1.transport || 'lan',
              ok: true,
              receiptPayload: receiptThermal,
            });
          }
        }
        if (qrCardThermal && (!receiptThermal || directReceiptPrinted)) {
          const qrThermalBatch = Array.from({ length: copies }, () => qrCardThermal);
          const r2 = await escposMod.printReceiptsDirect(qrThermalBatch, {
            role: 'cage',
            openDrawer: false,
          });
          if (r2?.printed) {
            directQrPrinted = true;
            directMeta = r2;
            safeOpt('recordPrintAudit', {
              kind: 'member_card',
              title: 'Member Club Card',
              playerName: memberName,
              printerName: r2.printer?.name || 'Star TSP100III',
              host: r2.printer?.host || '',
              transport: r2.transport || 'lan',
              ok: true,
              receiptPayload: qrCardThermal,
            });
          }
        }
      }
    } catch (err) {
      console.warn('[memberCardPrint] direct thermal print fallback:', err?.message || err);
    }
  }

  const needsReceiptFallback = Boolean(receiptHtml && !directReceiptPrinted);
  const needsQrFallback = Boolean(qrCardHtml && !directQrPrinted);

  if (!needsReceiptFallback && !needsQrFallback && (directReceiptPrinted || directQrPrinted)) {
    return {
      receiptPrinted: directReceiptPrinted,
      qrStickerPrinted: directQrPrinted,
      method: 'direct',
      printer: directMeta?.printer,
      protocol: directMeta?.protocol,
      transport: directMeta?.transport,
      format,
    };
  }

  // Partial thermal success (Receipt #1 printed, QR Sticker #2 failed): fall back
  // with ONLY QR Sticker #2 so we NEVER print a duplicate Payment Receipt.
  if (directReceiptPrinted && needsQrFallback) {
    const fallbackRes = await autoPrintReceipt({
      html: qrCardHtml,
      thermalReceipts: null,
      title: `Member QR Sticker - ${memberName}`,
      preferLabelPrinter: format !== 'cr80',
      avoidThermalReceipt: format === 'cr80',
      pageSizeMicrons: getCardPageSizeMicrons(format),
      copies: 1,
    });
    return {
      receiptPrinted: true,
      qrStickerPrinted: Boolean(fallbackRes?.printed),
      method: fallbackRes?.printed ? fallbackRes.method : 'direct',
      format,
      copies,
    };
  }

  const fallbackHtml = needsReceiptFallback && needsQrFallback
    ? combinedHtml
    : (needsReceiptFallback ? receiptHtml : (needsQrFallback ? qrCardHtml : ''));

  const res = fallbackHtml
    ? await autoPrintReceipt({
        html: fallbackHtml,
        thermalReceipts: null,
        title: `Receipt & QR Sticker - ${memberName}`,
      })
    : { printed: false, method: 'none' };

  return {
    receiptPrinted: directReceiptPrinted || Boolean(res?.printed && needsReceiptFallback),
    qrStickerPrinted: directQrPrinted || Boolean(res?.printed && needsQrFallback),
    method: res?.method || (directReceiptPrinted || directQrPrinted ? 'direct' : 'none'),
    format,
  };
}
