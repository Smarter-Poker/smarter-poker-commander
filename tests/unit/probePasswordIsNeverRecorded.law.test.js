/**
 * THE PROBE'S PASSWORD NEVER ENTERS A PAGE, AND A SIGNED-IN RUN IS NEVER
 * RECORDED (2026-12-22).
 *
 * This repository is public, so anyone signed in to GitHub can download its
 * Actions artifacts. login-bridge.spec.ts typed the real PROBE_PASSWORD into
 * the live login form with tracing and video on, and every failure uploaded
 * test-results/. A Playwright trace keeps each fill() value and each request
 * body and header in plain text, and a failed fill() prints its value.
 * GitHub masks secrets in logs, never inside an artifact.
 *
 * So: the password goes from Node to Supabase Auth only, and a run that holds
 * the credentials records no trace and no video. Changelog:
 * docs/changelog/2026-12-22-the-probe-password-is-never-recorded.md
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

const ROOT = join(__dirname, '..', '..');
const E2E = join(ROOT, 'tests', 'e2e');
const files = readdirSync(E2E).filter((name) => /\.(ts|js|mjs)$/.test(name));
const read = (name) => readFileSync(join(E2E, name), 'utf8');
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
const HOLDS_CREDENTIALS = /PLAYWRIGHT_TEST_PASSWORD|probeSession/;

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

async function recordingWith(password) {
  vi.stubEnv('PLAYWRIGHT_TEST_PASSWORD', password);
  vi.resetModules();
  const { default: config } = await import('../../playwright.config.ts');
  return config;
}

describe("the probe's password is never recorded", () => {
  it('a run holding the credentials records no trace and no video, in any browser', async () => {
    const config = await recordingWith('set');
    expect(config.use.trace).toBe('off');
    expect(config.use.video).toBe('off');
    for (const project of config.projects) {
      expect(project.use.trace, project.name).toBeUndefined();
      expect(project.use.video, project.name).toBeUndefined();
    }
  });

  it('a run without credentials keeps its failure recordings', async () => {
    const config = await recordingWith('');
    expect(config.use.trace).toBe('retain-on-failure');
    expect(config.use.video).toBe('retain-on-failure');
  });

  it('no browser file types, evaluates or routes the password', () => {
    for (const name of files) {
      const text = code(read(name));
      expect(text, name).not.toMatch(/(?:\.fill|\.type|\.pressSequentially|insertText|evaluate)\([^;]*\bPASSWORD\b/);
      // The only place the secret may be used is a request body built in Node.
      for (const line of text.split('\n').filter((l) => /\bPASSWORD\b/.test(l) && !/PROBE_PASSWORD secrets|PLAYWRIGHT_TEST_PASSWORD/.test(l))) {
        expect(line, `${name}: ${line.trim()}`).toMatch(/JSON\.stringify\(\{ email: EMAIL, password: PASSWORD \}\)|HAVE_PROBE_SECRETS = |!PASSWORD\)/);
      }
    }
  });

  it('no signed-in spec turns recording back on', () => {
    const signedIn = files.filter((name) => HOLDS_CREDENTIALS.test(read(name)));
    expect(signedIn.length).toBeGreaterThan(4);
    for (const name of signedIn) {
      expect(code(read(name)), name).not.toMatch(/(?:trace|video):\s*(?!'off')['"{]|tracing\.start|recordVideo|recordHar/);
    }
  });

  it('no workflow turns recording back on from the command line', () => {
    const dir = join(ROOT, '.github', 'workflows');
    for (const name of readdirSync(dir)) {
      const text = readFileSync(join(dir, name), 'utf8');
      if (/PROBE_PASSWORD/.test(text)) expect(text, name).not.toMatch(/playwright test[^\n]*--(?:trace|video)|PWDEBUG|DEBUG: *['"]?pw/);
    }
  });

  it('the password form is still exercised end to end', () => {
    const spec = read('login-bridge.spec.ts');
    expect(spec).toMatch(/fill\(TYPED_IN_FORM\)/);
    expect(spec).toMatch(/answerPasswordFormFromNode\(page\)/);
    expect(spec).toMatch(/toMatchObject\(\{ email: EMAIL, password: TYPED_IN_FORM \}\)/);
  });
});
