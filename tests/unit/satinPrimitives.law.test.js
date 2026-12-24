/**
 * SATIN PRIMITIVES CARRY THE MEMBERS DEPTH BY CONSTRUCTION (Lane B, 2026-12-11)
 *
 * SatinButton, SatinChip, SatinPanel and SatinDialog render the classes that
 * styles/commander-satin-primitives.css paints from the Members materials:
 * a raised upper highlight (an inset top light) and a lower cast shadow on
 * every face, plus a visible keyboard focus ring. This pins both halves so a
 * primitive cannot silently go flat, and pins that the shared dialogs use
 * them rather than inline colour.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Vitest compiles .jsx with the classic runtime; Next uses the automatic one.
globalThis.React = React;
const h = React.createElement;
const {
  SatinButton, SatinChip, SatinBadge, SatinPanel, SatinDialog, SATIN_BUTTON_VARIANTS,
} = await import('../../src/components/commander/shared/Satin.jsx');
const {
  SatinInput, SatinSelect, SatinTextarea, SatinSwitch,
} = await import('../../src/components/commander/shared/SatinForms.jsx');
const {
  SatinSkeleton, SatinEmptyState, SatinErrorCard,
} = await import('../../src/components/commander/shared/SatinStates.jsx');
const { resolveVariant } = await import('../../src/components/commander/shared/ConfirmModal.jsx');
const { default: ConfirmSheet } = await import('../../src/components/commander/shared/ConfirmSheet.jsx');

const ROOT = join(__dirname, '..', '..');
const CSS = readFileSync(join(ROOT, 'styles/commander-satin-primitives.css'), 'utf8');
const SD = readFileSync(join(ROOT, 'styles/commander-smarterdesign.css'), 'utf8');

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector) {
  const at = CSS.indexOf(`${selector} {`);
  expect(at, `rule ${selector}`).toBeGreaterThan(-1);
  return CSS.slice(at, CSS.indexOf('}', at));
}

/** Expand var(--sd-*) once from the Members material sheet. */
function depthOf(varName) {
  const m = SD.match(new RegExp(`${varName}:\\s*([^;]+);`));
  expect(m, varName).toBeTruthy();
  return m[1];
}

