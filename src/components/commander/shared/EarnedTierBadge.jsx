/**
 * Compact earned-tier badge (Phase 4, 2026-12-14): the room's own tier label
 * on the room's own tier colour, beside a player's name on the Waitlist Desk
 * and the table tablets. Renders nothing without a badge (rewards off, or the
 * player is on the base tier). A tier carried from a sister club says so in
 * its tooltip and accessible name.
 */
const DARK_TEXT = '#040D18';
const LIGHT_TEXT = '#F2F7FF';

export function badgeTextColor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return LIGHT_TEXT;
  const n = parseInt(m[1], 16);
  const lin = (c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return lum > 0.4 ? DARK_TEXT : LIGHT_TEXT;
}

export default function EarnedTierBadge({ badge, fontSize = 10, maxWidth = 96 }) {
  if (!badge || typeof badge !== 'object' || !badge.label) return null;
  const color = /^#[0-9a-f]{6}$/i.test(String(badge.color || '')) ? badge.color : '#1054AE';
  const name = badge.sister ? `${badge.label} Via Sister Club` : badge.label;
  return (
    <span
      data-earned-tier={badge.tier || ''}
      title={name}
      aria-label={`Tier ${name}`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        maxWidth,
        padding: '1px 7px',
        borderRadius: 999,
        background: color,
        color: badgeTextColor(color),
        fontSize,
        fontWeight: 800,
        letterSpacing: '0.3px',
        lineHeight: 1.5,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        flexShrink: 0,
        boxShadow: 'var(--sd-row-depth)',
      }}
    >
      {badge.label}{badge.sister ? ' *' : ''}
    </span>
  );
}
