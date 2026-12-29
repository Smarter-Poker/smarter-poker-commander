// @ts-check
/**
 * Audit Retention Policy, Lawful-Erasure Tombstones & Daily Chain Witness (Round 4 - Item #9)
 *
 * Zero external services, zero hardcoded secrets:
 *  - Defines explicit AUDIT_RETENTION_POLICY (7-year retention, append-only DB
 *    guard, and lawful-erasure tombstone preservation so PII redactions never
 *    break the SHA-256 hash chain or hide why fields were redacted).
 *  - Computes deterministic SHA-256 Merkle + running chain digest over a venue's
 *    daily `commander_audit_chain_anchors` rows.
 *  - Signs & verifies witness receipts via HMAC-SHA256 using the server signing
 *    secret (`COMMANDER_PIN_SESSION_SECRET` / `SUPABASE_JWT_SECRET`), failing
 *    closed if the secret is missing.
 */
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { readAllPages, sortRows } from './pagedRead';

export const AUDIT_WITNESS_SCHEMA = 'commander-audit-witness-v1';

export const AUDIT_RETENTION_POLICY = Object.freeze({
  schema_version: '1.0',
  retention_years: 7,
  retention_days: 2555,
  regulatory_basis: 'FinCEN Title 31 (31 CFR 1010.430) 5-Year Minimum And 7-Year Gaming Operational Audit Retention',
  append_only_enforced: true,
  append_only_trigger: 'zz_ca_audit_append_only',
  chain_trigger: 'commander_audit_logs_zchain',
  erasure_mechanism: 'lawful_erasure_tombstone',
  tombstone_rule: 'PII Fields Redacted Under Lawful Erasure Are Recorded As Lawful Erasure Tombstones Preserving chain_seq, prev_hash, entry_hash, And Tombstone Metadata So Hash Chain Integrity Remains Verifiable.',
});

/**
 * Resolve the server HMAC signing secret from environment variables.
 * Never falls back to a hardcoded string or public key.
 * @param {Record<string, string | undefined>} [env]
 * @returns {string | null}
 */
export function resolveWitnessSigningSecret(env = process.env) {
  const dedicated = typeof env?.COMMANDER_PIN_SESSION_SECRET === 'string'
    ? env.COMMANDER_PIN_SESSION_SECRET.trim()
    : '';
  if (dedicated) return dedicated;
  const jwtSecret = typeof env?.SUPABASE_JWT_SECRET === 'string'
    ? env.SUPABASE_JWT_SECRET.trim()
    : '';
  return jwtSecret || null;
}

/**
 * True when an audit row is a lawful-erasure tombstone record.
 * @param {Record<string, any> | null | undefined} row
 * @returns {boolean}
 */
export function isLawfulErasureTombstone(row) {
  if (!row || typeof row !== 'object') return false;
  const action = String(row.action || '').trim().toLowerCase();
  if (action === 'lawful_erasure_tombstone') return true;
  const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
  if (meta.lawful_erasure_tombstone === true || meta.tombstone === true) return true;
  return String(meta.erasure_type || '').trim().toLowerCase() === 'lawful_erasure_tombstone';
}

/**
 * Summarize lawful-erasure tombstones present in an audit log slice so
 * auditors can distinguish lawful PII redaction from chain tampering.
 * @param {Array<Record<string, any>>} [auditRows]
 */
export function summarizeErasureTombstones(auditRows = []) {
  const rows = Array.isArray(auditRows) ? auditRows : [];
  const entries = [];

  for (const row of rows) {
    if (!isLawfulErasureTombstone(row)) continue;
    const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
    entries.push({
      id: row.id || null,
      chain_seq: row.chain_seq ?? null,
      prev_hash: row.prev_hash ?? row.previous_hash ?? null,
      entry_hash: row.entry_hash ?? null,
      created_at: row.created_at || null,
      target_type: row.target_type || null,
      target_id: row.target_id || null,
      erasure_reason: String(meta.erasure_reason || meta.reason || 'Lawful Erasure Request'),
      redacted_fields: Array.isArray(meta.redacted_fields) ? meta.redacted_fields.map(String) : [],
      chain_preserved: Boolean(row.entry_hash && row.chain_seq != null),
    });
  }

  return {
    count: entries.length,
    sequences: entries.map((e) => e.chain_seq).filter((s) => s !== null && s !== undefined),
    entries,
  };
}

/**
 * @param {any} value
 * @returns {any}
 */
function canonicalize(value) {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((v) => (v === undefined ? null : canonicalize(v)));
  if (typeof value === 'object') {
    /** @type {Record<string, any>} */
    const out = {};
    for (const k of Object.keys(value).sort()) {
      if (value[k] === undefined) continue;
      out[k] = canonicalize(value[k]);
    }
    return out;
  }
  return value;
}

/**
 * @param {unknown} str
 * @returns {string}
 */
function sha256Hex(str) {
  return createHash('sha256').update(String(str), 'utf8').digest('hex');
}

