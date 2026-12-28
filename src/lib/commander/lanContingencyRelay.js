// @ts-check
/**
 * Local LAN Contingency Edge Relay - Signed Causal Event Batcher (Phase 3 - Item #20)
 *
 * Enables multi-iPad floor, desk, cage, and TV survival on building Wi-Fi during a
 * multi-hour WAN/fiber outage, followed by tamper-evident cloud replay into
 * `commander_lan_relay_batches`:
 *   - `createLanRelayJournal`: initializes a venue-scoped outage journal
 *   - `appendSignedLanEvent`: stamps monotonic Lamport clock + per-event HMAC-SHA256
 *     and updates batch `manifest_sha256`
 *   - `verifyAndOrderLanBatch`: verifies HMAC-SHA256 `manifest_sha256` in constant
 *     time, deduplicates `idempotency_key`s, sorts causally by
 *     `(lamport_seq, client_ts, event_id)`, and quarantines conflicting seat/state
 *     mutations without halting non-conflicting floor recovery.
 *
 * Rule 0: Zero U+2014 em-dashes anywhere.
 */
import crypto from 'node:crypto';

/**
 * @typedef {object} LanEventInput
 * @property {string} [event_id]
 * @property {string} [idempotency_key]
 * @property {number | string} [lamport_seq]
 * @property {string} [client_ts]
 * @property {string | null} [device_id]
 * @property {string} [event_type]
 * @property {Record<string, any> | null} [payload]
 * @property {string} [event_hmac]
 */

/**
 * @typedef {object} SignedLanEvent
 * @property {string} event_id
 * @property {string} idempotency_key
 * @property {number} lamport_seq
 * @property {string} client_ts
 * @property {string | null} device_id
 * @property {string} event_type
 * @property {Record<string, any>} payload
 * @property {string} event_hmac
 */

/**
 * @typedef {object} LanBatchMeta
 * @property {number | string} venue_id
 * @property {string} batch_id
 * @property {string} relay_node_id
 * @property {string} outage_started_at
 */

/**
 * @typedef {object} LanRelayJournal
 * @property {number} venue_id
 * @property {string} batch_id
 * @property {string} relay_node_id
 * @property {string} outage_started_at
 * @property {number} last_lamport_seq
 * @property {SignedLanEvent[]} events
 * @property {string} manifest_sha256
 */

/**
 * @typedef {object} CreateLanRelayJournalOptions
 * @property {number | string} [venueId]
 * @property {string} [relayNodeId]
 * @property {string | null} [batchId]
 * @property {string} [outageStartedAt]
 * @property {string} [signingSecret]
 */

/**
 * @typedef {object} QuarantinedLanConflict
 * @property {string} [event_id]
 * @property {string} [idempotency_key]
 * @property {number | string} [lamport_seq]
 * @property {string} event_type
 * @property {string} [seat_key]
 * @property {string} [existing_occupant]
 * @property {string} [attempted_occupant]
 * @property {string} reason
 */

/**
 * @typedef {object} VerifyLanBatchOptions
 * @property {Record<string, string | null | undefined>} [initialOccupiedSeats]
 */

export const SUPPORTED_LAN_EVENT_TYPES = Object.freeze([
  'waitlist_join',
  'waitlist_call',
  'waitlist_remove',
  'seat_occupy',
  'seat_vacate',
  'time_pause',
  'time_resume',
  'table_status',
]);

/**
 * @param {any} value
 * @returns {string}
 */
function stableJson(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
}

/**
 * @param {LanEventInput} event
 * @param {string} signingSecret
 * @returns {string}
 */
export function computeLanEventHmac(event, signingSecret) {
  const secret = String(signingSecret || '');
  if (!secret) throw new Error('LAN Relay Signing Secret Is Required');
  const canonical = [
    'LAN-EVT-V1',
    String(event.event_id || ''),
    String(event.idempotency_key || ''),
    String(Number(event.lamport_seq) || 0),
    String(event.client_ts || ''),
    String(event.event_type || ''),
    stableJson(event.payload || {}),
  ].join('|');
  return crypto.createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
}

/**
 * @param {LanBatchMeta} batchMeta
 * @param {ReadonlyArray<LanEventInput>} events
 * @param {string} signingSecret
 * @returns {string}
 */
