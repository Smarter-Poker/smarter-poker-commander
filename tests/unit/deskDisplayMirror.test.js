/**
 * Counter Screen mirror (2026-12-13): the two allowlists are the privacy
 * boundary between the staff desk and the customer-facing iPad.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  DESK_SNAPSHOT_KEYS,
  DESK_RESPONSE_KEYS,
  MAX_SIGNATURE_DATA_URL,
  sanitizeDeskSnapshot,
  sanitizeCustomerResponse,
  deskDisplayChannelName,
  createDeskDisplayChannel,
  counterSignatureToWaiverPayload,
  responseMatchesSession,
  generateDeskPairCode,
  normalizeDeskPairCode,
  makeDeskSessionNonce,
} from '../../src/lib/commander/deskDisplayMirror';
import { isValidIdImagePayload } from '@smarter-poker/commander-shared/lib/idscan/ephemeralIdImage.mjs';

const root = path.resolve(__dirname, '../..');
const SECRET_VALUES = {
  id_number: 'D123-4567-8901',
  date_of_birth: '1984-03-09',
  dob: '03/09/1984',
  address: '742 Evergreen Terrace',
  address_line1: '742 Evergreen Terrace',
  city: 'Springfield',
  zip: '62704',
  id_state: 'IL',
  id_expiry: '2030-01-01',
  id_front_path: 'private-ids/12/front-abc.jpg',
  id_back_path: 'private-ids/12/back-abc.jpg',
  id_image_storage_path: 'member-ids/12/abc.jpg',
  front_image: 'data:image/jpeg;base64,AAAA',
  staff_name: 'Casey Cashier',
  staff_pin: '4321',
  cashier_name: 'Casey Cashier',
  other_members: [{ first_name: 'Other', last_name: 'Member', member_number: 'M-999' }],
  drawer_total: 18450.25,
  amount_collected: 500,
  change_due: 300,
  notes: 'VIP whale, watch for chip dumping',
};
const PNG = `data:image/png;base64,${'iVBORw0KGgo'.padEnd(400, 'A')}`;
const JPEG = `data:image/jpeg;base64,${'/9j/4AAQSkZJRg'.padEnd(400, 'A')}`;
const NONCE = 'abcdef0123456789abcdef01';
const KEY = 'k'.repeat(32);

function poisoned(mode) {
  return {
    mode,
    venue_name: 'Club JAQK',
    first_name: 'Jordan',
    last_name: 'Lee',
    email: 'jordan@example.com',
    phone: '(312) 555-0100',
    plan_name: 'Gold',
    plan_price: 200,
    total_due: 200,
    waiver_text: 'House rules apply.',
    member_number: 'M-00042',
    digital_pass_url: 'https://commander.smarter.poker/commander/pass/tok123',
    session_nonce: NONCE,
    ...SECRET_VALUES,
  };
}

describe('desk -> counter allowlist (sanitizeDeskSnapshot)', () => {
  for (const mode of ['idle', 'details', 'waiver', 'selfie', 'review', 'complete']) {
    it(`never lets ID number, DOB, address, ID image paths, staff or money totals cross in ${mode}`, () => {
      const out = sanitizeDeskSnapshot(poisoned(mode));
      expect(Object.keys(out).sort()).toEqual([...DESK_SNAPSHOT_KEYS].sort());
      const wire = JSON.stringify(out);
      for (const [k, v] of Object.entries(SECRET_VALUES)) {
        expect(out).not.toHaveProperty(k);
        const needle = typeof v === 'string' ? v : JSON.stringify(v);
        if (needle.length > 3) expect(wire, k).not.toContain(needle);
      }
      expect(wire).not.toContain('18450');
      expect(wire).not.toContain('M-999');
    });
  }

  it('the idle welcome screen carries the club only, never the player', () => {
    const out = sanitizeDeskSnapshot(poisoned('idle'));
    expect(out.venue_name).toBe('Club JAQK');
    expect(out.first_name).toBe('');
    expect(out.email).toBe('');
    expect(out.phone).toBe('');
    expect(out.total_due).toBeNull();
    expect(out.digital_pass_url).toBeNull();
    expect(out.member_number).toBeNull();
  });

  it('shows the player their own name and contact, and the card only when complete', () => {
    const details = sanitizeDeskSnapshot(poisoned('details'));
    expect(details).toMatchObject({ first_name: 'Jordan', last_name: 'Lee', email: 'jordan@example.com', phone: '(312) 555-0100', total_due: 200 });
    expect(details.digital_pass_url).toBeNull();
    expect(details.member_number).toBeNull();
    const done = sanitizeDeskSnapshot(poisoned('complete'));
    expect(done.digital_pass_url).toBe('https://commander.smarter.poker/commander/pass/tok123');
    expect(done.member_number).toBe('M-00042');
  });

  it('a DOB or ID number smuggled into an allowed field is refused by shape', () => {
    const out = sanitizeDeskSnapshot({ mode: 'details', email: '1984-03-09', phone: 'DOB 1984-03-09' });
    expect(out.email).toBe('');
    expect(out.phone).toBe('');
  });

  it('only safe https links: no private storage paths, data URLs, javascript: or other hosts', () => {
    const bad = [
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      'https://kuklfnapbkmacvwxktbh.supabase.co/storage/v1/object/sign/member-ids/12/front.jpg?token=x',
      'https://kuklfnapbkmacvwxktbh.supabase.co/storage/v1/object/authenticated/member-ids/12/front.jpg',
      'private-ids/12/front-abc.jpg',
      '//evil.example/pass',
      'http://commander.smarter.poker/commander/pass/x',
      'https://evil.example/commander/pass/x',
    ];
    for (const url of bad) {
      const out = sanitizeDeskSnapshot({ mode: 'complete', digital_pass_url: url, club_logo_url: url });
      expect(out.digital_pass_url, url).toBeNull();
      expect(out.club_logo_url, url).toBeNull();
    }
    expect(sanitizeDeskSnapshot({ mode: 'idle', club_logo_url: 'https://kuklfnapbkmacvwxktbh.supabase.co/storage/v1/object/public/logos/1.png' }).club_logo_url)
      .toContain('/object/public/logos/1.png');
  });
});

describe('counter -> desk allowlist (sanitizeCustomerResponse)', () => {
  it('drops unknown types instead of coercing them', () => {
    expect(sanitizeCustomerResponse({ type: 'set_member', id_number: 'X' })).toBeNull();
    expect(sanitizeCustomerResponse(null)).toBeNull();
  });

  it('keeps only allowlisted keys and drops anything else the iPad sends', () => {
    const out = sanitizeCustomerResponse({ type: 'details_confirmed', session_nonce: NONCE, id_number: 'D1', date_of_birth: '1984-01-01', address: 'x', member_id: 'uuid' });
    expect(Object.keys(out).sort()).toEqual([...DESK_RESPONSE_KEYS].sort());
    expect(JSON.stringify(out)).not.toContain('1984');
  });

  it('a flagged correction carries only known field names and a short note', () => {
    const out = sanitizeCustomerResponse({ type: 'details_flagged', flagged_fields: ['last_name', 'date_of_birth', 'id_number', 'email'], correction_note: 'x'.repeat(500) });
    expect(out.flagged_fields).toEqual(['last_name', 'email']);
    expect(out.correction_note.length).toBe(200);
    expect(sanitizeCustomerResponse({ type: 'details_flagged', flagged_fields: ['dob'] })).toBeNull();
  });

  it('a signature must be an accepted PNG data URL under the size cap', () => {
    expect(sanitizeCustomerResponse({ type: 'waiver_signed', waiver_accepted: true, waiver_signature: PNG })?.waiver_signature).toBe(PNG);
    expect(sanitizeCustomerResponse({ type: 'waiver_signed', waiver_accepted: false, waiver_signature: PNG })).toBeNull();
    expect(sanitizeCustomerResponse({ type: 'waiver_signed', waiver_accepted: true, waiver_signature: JPEG })).toBeNull();
    expect(sanitizeCustomerResponse({ type: 'waiver_signed', waiver_accepted: true, waiver_signature: 'https://evil/x.png' })).toBeNull();
    const huge = `data:image/png;base64,${'A'.repeat(MAX_SIGNATURE_DATA_URL)}`;
    expect(sanitizeCustomerResponse({ type: 'waiver_signed', waiver_accepted: true, waiver_signature: huge })).toBeNull();
  });

  it('a selfie must be a JPEG data URL', () => {
    expect(sanitizeCustomerResponse({ type: 'selfie_captured', selfie_photo: JPEG })?.selfie_photo).toBe(JPEG);
    expect(sanitizeCustomerResponse({ type: 'selfie_captured', selfie_photo: PNG })).toBeNull();
    expect(sanitizeCustomerResponse({ type: 'selfie_captured', selfie_photo: '<svg onload=alert(1)>' })).toBeNull();
  });

  it('replies for an earlier player are ignored by the desk', () => {
    const r = sanitizeCustomerResponse({ type: 'details_confirmed', session_nonce: NONCE });
    expect(responseMatchesSession(r, NONCE)).toBe(true);
    expect(responseMatchesSession(r, makeDeskSessionNonce())).toBe(false);
    expect(responseMatchesSession(sanitizeCustomerResponse({ type: 'hello' }), NONCE)).toBe(true);
  });
});

describe('pairing topic', () => {
  it('needs the server-issued channel key; a pair code alone names no channel', () => {
    const code = generateDeskPairCode();
    expect(normalizeDeskPairCode(code.toLowerCase())).toBe(code);
    expect(deskDisplayChannelName(12, code)).toBeNull();
    expect(deskDisplayChannelName(12, KEY)).toBe(`commander-desk-display-12-${KEY}`);
    expect(deskDisplayChannelName('abc', KEY)).toBeNull();
    expect(() => createDeskDisplayChannel({ venueId: 12, channelKey: code })).toThrow();
  });
});

/** A tiny in-memory stand-in for Supabase Realtime broadcast (self: false). */
function fakeRealtimeBus() {
  const subs = [];
  return {
    channel(name) {
      const handlers = {};
      const ch = {
        on(_type, { event }, cb) { handlers[event] = cb; return ch; },
        subscribe(cb) { subs.push({ name, handlers, ch }); cb?.('SUBSCRIBED'); return ch; },
        send({ event, payload }) {
          for (const s of subs) if (s.name === name && s.ch !== ch) s.handlers[event]?.({ payload });
          return Promise.resolve('ok');
        },
        unsubscribe() {},
      };
      return ch;
    },
    removeChannel(ch) { const i = subs.findIndex((s) => s.ch === ch); if (i >= 0) subs.splice(i, 1); },
    raw(name, event, payload) { for (const s of subs) if (s.name === name) s.handlers[event]?.({ payload }); },
  };
}

