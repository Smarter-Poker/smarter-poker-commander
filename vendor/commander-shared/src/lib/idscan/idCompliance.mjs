/**
 * AAMVA / Government ID Integrity, Jurisdiction Age-Gate, and Cross-Alias Ban
 * Matching (P2-15).
 *
 * Builds on `./aamva.mjs` (`parseAamva`, `ageOn`, `isExpired`) so front-desk
 * and self-service kiosk scans reject expired, underage, spoofed-checksum, or
 * alias-evading self-excluded patrons deterministically.
 */
import { parseAamva, ageOn, isExpired } from './aamva.mjs';

const TWENTY_ONE_PLUS_STATES = new Set([
  'AZ', 'CA', 'CO', 'CT', 'DE', 'IA', 'IL', 'IN', 'KS', 'LA',
  'MA', 'MD', 'ME', 'MI', 'MO', 'MS', 'NC', 'NJ', 'NM', 'NV',
  'NY', 'OH', 'PA', 'SD', 'VA', 'WA', 'WV',
]);

const NAME_SUFFIXES = new Set(['JR', 'SR', 'II', 'III', 'IV', 'V', 'ESQ', 'MD', 'PHD']);

/**
 * Normalize a person token for cross-alias matching: strips accents, hyphens,
 * punctuation, extra whitespace, and trailing generational suffixes.
 */
export function normalizeNameToken(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const ascii = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z\s]/g, ' ')
    .trim();
  if (!ascii) return '';
  const parts = ascii.split(/\s+/).filter((p) => p && !NAME_SUFFIXES.has(p));
  return parts.join(' ');
}

/**
 * Deterministic cross-alias identity key: `YYYY-MM-DD|LAST|FIRST`.
 * Matches a banned/self-excluded patron even when they register with a brand-new
 * phone number, burner email, or passport instead of driver's license.
 */