export function computeLanManifestSha256(batchMeta, events, signingSecret) {
  const secret = String(signingSecret || '');
  if (!secret) throw new Error('LAN Relay Signing Secret Is Required');
  const eventDigests = (Array.isArray(events) ? events : []).map((ev) => ({
    event_id: String(ev.event_id || ''),
    idempotency_key: String(ev.idempotency_key || ''),
    lamport_seq: Number(ev.lamport_seq) || 0,
    client_ts: String(ev.client_ts || ''),
    event_type: String(ev.event_type || ''),
    event_hmac: computeLanEventHmac(ev, secret),
  }));

  const canonicalManifest = stableJson({
    schema: 'commander.lan_relay_batch.v1',
    venue_id: Number(batchMeta.venue_id),
    batch_id: String(batchMeta.batch_id || ''),
    relay_node_id: String(batchMeta.relay_node_id || ''),
    outage_started_at: String(batchMeta.outage_started_at || ''),
    events: eventDigests,
  });

  return crypto.createHmac('sha256', secret).update(canonicalManifest, 'utf8').digest('hex');
}

/**
 * @param {LanEventInput} a
 * @param {LanEventInput} b
 * @returns {number}
 */
function compareCausalEvents(a, b) {
  const seqA = Number(a?.lamport_seq) || 0;
  const seqB = Number(b?.lamport_seq) || 0;
  if (seqA !== seqB) return seqA - seqB;

  const tsA = a?.client_ts ? Date.parse(a.client_ts) : 0;
  const tsB = b?.client_ts ? Date.parse(b.client_ts) : 0;
  const safeTsA = Number.isFinite(tsA) ? tsA : 0;
  const safeTsB = Number.isFinite(tsB) ? tsB : 0;
  if (safeTsA !== safeTsB) return safeTsA - safeTsB;

  const idA = String(a?.event_id || '');
  const idB = String(b?.event_id || '');
  if (idA === idB) return 0;
  return idA < idB ? -1 : 1;
}

/**
 * Create a new local LAN contingency relay journal for a venue outage window.
 *
 * @param {CreateLanRelayJournalOptions} [options]
 * @returns {LanRelayJournal}
 */
export function createLanRelayJournal({
  venueId,
  relayNodeId = 'cage-lan-primary',
  batchId = null,
  outageStartedAt = new Date().toISOString(),
  signingSecret,
} = {}) {
  const parsedVenueId = Number(venueId);
  if (!Number.isInteger(parsedVenueId) || parsedVenueId <= 0) {
    throw new Error('Valid Positive Integer venueId Is Required');
  }
  if (!signingSecret) {
    throw new Error('LAN Relay Signing Secret Is Required');
  }

  const resolvedBatchId = String(
    batchId || `lan_${parsedVenueId}_${crypto.randomBytes(6).toString('hex')}`,
  ).trim();
  const resolvedNodeId = String(relayNodeId || 'cage-lan-primary').trim().slice(0, 64);

  /** @type {LanRelayJournal} */
  const journal = {
    venue_id: parsedVenueId,
    batch_id: resolvedBatchId,
    relay_node_id: resolvedNodeId,
    outage_started_at: outageStartedAt,
    last_lamport_seq: 0,
    events: [],
    manifest_sha256: '',
  };
  journal.manifest_sha256 = computeLanManifestSha256(journal, journal.events, signingSecret);
  return journal;
}

/**
 * Append and HMAC-sign a floor/desk/tablet mutation into the LAN journal.
 *
 * @param {LanRelayJournal} journal
 * @param {LanEventInput} [eventInput]
 * @param {string} [signingSecret]
 * @returns {SignedLanEvent}
 */
export function appendSignedLanEvent(journal, eventInput = {}, signingSecret = '') {
  if (!journal || typeof journal !== 'object') {
    throw new Error('Valid LAN Relay Journal Is Required');
  }
  const eventType = String(eventInput.event_type || '').trim().toLowerCase();
  if (!SUPPORTED_LAN_EVENT_TYPES.includes(eventType)) {
    throw new Error(`Unsupported LAN Event Type: ${eventType}`);
  }

  const incomingSeq = Number(eventInput.lamport_seq);
  const eventLamport = Number.isFinite(incomingSeq) && incomingSeq > 0
    ? Math.trunc(incomingSeq)
    : journal.last_lamport_seq + 1;

  const eventId = String(eventInput.event_id || `evt_${crypto.randomUUID()}`).trim();
  const idempotencyKey = String(eventInput.idempotency_key || eventId).trim();
  const clientTs = eventInput.client_ts && Number.isFinite(Date.parse(eventInput.client_ts))
    ? new Date(Date.parse(eventInput.client_ts)).toISOString()
    : new Date().toISOString();
  const payload = eventInput.payload && typeof eventInput.payload === 'object' && !Array.isArray(eventInput.payload)
    ? { ...eventInput.payload }
    : {};

  const signedEvent = {
    event_id: eventId,
    idempotency_key: idempotencyKey,
    lamport_seq: eventLamport,
    client_ts: clientTs,
    device_id: eventInput.device_id ? String(eventInput.device_id).slice(0, 64) : null,
    event_type: eventType,
    payload,
    event_hmac: '',
  };
  signedEvent.event_hmac = computeLanEventHmac(signedEvent, signingSecret);

  journal.last_lamport_seq = Math.max(journal.last_lamport_seq, eventLamport);
  journal.events.push(signedEvent);
  journal.manifest_sha256 = computeLanManifestSha256(journal, journal.events, signingSecret);

  return signedEvent;
}