describe('signature round trip over the channel', () => {
  it('desk snapshot reaches the iPad sanitized, and the iPad signature comes back as the desk waiver payload', () => {
    const bus = fakeRealtimeBus();
    const deskInbox = [];
    const padInbox = [];
    const desk = createDeskDisplayChannel({ venueId: 12, channelKey: KEY, supabase: bus, onMessage: (m) => deskInbox.push(m) });
    const pad = createDeskDisplayChannel({ venueId: 12, channelKey: KEY, supabase: bus, onMessage: (m) => padInbox.push(m) });

    desk.sendSnapshot({ ...poisoned('waiver'), waiver_version: 'v3' });
    expect(padInbox).toHaveLength(1);
    expect(padInbox[0].payload.mode).toBe('waiver');
    expect(JSON.stringify(padInbox[0])).not.toContain('1984-03-09');
    expect(JSON.stringify(padInbox[0])).not.toContain('private-ids');

    pad.sendCustomerResponse({ type: 'waiver_signed', waiver_accepted: true, waiver_version: 'v3', waiver_signature: PNG, session_nonce: NONCE, id_number: 'D1' });
    expect(deskInbox).toHaveLength(1);
    const reply = deskInbox[0].payload;
    expect(reply).not.toHaveProperty('id_number');
    expect(responseMatchesSession(reply, NONCE)).toBe(true);
    const waiver = counterSignatureToWaiverPayload(reply, 'v3');
    expect(waiver).toEqual({ data: PNG, contentType: 'image/png' });
    // The very check Add Member applies to its own pad's signature.
    expect(isValidIdImagePayload(waiver)).toBe(true);
    // A signature for an older waiver version is not accepted.
    expect(counterSignatureToWaiverPayload(reply, 'v4')).toBeNull();

    desk.close();
    pad.close();
  });

  it('a raw realtime frame that skips send() is still sanitized on receive', () => {
    const bus = fakeRealtimeBus();
    const padInbox = [];
    const pad = createDeskDisplayChannel({ venueId: 12, channelKey: KEY, supabase: bus, onMessage: (m) => padInbox.push(m) });
    bus.raw(pad.channelName, 'desk_snapshot', { msgId: 'm1', event: 'desk_snapshot', payload: poisoned('details') });
    bus.raw(pad.channelName, 'customer_response', { msgId: 'm2', event: 'customer_response', payload: { type: 'evil' } });
    expect(padInbox).toHaveLength(1);
    const wire = JSON.stringify(padInbox[0]);
    for (const v of ['D123-4567-8901', '1984-03-09', 'Evergreen', 'private-ids', 'Casey', '18450']) expect(wire).not.toContain(v);
    bus.raw(pad.channelName, 'desk_snapshot', { msgId: 'm1', event: 'desk_snapshot', payload: poisoned('details') });
    expect(padInbox).toHaveLength(1); // duplicate frame ignored
    pad.close();
  });
});

