/**
 * A waiver signature counts only for the exact words the player saw. The
 * version used to be a label staff had to remember to change (2026-12-24).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { clubWaiver, enforcedIdSecurity, waiverVersionFor } from '../../src/lib/commander/clubWaiver';
import { deskWaiverFromPrefillRow } from '../../src/lib/commander/prefillWaiverServer';

const row = (house_rules, id_security) => ({ house_rules, desk_customization: { id_security } });

describe('the club waiver version', () => {
  it('changes with the words, whichever setting they come from', () => {
    const versions = [
      row('Standard The Felt Society poker room rules.'),
      row('Standard Club JAQK poker room rules.'),
      row('Standard Club JAQK poker room rules.', { waiver_text: 'Our Own Waiver.' }),
      row('Standard Club JAQK poker room rules.', { waiver_text: 'Our Own Waiver!' }),
      null,
    ].map((r) => clubWaiver(r).version);
    expect(new Set(versions).size).toBe(5);
    for (const v of versions) expect(v).toMatch(/^v1-[0-9a-f]{8}$/);
  });

  it('stays the same for the same words, and when an unused text changes', () => {
    expect(clubWaiver(row('One\r\nTwo  \n')).version).toBe(clubWaiver(row(' One\nTwo')).version);
    const own = { waiver_text: 'Our Own Waiver.' };
    expect(clubWaiver(row('Old Rules', own)).version).toBe(clubWaiver(row('New Rules', own)).version);
  });

  it('keeps the club label and always fits the 32 character column', () => {
    expect(waiverVersionFor('2027 Rules', 'x')).toMatch(/^2027 Rules-[0-9a-f]{8}$/);
    expect(waiverVersionFor('L'.repeat(40), 'x')).toHaveLength(32);
    expect(enforcedIdSecurity(row('a', { waiver_version: 'v2', minimum_age: 18 }))).toMatchObject({ minimum_age: 18, waiver_version: expect.stringMatching(/^v2-/) });
  });

  it('a phone signature for the old words is stale even when nobody changed the label', () => {
    const before = row('Old Words');
    const signed = {
      waiver_accepted: true, waiver_signature_data: 'x', waiver_signed_at: '2026-12-24T18:00:00Z', waiver_signer_name: 'Jordan River',
      waiver_version: clubWaiver(before).version,
    };
    expect(deskWaiverFromPrefillRow(signed, row('New Words'))).toMatchObject({ status: 'stale', current_text: expect.stringContaining('New Words') });
    expect(deskWaiverFromPrefillRow(signed, before).status).not.toBe('stale');
  });

  it('no route compares or stores the bare label', () => {
    const files = execFileSync('git', ['ls-files', 'pages/api'], { encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.js'));
    const label = files.filter((f) => {
      const s = readFileSync(f, 'utf8');
      return /idSecurity\.waiver_version/.test(s) && !/enforcedIdSecurity\(/.test(s);
    });
    expect(label).toEqual([]);
    for (const f of ['pages/api/members/enroll.js', 'pages/api/members/quick-renew.js', 'pages/api/members/pre-check.js']) {
      const s = readFileSync(f, 'utf8');
      expect(s, f).toContain('enforcedIdSecurity(');
      // Without the house rules a club with no waiver of its own gets the wrong fingerprint.
      expect(s, f).toMatch(/commander_venue_settings'\)\s*\.select\('desk_customization, house_rules'\)/);
    }
  });
});