/**
 * Export a portable signed batch JSON object for WAN cloud replay.
 *
 * @param {LanRelayJournal} journal
 * @param {string} signingSecret
 */
export function exportSignedLanBatch(journal, signingSecret) {
  const manifest = computeLanManifestSha256(journal, journal.events, signingSecret);
  return {
    venue_id: journal.venue_id,
    batch_id: journal.batch_id,
    relay_node_id: journal.relay_node_id,
    outage_started_at: journal.outage_started_at,
    event_count: journal.events.length,
    events: journal.events.map((e) => ({ ...e })),
    manifest_sha256: manifest,
  };
}

/**
 * @param {unknown} hexA
 * @param {unknown} hexB
 * @returns {boolean}
 */
function timingSafeHexEqual(hexA, hexB) {
  if (typeof hexA !== 'string' || typeof hexB !== 'string') return false;
  const cleanA = hexA.trim().toLowerCase();
  const cleanB = hexB.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanA) || !/^[0-9a-f]{64}$/.test(cleanB)) return false;
  const bufA = Buffer.from(cleanA, 'hex');
  const bufB = Buffer.from(cleanB, 'hex');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verify HMAC-SHA256 `manifest_sha256` & per-event signatures, deduplicate
 * `idempotency_key`s, sort causally by `(lamport_seq, client_ts, event_id)`,
 * and separate seat/state conflicts into `quarantined_conflicts`.
 *
 * @param {Record<string, any> | null | undefined} batch
 * @param {string} signingSecret
 * @param {VerifyLanBatchOptions} [options]
 */
