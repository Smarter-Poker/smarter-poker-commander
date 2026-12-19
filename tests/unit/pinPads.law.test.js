/**
 * LAW: no PIN pad decides for itself what a card scan is (2026-12-18).
 *
 * Five pads returned early from their keydown listener while a "hardware burst"
 * was active, so a PIN typed at number-pad speed lost digits 2 to 4. A listener
 * that reads digits goes through usePinPadKeys and never returns on
 * isHardwareWedgeBurstActive().
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const read = (file) => readFileSync(join(ROOT, file), 'utf8');
// The shared library is read too: its member panel was the pad the first pass could not reach.
const sources = ['pages', 'src', 'vendor/commander-shared/src'].flatMap((dir) => readdirSync(join(ROOT, dir), { recursive: true })
  .map((file) => `${dir}/${file}`).filter((file) => /\.(jsx?|tsx?)$/.test(file) && !file.startsWith('pages/api/')));

/** A key handler that reads digit keys, in every spelling used in this repo. */
const READS_DIGITS = /\.key\s*>=\s*['"]0['"]|\/\^\\d\$\/|\/\^\[0-9\]\$\/|['"]0123456789['"]/;
const DROPS_BURST = /if\s*\([^\n]*isHardwareWedgeBurstActive\(\)[^\n]*\)\s*(?:\{\s*)?return\b/g;

/** The source of the handler around an index: from its arrow to the next listener or 40 lines. */
const handlerAfter = (src, index) => src.slice(index).split('\n').slice(0, 40).join('\n').split(/addEventListener\(/)[0];

/** Digit handlers that drop every key of a burst. */
function burstDroppingPads(src) {
  return [...src.matchAll(DROPS_BURST)].filter((m) => READS_DIGITS.test(handlerAfter(src, m.index))).map((m) => m[0]);
}

describe('PIN pads', () => {
  it('recognizes the listeners that lost digits', () => {
    const old = [
      "const onKeyDown = (e) => {\n if (e.metaKey || e.altKey || isHardwareWedgeBurstActive()) return;\n if (e.key >= '0' && e.key <= '9') {}\n}",
      'onKeyDown={(e) => {\n if (isHardwareWedgeBurstActive()) return;\n if (/^[0-9]$/.test(e.key) && pin.length < 4) {}\n}}',
      'const k = (e) => {\n if (isHardwareWedgeBurstActive()) { return; }\n if (/^\\d$/.test(e.key)) {}\n}',
    ];
    for (const src of old) expect(burstDroppingPads(src)).toHaveLength(1);
    expect(burstDroppingPads("if (isHardwareWedgeBurstActive()) return;\n if (e.key === 'n') open();")).toEqual([]);
  });

  it('never drop the keys of a burst', () => {
    expect(sources.length).toBeGreaterThan(300);
    expect(sources.filter((file) => burstDroppingPads(read(file)).length)).toEqual([]);
  });

  it('read digit keys only through the shared helper', () => {
    const own = sources.filter((file) => {
      const src = read(file);
      return /keydown|onKeyDown/.test(src) && /\bpin/i.test(src) && READS_DIGITS.test(src)
        && /\.key\s*>=\s*['"]0['"]|(?:\/\^\\d\$\/|\/\^\[0-9\]\$\/)\.test\((?:e|event)\.key\)/.test(src);
    });
    expect(own).toEqual([]);
  });

  it.each([
    ['pages/commander/cashier.js', 'src/components/commander/cashier/CashierSecondaryModals.jsx'],
    ['src/components/commander/shared/StaffPinModal.jsx', 'src/components/commander/shared/StaffPinModal.jsx'],
    ['vendor/commander-shared/src/components/commander/members/MemberDetailPanel.jsx', 'vendor/commander-shared/src/components/commander/members/MemberDetailPanel.jsx'],
    ['pages/commander/close-day.js', 'src/components/commander/close-day/CloseDayStep3BlindCount.jsx'],
    ['pages/commander/shift-handoff.js', 'pages/commander/shift-handoff.js'],
    ['pages/commander/time-clock.js', 'pages/commander/time-clock.js'],
    ['pages/commander/dealer/[tableNumber].js', 'pages/commander/dealer/[tableNumber].js'],
  ])('%s uses the hook and marks its keys', (page, keypad) => {
    expect(read(page)).toContain('usePinPadKeys({');
    expect(read(keypad)).toContain('{...PIN_PAD_KEYS}');
  });

  it.each(['src/components/commander/auth/LoginAuthModals.jsx', 'pages/commander/admin/pin-entry.tsx'])('%s: Enter on a digit key submits the form', (file) => {
    expect(read(file)).toContain('onKeyDown={submitOnPadEnter}');
  });
});
