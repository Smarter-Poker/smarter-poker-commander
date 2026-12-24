/**
 * The printable membership form: the paper a player fills in and signs before
 * joining (2026-12-24). Black on white, US Letter, one sheet printed on both
 * sides for the standard agreement: the application, then the agreement.
 *
 * Blank for a stack at the front desk, or filled with what the desk already
 * knows. The full ID number is never printed: staff check the ID itself.
 * Every page carries the agreement version, so staff can see that a signed
 * sheet is for the club's current words.
 */
import { escapeHtml as esc } from './receiptTemplates';
import { agreementParagraphs } from './membershipAgreement';

const PLAN_PRICES = [['price_daily', 'Day'], ['price_weekly', 'Week'], ['price_monthly', 'Month'], ['price_yearly', 'Year']];

const box = (label, checked = false) => `<span class="tick"><i>${checked ? 'X' : ''}</i>${esc(label)}</span>`;
const field = (label, value = '', size = 1) => `<div class="f" style="flex:${size}"><div class="v">${esc(value)}</div><label>${esc(label)}</label></div>`;

function usDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${m[2]}/${m[3]}/${m[1]}` : '';
}

function logoSrc(url) {
  const src = String(url || '').trim();
  return /^(https:\/\/|\/(?!\/))/.test(src) ? src : '';
}

/** One tick box per price a club sells. */
export function planChoices(plans) {
  return (Array.isArray(plans) ? plans : []).flatMap((p) => PLAN_PRICES
    .filter(([key]) => Number(p?.[key]) > 0)
    .map(([key, per]) => ({ id: p.id, per, label: `${p.name || 'Membership'} $${Number(p[key]).toLocaleString('en-US')} / ${per}` })));
}

/**
 * @param {object} form   GET /api/commander/members/membership-form
 * @param {object} member optional: first_name, last_name, date_of_birth, phone, email, address, id_type, id_state, id_expiry, member_number, plan_id
 */
export function membershipFormHtml(form, member = null) {
  const { club = {}, waiver = {}, minimum_age: age = 21, plans = [] } = form || {};
  const m = member || {};
  const a = m.address && typeof m.address === 'object' ? m.address : {};
  const name = club.name || 'Club';
  const where = [club.address, [club.city, club.state].filter(Boolean).join(', '), club.phone].filter(Boolean).join('  |  ');
  const logo = logoSrc(club.logo_url);
  const choices = planChoices(plans);
  const picked = choices.filter((c) => m.plan_id && String(c.id) === String(m.plan_id));
  const idType = String(m.id_type || '').toLowerCase();
  const version = waiver.version || 'v1';
  const header = (title) => `<header>${logo ? `<img src="${esc(logo)}" alt="">` : ''}<div><h1>${esc(name)}</h1><p>${esc(where)}</p></div><h2>${esc(title)}</h2></header>`;
  const clauses = agreementParagraphs(waiver.text).map((p) => `<p class="${p.strong ? 'strong' : ''}">${p.heading ? `<b>${esc(p.heading)}.</b> ` : ''}${esc(p.body).replace(/\n/g, '<br>')}</p>`).join('');

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(name)} Membership Form</title>
<style>
  @page { size: letter; margin: 0.5in 0.55in 0.6in; @bottom-left { content: "Agreement Version ${esc(version).replace(/[\\"]/g, '')}"; font: 8pt Arial, sans-serif; } @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 8pt Arial, sans-serif; } }
  * { box-sizing: border-box; }
  body { margin: 0 auto; max-width: 7.4in; color: #000; background: #fff; font: 10.5pt/1.35 Arial, Helvetica, sans-serif; }
  header { display: flex; align-items: center; gap: 12px; border-bottom: 2.5px solid #000; padding-bottom: 8px; margin-bottom: 10px; }
  header img { max-height: 54px; max-width: 120px; object-fit: contain; }
  header div { flex: 1; } h1 { font-size: 17pt; margin: 0; } header p { margin: 2px 0 0; font-size: 9pt; }
  h2 { font-size: 12pt; margin: 0; text-align: right; max-width: 2.2in; }
  h3 { font-size: 10.5pt; margin: 13px 0 3px; padding-bottom: 2px; border-bottom: 1px solid #000; }
  .r { display: flex; gap: 14px; }
  .f { min-width: 0; } .v { height: 30px; padding: 13px 2px 0; border-bottom: 1px solid #000; font-size: 11pt; line-height: 16px; white-space: nowrap; overflow: hidden; }
  .f label { font-size: 8pt; }
  .t { margin: 7px 0 0; display: flex; flex-wrap: wrap; gap: 7px 18px; align-items: center; }
  .tick { display: inline-flex; align-items: center; gap: 6px; } .tick i { width: 13px; height: 13px; border: 1.3px solid #000; font: bold 9pt/11px Arial; text-align: center; }
  .note { font-size: 9pt; margin: 4px 0 0; }
  .office { border: 1.5px solid #000; padding: 4px 10px 9px; margin-top: 15px; break-inside: avoid; } .office h3 { border: 0; margin: 4px 0 0; }
  .agreement { break-before: page; }
  .agreement > p { margin: 0 0 6px; font-size: 10pt; line-height: 1.3; }
  .agreement > p.strong { border: 2px solid #000; padding: 6px 8px; font-weight: bold; break-inside: avoid; }
  .sign { break-inside: avoid; border-top: 2px solid #000; margin-top: 9px; padding-top: 5px; }
  .sign p { margin: 0 0 2px; }
  .initials { display: flex; gap: 18px; font-size: 9pt; } .initials span { flex: 1; } .initials b { display: inline-block; width: 48px; border-bottom: 1px solid #000; height: 28px; margin-right: 5px; }
  @media screen { body { padding: 24px; } }
</style></head><body>
<section>
  ${header('Membership Application')}
  <h3>About You</h3>
  <div class="r">${field('First Name (As On ID)', m.first_name, 3)}${field('Middle', '', 1)}${field('Last Name', m.last_name, 3)}</div>
  <div class="r">${field('Name You Like To Be Called', '', 3)}${field('Date Of Birth', usDate(m.date_of_birth), 2)}</div>
  <div class="r">${field('Home Address', a.street || a.line1 || '', 1)}</div>
  <div class="r">${field('City', a.city, 3)}${field('State', a.state, 1)}${field('ZIP', a.zip, 1)}</div>
  <div class="r">${field('Mobile Phone', m.phone, 1)}${field('Email', m.email, 2)}</div>
  <h3>Emergency Contact</h3>
  <div class="r">${field('Name', '', 3)}${field('Relationship', '', 2)}${field('Phone', '', 2)}</div>
  <h3>Membership</h3>
  <div class="t">${choices.length ? choices.map((c) => box(c.label, picked.length === 1 && picked[0] === c)).join('') : `${box('Day')}${box('Week')}${box('Month')}${box('Year')}`}</div>
  <h3>Tell Us More (Optional)</h3>
  <div class="t"><span>I Play:</span>${['No Limit Hold\'em', 'Pot Limit Omaha', 'Mixed Games', 'Tournaments', 'Cash Games'].map((g) => box(g)).join('')}</div>
  <div class="t"><span>I Heard About You From:</span>${['A Member', 'Social Media', 'Online Search', 'Passing By'].map((g) => box(g)).join('')}</div>
  <div class="r">${field('Name Of The Member Who Referred You', '', 1)}</div>
  <h3>Your Choices (Not A Condition Of Membership)</h3>
  <div class="t">${box('Yes')}${box('No')}<span>Text me about games and events. Message and data rates may apply. Reply STOP to end.</span></div>
  <div class="t">${box('Yes')}${box('No')}<span>Email me about games and events.</span></div>
  <div class="t">${box('Yes')}${box('No')}<span>The Club may use photos or video of me in its promotions.</span></div>
  <div class="office"><h3>Office Use Only</h3>
    <div class="t">${box(`Staff Checked The ID And Age ${age} Or Over`)}</div>
    <div class="t"><span>ID Type:</span>${box('Driver License', /driver/.test(idType))}${box('State ID', /state/.test(idType))}${box('Passport', /passport/.test(idType))}${box('Military', /military/.test(idType))}</div>
    <div class="r">${field('ID State', m.id_state, 1)}${field('ID Expires', usDate(m.id_expiry), 1)}${field('Member Number', m.member_number, 1.4)}${field('Staff Initials', '', 1)}${field('Date', '', 1)}</div>
  </div>
</section>
<section class="agreement">
  ${header('Membership Agreement')}
  ${clauses}
  <div class="sign">
    <p><b>Write your initials beside each line, then sign.</b></p>
    <div class="initials"><span><b></b>I am ${esc(age)} or older.</span><span><b></b>I will follow the club rules.</span><span><b></b>I read and accept any release of liability above.</span></div>
    <div class="r">${field('Member Signature', '', 3)}${field('Date', '', 1)}</div>
    <div class="r">${field('Printed Name', [m.first_name, m.last_name].filter(Boolean).join(' '), 3)}${field('Staff Initials', '', 1)}</div>
    <p class="note">By signing, I agree to this Membership Agreement, version ${esc(version)}.</p>
  </div>
</section>
</body></html>`;
}

/**
 * Open the form ready to print. The window opens inside the tap, before the
 * request, or the browser blocks it as a popup.
 * @returns {Promise<{ ok: true } | { ok: false, error: string }>}
 */
export async function openMembershipForm(load, member = null) {
  const win = window.open('about:blank', '_blank', 'width=900,height=1050');
  if (!win) return { ok: false, error: 'Allow Pop-Ups For This Site To Print The Form' };
  win.opener = null;
  try {
    const form = await load();
    win.document.open();
    win.document.write(membershipFormHtml(form, member));
    win.document.close();
    const images = [...win.document.images].map((img) => (img.complete ? null : new Promise((done) => { img.onload = done; img.onerror = done; })));
    await Promise.race([Promise.all(images), new Promise((done) => { setTimeout(done, 3000); })]);
    win.focus();
    win.print();
    return { ok: true };
  } catch (err) {
    win.close();
    return { ok: false, error: err?.message || 'Could Not Load The Membership Form' };
  }
}
