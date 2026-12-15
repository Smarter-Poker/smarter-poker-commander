/**
 * LAW (2026-12-11): every visible string on Settings, Exports, Downloads and
 * Reputation (and the components only they render) turns Spanish on a staff
 * device set to Spanish. The pages are translated in place by
 * src/lib/commander/staffTranslate.js; a string with no dictionary entry
 * silently stays English, so a new label without an entry fails here.
 *
 * To fix a failure: add the phrase to src/lib/commander/i18n/staff-es.json
 * (`node scripts/staff-spanish-coverage.mjs` lists what is missing). A string
 * built with a value inside it (`Download ${name}`) needs a template entry:
 * "Download {{1}}": "Descargar {{1}}".
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { SPANISH_COVERED_FILES, SPANISH_COVERED_WHEN_PRESENT, missingSpanish, visibleStrings, templateKey } from '../../scripts/staff-spanish-coverage.mjs';
import { translateString, translateTemplate, splitCore } from '../../src/lib/commander/staffTranslate.js';
import { HARDWARE_CHECKUP_STEPS, evaluateHardwareCheckup } from '../../src/lib/commander/hardwareCheckup.js';

const root = path.resolve(__dirname, '../..');
const dict = JSON.parse(fs.readFileSync(path.join(root, 'src/lib/commander/i18n/staff-es.json'), 'utf8'));

describe('Spanish coverage of the Reports & Systems screens', () => {
  it('covers the four screens and their own components', () => {
    for (const f of ['pages/commander/settings.js', 'pages/commander/exports.js', 'pages/commander/downloads.js', 'pages/commander/reputation.js']) {
      expect(SPANISH_COVERED_FILES).toContain(f);
    }
    for (const f of SPANISH_COVERED_FILES) expect(fs.existsSync(path.join(root, f)), f).toBe(true);
  });

  it('finds the visible strings of a screen, not its ids or stored values', () => {
    const texts = visibleStrings('pages/commander/reputation.js').map((s) => s.text);
    expect(texts).toContain('Save Review');
    expect(texts).toContain('Add Review For {{1}}');
    expect(texts).not.toContain('reputation-dialog-title');
    expect(texts).not.toContain('cash_game');
    expect(visibleStrings('pages/commander/settings.js').map((s) => s.text)).toContain('Switches Save Instantly. Everything Else Waits For Save Changes.');
  });

  it('every visible string on those screens has a Spanish entry', () => {
    const missing = missingSpanish(dict);
    expect(missing.map((m) => `${m.file}:${m.line} ${m.text}`)).toEqual([]);
  });

  it('checks the panels other round 3 lanes add as soon as they land, and their Spanish is already here', () => {
    expect(SPANISH_COVERED_WHEN_PRESENT).toEqual(expect.arrayContaining([
      'src/components/commander/settings/ScheduledReportsPanel.jsx',
      'src/components/commander/exports/AccountingConnections.jsx',
      'src/components/commander/reports/CurrencyReportsPanel.jsx',
    ]));
    for (const k of ['Scheduled Report Emails', 'Send Chosen Reports Now', 'Currency Reports', 'CTR Filings Not Yet Recorded',
      'Accounting Connections', 'Map {{1}} Accounts', 'Row Limit Reached ({{1}}). Export A Shorter Date Range To Get The Rest']) {
      expect(typeof dict[k], k).toBe('string');
    }
  });

  it('fails when an entry is taken away', () => {
    const without = { ...dict };
    delete without['Save Review'];
    delete without['Add Review For {{1}}'];
    const texts = missingSpanish(without, ['pages/commander/reputation.js']).map((m) => m.text);
    expect(texts).toContain('Save Review');
    expect(texts).toContain('Add Review For {{1}}');
  });
});

describe('hardware checkup Spanish', () => {
  it('has complete entries for the changed guidance instead of generic partial translations', () => {
    const panelCopy = visibleStrings('src/components/commander/system/SystemDiagnosticsPanels.jsx')
      .map(({ text }) => text)
      .filter(text => text === 'Checks Passed'
        || text.startsWith('Observed Connections And Browser Capabilities')
        || text.startsWith('Test Prints, Successful Scans, And Persistent Offline Writes'));
    expect(panelCopy).toHaveLength(3);
    const guidance = [
      ...panelCopy,
      ...HARDWARE_CHECKUP_STEPS.slice(2).map(step => step.description),
      ...HARDWARE_CHECKUP_STEPS.slice(2, 4).map(step => step.remediation),
    ];
    for (const text of guidance) {
      const { lead, core, trail } = splitCore(text);
      expect(dict[core], text).toBeTypeOf('string');
      expect(dict[core], text).not.toBe(core);
      expect(translateString(text, dict), text).toBe(`${lead}${dict[core]}${trail}`);
    }
  });

  it.each([
    ['failed connection check', { probeError: true }, 'Falló La Comprobación De La Conexión De La Impresora; Conexión No Verificada'],
    ['reported connection', { connected: true }, 'Conexión De Impresora Reportada; Impresión De Prueba No Realizada'],
    ['WebUSB support', { webUsb: true }, 'Compatibilidad Con WebUSB; Conexión De Impresora No Verificada'],
    ['WebSerial support', { webSerial: true }, 'Compatibilidad Con WebSerial; Conexión De Impresora No Verificada'],
    ['both direct interfaces', { webUsb: true, webSerial: true }, 'Compatibilidad Con WebUSB & WebSerial; Conexión De Impresora No Verificada'],
    ['browser print support', { browserPrint: true }, 'Impresión Del Navegador Disponible; Conexión De Impresora No Verificada'],
  ])('fully translates printer evidence: %s', (_label, probe, expected) => {
    const item = evaluateHardwareCheckup({ thermal_printer: probe }).items.find(step => step.id === 'thermal_printer');
    expect(translateString(item.detail, dict)).toBe(expected);
  });

  it.each([
    [{ webNfc: true }, 'Web NFC Compatible; Escáner No Verificado'],
    [{ mediaDevices: true }, 'API De Cámara Compatible; Escáner No Verificado'],
    [{ keyboardInput: true }, 'Entrada De Teclado Compatible; Escáner No Verificado'],
    [{ webNfc: true, mediaDevices: true }, 'Web NFC + API De Cámara Compatibles; Escáner No Verificado'],
    [{ webNfc: true, keyboardInput: true }, 'Web NFC + Entrada De Teclado Compatibles; Escáner No Verificado'],
    [{ mediaDevices: true, keyboardInput: true }, 'API De Cámara + Entrada De Teclado Compatibles; Escáner No Verificado'],
    [{ webNfc: true, mediaDevices: true, keyboardInput: true }, 'Web NFC + API De Cámara + Entrada De Teclado Compatibles; Escáner No Verificado'],
  ])('fully translates scanner capability combinations: %j', (probe, expected) => {
    const item = evaluateHardwareCheckup({ barcode_nfc_scanner: probe }).items.find(step => step.id === 'barcode_nfc_scanner');
    expect(translateString(item.detail, dict)).toBe(expected);
  });

  it.each([
    [{ probeError: true }, 'Falló La Comprobación De La Cola Sin Conexión; Escrituras Persistentes No Verificadas'],
    [{ idbAvailable: true, pendingCount: 17 }, 'API De IndexedDB Disponible (17 En Cola); Escrituras Persistentes No Verificadas'],
    [{ localStorageAvailable: true, pendingCount: 4 }, 'Alternativa LocalStorage Disponible (4 En Cola); Escrituras Persistentes No Verificadas'],
  ])('fully translates storage evidence and preserves queue counts: %j', (probe, expected) => {
    const item = evaluateHardwareCheckup({ offline_idb_storage: probe }).items.find(step => step.id === 'offline_idb_storage');
    expect(translateString(item.detail, dict)).toBe(expected);
  });
});

describe('template entries', () => {
  const d = {
    'Download {{1}}': 'Descargar {{1}}',
    'Download {{1}} Hendon Mob CSV': 'Descargar CSV De Hendon Mob De {{1}}',
    'Sent To {{1}} Owner Email{{2}}': 'Enviado A {{1}} Correo{{2}} Del Dueño',
    '{{1}} Export Downloaded{{2}}': 'Exportación De {{1}} Descargada{{2}}',
    '{{1}} {{2}}': 'never',
    Players: 'Jugadores',
    Rows: 'Filas',
  };
  it('carries the value through and translates a value that is itself a phrase', () => {
    expect(translateString('Download Sunday Major', d)).toBe('Descargar Sunday Major');
    expect(translateString('Download Players', d)).toBe('Descargar Jugadores');
    expect(translateString('Players Export Downloaded (1,204 Rows)', d)).toBe('Exportación De Jugadores Descargada (1,204 Filas)');
  });
  it('prefers the most specific template and allows an empty value', () => {
    expect(translateString('Download Sunday Major Hendon Mob CSV', d)).toBe('Descargar CSV De Hendon Mob De Sunday Major');
    expect(translateString('Sent To 1 Owner Email', d)).toBe('Enviado A 1 Correo Del Dueño');
    expect(translateString('Sent To 3 Owner Emails', d)).toBe('Enviado A 3 Correos Del Dueño');
  });
  it('keeps punctuation, ignores a template with no words of its own and leaves names alone', () => {
    expect(translateString('  Download Players: ', d)).toBe('  Descargar Jugadores: ');
    expect(translateString('Maria Gonzalez', d)).toBe(null);
    expect(translateTemplate('Download', d)).toBe(null);
    expect(translateTemplate(null, d)).toBe(null);
    expect(translateTemplate('Download (a.b)*', d)).toBe('Descargar (a.b)*');
  });
  it('builds the template key the dictionary uses', () => {
    expect(templateKey(['Download ', ' Hendon Mob CSV'])).toBe('Download {{1}} Hendon Mob CSV');
    expect(templateKey(['', ' Of 5'])).toBe('{{1}} Of 5');
  });
});
