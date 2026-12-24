/**
 * Lets the import/named rule in eslint.undef.config.mjs follow the vendored
 * shared package, whose `exports` map the stock resolver does not read. Every
 * other path goes to the stock resolver.
 */
const fs = require('fs');
const path = require('path');
const node = require('eslint-import-resolver-node');

const SHARED = '@smarter-poker/commander-shared/';
const ROOT = path.join(__dirname, '../../vendor/commander-shared/src');
const EXTENSIONS = ['.js', '.jsx', '.mjs'];

exports.interfaceVersion = 2;
exports.resolve = (source, file, config) => {
  if (!source.startsWith(SHARED)) return node.resolve(source, file, { extensions: EXTENSIONS, ...config });
  const base = path.join(ROOT, source.slice(SHARED.length));
  const hit = ['', ...EXTENSIONS].map((ext) => base + ext).find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
  return hit ? { found: true, path: hit } : { found: false };
};
