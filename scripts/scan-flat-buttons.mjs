#!/usr/bin/env node
/**
 * Flat-button census for Commander staff pages (Lane B, 2026-12-11).
 *
 * The Members satin depth (#347, #356) was painted over pages by broad CSS,
 * so every page that authors its own Tailwind `bg-*` button relies on a
 * selector somebody remembered to write. The owner kept finding controls that
 * were missed. A raw `<button>` whose own className carries a `bg-*` fill is
 * the pattern that produced them.
 *
 * A violation is a JSX `<button>` under pages/commander/** that paints its
 * own face and carries no approved satin class:
 *   - its className contains an unprefixed `bg-*` token (hover:/active:/
 *     disabled: variants are states, not the face), or
 *   - its inline style object sets `background` / `backgroundColor` to
 *     anything other than none / transparent.
 * A style or class held in a variable is not resolved (a known limit: the
 * census screenshots and the broad CSS still cover those). Use the shared
 * primitives in src/components/commander/shared/Satin.jsx (SatinButton and
 * friends) instead; they carry the raised edge, lower shadow and focus ring
 * by construction.
 *
 * Counts are ratcheted per file in scripts/ci/flat-button-ratchet.json and
 * enforced by tests/unit/satinFlatButtonRatchet.law.test.js.
 *
 *   node scripts/scan-flat-buttons.mjs            # print counts
 *   node scripts/scan-flat-buttons.mjs --json     # baselineByFile JSON
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Classes whose material is supplied by construction, not by a page sweep. */
export const APPROVED_SATIN_CLASSES = [
  'cmd-satin-btn', 'cmd-satin-chip', 'cmd-btn', 'cmd-btn-primary', 'cmd-btn-secondary',
  'cmd-device-key', 'cmd-device-close',
];

const CLEAR_BACKGROUND = /^(none|transparent|inherit|unset|initial)?$/i;

/** True when a style={{ ... }} literal sets a painted background. */
function paintsInlineBackground(attr) {
  const expr = attr.initializer && ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : null;
  if (!expr || !ts.isObjectLiteralExpression(expr)) return false;
  return expr.properties.some((prop) => {
    if (!ts.isPropertyAssignment(prop)) return false;
    const name = prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) ? prop.name.text : '';
    if (name !== 'background' && name !== 'backgroundColor') return false;
    const init = prop.initializer;
    if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) return !CLEAR_BACKGROUND.test(init.text.trim());
    const literals = stringsUnder(init);
    if (literals.length && literals.every((t) => CLEAR_BACKGROUND.test(t.trim()))) return false;
    return true;
  });
}

const FILL = /^bg-(?!transparent$|none$|clip-|origin-|fixed$|local$|scroll$|repeat|no-repeat|cover$|contain$|center$|top$|bottom$|left$|right$|blend-)/;

function walkFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walkFiles(p, out);
    else if (/\.(jsx?|tsx?)$/.test(name)) out.push(p);
  }
  return out;
}

function stringsUnder(node, out = []) {
  if (!node) return out;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) out.push(node.text);
  else if (ts.isTemplateExpression(node)) {
    out.push(node.head.text);
    for (const span of node.templateSpans) { stringsUnder(span.expression, out); out.push(span.literal.text); }
    return out;
  }
  ts.forEachChild(node, (child) => { stringsUnder(child, out); });
  return out;
}

/** Returns [{ line, className }] for every flat raw button in one source. */
export function findFlatButtons(source, fileName = 'file.jsx') {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true,
    fileName.endsWith('.tsx') || fileName.endsWith('.ts') ? ts.ScriptKind.TSX : ts.ScriptKind.JSX);
  const hits = [];
  const visit = (node) => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
      && node.tagName.getText(sf) === 'button') {
      const attrOf = (n) => node.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === n);
      const cls = attrOf('className');
      const style = attrOf('style');
      const text = cls && cls.initializer ? stringsUnder(cls.initializer).join(' ') : '';
      const tokens = text.split(/\s+/).filter(Boolean);
      const approved = tokens.some((t) => APPROVED_SATIN_CLASSES.includes(t));
      const reason = tokens.some((t) => FILL.test(t)) ? 'bg-class' : style && paintsInlineBackground(style) ? 'inline-background' : null;
      if (!approved && reason) {
        hits.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, reason, className: text.trim() });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

/** { 'pages/commander/x.js': count } for every file with at least one hit. */
export function scanFlatButtons(root = ROOT) {
  const counts = {};
  for (const file of walkFiles(join(root, 'pages', 'commander')).sort()) {
    const hits = findFlatButtons(readFileSync(file, 'utf8'), file);
    if (hits.length) counts[relative(root, file).split('\\').join('/')] = hits.length;
  }
  return counts;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const counts = scanFlatButtons();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(counts, null, 2));
  } else {
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    for (const [f, n] of Object.entries(counts)) console.log(String(n).padStart(4), f);
    console.log(`${total} flat raw buttons in ${Object.keys(counts).length} files`);
  }
}
