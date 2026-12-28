/**
 * Member Import near-duplicate finder: likely-same-person pairs are reported
 * (nicknames, accents, one-digit phone typos), exact duplicates are left to
 * the importer, and the blocked search stays fast at club scale.
 */
import { describe, it, expect } from 'vitest';
import {
  NICKNAME_GROUPS,
  normalizeGivenName,
  jaroWinkler,
  phoneDigits,
  phonesNearlyEqual,
  findNearDuplicates,
} from '../../src/lib/commander/memberNearDuplicates.js';

let nextId = 1;
function member(over) {
  const id = `m${nextId++}`;
  return { id, first_name: '', last_name: '', email: '', phone: '', date_of_birth: '', member_number: id.toUpperCase(), membership_status: 'active', ...over };
}
function row(n, over) {
  return { row: n, first_name: '', last_name: '', email: '', phone: '', date_of_birth: '', ...over };
}

describe('helpers', () => {
  it('has at least 60 frozen nickname groups', () => {
    expect(NICKNAME_GROUPS.length).toBeGreaterThanOrEqual(60);
    expect(Object.isFrozen(NICKNAME_GROUPS)).toBe(true);
    expect(Object.isFrozen(NICKNAME_GROUPS[0])).toBe(true);
  });

  it('normalizes given names to the group root, without accents', () => {
    expect(normalizeGivenName('Mike')).toBe('michael');
    expect(normalizeGivenName('  BOBBY Lee')).toBe('robert');
    expect(normalizeGivenName('Pepe')).toBe('jose');
    expect(normalizeGivenName('Jos\u00e9')).toBe('jose');
    expect(normalizeGivenName('Zebulon')).toBe('zebulon');
    expect(normalizeGivenName('')).toBe('');
    expect(normalizeGivenName(null)).toBe('');
  });

  it('computes Jaro-Winkler', () => {
    expect(jaroWinkler('martha', 'marhta')).toBeCloseTo(0.961, 3);
    expect(jaroWinkler('abc', 'abc')).toBe(1);
    expect(jaroWinkler('abc', '')).toBe(0);
    expect(jaroWinkler('abc', 'xyz')).toBe(0);
  });

  it('reduces phones to the last 10 digits', () => {
    expect(phoneDigits('+1 (702) 555-0123')).toBe('7025550123');
    expect(phoneDigits('555-0123')).toBe('');
    expect(phoneDigits(null)).toBe('');
  });

  it('detects one substituted digit or one adjacent swap, not equality', () => {
    expect(phonesNearlyEqual('7025550123', '7025550124')).toBe(true);
    expect(phonesNearlyEqual('7025550123', '7025551023')).toBe(true);
    expect(phonesNearlyEqual('7025550123', '(702) 555-0123')).toBe(false);
    expect(phonesNearlyEqual('7025550123', '7025550199')).toBe(false);
    expect(phonesNearlyEqual('7025550123', '7025530125')).toBe(false);
    expect(phonesNearlyEqual('5550123', '5550124')).toBe(false);
  });
});

