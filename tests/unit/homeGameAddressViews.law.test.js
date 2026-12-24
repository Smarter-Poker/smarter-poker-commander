/**
 * LAW (2026-12-18): nothing sends a home game's exact location without
 * recording who was sent it. Hosts read that record as "Who Has Seen The
 * Address"; a route that skips it makes the list silently wrong.
 *
 * Read from the syntax tree of every file in pages/, src/ and the vendored
 * package. In the function that does it:
 *   1. each query that returns address, location_notes or notes_for_attendees
 *      of commander_home_games (named, `*`, a bare .select(), or embedded in
 *      another table's select) needs its own awaited noteHomeGameAddressViews;
 *   2. so does text that has one of those fields written into it (a message);
 *   3. a select this test cannot read fails: name its columns in a constant;
 *   4. only the helper calls the database function.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { HOME_GAME_LOCATION_FIELDS } from '../../src/lib/commander/homeGameLocation';
import { ADDRESS_VIEW_SOURCES } from '../../src/lib/commander/homeGameAddressViews';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const HELPER = 'src/lib/commander/homeGameAddressViews.js';
const TABLE = 'commander_home_games';
const FIELD = new RegExp(`\\b(${HOME_GAME_LOCATION_FIELDS.join('|')})\\b`);

function walk(node, visit) { visit(node); ts.forEachChild(node, (child) => walk(child, visit)); }
const parse = (source, file) => ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.JS);
const isText = (node) => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
const calls = (node, name) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === name;

/** The columns a select names, or null when they cannot be read. */
function columnsOf(arg, tree, file) {
  if (!arg) return '*';
  if (isText(arg)) return arg.text;
  if (!ts.isIdentifier(arg)) return null;
  let found = null;
  let from = null;
  walk(tree, (n) => {
    if (ts.isVariableDeclaration(n) && n.name.getText() === arg.text && n.initializer && isText(n.initializer)) found = n.initializer.text;
    if (ts.isImportSpecifier(n) && n.name.text === arg.text) from = n.parent.parent.parent.moduleSpecifier.text;
  });
  if (found !== null || !from || !from.startsWith('.')) return found;
  const target = [from, `${from}.js`].map((p) => resolve(ROOT, dirname(file), p)).find((p) => existsSync(p));
  return target ? columnsOf(arg, parse(readFileSync(target, 'utf8'), target), target) : null;
}

/** Does a select on `table` return a home game's location? */
function returnsLocation(table, columns) {
  let embedded = '';
  let own = '';
  const stack = [];
  let word = '';
  for (const ch of columns) {
    if (ch === '(') { stack.push(word.includes(TABLE)); word = ''; continue; }
    if (ch === ')') { stack.pop(); word = ''; continue; }
    word = ch === ',' ? '' : word + ch;
    if (!stack.length) own += ch;
    else if (stack.at(-1)) embedded += ch;
  }
  const reads = (text) => text.includes('*') || FIELD.test(text);
  return reads(embedded) || (table === TABLE && reads(own));
}

/** The outermost named function (a route's handler, getEvent, ...) around a node. */
function ownerOf(node) {
  let owner = null;
  for (let n = node.parent; n; n = n.parent) if (ts.isFunctionLike(n)) owner = n;
  return owner;
}

