import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';

function files(path) {
  return readdirSync(path, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? files(join(path, entry.name)) : /\.[jt]sx?$/.test(entry.name) ? [join(path, entry.name)] : []);
}

describe('Commander owns its Prelude provider boundary', () => {
  it('has no active legacy credential, SDK, REST, or shared sender fallback in application code', () => {
    for (const file of [...files('pages'), ...files('src')]) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(/@smarter-poker\/commander-shared\/lib\/commander\/(twilio|notifications)/);
      expect(source, file).not.toMatch(/\bTWILIO_[A-Z_]+\b|api\.twilio\.com|(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]twilio['"]|from\s*['"][^'"]*\/twilio['"]/);
    }
    expect(existsSync('src/lib/commander/twilio.js')).toBe(false);
    expect(JSON.parse(readFileSync('package.json', 'utf8')).dependencies.twilio).toBeUndefined();
    // Other products still own the vendored historical implementation. Commander
    // must never re-enter it through either former local forwarding module.
    expect(readFileSync('src/lib/commander/notifications.js', 'utf8')).not.toContain('@smarter-poker/commander-shared/lib/commander/notifications');
  });
  it('retired callbacks cannot mutate state, and Notify verifies original signed bytes', () => {
    for (const route of ['pages/api/webhooks/twilio/inbound.js', 'pages/api/webhooks/twilio/status.js']) {
      const source = readFileSync(route, 'utf8');
      expect(source).toContain('status(410)');
      expect(source).not.toMatch(/\.from\(|\.rpc\(|fetch\(/);
    }
    expect(readFileSync('pages/api/webhooks/prelude/notify.js', 'utf8')).toContain('bodyParser: false');
    expect(readFileSync('src/lib/commander/preludeWebhook.js', 'utf8')).toContain('RSA_PSS_SALTLEN_AUTO');
  });
});