function raised(shadowList) {
  const parts = shadowList.replace(/#[0-9a-f]+/gi, '').split(',').map((s) => s.trim());
  const y = (s) => Number.parseFloat(s.replace('inset', '').trim().split(/\s+/)[1]);
  return parts.some((s) => s.startsWith('inset') && y(s) >= 1) && parts.some((s) => !s.startsWith('inset') && y(s) >= 2);
}

describe('satin primitive markup', () => {
  it('SatinButton renders a real button with the variant, size and type', () => {
    for (const variant of SATIN_BUTTON_VARIANTS) {
      const html = renderToStaticMarkup(h(SatinButton, { variant }, 'Go'));
      expect(html).toContain('class="cmd-satin-btn"');
      expect(html).toContain(`data-variant="${variant}"`);
      expect(html).toContain('type="button"');
    }
    expect(renderToStaticMarkup(h(SatinButton, { variant: 'bogus' }, 'x'))).toContain('data-variant="secondary"');
    expect(renderToStaticMarkup(h(SatinButton, { disabled: true }, 'x'))).toContain('disabled=""');
    expect(renderToStaticMarkup(h(SatinButton, { pressed: true }, 'x'))).toContain('aria-pressed="true"');
    expect(renderToStaticMarkup(h(SatinButton, {}, 'x'))).not.toContain('aria-pressed');
    expect(renderToStaticMarkup(h(SatinButton, { type: 'submit', className: 'px-3' }, 'x'))).toMatch(/type="submit".*class="cmd-satin-btn px-3"|class="cmd-satin-btn px-3".*type="submit"/);
  });

  it('display statuses share chip styling without announcing a dead button', () => {
    const badge = renderToStaticMarkup(h(SatinBadge, { tone: 'danger' }, 'Closed'));
    expect(badge).toContain('cmd-satin-badge');
    expect(badge).toContain('data-tone="danger"');
    expect(badge).not.toMatch(/button|aria-pressed|tabindex/i);
  });

  it('SatinChip exposes its selected state to assistive technology', () => {
    expect(renderToStaticMarkup(h(SatinChip, { selected: true }, 'All'))).toContain('aria-pressed="true"');
    expect(renderToStaticMarkup(h(SatinChip, {}, 'All'))).toContain('aria-pressed="false"');
    expect(renderToStaticMarkup(h(SatinChip, { selected: true, tone: 'danger' }, 'x'))).toContain('data-tone="danger"');
  });

  it('SatinPanel and SatinDialog put the satin face on the sheet, never on the scrim', () => {
    expect(renderToStaticMarkup(h(SatinPanel, { as: 'section', depth: 'row' }, 'x'))).toMatch(/^<section class="cmd-satin-panel" data-depth="row">/);
    const dialog = renderToStaticMarkup(h(SatinDialog, { id: 'confirm-action', label: 'Delete' }, 'x'));
    expect(dialog).toMatch(/^<div class="cmd-satin-scrim" data-satin-scrim="">/);
    expect(dialog).toMatch(/<div class="cmd-satin-sheet" role="dialog" aria-modal="true" aria-label="Delete" data-satin-dialog="confirm-action"/);
    expect(renderToStaticMarkup(h(SatinDialog, { id: 'x', open: false }, 'x'))).toBe('');
    // Regression pin: SatinDialog must keep onDismiss in a ref so parent re-renders
    // on keystroke never re-run the focus-restore cleanup and steal input focus.
    const satinSrc = readFileSync(join(ROOT, 'src/components/commander/shared/Satin.jsx'), 'utf8');
    expect(satinSrc).toMatch(/(?:onDismissRef|metaRef)\.current(?:\.onDismiss)? = onDismiss;/);
    expect(satinSrc).toMatch(/\}\s*,\s*\[open\]\s*\);/);
  });

  it('SatinInput, SatinSelect, SatinTextarea, and SatinSwitch render standardized accessible form controls', () => {
    const input = renderToStaticMarkup(h(SatinInput, { name: 'player', invalid: true }));
    expect(input).toContain('class="cmd-satin-input"');
    expect(input).toContain('aria-invalid="true"');
    const select = renderToStaticMarkup(h(SatinSelect, { name: 'game' }, h('option', { value: 'nlh' }, 'NLH')));
    expect(select).toContain('class="cmd-satin-input cmd-satin-select"');
    const area = renderToStaticMarkup(h(SatinTextarea, { name: 'notes' }));
    expect(area).toContain('class="cmd-satin-input cmd-satin-textarea"');
    const sw = renderToStaticMarkup(h(SatinSwitch, { checked: true, label: 'Auto-Call' }));
    expect(sw).toContain('role="switch"');
    expect(sw).toContain('aria-checked="true"');
    expect(sw).toContain('data-checked="true"');
  });

  it('SatinSkeleton, SatinEmptyState, and SatinErrorCard render unified accessible states', () => {
    const sk = renderToStaticMarkup(h(SatinSkeleton, { rows: 4, label: 'Loading Members' }));
    expect(sk).toContain('aria-busy="true"');
    expect(sk.match(/cmd-satin-skeleton-row/g)?.length).toBe(4);
    const empty = renderToStaticMarkup(h(SatinEmptyState, { title: 'No Tables', description: 'Open a table to begin', actionLabel: 'Open Table', onAction() {} }));
    expect(empty).toContain('data-satin-empty=""');
    expect(empty).toContain('cmd-satin-btn');
    const err = renderToStaticMarkup(h(SatinErrorCard, { message: 'Network Error', onRetry() {} }));
    expect(err).toContain('role="alert"');
    expect(err).toContain('data-load-error=""');
    expect(err).toContain('Try Again');
  });
});