export function unrecordedLocations(source, file) {
  if (file === HELPER || !/commander_home_games|hg_note_address_view|address|location_notes|notes_for_attendees/.test(source)) return [];
  const tree = parse(source, file);
  const problems = [];
  const sent = new Map();
  const noted = new Map();
  const add = (map, node) => map.set(ownerOf(node), (map.get(ownerOf(node)) || 0) + 1);
  const at = (node) => `${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const readsGames = source.includes(TABLE);

  walk(tree, (node) => {
    if (calls(node, 'rpc') && node.arguments[0]?.text === 'hg_note_address_view') problems.push(`${at(node)} calls hg_note_address_view outside ${HELPER}`);
    if (ts.isCallExpression(node) && node.expression.getText() === 'noteHomeGameAddressViews') {
      const named = node.arguments[1]?.getText().match(/source:\s*'(\w+)'/)?.[1];
      if (!ts.isAwaitExpression(node.parent)) problems.push(`${at(node)} does not await the record`);
      else if (!ADDRESS_VIEW_SOURCES.includes(named)) problems.push(`${at(node)} has no known source`);
      else add(noted, node);
    }
    if (calls(node, 'select')) {
      let link = node.expression.expression;
      while (link && !calls(link, 'from')) link = link.expression;
      const table = link?.arguments[0]?.text;
      if (!link || node.arguments[1]?.getText().includes('head: true')) return;
      const columns = columnsOf(node.arguments[0], tree, file);
      if (columns === null) {
        if (table === TABLE || node.arguments[0].getText().includes(TABLE)) problems.push(`${at(node)} selects columns this test cannot read`);
      } else if (returnsLocation(table, columns)) add(sent, node);
    }
    if (readsGames && ts.isTemplateSpan(node) && ts.isPropertyAccessExpression(node.expression)
        && HOME_GAME_LOCATION_FIELDS.includes(node.expression.name.text)) add(sent, node);
    if (readsGames && ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken
        && [node.left, node.right].some((side) => ts.isPropertyAccessExpression(side) && HOME_GAME_LOCATION_FIELDS.includes(side.name.text))) add(sent, node);
  });
  for (const [owner, count] of sent) {
    if ((noted.get(owner) || 0) < count) problems.push(`${owner ? at(owner) : file} sends a home game's location ${count} time(s) and records ${noted.get(owner) || 0}`);
  }
  return problems;
}

function sourceFiles(dir, out = []) {
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(path, out);
    else if (/\.(js|jsx|mjs|cjs|ts|tsx)$/.test(entry.name)) out.push(path);
  }
  return out;
}

describe('every home game location sent is recorded', () => {
  it('in every route and library', () => {
    const files = ['pages', 'src', 'vendor/commander-shared/src'].flatMap((dir) => sourceFiles(dir));
    expect(files.length).toBeGreaterThan(300);
    expect(files.flatMap((file) => unrecordedLocations(readFileSync(join(ROOT, file), 'utf8'), relative('', file)))).toEqual([]);
  }, 60000);

  // Removing any one record from a real route must turn the law red.
  it.each([
    ['pages/api/home-games/events/index.js', 2], ['pages/api/home-games/events/[id].js', 4],
    ['pages/api/home-games/approve-rsvp.js', 1], ['pages/api/home-games/rsvps/[id].js', 2],
  ])('%s: each of its %i records is needed', (file, count) => {
    const source = readFileSync(join(ROOT, file), 'utf8');
    const parts = source.split('await noteHomeGameAddressViews(');
    expect(parts).toHaveLength(count + 1);
    for (let i = 1; i <= count; i += 1) {
      const without = parts.slice(0, i).join('await noteHomeGameAddressViews(') + 'await other(' + parts.slice(i).join('await noteHomeGameAddressViews(');
      expect(unrecordedLocations(without, file)).toHaveLength(1);
    }
  });
});

describe('the law itself', () => {
  const route = (body) => unrecordedLocations(`export default async function handler(req, res) { ${body} }`, 'pages/api/x.js');
  const note = "await noteHomeGameAddressViews(db, { viewerId: user.id, games: g, source: 'route' });";
  const from = (select) => `const g = await db.from('${TABLE}')${select}.maybeSingle();`;
  it.each([
    ['a named field', from(".select('id, address')")],
    ['every column', from(".select('*, profiles(id)')")],
    ['a bare select after a write', from('.update({ status }).select()')],
    ['a game embedded in another table', `const r = await db.from('commander_home_rsvps').select('id, ${TABLE}:game_id (id, location_notes)');`],
    ['an address written into a message', `const t = '${TABLE}'; send(\`Come to \${event.address}\`);`],
    ['columns it cannot read', from('.select(buildColumns())')],
    ['a record that is not awaited', from(".select('address')") + note.replace('await ', '')],
    ['an unknown source', from(".select('address')") + note.replace("'route'", "'email'")],
    ['a direct call to the database function', "await db.rpc('hg_note_address_view', {});"],
  ])('refuses %s', (_name, body) => { expect(route(body).length).toBeGreaterThan(0); });
  it.each([
    ['a recorded read', from(".select('address')") + note],
    ['columns with no location', from(".select('id, address_visible_to, neighborhood')")],
    ['another table in full, with a game title', `const r = await db.from('commander_home_rsvps').select('*, ${TABLE}(id, title)');`],
    ['a count', `const c = await db.from('${TABLE}').select('*', { count: 'exact', head: true });`],
  ])('accepts %s', (_name, body) => { expect(route(body)).toEqual([]); });
});