describe('wiring', () => {
  it('Add Member stores a counter signature exactly where its own pad does', () => {
    const src = fs.readFileSync(path.join(root, 'src/components/commander/members/AddMemberModal.jsx'), 'utf8');
    expect(src).toContain('counterSignatureToWaiverPayload(r, deskWaiverVersionRef.current)');
    expect(src).toMatch(/pendingWaiverSigRef\.current = sig;\s*setWaiverHasInk\(false\);\s*setWaiverAccepted\(true\);\s*setWaiverCapturedInMemory\(true\);/);
    expect(src).toContain("setForm((prev) => ({ ...prev, photo_url: r.selfie_photo }))");
    // With no iPad paired nothing is sent.
    expect(src).toContain('if (isOpen && deskLink.paired) deskPublish(deskSnapshot);');
  });

  it('the snapshot Add Member builds never names an ID, DOB, address or image field', () => {
    const src = fs.readFileSync(path.join(root, 'src/components/commander/members/AddMemberModal.jsx'), 'utf8');
    const start = src.indexOf('const deskSnapshot = useMemo(');
    const block = src.slice(start, src.indexOf('const deskPublish', start));
    expect(start).toBeGreaterThan(0);
    for (const k of ['id_number', 'date_of_birth', 'address', 'id_state', 'id_expiry', 'idImages', 'staffPin', 'amountCollected', 'changeDue']) {
      expect(block, k).not.toContain(k);
    }
  });

  it('the mirror has no localStorage transport (no player data left on the desk PC)', () => {
    const src = fs.readFileSync(path.join(root, 'src/lib/commander/deskDisplayMirror.js'), 'utf8');
    expect(src).not.toMatch(/localStorage\.setItem/);
  });
});