export function normalizeIdentityAliasKey({ firstName, lastName, dateOfBirth }) {
  const dob = String(dateOfBirth || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const firstTokens = normalizeNameToken(firstName).split(' ').filter(Boolean);
  const lastTokens = normalizeNameToken(lastName).split(' ').filter(Boolean);
  const primaryFirst = firstTokens[0] || '';
  const primaryLast = lastTokens.join('') || '';
  if (!primaryFirst || !primaryLast) return null;
  return `${dob}|${primaryLast}|${primaryFirst}`;
}

/**
 * Verify structural checksum & plausibility of an AAMVA / DoD CAC barcode scan.
 */
export function verifyAamvaIntegrity(rawBarcode, now = new Date()) {
  const parsed = typeof rawBarcode === 'string' ? parseAamva(rawBarcode) : rawBarcode;
  if (!parsed || !parsed.ok || !parsed.fields) {
    return {
      valid: false,
      code: 'UNREADABLE_BARCODE',
      reason: 'Document barcode could not be verified as a valid AAMVA or DoD CAC record.',
      parsed: parsed || null,
    };
  }

  const { fields, meta = {} } = parsed;
  const idNum = String(fields.id_number || '').replace(/[\s-]/g, '').toUpperCase();
  if (idNum.length < 5 || /^([A-Z0-9])\1{4,}$/.test(idNum) || /^0+$/.test(idNum)) {
    return {
      valid: false,
      code: 'INVALID_ID_CHECKSUM',
      reason: 'Document ID number failed structural checksum validation.',
      parsed,
    };
  }

  // Validate AAMVA Issuer Identification Number (IIN) 6-digit ISO/IEC 7812 prefix when header present
  if (meta.iin && (!/^\d{6}$/.test(String(meta.iin)) || String(meta.iin).startsWith('0000'))) {
    return {
      valid: false,
      code: 'INVALID_ISSUER_IIN',
      reason: 'Document Issuer Identification Number (IIN) failed AAMVA header validation.',
      parsed,
    };
  }

  if (!fields.date_of_birth || !/^\d{4}-\d{2}-\d{2}$/.test(fields.date_of_birth)) {
    return {
      valid: false,
      code: 'MISSING_DOB',
      reason: 'Document barcode is missing a valid Date of Birth.',
      parsed,
    };
  }

  const age = ageOn(fields.date_of_birth, now);
  if (age === null || age < 0 || age > 125) {
    return {
      valid: false,
      code: 'IMPLAUSIBLE_DOB',
      reason: 'Document Date of Birth is outside plausible human bounds.',
      parsed,
    };
  }

  if (meta.issueDate) {
    const issued = new Date(`${meta.issueDate}T00:00:00`);
    if (!Number.isNaN(issued.getTime()) && issued.getTime() > now.getTime() + 86_400_000) {
      return {
        valid: false,
        code: 'FUTURE_ISSUE_DATE',
        reason: 'Document issue date is in the future.',
        parsed,
      };
    }
  }

  if (fields.id_expiry && isExpired(fields.id_expiry, now)) {
    return {
      valid: false,
      code: 'EXPIRED_ID',
      reason: `Government ID expired on ${fields.id_expiry}.`,
      parsed,
    };
  }

  return {
    valid: true,
    code: 'VERIFIED',
    age,
    aliasKey: normalizeIdentityAliasKey({
      firstName: fields.first_name,
      lastName: fields.last_name,
      dateOfBirth: fields.date_of_birth,
    }),
    parsed,
  };
}

/**
 * Evaluate minimum age requirement for a venue's jurisdiction preset and state.
 */
export function evaluateAgeGate(dateOfBirth, { minAge, jurisdictionPreset, stateCode, now = new Date() } = {}) {
  const age = ageOn(dateOfBirth, now);
  const st = String(stateCode || '').trim().toUpperCase();
  const preset = String(jurisdictionPreset || 'standard').trim().toLowerCase();

  let requiredAge = Number(minAge) || 18;
  if (preset === 'california_cardroom' || preset === 'title31_casino') {
    requiredAge = Math.max(requiredAge, 21);
  } else if (!minAge && TWENTY_ONE_PLUS_STATES.has(st)) {
    requiredAge = 21;
  }

  if (age === null) {
    return { allowed: false, age: null, requiredAge, code: 'MISSING_DOB', reason: 'Valid Date of Birth is required.' };
  }
  if (age < requiredAge) {
    return {
      allowed: false,
      age,
      requiredAge,
      code: 'UNDERAGE_PATRON',
      reason: `Patron is ${age} years old; minimum required age for this venue is ${requiredAge}.`,
    };
  }
  return { allowed: true, age, requiredAge, code: 'AGE_VERIFIED', reason: null };
}

/**
 * Match a candidate patron against active self-exclusion / ban rows across
 * exact ID, phone, email, AND normalized `DOB + Last + First` cross-alias key.
 */
export function matchCrossAliasExclusion(candidate = {}, exclusions = []) {
  const candAlias = normalizeIdentityAliasKey({
    firstName: candidate.first_name ?? candidate.firstName,
    lastName: candidate.last_name ?? candidate.lastName,
    dateOfBirth: candidate.date_of_birth ?? candidate.dateOfBirth,
  });
  const candEmail = String(candidate.email || '').trim().toLowerCase();
  const candPhone = String(candidate.phone || '').replace(/\D/g, '').slice(-10);
  const candIdNum = String(candidate.id_number ?? candidate.idNumber ?? '').replace(/[\s-]/g, '').toUpperCase();

  for (const row of Array.isArray(exclusions) ? exclusions : []) {
    if (!row) continue;
    if (row.lifted_at) continue;
    if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) continue;

    const rowEmail = String(row.email || row.patron_email || '').trim().toLowerCase();
    const rowPhone = String(row.phone || row.patron_phone || '').replace(/\D/g, '').slice(-10);
    const rowIdNum = String(row.id_number || '').replace(/[\s-]/g, '').toUpperCase();
    const rowAlias = normalizeIdentityAliasKey({
      firstName: row.first_name ?? row.patron_first_name ?? (row.player_name ? String(row.player_name).split(/\s+/)[0] : ''),
      lastName: row.last_name ?? row.patron_last_name ?? (row.player_name ? String(row.player_name).split(/\s+/).slice(1).join(' ') : ''),
      dateOfBirth: row.date_of_birth ?? row.patron_dob,
    });

    if (candIdNum && rowIdNum && candIdNum === rowIdNum) {
      return { matched: true, matchType: 'government_id', exclusion: row };
    }
    if (candAlias && rowAlias && candAlias === rowAlias) {
      return { matched: true, matchType: 'dob_name_alias', exclusion: row };
    }
    if (candEmail && rowEmail && candEmail === rowEmail) {
      return { matched: true, matchType: 'email', exclusion: row };
    }
    if (candPhone.length === 10 && rowPhone.length === 10 && candPhone === rowPhone) {
      return { matched: true, matchType: 'phone_last10', exclusion: row };
    }
  }

  return { matched: false, matchType: null, exclusion: null };
}

export default {
  normalizeNameToken,
  normalizeIdentityAliasKey,
  verifyAamvaIntegrity,
  evaluateAgeGate,
  matchCrossAliasExclusion,
};