describe('satin primitive material', () => {
  it('every button variant and chip has an inset top light and a lower cast shadow', () => {
    const key = depthOf('--sd-key-depth');
    const row = depthOf('--sd-row-depth');
    expect(raised(key)).toBe(true);
    expect(raised(row)).toBe(true);
    expect(rule('.cmd-satin-btn[data-variant]')).toContain('box-shadow: var(--sd-key-depth)');
    expect(rule('.cmd-satin-chip.cmd-satin-chip')).toContain('box-shadow: var(--sd-row-depth)');
    expect(rule('.cmd-satin-btn[data-variant="secondary"]')).toContain('var(--sd-control)');
    expect(rule('.cmd-satin-btn[data-variant="primary"]')).toContain('var(--sd-cobalt)');
    expect(rule('.cmd-satin-btn[data-variant="danger"]')).toContain('var(--sd-danger-key)');
    expect(rule('.cmd-satin-btn[data-variant="ghost"]')).toContain('var(--sd-key-light)');
    expect(rule('.cmd-satin-btn[data-variant="card"][aria-pressed="true"]')).toContain('var(--sd-blue)');
    expect(rule('.cmd-satin-btn[data-variant="card"]')).toContain('box-shadow: var(--sd-panel-depth)');
    // Ghost inherits the key depth: it must not be flattened.
    expect(rule('.cmd-satin-btn[data-variant="ghost"]')).not.toMatch(/box-shadow:\s*none/);
  });

  it('panels and dialog sheets carry the panel depth', () => {
    expect(raised(depthOf('--sd-panel-depth'))).toBe(true);
    expect(rule('.cmd-satin-panel[data-depth]')).toContain('box-shadow: var(--sd-panel-depth)');
    expect(rule('.cmd-satin-sheet.cmd-satin-sheet')).toContain('box-shadow: var(--sd-panel-depth)');
  });

  it('keyboard focus is always visible and the material is not hidden behind :where()', () => {
    expect(rule(':is(.cmd-satin-btn, .cmd-satin-chip):focus-visible')).toMatch(/outline: 2px solid #f2f7ff/);
    // The material rules must outrank the broad staff-workspace sweep (0,1,0).
    expect(CSS).not.toMatch(/:where\([^)]*\)\s*\{[^}]*box-shadow/);
  });

  it('faces come only from the shared key tokens: no private gradient and no baby blue', () => {
    expect(CSS).not.toMatch(/(linear|radial)-gradient\(/);
    expect(CSS).not.toMatch(/#(1981ec|0c55c0|22d3ee|5aa9ff|3b82f6)/i);
    // The key-face re-cut (#386) defines every face token in the skin sheet.
    for (const token of ['--sd-cobalt', '--sd-control', '--sd-danger-key', '--sd-key-light', '--sd-blue']) {
      expect(SD + readFileSync(join(ROOT, 'styles/commander-device-materials.css'), 'utf8'), token).toMatch(new RegExp(`${token}:`));
    }
  });

  it('the stylesheet is loaded globally', () => {
    expect(readFileSync(join(ROOT, 'pages/_app.js'), 'utf8')).toContain("import '../styles/commander-satin-primitives.css';");
  });
});

describe('shared dialogs are built from the primitives', () => {
  it('ConfirmModal renders a satin sheet with satin keys and keeps the vendored variant contract', () => {
    const danger = renderToStaticMarkup(h(ConfirmSheet, { title: 'Delete?', message: 'Gone', confirmLabel: 'Delete', cancelLabel: 'Cancel', variant: 'danger', onConfirm() {}, onCancel() {} }));
    expect(danger).toContain('data-satin-dialog="confirm-action"');
    expect(danger).toContain('data-tone="danger"');
    expect(danger).toMatch(/data-variant="secondary"[^>]*>Cancel</);
    expect(danger).toMatch(/data-variant="danger"[^>]*>Delete</);
    expect(danger).not.toMatch(/background:/);
    const info = renderToStaticMarkup(h(ConfirmSheet, { message: 'Go?', confirmLabel: 'OK', cancelLabel: 'No', variant: 'info', onConfirm() {}, onCancel() {} }));
    expect(info).toMatch(/data-variant="primary"[^>]*>OK</);
    expect(resolveVariant({})).toBe('danger');
    expect(resolveVariant({ tone: 'warning' })).toBe('warning');
    expect(resolveVariant({ destructive: true })).toBe('danger');
  });

  it('Commander never imports the vendored inline-coloured ConfirmModal directly', () => {
    const shim = readFileSync(join(ROOT, 'src/components/commander/shared/ConfirmModal.jsx'), 'utf8');
    expect(shim).not.toContain("from '@smarter-poker/commander-shared/components/commander/shared/ConfirmModal'");
  });

  it('the PageHelp sheet and the LoadError retry use SatinButton, not raw bg-* buttons', () => {
    for (const file of ['src/components/commander/shared/PageHelpDialogBody.jsx', 'src/components/commander/shared/LoadError.jsx', 'src/components/commander/shared/ConfirmSheet.jsx']) {
      const src = readFileSync(join(ROOT, file), 'utf8');
      expect(src, file).toContain("from './Satin'");
      expect(src, file).not.toMatch(/<button/);
    }
  });
});
