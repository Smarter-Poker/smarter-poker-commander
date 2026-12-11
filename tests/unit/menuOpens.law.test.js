/**
 * LAW: the menu's rows only use things the layout file actually has.
 *
 * 2026-12-07: an "essentials" row was written as <ClubNavItem> in the vendored
 * layout, which builds its menu from plain buttons and never imported that
 * component. It passed lint, tests and the build, and white-screened every
 * staff page when the menu was opened (live for about fifty minutes).
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import ts from 'typescript';

// Resolve actual JSX bindings, including destructured state/props. Looking for
// "const Name" in source text misses valid bindings and accepts comments or a
// declaration in a different scope as proof that a menu component exists.
function undeclaredJsxTags(source) {
  const filename = '/commander-menu.jsx';
  const options = { allowJs: true, noLib: true, noResolve: true, jsx: ts.JsxEmit.Preserve };
  const sourceFile = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX);
  const program = ts.createProgram([filename], options, {
    ...ts.createCompilerHost(options),
    getSourceFile: (name) => name === filename ? sourceFile : undefined,
    fileExists: (name) => name === filename,
    readFile: (name) => name === filename ? source : undefined,
  });
  const checker = program.getTypeChecker();
  const missing = new Set();
  const visit = (node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      let tag = node.tagName;
      while (ts.isPropertyAccessExpression(tag)) tag = tag.expression;
      if (ts.isIdentifier(tag) && /^[A-Z]/.test(tag.text) && !checker.getSymbolAtLocation(tag)) {
        missing.add(tag.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...missing];
}

describe('menu opens law', () => {
  const layout = fs.readFileSync('vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx', 'utf8');

  it('every capitalised JSX tag in the layout is imported or declared there', () => {
    expect(undeclaredJsxTags(layout)).toEqual([]);
  });

  it('recognizes imported, state-destructured and prop-destructured components', () => {
    expect(undeclaredJsxTags(`
      import { Crown as UpgradeIcon } from 'lucide-react';
      function Menu({ Action }) {
        const [Dialog] = useState(() => lazy(() => import('./UpgradePlanDialog')));
        return <><UpgradeIcon /><Dialog /><Action /></>;
      }
    `)).toEqual([]);
  });

  it('rejects an undeclared menu component even when its name appears in text', () => {
    expect(undeclaredJsxTags(`
      // const ClubNavItem = () => null;
      const example = 'function ClubNavItem() {}';
      function Menu() { return <ClubNavItem />; }
    `)).toEqual(['ClubNavItem']);
  });

  it('does not accept a component binding from a different function scope', () => {
    expect(undeclaredJsxTags(`
      function OtherMenu() { const [Dialog] = useState(null); return <Dialog />; }
      function Menu() { return <Dialog />; }
    `)).toEqual(['Dialog']);
  });

  it('the blocking lint gate checks JSX tags too', () => {
    const config = fs.readFileSync('eslint.undef.config.mjs', 'utf8');
    expect(config).toMatch(/'react\/jsx-no-undef': 'error'/);
  });
});
