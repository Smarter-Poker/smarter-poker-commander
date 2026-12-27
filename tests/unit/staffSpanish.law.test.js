/**
 * LAW: Spanish for staff screens translates the page in place and can never
 * break it. Only text and four attributes are touched, never a node; a string
 * with no dictionary entry is left alone; and every tag the menu's language
 * row uses is imported (the 2026-12-07 menu white-screen was a missing import).
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { splitCore, translateString, TRANSLATED_ATTRS } from '../../src/lib/commander/staffTranslate.js';

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const dict = JSON.parse(read('src/lib/commander/i18n/staff-es.json'));

describe('translateString', () => {
  const d = { 'Waitlist': 'Lista De Espera', 'Players Waiting': 'Jugadores Esperando', 'Table': 'Mesa', 'Save': 'Guardar', 'Move Ready': 'Listo Para Mover', 'Same': 'Same' };
  it('keeps the punctuation and spacing around the words', () => {
    expect(splitCore('  Waitlist: ')).toEqual({ lead: '  ', core: 'Waitlist', trail: ': ' });
    expect(translateString('Waitlist', d)).toBe('Lista De Espera');
    expect(translateString(' Players Waiting', d)).toBe(' Jugadores Esperando');
    expect(translateString('Save...', d)).toBe('Guardar...');
    expect(translateString('Move Ready (', d)).toBe('Listo Para Mover (');
  });
  it('carries a count or number through', () => {
    expect(translateString('Table 5', d)).toBe('Mesa 5');
    expect(translateString('Waitlist (12)', d)).toBe('Lista De Espera (12)');
    expect(translateString('3 Players Waiting', d)).toBe('3 Jugadores Esperando');
  });
  it('turns dates and "ago" around without a dictionary entry', () => {
    expect(translateString('Dec 6, 6:51 PM', d)).toBe('6 Dic, 6:51 PM');
    expect(translateString('Mon, Dec 7', d)).toBe('Lun, 7 Dic');
    expect(translateString('Dec 1 - Dec 7, 2026', d)).toBe('1 Dic - 7 Dic, 2026');
    expect(translateString('11h Ago', d)).toBe('Hace 11h');
    expect(translateString('3 Min Ago', d)).toBe('Hace 3 Min');
    expect(translateString('December Dawn', d)).toBe(null);
    expect(translateString('Dec', d)).toBe(null);
  });
  it('leaves alone anything it has no entry for', () => {
    expect(translateString('Maria Gonzalez', d)).toBe(null);
    expect(translateString('12:45', d)).toBe(null);
    expect(translateString('$1/$3', d)).toBe(null);
    expect(translateString('', d)).toBe(null);
    expect(translateString(null, d)).toBe(null);
    expect(translateString('Same', d)).toBe(null);
    expect(translateString('Waitlist', null)).toBe(null);
  });
});

describe('the Spanish dictionary', () => {
  const keys = Object.keys(dict);
  it('is large, has no empty or identical entries, and keeps money and placeholders intact', () => {
    expect(keys.length).toBeGreaterThan(7000);
    for (const k of keys) {
      const v = dict[k];
      expect(typeof v, k).toBe('string');
      expect(v.length, k).toBeGreaterThan(0);
      expect(v, k).not.toBe(k);
      expect((v.match(/\{\{/g) || []).length, k).toBe((k.match(/\{\{/g) || []).length);
      expect(/[<>]/.test(v), k).toBe(false);
    }
  });
  it('knows the everyday words', () => {
    for (const k of ['Waitlist', 'Dashboard', 'Settings', 'Save', 'Cancel', 'Tournaments', 'Close Day', 'Cashier']) {
      expect(dict[k], k).toBeTruthy();
    }
  });
});

describe('wiring', () => {
  const lib = read('src/lib/commander/staffTranslate.js');
  it('changes text and attributes only, never the page structure', () => {
    expect(lib).not.toMatch(/createElement|appendChild|insertBefore|replaceChild|innerHTML|removeChild|replaceWith/);
    expect(TRANSLATED_ATTRS).toEqual(['placeholder', 'title', 'aria-label', 'alt']);
    expect(lib).toMatch(/data-no-translate/);
  });
  it('the Spanish words are route-scoped lazy chunks that English devices never load', () => {
    const bridge = read('src/components/commander/shared/StaffLanguageBridge.jsx');
    expect(bridge).toMatch(/import\('\.\.\/\.\.\/\.\.\/lib\/commander\/i18n\/chunks\/staff-es-common\.json'\)/);
    expect(bridge).not.toMatch(/staff-es\.json/);
    expect(read('pages/_app.js')).toMatch(/shouldMountStaffLanguage\(router\.pathname\) && <StaffLanguageBridge \/>/);
  });
  it('player screens and room TVs keep their own language switch', async () => {
    const app = read('pages/_app.js');
    for (const r of ['/commander/kiosk', '/commander/lobby', '/commander/check-in/[code]', '/commander/waitlist/status/[id]']) {
      expect(app.slice(app.indexOf('STAFF_LANGUAGE_EXCLUDED_ROUTES'))).toContain(`'${r}'`);
    }
  });
  it('the menu language row uses only tags the vendored layout imports', () => {
    const layout = read('vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx');
    expect(layout).toMatch(/<button type="button" className="cmd-menu-item" onClick=\{toggleStaffLang\}>/);
    expect(layout).toMatch(/\bGlobe\b[^;]*from 'lucide-react'/s);
    expect(layout).toMatch(/<span data-no-translate="true">\{staffLang === 'es' \? 'English' : 'Español'\}<\/span>/);
  });
});
