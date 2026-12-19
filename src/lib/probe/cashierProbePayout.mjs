/**
 * The cashier probe's tournament payout (2026-12-18).
 *
 * On the entry the run has just registered: record a payout, pay it out of the
 * drawer, prove a second Pay is refused, void the payment and clear the
 * recorded payout. The payout is recorded the way a deal is (PUT payout,
 * deal_only), because that leaves the entry's status and place alone: an entry
 * marked `cashed` or `winner` can never be cancelled again before the start, so
 * the single payout form could not be undone. Clearing sends the same entry
 * with no place and 0, which also empties the event's saved deal.
 *
 * What is left is what any corrected payment leaves: one voided ledger row, and
 * payout_status `voided` on an entry that is then cancelled.
 */
import {
  PROBE_VOID_REASON, answeredOk, refusedStep, single, toCents, verdict,
} from './cashierProbeShared.mjs';

const KEY_PREFIX = 'tournament-payout:';
export const PROBE_PAYOUT_AMOUNT = 5;

/** The entry a payout row was paid for, or null when it is not one. */
export function payoutEntryOf(row) {
  const key = String(row?.idempotency_key || '');
  return key.startsWith(KEY_PREFIX) ? key.slice(KEY_PREFIX.length).split(':')[0] : null;
}

export function payoutCheck({ db, invoke, staff, config, tournament, memberTag, step, booksNow }) {
  const at = (entryId) => ({ tournament_id: config.tournamentId, entry_id: entryId });
  const readEntry = async (entryId) => await single(db.from('commander_tournament_entries')
    .select('id, status, payout_amount, payout_status, paid_at').eq('id', entryId).maybeSingle());
  const readRows = async (entryId) => await single(db.from('commander_cash_transactions')
    .select('id, type, amount, payment_method, tournament_id, notes, voided_at, void_reason')
    .eq('venue_id', config.venueId).eq('idempotency_key', `${KEY_PREFIX}${entryId}`)) || [];
  const amount = Math.min(PROBE_PAYOUT_AMOUNT, Number(tournament.buyin_amount) || PROBE_PAYOUT_AMOUNT);

  /** Void the payment and clear the payout, whichever of the two is there. Reads first. */
  async function undo(label, entryId) {
    const found = await step(`${label}_read`, async () => {
      const [entry, rows] = await Promise.all([readEntry(entryId), readRows(entryId)]);
      const paid = rows.some((r) => !r.voided_at) || entry?.payout_status === 'paid';
      const recorded = toCents(entry?.payout_amount) > 0;
      return { value: { paid, recorded }, detail: paid ? 'paid' : recorded ? 'recorded, not paid' : 'nothing to undo' };
    });
    if (found.value?.paid) {
      await step(`${label}_void`, async () => {
        const res = await invoke.voidPayout(staff, { ...at(entryId), reason: PROBE_VOID_REASON });
        return answeredOk(res) ? { detail: 'voided through the payout void' } : refusedStep(res, 'VOID_FAILED');
      });
    }
    if (found.value?.recorded) {
      await step(`${label}_clear`, async () => {
        const res = await invoke.recordPayout(staff, {
          tournament_id: config.tournamentId, clear: true, denomination: 1, payouts: [{ entry_id: entryId, position: null, amount: 0 }],
        });
        return answeredOk(res) && res.body.data?.updated === 1
          ? { detail: 'nothing is owed' } : refusedStep(res, 'PAYOUT_NOT_CLEARED');
      });
    }
  }

  async function run(entryId, buyInId) {
    const recorded = await step('payout_record', async () => {
      const res = await invoke.recordPayout(staff, {
        tournament_id: config.tournamentId, denomination: 1, payouts: [{ entry_id: entryId, position: 1, amount }],
      });
      return answeredOk(res) && res.body.data?.updated === 1
        ? { detail: `recorded ${amount}` } : refusedStep(res, 'PAYOUT_NOT_RECORDED');
    });
    if (recorded.ok) {
      const paid = await step('payout_pay', async () => {
        const res = await invoke.payPayout(staff, at(entryId));
        return answeredOk(res) && res.body.data?.transaction_id
          ? { detail: `paid ${amount}`, value: res.body.data.transaction_id } : refusedStep(res, 'PAYOUT_NOT_PAID');
      });
      if (paid.ok) {
        await step('payout_pay_again', async () => {
          const res = await invoke.payPayout(staff, at(entryId));
          return res?.status === 409 && res.body?.error?.code === 'ALREADY_PAID'
            ? { detail: 'a second payment is refused' }
            : { ok: false, detail: `a second payment was answered HTTP ${res?.status}, not refused`, code: 'PAYOUT_PAID_TWICE' };
        });
        await step('payout_confirm', async () => {
          const [rows, entry, drift] = await Promise.all([
            readRows(entryId), readEntry(entryId),
            booksNow({ liveIds: [buyInId, paid.value], drawerDelta: (Number(tournament.buyin_amount) || 0) + (Number(tournament.buyin_fee) || 0) - amount }),
          ]);
          const problems = [...drift];
          const row = rows[0];
          if (rows.length !== 1) problems.push(`${rows.length} payout rows for one payment`);
          else {
            if (row.type !== 'cash_out') problems.push(`type ${row.type}`);
            if (toCents(row.amount) !== toCents(amount)) problems.push(`amount ${row.amount}, expected ${amount}`);
            if (row.payment_method !== 'cash') problems.push(`paid by ${row.payment_method}`);
            if (String(row.tournament_id) !== config.tournamentId) problems.push('not linked to the tournament');
            if (!String(row.notes || '').includes(memberTag)) problems.push('member tag missing');
          }
          if (entry?.payout_status !== 'paid' || !entry?.paid_at) problems.push('the entry is not marked paid');
          return verdict(problems, 'PAYOUT_WRONG', `one row, drawer -${amount}`);
        });
      }
    }
    await undo('payout_undo', entryId);
    await step('payout_undo_confirm', async () => {
      const [rows, entry, drift] = await Promise.all([
        readRows(entryId), readEntry(entryId),
        booksNow({ liveIds: [buyInId], drawerDelta: (Number(tournament.buyin_amount) || 0) + (Number(tournament.buyin_fee) || 0) }),
      ]);
      const problems = [...drift];
      if (rows.some((r) => !r.voided_at)) problems.push('the payout row is still live');
      if (entry?.payout_status === 'paid' || entry?.paid_at) problems.push('the entry is still marked paid');
      if (toCents(entry?.payout_amount)) problems.push(`the entry is still owed ${entry.payout_amount}`);
      return verdict(problems, 'UNDO_INCOMPLETE', 'payment voided, nothing owed');
    });
  }

  return { run, undo };
}
