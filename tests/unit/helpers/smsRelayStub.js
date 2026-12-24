/**
 * The World Hub commander-sms relay as /api/commander/verify-sms reaches it
 * through the vendored sendSMS (2026-12-19, Twilio restored). Every fetch the
 * route makes is recorded; relay posts are decoded so a test can read the
 * number and the code that was texted. Any other host (an old provider, a
 * direct Twilio call) is recorded in `others` so a test can assert none.
 *
 *   const relay = createRelayStub();
 *   vi.stubGlobal('fetch', vi.fn(relay.fetch));
 */
export const RELAY_URL = 'https://smarter.poker/api/internal/commander-sms';

export function createRelayStub() {
  const stub = {
    texts: [],
    others: [],
    tickets: [],
    /** Override to change the relay's answer: (message) => { status, body }. */
    respond: null,
    reset() {
      stub.texts.length = 0;
      stub.others.length = 0;
      stub.tickets.length = 0;
      stub.respond = null;
    },
    /** The 6-digit code in the last text sent to `to` (or the last text). */
    lastCode(to) {
      const hit = [...stub.texts].reverse().find((t) => !to || t.to === to);
      const m = hit && /\b(\d{6})\b/.exec(hit.body);
      return m ? m[1] : null;
    },
    async fetch(url, init = {}) {
      if (String(url) !== RELAY_URL) {
        stub.others.push({ url: String(url), init });
        return { ok: false, status: 404, json: async () => ({}) };
      }
      const outer = JSON.parse(init.body);
      const message = JSON.parse(outer.payload);
      stub.tickets.push(init.headers?.['X-Relay-Ticket'] || null);
      stub.texts.push(message);
      const answer = stub.respond
        ? stub.respond(message)
        : { status: 200, body: { ok: true, sid: `SM${stub.texts.length}`, messageId: `SM${stub.texts.length}`, status: 'queued' } };
      return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, json: async () => answer.body };
    },
  };
  return stub;
}

/** Environment for the relay transport: no Twilio account, the shared relay secret. */
export function useRelayEnv() {
  process.env.TWILIO_ACCOUNT_SID = '';
  process.env.TWILIO_AUTH_TOKEN = '';
  process.env.TWILIO_PHONE_NUMBER = '';
  process.env.TWILIO_MESSAGING_SERVICE_SID = '';
  process.env.COMMANDER_SMS_RELAY_URL = '';
  process.env.NEXT_PUBLIC_HUB_URL = '';
  process.env.SUPABASE_JWT_SECRET = 'relay-test-secret';
}
