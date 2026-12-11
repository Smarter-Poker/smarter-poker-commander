/**
 * The production Content-Security-Policy allows no inline script and no eval
 * (2026-12-10, OWASP ZAP medium "CSP: script-src unsafe-inline / unsafe-eval").
 *
 * Every Commander page used to be served with
 *   script-src 'self' 'unsafe-inline' 'unsafe-eval' ...
 * so the policy stopped nothing an injected <script> or onerror= could do.
 * The webpack Pages Router build emits no inline executable script, React and
 * Next use no eval in production, and no Commander source needs either, so
 * both keywords are gone outside `next dev`. This pins that, and pins the
 * source facts the removal stands on, so a future inline handler or eval is
 * caught here rather than by a blank page.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const CONFIG_PATH = join(ROOT, 'next.config.js');

function directives(csp) {
  const map = new Map();
  for (const part of String(csp || '').split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) map.set(name.toLowerCase(), values);
  }
  return map;
}

async function pagePolicies(nodeEnv) {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = nodeEnv;
  try {
    delete require.cache[require.resolve(CONFIG_PATH)];
    const config = require(CONFIG_PATH);
    const rules = await config.headers();
    return rules
      .filter((r) => r.source.startsWith('/commander'))
      .map((r) => ({ source: r.source, csp: r.headers.find((h) => h.key === 'Content-Security-Policy')?.value }));
  } finally {
    process.env.NODE_ENV = previous;
    delete require.cache[require.resolve(CONFIG_PATH)];
  }
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(js|jsx|ts|tsx|mjs)$/.test(name) && !/\.test\./.test(name)) out.push(full);
  }
  return out;
}

describe('Commander script-src allows no inline script and no eval in production', () => {
  afterEach(() => {
    delete require.cache[require.resolve(CONFIG_PATH)];
  });

  it('every page policy drops unsafe-inline and unsafe-eval, keeps wasm, and blocks handler attributes', async () => {
    const policies = await pagePolicies('production');
    expect(policies.length).toBeGreaterThan(0);
    for (const { source, csp } of policies) {
      const d = directives(csp);
      const scriptSrc = d.get('script-src') || [];
      expect(scriptSrc, source).toContain("'self'");
      expect(scriptSrc, source).not.toContain("'unsafe-inline'");
      expect(scriptSrc, source).not.toContain("'unsafe-eval'");
      expect(scriptSrc, source).toContain("'wasm-unsafe-eval'");
      expect(scriptSrc, source).toContain('https://js.stripe.com');
      expect(d.get('script-src-attr'), source).toEqual(["'none'"]);
      expect(d.get('object-src'), source).toEqual(["'none'"]);
    }
  });

  it('next dev keeps the keywords React Refresh needs (never a deployment)', async () => {
    const policies = await pagePolicies('development');
    const scriptSrc = directives(policies[0].csp).get('script-src');
    expect(scriptSrc).toContain("'unsafe-eval'");
    expect(scriptSrc).toContain("'unsafe-inline'");
  });

  it('the production build stays on webpack (Turbopack emits an inline chunk bootstrap)', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.scripts.build).toMatch(/next build --webpack/);
  });

  it('no browser source uses eval, new Function, an inline handler attribute or an executable inline script', () => {
    const files = ['pages', 'src', join('vendor', 'commander-shared', 'src')]
      .flatMap((d) => walk(join(ROOT, d)))
      // Server code never renders into a page: API routes, and the probe that
      // parses served HTML with a /<script[^>]+src=/ regex.
      .filter((f) => !f.includes(join('pages', 'api')) && !f.includes(join('lib', 'probe')));
    const offenders = [];
    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      if (/\bnew Function\s*\(|(^|[^.\w])eval\s*\(/.test(code)) offenders.push(`${file}: eval`);
      if (/<[a-z]+[^>]*\son(load|error|click|afterprint|beforeprint)\s*=\s*["']/i.test(code)) {
        offenders.push(`${file}: inline handler attribute`);
      }
      const inlineScripts = code.match(/<script(?![^>]*\bsrc=)(?![^>]*application\/(ld\+)?json)[^>]*>/gi) || [];
      if (inlineScripts.length) offenders.push(`${file}: inline <script>`);
    }
    expect(offenders).toEqual([]);
  });
});
