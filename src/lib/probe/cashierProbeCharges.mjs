/**
 * The cashier probe's paid rebuy and add-on, each retried with its key (2026-12-22).
 *
 * On 2026-12-17 a paid member rebuy sent a second time with the same
 * idempotency key (a double tap, a network retry) was answered "Maximum Rebuys
 * Reached" instead of the original charge: tournamentChargeReplay.js tested
 * how the note BEGINS, and the member tag now leads the note, so the replay
 * was never recognised and the route's friendly pre-checks refused it. A
 * cashier seeing that refusal could collect the money again. Fixed by
 * noteBody() (cashMemberTag.js); nothing in production watched for it.
 *
 * On the entry the run has just registered this takes one paid rebuy and one
 * paid add-on through the real routes (tournaments/[id]/entries/[entryId]/
 * rebuy.js and addon.js) with a key, sends each again with the same key and
 * requires the second answer to be the replay: 200, `replayed: true`, still
 * one cash row, the row tagged to the member and readable as that kind of
 * charge for that entry. Each row is then voided through the Cashier void, the
 * path the probe uses for the buy-in, and the books must be as they were.
 *
 * The rebuy is taken first: commander_txn_tournament_rebuy puts the entry in
 * play, which is what an add-on needs. The voided rebuy leaves
 * that status and the counters on an entry the run then cancels.
 *
 * The probe tournament must allow both. A tournament that does not is a
 * failure that says what to set (CHARGE_SETTINGS_REQUIRED), never a skip:
 * a check that quietly stops checking is how the 12-17 regression went unseen.
 */
import { noteBody } from '../commander/cashMemberTag.js';
import { PROBE_VOID_REASON, answeredOk, describe, errorCode, refusedStep, single, toCents, verdict } from './cashierProbeShared.mjs';

/** What the probe tournament needs, in the words a failure uses. */
export const CHARGE_SETTINGS_REQUIRED = Object.freeze({
  rebuy: 'allows_rebuys true, rebuy_amount above 0, max_rebuys 1 (so a retry that is not replayed is refused, as on 2026-12-17) and rebuy_end_level empty or at least 1',
  addon: 'allows_addon true and addon_amount above 0',
});

/** The probe's own key for one charge; isProbeLedgerRow recognises it. */
export const CHARGE_KEY_PATTERN = /^cashier-probe:[0-9a-f-]{36}:(rebuy|addon)$/i;

const KIND_NOTE = { rebuy: /^Tournament Rebuy:/i, addon: /^Tournament Add-?on:/i };

/** Why the probe tournament cannot take this charge, or [] when it can. Pure. */
export function chargeSettingsProblems(kind, t) {
  const problems = [];
  if (!t) return ['the probe tournament could not be read'];
  if (kind === 'rebuy') {
    if (t.allows_rebuys !== true) problems.push('allows_rebuys is not true');
    if (!(Number(t.rebuy_amount) > 0)) problems.push(`rebuy_amount is ${t.rebuy_amount ?? 'empty'}`);
    if (t.max_rebuys == null || Number(t.max_rebuys) !== 1) problems.push(`max_rebuys is ${t.max_rebuys ?? 'empty (unlimited)'}`);
    if (t.rebuy_end_level != null && Number(t.rebuy_end_level) < 1) problems.push(`rebuy_end_level is ${t.rebuy_end_level}`);
  } else {
    if (t.allows_addon !== true) problems.push('allows_addon is not true');
    if (!(Number(t.addon_amount) > 0)) problems.push(`addon_amount is ${t.addon_amount ?? 'empty'}`);
  }
  return problems;
}

/**
 * deps: { db, invoke, staff, config, memberTag, step, skip, booksNow, newId }
 * run(entryId, buyInId, buyInTotal) takes both charges and undoes them.
 * Returns true when the books were left as they were before it started.
 */
