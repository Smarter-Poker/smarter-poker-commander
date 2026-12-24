/**
 * The standard club membership agreement (2026-12-24).
 *
 * Used by every club that has not written its own terms, on paper and on
 * screen alike, and offered in Settings as a starting text to edit. Plain text:
 * one clause per paragraph, so the printed form, the signature pads and the
 * version fingerprint (clubWaiver.js) all read the same words.
 *
 * What it covers follows the signed agreements of live card rooms (Texas Card
 * House, The Lodge, The Fort, The Office), in our own words; the sources and
 * the choices are in docs/changelog/2026-12-24-printable-membership-form.md.
 * It names no state's law on purpose: clubs run in several states. The release
 * says NEGLIGENCE in plain capitals because Kentucky, Texas and Illinois courts
 * look for exactly that, and it leaves gross negligence and intent alone.
 * It is a template, not legal advice: a club should have its lawyer read it.
 */

/** A club's own text may be this long. The standard one is about 2,600. */
export const MAX_WAIVER_TEXT = 12000;

/** Added after the terms when the club has saved house rules. */
export const HOUSE_RULES_HEADING = 'HOUSE RULES OF THIS CLUB';

export function standardMembershipAgreement({ minimumAge = 21, houseRules = '' } = {}) {
  const age = Number(minimumAge) === 18 ? 18 : 21;
  const rules = String(houseRules || '').trim();
  return [
    `1. ELIGIBILITY. I am at least ${age} years old. The photo ID I showed is mine and is valid, and the information I gave is true. The Club may accept or decline any application.`,
    '2. MEMBERSHIP. Membership lets me enter and use the Club for the term I pay for. It is personal to me, cannot be sold or given to anyone else, and gives me no ownership in the Club.',
    '3. FEES. I will pay membership, seat and event fees when they are due. Fees can change for future terms. Fees already paid are not refunded unless the Club agrees or the law requires it.',
    '4. HOUSE RULES. I will follow the house rules and the decisions of the floor staff, which are final. The Club may update its rules by posting them.',
    `5. CONDUCT. I will not cheat, collude, steal, threaten or harass anyone, bring illegal drugs, or bring a weapon where the law or the Club does not allow it. ${age === 18 ? 'If I am under 21 I will not buy or drink alcohol at the Club. ' : ''}I will respect the privacy of other members and will not record or photograph them without permission. I will pay for damage I cause.`,
    '6. ENDING MEMBERSHIP. The Club may refuse entry, or suspend or end my membership, if I break this agreement or the house rules, or to protect members and staff.',
    '7. PLAYING FOR MONEY. I can lose money playing cards. I decide for myself when and how much to play, and the Club promises no winnings. My taxes are my own responsibility. I am not on a self-exclusion list, and I may ask the Club to exclude me at any time. Free, confidential help with gambling: 1-800-MY-RESET.',
    '8. PROPERTY. I look after my own belongings and vehicle. The Club is not responsible for items that are lost, stolen or damaged.',
    '9. ID, CAMERAS AND RECORDS. The Club may check and keep a copy of my ID, record video for security, and keep records of my membership and play to run the Club and to follow the law.',
    `10. RELEASE OF LIABILITY. BEING AT THE CLUB HAS RISKS, INCLUDING SLIPS AND FALLS, INJURY, ILLNESS, THE ACTS OF OTHER PEOPLE, AND LOSS OF PROPERTY OR MONEY. I ACCEPT THOSE RISKS. TO THE FULLEST EXTENT THE LAW ALLOWS, I RELEASE THE CLUB, ITS OWNERS, MANAGERS, EMPLOYEES, DEALERS AND CONTRACTORS FROM ALL CLAIMS FOR PERSONAL INJURY, DEATH, LOSS OR DAMAGE THAT ARISE FROM MY MEMBERSHIP OR MY PRESENCE AT THE CLUB, INCLUDING CLAIMS CAUSED BY THEIR OWN NEGLIGENCE. THIS DOES NOT RELEASE CLAIMS FOR GROSS NEGLIGENCE, RECKLESS CONDUCT OR INTENTIONAL HARM.`,
    '11. GENERAL. The law of the state where the Club is located applies. If one part of this agreement cannot be enforced, the rest still applies. I have had time to read it, to ask questions and to get my own legal advice, and I may ask for a copy.',
    ...(rules ? [`${HOUSE_RULES_HEADING}\n${rules}`] : []),
  ].join('\n\n');
}

/**
 * The text split for print: [{ heading, body, strong }]. `strong` marks a
 * paragraph written in capitals (a release), which must stand out on paper.
 */
export function agreementParagraphs(text) {
  return String(text || '').replace(/\r\n?/g, '\n').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => {
    const m = /^((?:\d+\.\s+)?[A-Z][A-Z0-9 ,&'/-]{2,60})(?:\.\s+|\n)(?=\S)/.exec(p);
    const heading = m ? m[1].trim() : '';
    const body = m ? p.slice(m[0].length).trim() : p;
    const letters = body.replace(/[^A-Za-z]/g, '');
    return { heading, body, strong: letters.length > 60 && letters === letters.toUpperCase() };
  });
}