export function verifyAndOrderLanBatch(batch, signingSecret, {
  initialOccupiedSeats = {},
} = {}) {
  if (!batch || typeof batch !== 'object') {
    return { valid: false, code: 'MALFORMED_BATCH', error: 'Batch Payload Must Be An Object' };
  }
  const venueId = Number(batch.venue_id);
  if (!Number.isInteger(venueId) || venueId <= 0) {
    return { valid: false, code: 'INVALID_VENUE_ID', error: 'Valid Positive venue_id Is Required' };
  }
  const batchId = String(batch.batch_id || '').trim();
  const relayNodeId = String(batch.relay_node_id || '').trim();
  const outageStartedAt = String(batch.outage_started_at || '').trim();
  if (!batchId || !relayNodeId || !outageStartedAt || !Number.isFinite(Date.parse(outageStartedAt))) {
    return {
      valid: false,
      code: 'MISSING_BATCH_METADATA',
      error: 'batch_id, relay_node_id, And Valid ISO outage_started_at Are Required',
    };
  }
  if (!Array.isArray(batch.events)) {
    return { valid: false, code: 'INVALID_EVENTS_ARRAY', error: 'events Must Be An Array' };
  }

  let expectedManifest;
  try {
    expectedManifest = computeLanManifestSha256(
      /** @type {LanBatchMeta} */ (batch),
      batch.events,
      signingSecret,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { valid: false, code: 'SIGNING_KEY_UNAVAILABLE', error: msg || 'Signing Key Unavailable' };
  }

  if (!timingSafeHexEqual(String(batch.manifest_sha256 || ''), expectedManifest)) {
    return {
      valid: false,
      code: 'MANIFEST_HMAC_MISMATCH',
      error: 'LAN Relay Batch Manifest Signature Verification Failed (Tampered Event Or Wrong Signing Key)',
    };
  }

  // Also verify every individual event_hmac when present
  for (let i = 0; i < batch.events.length; i += 1) {
    const ev = batch.events[i];
    if (!ev || typeof ev !== 'object') {
      return { valid: false, code: 'MALFORMED_EVENT', error: `Event At Index ${i} Is Malformed` };
    }
    const expectedEvHmac = computeLanEventHmac(ev, signingSecret);
    if (!timingSafeHexEqual(String(ev.event_hmac || ''), expectedEvHmac)) {
      return {
        valid: false,
        code: 'EVENT_HMAC_MISMATCH',
        error: `Event Signature Verification Failed At Index ${i} (${ev.event_id || 'unknown'})`,
      };
    }
  }

  // Sort all verified events causally BEFORE idempotency deduplication so the earliest causal arrival wins
  const sortedAll = [...batch.events].sort(compareCausalEvents);

  /** @type {Set<string>} */
  const seenIdempotencyKeys = new Set();
  /** @type {Record<string, any>[]} */
  const uniqueCausal = [];
  let duplicatesDropped = 0;

  for (const ev of sortedAll) {
    const idemKey = String(ev.idempotency_key || ev.event_id || '').trim();
    if (seenIdempotencyKeys.has(idemKey)) {
      duplicatesDropped += 1;
      continue;
    }
    seenIdempotencyKeys.add(idemKey);
    uniqueCausal.push(ev);
  }

  // Track seat occupancy state to quarantine conflicting double-seat mutations
  /** @type {Map<string, string>} */
  const seatOwners = new Map();
  for (const [seatKey, occupant] of Object.entries(initialOccupiedSeats || {})) {
    if (occupant) seatOwners.set(String(seatKey), String(occupant));
  }

  /** @type {Record<string, any>[]} */
  const applicableEvents = [];
  /** @type {QuarantinedLanConflict[]} */
  const quarantinedConflicts = [];

  for (const ev of uniqueCausal) {
    const type = String(ev.event_type || '').toLowerCase();
    const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};

    if (!SUPPORTED_LAN_EVENT_TYPES.includes(type)) {
      quarantinedConflicts.push({
        event_id: ev.event_id,
        idempotency_key: ev.idempotency_key,
        lamport_seq: ev.lamport_seq,
        event_type: type,
        reason: 'UNSUPPORTED_EVENT_TYPE',
      });
      continue;
    }

    if (type === 'seat_occupy') {
      const tableNum = Number(p.table_number);
      const seatNum = Number(p.seat_number);
      const occupant = String(p.member_id || p.player_id || p.player_name || '').trim();
      if (!Number.isInteger(tableNum) || tableNum <= 0 || !Number.isInteger(seatNum) || seatNum <= 0 || !occupant) {
        quarantinedConflicts.push({
          event_id: ev.event_id,
          idempotency_key: ev.idempotency_key,
          lamport_seq: ev.lamport_seq,
          event_type: type,
          reason: 'INVALID_SEAT_PAYLOAD',
        });
        continue;
      }
      const seatKey = `${tableNum}:${seatNum}`;
      const existingOccupant = seatOwners.get(seatKey);
      if (existingOccupant && existingOccupant !== occupant) {
        quarantinedConflicts.push({
          event_id: ev.event_id,
          idempotency_key: ev.idempotency_key,
          lamport_seq: ev.lamport_seq,
          event_type: type,
          seat_key: seatKey,
          existing_occupant: existingOccupant,
          attempted_occupant: occupant,
          reason: 'SEAT_ALREADY_OCCUPIED_CONFLICT',
        });
        continue;
      }
      seatOwners.set(seatKey, occupant);
      applicableEvents.push(ev);
      continue;
    }

    if (type === 'seat_vacate') {
      const tableNum = Number(p.table_number);
      const seatNum = Number(p.seat_number);
      if (Number.isInteger(tableNum) && tableNum > 0 && Number.isInteger(seatNum) && seatNum > 0) {
        seatOwners.delete(`${tableNum}:${seatNum}`);
      }
      applicableEvents.push(ev);
      continue;
    }

    applicableEvents.push(ev);
  }

  const eventsDigest = uniqueCausal.map((ev) => ({
    event_id: ev.event_id,
    idempotency_key: ev.idempotency_key,
    lamport_seq: ev.lamport_seq,
    client_ts: ev.client_ts,
    event_type: ev.event_type,
    sha256_prefix: ev.event_hmac.slice(0, 16),
  }));

  return {
    valid: true,
    venue_id: venueId,
    batch_id: batchId,
    relay_node_id: relayNodeId,
    outage_started_at: outageStartedAt,
    manifest_sha256: expectedManifest,
    total_received: batch.events.length,
    duplicates_dropped: duplicatesDropped,
    ordered_events: applicableEvents,
    quarantined_conflicts: quarantinedConflicts,
    events_digest: eventsDigest,
  };
}

export default {
  SUPPORTED_LAN_EVENT_TYPES,
  computeLanEventHmac,
  computeLanManifestSha256,
  createLanRelayJournal,
  appendSignedLanEvent,
  exportSignedLanBatch,
  verifyAndOrderLanBatch,
};
