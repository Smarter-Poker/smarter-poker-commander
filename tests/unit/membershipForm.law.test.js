// @vitest-environment jsdom
/**
 * The printed membership form (2026-12-24): what it must say, that it carries
 * the version the server enforces, and that paper is a real way to sign.
 */
import { createElement as h } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MAX_WAIVER_TEXT, agreementParagraphs, standardMembershipAgreement } from '../../src/lib/commander/membershipAgreement';
import { membershipFormHtml, openMembershipForm, planChoices } from '../../src/lib/commander/membershipForm';
import { normalizeIdSecurityConfig, validateIdSecurityConfig } from '../../src/lib/commander/idSecurityConfig';
import { clubWaiver } from '../../src/lib/commander/clubWaiver';
import { deskWaiverFromPrefillRow } from '../../src/lib/commander/prefillWaiverServer';

vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import PaperAgreementStep from '../../src/components/commander/members/PaperAgreementStep';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const row = (id_security = {}, house_rules = 'No Phones During A Hand.') => ({ house_rules, desk_customization: { id_security } });
const form = (settings = row()) => {
  const { version, text } = clubWaiver(settings);
  return { club: { name: 'Club <JAQK>', city: 'Louisville', state: 'KY', logo_url: 'javascript:alert(1)' }, minimum_age: 21, waiver: { version, text }, plans: [{ id: 'm', name: 'Monthly', price_monthly: 30 }, { id: 'x', name: 'Free', price_monthly: 0 }] };
};

describe('the standard agreement', () => {
  it('releases negligence in plain capitals, and never gross negligence or intent', () => {
    const release = agreementParagraphs(standardMembershipAgreement()).filter((p) => p.strong);
    expect(release).toHaveLength(1);
    expect(release[0].heading).toBe('10. RELEASE OF LIABILITY');
    expect(release[0].body).toContain('INCLUDING CLAIMS CAUSED BY THEIR OWN NEGLIGENCE');
    expect(release[0].body).toContain('DOES NOT RELEASE CLAIMS FOR GROSS NEGLIGENCE, RECKLESS CONDUCT OR INTENTIONAL HARM');
  });

  it('follows the club age, adds its house rules, names no state and fits the saved limit', () => {
    const text = standardMembershipAgreement({ minimumAge: 18, houseRules: 'No Phones.' });
    expect(text).toContain('at least 18 years old');
    expect(text).toContain('under 21 I will not buy or drink alcohol');
    expect(text.endsWith('HOUSE RULES OF THIS CLUB\nNo Phones.')).toBe(true);
    expect(standardMembershipAgreement()).not.toMatch(/under 21|Texas|Kentucky|Illinois/);
    expect(text.length).toBeLessThan(MAX_WAIVER_TEXT);
  });

  it('is what a club with no text of its own signs; its own text always wins', () => {
    expect(clubWaiver(row()).text).toContain('No Phones During A Hand.');
    expect(clubWaiver(row({ waiver_text: 'Ours.' })).text).toBe('Ours.');
    expect(clubWaiver(row({ minimum_age: 18 })).version).not.toBe(clubWaiver(row()).version);
  });
});

describe('the printed form', () => {
  it('prints every clause, the enforced version, and escapes what a club typed', () => {
    const f = form();
    const doc = new DOMParser().parseFromString(membershipFormHtml(f), 'text/html');
    const text = doc.body.textContent.replace(/\s+/g, ' ');
    for (const p of agreementParagraphs(f.waiver.text)) expect(text).toContain(p.body.replace(/\s+/g, ' '));
    expect(text).toContain(`version ${f.waiver.version}`);
    expect(text).toContain('Club <JAQK>');
    expect(doc.querySelector('img')).toBeNull();
    expect(doc.querySelector('.agreement p.strong').textContent).toContain('NEGLIGENCE');
    for (const label of ['Member Signature', 'Printed Name', 'Date Of Birth', 'Emergency Contact', 'Office Use Only']) expect(text).toContain(label);
  });

  it('fills in the player, never the ID number, and never ticks the staff check or a consent', () => {
    const html = membershipFormHtml(form(), { first_name: 'Jordan', last_name: 'River', date_of_birth: '1990-04-12', id_type: 'drivers_license', id_number: 'R123456789', plan_id: 'm' });
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const ticked = [...doc.querySelectorAll('.tick')].filter((t) => t.querySelector('i').textContent).map((t) => t.textContent);
    expect(html).toContain('04/12/1990');
    expect(html).not.toContain('R123456789');
    expect(ticked).toEqual(['XMonthly $30 / Month', 'XDriver License']);
    expect(planChoices(form().plans)).toHaveLength(1);
  });

  it('opens its window before the request, and closes it when the request fails', async () => {
    const order = [];
    const win = { document: { open() {}, write() { order.push('write'); }, close() {}, images: [] }, focus() {}, print() { order.push('print'); }, close() { order.push('close'); } };
    vi.stubGlobal('open', () => { order.push('open'); return win; });
    expect(await openMembershipForm(async () => { order.push('load'); return form(); })).toEqual({ ok: true });
    expect(order).toEqual(['open', 'load', 'write', 'print']);
    order.length = 0;
    expect(await openMembershipForm(async () => { throw new Error('Down'); })).toEqual({ ok: false, error: 'Down' });
    expect(order).toEqual(['open', 'close']);
    vi.stubGlobal('open', () => null);
    expect((await openMembershipForm(async () => form())).error).toContain('Allow Pop-Ups');
    vi.unstubAllGlobals();
  });
});

describe('paper, screen or both', () => {
  it('is saved only as one of the three, and both is the default', () => {
    expect(normalizeIdSecurityConfig({}).waiver_method).toBe('both');
    expect(normalizeIdSecurityConfig({ waiver_method: 'paper' }).waiver_method).toBe('paper');
    expect(normalizeIdSecurityConfig({ waiver_method: 'fax' }).waiver_method).toBe('both');
    expect(validateIdSecurityConfig({ waiver_method: 'fax' })).toMatch(/Signature Method/);
    expect(validateIdSecurityConfig({ waiver_method: 'screen' })).toBeNull();
  });

  it('a paper club does not use a signature made on a phone', () => {
    const settings = row({ waiver_method: 'paper' });
    const signed = { waiver_accepted: true, waiver_signature_data: 'x', waiver_signed_at: '2026-12-24T18:00:00Z', waiver_signer_name: 'Jordan River', waiver_version: clubWaiver(settings).version };
    expect(deskWaiverFromPrefillRow(signed, settings).status).toBe('not_required');
  });

  it('the desk step names the version to look for and reports a form that will not load', async () => {
    const onSignedChange = vi.fn();
    vi.stubGlobal('open', () => ({ document: {}, close() {} }));
    commanderFetch.mockResolvedValue({ ok: false, status: 503, json: async () => ({ success: false, error: 'Could Not Load The Membership Form' }) });
    render(h(PaperAgreementStep, { member: {}, version: 'v1-abcd1234', signed: false, onSignedChange, hasPhoto: false, onPhoto: vi.fn() }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Shows Version v1-abcd1234/ }));
    expect(onSignedChange).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: /Print Form For This Player/ }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Membership Form|Could Not/));
    vi.unstubAllGlobals();
  });
});