describe('findNearDuplicates', () => {
  it('reports Mike vs Michael Smith with the same birth date', () => {
    const ex = [member({ first_name: 'Michael', last_name: 'Smith', date_of_birth: '1980-04-02' })];
    const out = findNearDuplicates([row(2, { first_name: 'Mike', last_name: 'Smith', date_of_birth: '1980-04-02' })], ex);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ row: 2, member_id: ex[0].id, member_name: 'Michael Smith', member_number: ex[0].member_number, score: 1 });
    expect(out[0].reasons).toEqual(['Same Last Name', 'Nickname Match', 'Same Birth Date']);
  });

  it('reports Jon vs John Smith', () => {
    const ex = [member({ first_name: 'John', last_name: 'Smith' })];
    const out = findNearDuplicates([row(3, { first_name: 'Jon', last_name: 'Smith' })], ex);
    expect(out).toHaveLength(1);
    expect(out[0].reasons).toContain('Nickname Match');
    expect(out[0].score).toBeGreaterThanOrEqual(0.8);
  });

  it('reports Jose vs Pepe Garcia', () => {
    const ex = [member({ first_name: 'Pepe', last_name: 'Garcia' })];
    const out = findNearDuplicates([row(4, { first_name: 'Jose', last_name: 'Garcia' })], ex);
    expect(out).toHaveLength(1);
    expect(out[0].reasons).toContain('Nickname Match');
  });

  it('reports Jose vs Jos\u00e9 (accent only)', () => {
    const ex = [member({ first_name: 'Jos\u00e9', last_name: 'Garc\u00eda' })];
    const out = findNearDuplicates([row(5, { first_name: 'Jose', last_name: 'Garcia' })], ex);
    expect(out).toHaveLength(1);
    expect(out[0].reasons).toEqual(['Same Last Name', 'Same First Name']);
  });

  it('does not report exact duplicates (email, phone or identical name)', () => {
    const ex = [
      member({ first_name: 'Michael', last_name: 'Smith', email: 'MS@x.com', date_of_birth: '1980-04-02' }),
      member({ first_name: 'Robert', last_name: 'Jones', phone: '702-555-0100' }),
      member({ first_name: 'Ana', last_name: 'Lopez' }),
    ];
    const out = findNearDuplicates([
      row(2, { first_name: 'Mike', last_name: 'Smith', email: ' ms@x.com ', date_of_birth: '1980-04-02' }),
      row(3, { first_name: 'Bob', last_name: 'Jones', phone: '+1 7025550100' }),
      row(4, { first_name: 'ana', last_name: 'LOPEZ' }),
    ], ex);
    expect(out).toEqual([]);
  });

  it('does not report the same person name with different known birth dates', () => {
    const ex = [member({ first_name: 'Michael', last_name: 'Smith', date_of_birth: '1980-04-02' })];
    const out = findNearDuplicates([row(2, { first_name: 'Mike', last_name: 'Smith', date_of_birth: '1991-09-30' })], ex);
    expect(out).toEqual([]);
  });

  it('reports a one-digit phone typo with the same last name', () => {
    const ex = [member({ first_name: 'Dana', last_name: 'Whitfield', phone: '7025550123' })];
    const out = findNearDuplicates([row(7, { first_name: 'Dee', last_name: 'Whitfield', phone: '(702) 555-0128' })], ex);
    expect(out).toHaveLength(1);
    expect(out[0].reasons).toEqual(['Same Last Name', 'Phone Differs By One Digit']);
  });

  it('reports transposed phone digits with the same last name', () => {
    const ex = [member({ first_name: 'Dana', last_name: 'Whitfield', phone: '7025550123' })];
    const out = findNearDuplicates([row(8, { first_name: 'Dee', last_name: 'Whitfield', phone: '7025505123' })], ex);
    expect(out).toHaveLength(1);
    expect(out[0].reasons).toContain('Phone Differs By One Digit');
  });

  it('reports a similar email with the same last name', () => {
    const ex = [member({ first_name: 'Dana', last_name: 'Whitfield', email: 'd.whitfield@gmail.com' })];
    const out = findNearDuplicates([row(9, { first_name: 'Dee', last_name: 'Whitfield', email: 'dwhitfield+club@yahoo.com' })], ex);
    expect(out).toHaveLength(1);
    expect(out[0].reasons).toContain('Similar Email');
  });

  it('reports a mistyped email local part with the same last name', () => {
    const ex = [member({ first_name: 'Dana', last_name: 'Whitfield', email: 'danawhitfield@gmail.com' })];
    const out = findNearDuplicates([row(10, { first_name: 'Dee', last_name: 'Whitfield', email: 'danawhitfeild@gmail.com' })], ex);
    expect(out).toHaveLength(1);
    expect(out[0].reasons).toEqual(['Same Last Name', 'Similar Email']);
  });

  it('does not report the same last name with unrelated first name, phone and email', () => {
    const ex = [member({ first_name: 'Dana', last_name: 'Whitfield', email: 'jsmith@gmail.com', phone: '7025550123' })];
    const out = findNearDuplicates([row(11, { first_name: 'Oscar', last_name: 'Whitfield', email: 'marysmith@gmail.com', phone: '7029990123' })], ex);
    expect(out).toEqual([]);
  });

  it('does not report different last names with the same first name', () => {
    const ex = [member({ first_name: 'Michael', last_name: 'Smith', date_of_birth: '1980-04-02', phone: '7025550123' })];
    const out = findNearDuplicates([row(2, { first_name: 'Michael', last_name: 'Brown', date_of_birth: '1980-04-02', phone: '7025550124' })], ex);
    expect(out).toEqual([]);
  });

  it('applies maxPerRow and maxTotal and orders by row then score', () => {
    const ex = [
      member({ first_name: 'Mikey', last_name: 'Smith' }),
      member({ first_name: 'Michael', last_name: 'Smith', date_of_birth: '1980-04-02' }),
      member({ first_name: 'Mick', last_name: 'Smith' }),
      member({ first_name: 'Mickey', last_name: 'Smith' }),
    ];
    const incoming = [
      row(5, { first_name: 'Mike', last_name: 'Smith', date_of_birth: '1980-04-02' }),
      row(2, { first_name: 'Mike', last_name: 'Smith', date_of_birth: '1980-04-02' }),
    ];
    const all = findNearDuplicates(incoming, ex, { maxPerRow: 10 });
    expect(all).toHaveLength(8);
    expect(all.map((h) => h.row)).toEqual([2, 2, 2, 2, 5, 5, 5, 5]);
    expect(all[0].member_name).toBe('Michael Smith');
    expect(all[0].score).toBe(1);
    for (let i = 1; i < all.length; i += 1) {
      if (all[i].row === all[i - 1].row) expect(all[i].score).toBeLessThanOrEqual(all[i - 1].score);
    }

    const defaults = findNearDuplicates(incoming, ex);
    expect(defaults).toHaveLength(6);

    const perRow = findNearDuplicates(incoming, ex, { maxPerRow: 2 });
    expect(perRow).toHaveLength(4);
    expect(perRow[0].member_name).toBe('Michael Smith');

    const capped = findNearDuplicates(incoming, ex, { maxPerRow: 10, maxTotal: 3 });
    expect(capped).toHaveLength(3);
    expect(capped.every((h) => h.row === 2)).toBe(true);
  });

  it('returns [] for empty input', () => {
    expect(findNearDuplicates([], [member({ last_name: 'X' })])).toEqual([]);
    expect(findNearDuplicates([row(1, { last_name: 'X' })], [])).toEqual([]);
  });

  it('handles 5,000 x 5,000 synthetic rows in under 1500 ms', () => {
    let seed = 12345;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const pick = (arr) => arr[Math.floor(rand() * arr.length)];
    const firsts = NICKNAME_GROUPS.flat();
    const syll = ['ka', 'lo', 'mi', 'ren', 'to', 'sa', 'vin', 'del', 'gar', 'mor', 'son', 'ez', 'ber', 'li', 'na', 'quist'];
    const lasts = [];
    for (let i = 0; i < 300; i += 1) lasts.push(pick(syll) + pick(syll) + pick(syll));
    const person = () => ({
      first_name: pick(firsts),
      last_name: pick(lasts),
      email: `u${Math.floor(rand() * 1e9)}@example.com`,
      phone: String(2000000000 + Math.floor(rand() * 7999999999)),
      date_of_birth: `19${50 + Math.floor(rand() * 50)}-0${1 + Math.floor(rand() * 9)}-1${Math.floor(rand() * 9)}`,
    });
    const existing = [];
    const incoming = [];
    for (let i = 0; i < 5000; i += 1) existing.push({ id: i, member_number: `M${i}`, membership_status: 'active', ...person() });
    for (let i = 0; i < 5000; i += 1) incoming.push({ row: i + 2, ...person() });
    const t0 = performance.now();
    const out = findNearDuplicates(incoming, existing);
    const ms = performance.now() - t0;
    expect(Array.isArray(out)).toBe(true);
    expect(out.length).toBeLessThanOrEqual(500);
    expect(ms).toBeLessThan(1500);
  });
});