/**
 * @param {Record<string, any> | null | undefined} anchor
 */
function canonicalAnchor(anchor) {
  return {
    id: anchor?.id ?? null,
    venue_key: anchor?.venue_key != null ? Number(anchor.venue_key) : null,
    anchor_date: anchor?.anchor_date ? String(anchor.anchor_date).slice(0, 10) : null,
    head_seq: anchor?.head_seq != null ? Number(anchor.head_seq) : null,
    head_hash: anchor?.head_hash ? String(anchor.head_hash) : null,
    verified: Boolean(anchor?.verified),
    reason: anchor?.reason ? String(anchor.reason) : null,
    anchored_at: anchor?.anchored_at ? String(anchor.anchored_at) : null,
  };
}

/**
 * Deterministic binary SHA-256 Merkle tree root over an ordered array of hex leaf hashes.
 * @param {Array<unknown>} [leafHashes]
 * @returns {string}
 */
export function computeMerkleRoot(leafHashes = []) {
  const leaves = Array.isArray(leafHashes) ? leafHashes.map(String) : [];
  if (leaves.length === 0) return sha256Hex('EMPTY_AUDIT_ANCHOR_SET');
  let level = leaves;
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : left;
      next.push(sha256Hex(`${left}:${right}`));
    }
    level = next;
  }
  return level[0];
}

/**
 * Compute deterministic SHA-256 Merkle root and sequential chain digest over
 * all daily `commander_audit_chain_anchors` rows for a venue.
 * @param {number | string | null | undefined} venueId
 * @param {Array<Record<string, any>>} [anchors]
 */
export function computeAnchorChainDigest(venueId, anchors = []) {
  const numericVenueId = Number(venueId);
  const safeVenueId = Number.isFinite(numericVenueId) ? numericVenueId : 0;
  const list = (Array.isArray(anchors) ? anchors : [])
    .filter((a) => a && typeof a === 'object')
    .map(canonicalAnchor)
    .sort((a, b) => {
      const da = String(a.anchor_date || '');
      const db = String(b.anchor_date || '');
      if (da !== db) return da < db ? -1 : 1;
      return String(a.id ?? '').localeCompare(String(b.id ?? ''));
    });

  let runningDigest = sha256Hex(`WITNESS_GENESIS:${safeVenueId}`);
  const leafHashes = [];

  for (const item of list) {
    const leaf = sha256Hex(JSON.stringify(canonicalize(item)));
    leafHashes.push(leaf);
    runningDigest = sha256Hex(`${runningDigest}|${leaf}`);
  }

  const merkleRoot = computeMerkleRoot(leafHashes);
  const latest = list.length > 0 ? list[list.length - 1] : null;
  const unverifiedDates = list.filter((a) => !a.verified).map((a) => a.anchor_date).filter(Boolean);
  // Fail closed: zero anchors is UNANCHORED (NEVER all_verified: true).
  const allVerified = list.length > 0 && unverifiedDates.length === 0;
  const status = list.length === 0 ? 'unanchored' : (allVerified ? 'verified' : 'broken');

  return {
    venue_id: safeVenueId,
    status,
    anchor_count: list.length,
    first_anchor_date: list.length > 0 ? list[0].anchor_date : null,
    last_anchor_date: latest ? latest.anchor_date : null,
    latest_head_seq: latest ? latest.head_seq : null,
    latest_head_hash: latest ? latest.head_hash : null,
    all_verified: allVerified,
    unverified_dates: unverifiedDates,
    merkle_root: merkleRoot,
    chain_digest: runningDigest,
    anchors: list,
  };
}

/**
 * Build a cryptographically signed daily audit chain witness receipt.
 * Fails closed (throws WITNESS_SECRET_REQUIRED) when `signingSecret` is missing.
 *
 * @param {{
 *   venueId?: number | string | null,
 *   anchors?: Array<Record<string, any>>,
 *   signingSecret?: string | null,
 *   generatedAt?: string | null,
 * }} [params]
 */
export function buildAuditChainWitness({
  venueId,
  anchors = [],
  signingSecret,
  generatedAt = null,
} = {}) {
  const secret = typeof signingSecret === 'string' ? signingSecret.trim() : '';
  if (!secret) {
    const err = /** @type {Error & { code?: string }} */ (new Error('Audit Chain Witness Signing Secret Is Required'));
    err.code = 'WITNESS_SECRET_REQUIRED';
    throw err;
  }

  const digest = computeAnchorChainDigest(venueId, anchors);
  const core = {
    schema_version: AUDIT_WITNESS_SCHEMA,
    venue_id: digest.venue_id,
    status: digest.status,
    generated_at: generatedAt || new Date().toISOString(),
    retention_policy: AUDIT_RETENTION_POLICY,
    anchor_count: digest.anchor_count,
    first_anchor_date: digest.first_anchor_date,
    last_anchor_date: digest.last_anchor_date,
    latest_head_seq: digest.latest_head_seq,
    latest_head_hash: digest.latest_head_hash,
    all_verified: digest.all_verified,
    unverified_dates: digest.unverified_dates,
    merkle_root: digest.merkle_root,
    chain_digest: digest.chain_digest,
    anchors: digest.anchors,
  };

  const payloadSha256 = sha256Hex(JSON.stringify(canonicalize(core)));
  const signature = createHmac('sha256', secret).update(payloadSha256, 'utf8').digest('hex');

  return {
    ...core,
    payload_sha256: payloadSha256,
    signature_algorithm: 'HMAC-SHA256',
    signature,
    signed: true,
  };
}

