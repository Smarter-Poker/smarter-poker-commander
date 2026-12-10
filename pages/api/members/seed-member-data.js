/**
 * POST /api/commander/members/seed-member-data - RETIRED 2026-12-10.
 *
 * This route filled the empty fields of up to 100 real member rows of a room
 * with invented values: an email address, a phone number, a street address, a
 * date of birth, a driver's licence number with state and expiry, prepaid
 * minutes and a comp balance. It was a demo helper. It refused to run when
 * NODE_ENV was production, so no Vercel deployment could run it, but any
 * `next dev` process holding the service key could, against whichever database
 * that key opened (the fallback URL in the file was the production project),
 * for any manager session. Invented identity documents and balances in member
 * rows are indistinguishable from real ones afterwards: the cage reads the ID
 * fields for tax forms and the comp balance is spendable.
 *
 * No screen, script or test called it. It now answers 410 in every
 * environment and touches no table. Seed data for a demo room belongs in a
 * script that is pointed at a demo database on purpose.
 */
export default function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  return res.status(410).json({
    success: false,
    error: { code: 'GONE', message: 'Member Data Seeding Has Been Retired' },
  });
}