export function chargeCheck({ db, invoke, staff, config, memberTag, step, skip, booksNow, newId }) {
  const readSettings = async () => single(db.from('commander_tournaments')
    .select('id, allows_rebuys, rebuy_amount, max_rebuys, rebuy_end_level, allows_addon, addon_amount')
    .eq('id', config.tournamentId).maybeSingle());
  const readEntry = async (entryId) => single(db.from('commander_tournament_entries')
    .select('id, status, rebuy_count, addon_taken').eq('id', entryId).maybeSingle());
  const rowsByKey = async (key) => await single(db.from('commander_cash_transactions')
    .select('id, venue_id, tournament_id, type, amount, payment_method, processed_by, notes, voided_at, void_reason')
    .eq('venue_id', config.venueId).eq('idempotency_key', key)) || [];

  // The add-on's receipt for the room printer (2026-12-24): one per add-on, retry or not.
  const receiptJobs = async (entryId) => await single(db.from('commander_print_jobs').select('id, status')
    .eq('venue_id', config.venueId).eq('job_type', 'addon').eq('payload->>entry_id', String(entryId))) || [];

  /** One charge's five checks. `amount` is what the tournament charges for it. */
  function charge(kind, entryId, amount) {
    const key = `cashier-probe:${newId()}:${kind}`;
    const route = kind === 'rebuy' ? invoke.rebuy : invoke.addon;
    const body = { tournament_id: config.tournamentId, entry_id: entryId, idempotency_key: key };
    return {
      key,
      async send() {
        const res = await route(staff, body);
        if (!answeredOk(res)) return refusedStep(res, 'CHARGE_FAILED');
        if (res.body.data?.replayed === true) {
          return { ok: false, detail: `the first ${kind} with a new key was answered as a replay`, code: 'FIRST_SEND_REPLAYED' };
        }
        return { detail: `charged ${amount}` };
      },
      async retry() {
        const res = await route(staff, body);
        if (!answeredOk(res)) {
          // The 2026-12-17 shape: the friendly pre-check refuses a charge that went through.
          return {
            ok: false,
            detail: `the same ${kind} sent again with its key was refused instead of replayed: ${describe(res)}`,
            code: errorCode(res?.body) || 'RETRY_REFUSED',
          };
        }
        if (res.body.data?.replayed !== true) {
          return { ok: false, detail: `the same ${kind} sent again was not answered as the replay`, code: 'RETRY_NOT_REPLAYED' };
        }
        return { detail: 'the same key answered the original charge' };
      },
      async confirm(liveIds, drawerDelta) {
        const [rows, entry] = await Promise.all([rowsByKey(key), readEntry(entryId)]);
        const problems = [];
        if (rows.length !== 1) problems.push(`${rows.length} cash rows for one ${kind}`);
        const row = rows[0];
        if (row) {
          if (row.voided_at) problems.push('the cash row is voided');
          if (row.type !== 'buy_in') problems.push(`type ${row.type}`);
          if (toCents(row.amount) !== toCents(amount)) problems.push(`amount ${row.amount}, expected ${amount}`);
          if (row.payment_method !== 'cash') problems.push(`paid by ${row.payment_method}`);
          if (String(row.tournament_id) !== config.tournamentId) problems.push('not linked to the tournament');
          if (String(row.processed_by || '').toLowerCase() !== config.staffId) problems.push('not recorded to the probe staff row');
          if (!String(row.notes || '').includes(memberTag)) problems.push('member tag missing');
          // What the replay reader (tournamentChargeReplay.js) needs to know it again.
          if (!KIND_NOTE[kind].test(noteBody(row.notes))) problems.push(`the note does not read as a ${kind}`);
          if (!String(row.notes || '').includes(`(ID: ${entryId})`)) problems.push('the note does not name the entry');
        }
        if (kind === 'rebuy' && Number(entry?.rebuy_count) !== 1) problems.push(`the entry has ${entry?.rebuy_count ?? 'no'} rebuys, expected 1`);
        if (kind === 'addon' && entry?.addon_taken !== true) problems.push('the entry is not marked as having taken the add-on');
        if (kind === 'addon') {
          const receipts = await receiptJobs(entryId);
          if (receipts.length !== 1) problems.push(`${receipts.length} receipts queued for the room printer, expected 1`);
        }
        problems.push(...await booksNow({ liveIds: row ? [...liveIds, row.id] : liveIds, drawerDelta }));
        return verdict(problems, 'CHARGE_WRONG', `one tagged row of ${amount}`);
      },
      async undo(sent) {
        if (kind === 'addon') {
          // The sandbox has no printer: its receipt is voided so they never pile up.
          for (const job of await receiptJobs(entryId)) {
            if (job.status === 'queued') await single(db.from('commander_print_jobs').update({ status: 'voided', error: PROBE_VOID_REASON }).eq('id', job.id).eq('status', 'queued'));
          }
        }
        const live = (await rowsByKey(key)).filter((r) => !r.voided_at);
        if (!live.length) return sent ? { ok: false, detail: 'no live row to void', code: 'LEDGER_ROW_MISSING' } : { detail: 'nothing was written' };
        const failed = [];
        for (const row of live) {
          const res = await invoke.voidCash(staff, { transaction_id: row.id, void_reason: PROBE_VOID_REASON });
          if (!answeredOk(res)) failed.push(describe(res));
        }
        return failed.length
          ? { ok: false, detail: failed.join('; '), code: 'VOID_FAILED' }
          : { detail: `voided through the cashier void${live.length > 1 ? ` (${live.length} rows)` : ''}` };
      },
      async undoConfirm(liveIds, drawerDelta) {
        const rows = await rowsByKey(key);
        const problems = [...await booksNow({ liveIds, drawerDelta })];
        if (rows.some((r) => !r.voided_at)) problems.push('the cash row is still live');
        else if (rows.some((r) => r.void_reason !== PROBE_VOID_REASON)) problems.push('the void has another reason');
        return verdict(problems, 'UNDO_INCOMPLETE', 'voided, the books as before');
      },
    };
  }

  async function run(entryId, buyInId, buyInTotal) {
    const settings = await step('charge_settings', async () => {
      const t = await readSettings();
      return { value: t, detail: 'read' };
    });
    const t = settings.value;
    const base = { liveIds: [buyInId], drawerDelta: buyInTotal };

    // The rebuy.
    let restored = true;
    let inPlay = false;
    const rebuyProblems = chargeSettingsProblems('rebuy', t);
    if (!settings.ok) {
      skip('rebuy', 'not started: the probe tournament could not be read', 'STOPPED');
    } else if (rebuyProblems.length) {
      await step('rebuy', async () => ({
        ok: false,
        detail: `the probe tournament cannot take a paid rebuy (${rebuyProblems.join('; ')}); set ${CHARGE_SETTINGS_REQUIRED.rebuy}`,
        code: 'PROBE_TOURNAMENT_NOT_CONFIGURED',
      }));
    } else {
      const amount = Number(t.rebuy_amount);
      const c = charge('rebuy', entryId, amount);
      const sent = await step('rebuy', () => c.send());
      if (sent.ok) {
        inPlay = true;
        await step('rebuy_retry', () => c.retry());
        await step('rebuy_confirm', () => c.confirm(base.liveIds, base.drawerDelta + amount));
      }
      await step('rebuy_undo', () => c.undo(sent.ok));
      restored = (await step('rebuy_undo_confirm', () => c.undoConfirm(base.liveIds, base.drawerDelta))).ok;
    }

    // The add-on, on an entry the rebuy put in play.
    const addonProblems = chargeSettingsProblems('addon', t);
    if (!settings.ok) {
      skip('addon', 'not started: the probe tournament could not be read', 'STOPPED');
    } else if (addonProblems.length) {
      await step('addon', async () => ({
        ok: false,
        detail: `the probe tournament cannot take a paid add-on (${addonProblems.join('; ')}); set ${CHARGE_SETTINGS_REQUIRED.addon}`,
        code: 'PROBE_TOURNAMENT_NOT_CONFIGURED',
      }));
    } else if (!restored) {
      skip('addon', 'not started: the rebuy was not undone', 'STOPPED');
    } else if (!inPlay) {
      skip('addon', 'not started: an add-on needs an entry in play, and the rebuy that puts it there did not land', 'STOPPED');
    } else {
      const amount = Number(t.addon_amount);
      const c = charge('addon', entryId, amount);
      const sent = await step('addon', () => c.send());
      if (sent.ok) {
        await step('addon_retry', () => c.retry());
        await step('addon_confirm', () => c.confirm(base.liveIds, base.drawerDelta + amount));
      }
      await step('addon_undo', () => c.undo(sent.ok));
      restored = (await step('addon_undo_confirm', () => c.undoConfirm(base.liveIds, base.drawerDelta))).ok && restored;
    }
    return restored;
  }

  return { run };
}