/**
 * Verify a signed audit chain witness receipt against `signingSecret`.
 * Detects any tampering with anchors, digests, metadata, retention policy,
 * or HMAC signature using constant-time comparison.
 * @param {Record<string, any> | null | undefined} witness
 * @param {string | null | undefined} signingSecret
 */
export function verifyAuditChainWitness(witness, signingSecret) {
  const secret = typeof signingSecret === 'string' ? signingSecret.trim() : '';
  if (!secret) {
    return { valid: false, reason: 'Signing Secret Missing' };
  }
  if (!witness || typeof witness !== 'object' || Array.isArray(witness)) {
    return { valid: false, reason: 'Invalid Witness Payload' };
  }
  if (typeof witness.signature !== 'string' || !/^[0-9a-f]{64}$/i.test(witness.signature)) {
    return { valid: false, reason: 'Malformed Witness Signature' };
  }
  if (typeof witness.payload_sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(witness.payload_sha256)) {
    return { valid: false, reason: 'Malformed Payload Digest' };
  }

  // Recompute Merkle root and running chain digest from anchors
  const recomputedDigest = computeAnchorChainDigest(witness.venue_id, witness.anchors);
  if (recomputedDigest.merkle_root !== witness.merkle_root) {
    return { valid: false, reason: 'Anchor Merkle Root Mismatch' };
  }
  if (recomputedDigest.chain_digest !== witness.chain_digest) {
    return { valid: false, reason: 'Anchor Chain Digest Mismatch' };
  }
  if (recomputedDigest.anchor_count !== witness.anchor_count) {
    return { valid: false, reason: 'Anchor Count Mismatch' };
  }

  /** @type {Record<string, any>} */
  const core = { ...witness };
  delete core.payload_sha256;
  delete core.signature_algorithm;
  delete core.signature;
  delete core.signed;

  const expectedPayloadSha256 = sha256Hex(JSON.stringify(canonicalize(core)));
  if (expectedPayloadSha256 !== witness.payload_sha256.toLowerCase()) {
    return { valid: false, reason: 'Witness Payload Digest Mismatch' };
  }

  const expectedSigHex = createHmac('sha256', secret)
    .update(expectedPayloadSha256, 'utf8')
    .digest('hex');

  const expectedBuf = Buffer.from(expectedSigHex, 'hex');
  const providedBuf = Buffer.from(witness.signature.toLowerCase(), 'hex');
  if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
    return { valid: false, reason: 'HMAC Signature Verification Failed' };
  }

  return {
    valid: true,
    status: recomputedDigest.status,
    all_verified: recomputedDigest.all_verified,
    reason: null,
    payload_sha256: expectedPayloadSha256,
    merkle_root: recomputedDigest.merkle_root,
    chain_digest: recomputedDigest.chain_digest,
    anchor_count: recomputedDigest.anchor_count,
  };
}

/**
 * Page through all daily anchors in `commander_audit_chain_anchors` for a venue
 * (never exceeding PostgREST's 1,000-row single-read cap).
 * @param {any} supabase
 * @param {number | string} venueId
 * @param {{ startDate?: string | null, endDate?: string | null, maxRows?: number }} [options]
 */
export async function readVenueAuditAnchors(supabase, venueId, { startDate = null, endDate = null, maxRows = 5000 } = {}) {
  const numericVenueId = Number(venueId);
  if (!Number.isInteger(numericVenueId) || numericVenueId <= 0) {
    return { rows: [], truncated: false };
  }
  const { rows, truncated } = await readAllPages(() => {
    let q = supabase
      .from('commander_audit_chain_anchors')
      .select('id, venue_key, anchor_date, head_seq, head_hash, verified, reason, anchored_at')
      .eq('venue_key', numericVenueId);
    if (startDate) q = q.gte('anchor_date', String(startDate));
    if (endDate) q = q.lte('anchor_date', String(endDate));
    return q;
  }, { maxRows });

  return {
    rows: sortRows(rows || [], [['anchor_date', 'asc'], ['id', 'asc']]),
    truncated: Boolean(truncated),
  };
}

export default {
  AUDIT_WITNESS_SCHEMA,
  AUDIT_RETENTION_POLICY,
  resolveWitnessSigningSecret,
  isLawfulErasureTombstone,
  summarizeErasureTombstones,
  computeMerkleRoot,
  computeAnchorChainDigest,
  buildAuditChainWitness,
  verifyAuditChainWitness,
  readVenueAuditAnchors,
};
