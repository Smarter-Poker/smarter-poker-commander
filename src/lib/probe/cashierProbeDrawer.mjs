/**
 * The cashier probe's own cash drawer (2026-12-18): opened by the probe staff,
 * one buy-in taken in and voided back out, cash added and dropped, then counted
 * and closed with nothing over or short.
 *
 * Once per business day, because a closed drawer can never be deleted. The
 * day's drawer counts as checked only when it is closed at exactly the expected
 * figures AND carries PASS_NOTE, which is sent only when every step before the
 * close passed. A drawer whose check failed does not count, so the next hour
 * checks again and a broken drawer fails every hour, not once a day (the
 * dispatcher alerts after two failures in a row).
 *
 * A drawer is the probe's only when it is held by the probe staff row (no
 * account, no PIN) in the sandbox and was opened with a key only the probe
 * makes. One left open by a killed run is closed by the next; any other is
 * never touched.
 */
import {
  answeredOk, describe, errorCode, refusedStep, single, toCents, verdict,
} from './cashierProbeShared.mjs';

export const PASS_NOTE = 'Cashier Probe Passed';
export const INCOMPLETE_NOTE = 'Cashier Probe Incomplete';
export const RECOVERY_NOTE = 'Cashier Probe Recovery';
const OPENING = 100;
const ADD = 50;
const DROP = 20;
const EXPECTED = OPENING + ADD - DROP;

export function isProbeDrawer(drawer, config) {
  return Boolean(drawer) && String(drawer.venue_id) === String(config.venueId)
    && String(drawer.staff_id || '').toLowerCase() === config.staffId
    && String(drawer.idempotency_key || '').startsWith(`drawer:${config.venueId}:cashier-probe:`);
}

/** The probe's finished check of the day, as GET cashier/drawers shows it. */
export function isPassedDrawer(d) {
  return d?.mine === true && d.status === 'closed' && d.variance_note === PASS_NOTE
    && toCents(d.opening_cash) === toCents(OPENING) && toCents(d.expected_cash) === toCents(EXPECTED)
    && toCents(d.counted_cash) === toCents(EXPECTED) && d.variance !== null && toCents(d.variance) === 0;
}

export function drawerCheck({ db, invoke, staff, config, step, skip, operation, buyIn, amount, tooLateToStart, late }) {
  /** Drawers the probe staff holds that are not closed, the probe's or not. */
  const readHeld = async () => await single(db.from('commander_cashier_drawers')
    .select('id, venue_id, staff_id, status, idempotency_key, opened_at')
    .eq('venue_id', config.venueId).eq('staff_id', config.staffId).in('status', ['open', 'counting'])) || [];
  const post = (body, key) => invoke.drawer(staff, { venue_id: config.venueId, ...body, ...(key ? { idempotency_key: key } : {}) });
  const list = async () => {
    const res = await invoke.listDrawers(staff, { venue_id: config.venueId });
    if (!answeredOk(res) || !Array.isArray(res.body.data?.drawers)) throw new Error(`the drawers could not be listed: ${describe(res)}`);
    return res.body.data;
  };
  const seen = async (id) => (await list()).drawers.find((d) => String(d.id) === String(id));

  /** What the drawer screen says it should hold; a cashier is not told before the count. */
  const holds = async (id, amount) => {
    const { drawers, can_manage: told } = await list();
    const now = drawers.find((d) => String(d.id) === String(id));
    if (now && !told) return [];
    return toCents(now?.expected_cash) === toCents(amount) ? [] : [`the drawer should hold ${amount}, it says ${now?.expected_cash}`];
  };

  /** Close drawers an earlier run left open, at what they should hold. */
  async function recover(held) {
    for (const drawer of held.filter((d) => isProbeDrawer(d, config))) {
      await step('leftover_close_drawer', async () => {
        // Unreadable: close it with the difference explained, never leave it open.
        const expected = Number((await seen(drawer.id).catch(() => null))?.expected_cash) || 0;
        const res = await post({ action: 'close', drawer_id: drawer.id, counted_cash: expected, note: RECOVERY_NOTE });
        return answeredOk(res) ? { detail: `closed at ${expected}` } : refusedStep(res, 'DRAWER_NOT_CLOSED');
      });
    }
  }

  /** Returns false only when money was left on the books. */
  async function run(runKey) {
    let due = false;
    let allOk = true;
    const check = async (name, fn) => {
      const out = await step(name, fn);
      allOk = allOk && out.ok;
      return out;
    };
    await step('drawer_day', async () => {
      const [day, held] = await Promise.all([list(), readHeld()]);
      if (held.length) {
        return { ok: false, detail: 'the probe staff row still holds a drawer; none was opened', code: 'DRAWER_STILL_OPEN' };
      }
      const passed = day.drawers.find(isPassedDrawer);
      if (passed) skip('cashier_drawer', `already checked on business day ${day.business_date}; a closed drawer is kept, so one a day`, 'DONE_TODAY');
      due = !passed;
      return { detail: passed ? 'checked today' : `due for ${day.business_date}` };
    });
    if (!due) return true;
    if (tooLateToStart()) {
      await step('drawer_time_budget', async () => ({ ok: false, detail: 'the run was too slow to check the drawer', code: 'TIME_BUDGET' }));
      return true;
    }

    const key = `${runKey}:drawer`;
    const open = { action: 'open', opening_cash: OPENING };
    let id = null;
    let restored = true;
    await check('drawer_open', async () => {
      const res = await post(open, `${key}:open`);
      if (!answeredOk(res, 201) || !res.body.data?.drawer_id) return refusedStep(res, 'DRAWER_NOT_OPENED');
      id = res.body.data.drawer_id;
      return { detail: `opened with ${OPENING}` };
    });
    if (id) {
      // Neither writes anything when the drawer works, so they need not wait for each other.
      const repeated = check('drawer_open_retry', async () => {
        const res = await post(open, `${key}:open`);
        return answeredOk(res) && res.body.replayed === true && String(res.body.data?.drawer_id) === String(id)
          ? { detail: 'the same key answered the same drawer' }
          : { ok: false, detail: `the repeat was not answered with the original drawer: ${describe(res)}`, code: 'RETRY_NOT_REPLAYED' };
      });
      await check('drawer_second_open', async () => {
        const res = await post(open, `${key}:second`);
        const held = await readHeld();
        return res?.status === 409 && errorCode(res.body) === 'DRAWER_ALREADY_OPEN' && held.length === 1
          ? { detail: 'a second drawer is refused' }
          : { ok: false, detail: `a second drawer was answered ${describe(res)}; ${held.length} open`, code: 'SECOND_DRAWER_OPENED' };
      });
      await repeated;
      if (!late()) {
        const sale = await operation({
          name: 'drawer_buy_in',
          ...buyIn(`${key}:buy_in`),
          drawer: { id, holds: (undone) => holds(id, undone ? OPENING : OPENING + amount) },
        });
        restored = sale.restored;
        allOk = allOk && sale.ok;
      }
      if (restored && !late()) {
        const move = (direction, cash) => post({ action: 'move', drawer_id: id, direction, amount: cash, note: 'Cashier Probe' }, `${key}:${direction}`);
        await check('drawer_add', async () => {
          const res = await move('add', ADD);
          return answeredOk(res, 201) ? { detail: `${ADD} from the bank` } : refusedStep(res, 'MOVE_FAILED');
        });
        const again = check('drawer_add_retry', async () => {
          const res = await move('add', ADD);
          return answeredOk(res) && res.body.replayed === true ? { detail: 'the same key moved nothing' }
            : { ok: false, detail: `the repeat was not answered as a repeat: ${describe(res)}`, code: 'RETRY_NOT_REPLAYED' };
        });
        await check('drawer_drop', async () => {
          const res = await move('drop', DROP);
          return answeredOk(res, 201) ? { detail: `${DROP} to the bank` } : refusedStep(res, 'MOVE_FAILED');
        });
        await again;
        await check('drawer_moves_confirm', async () => {
          const [rows, problems] = await Promise.all([
            single(db.from('commander_cashier_drawer_moves').select('id, amount').eq('drawer_id', id)), holds(id, EXPECTED),
          ]);
          const amounts = (rows || []).map((r) => Number(r.amount)).sort((a, b) => b - a);
          if (amounts.join() !== [ADD, -DROP].join()) problems.push(`moves ${amounts.join(', ') || 'none'}, expected ${ADD}, -${DROP}`);
          return verdict(problems, 'MOVES_WRONG', `${EXPECTED} in the drawer`);
        });
      }
      if (late()) {
        await check('drawer_time_budget', async () => ({ ok: false, detail: 'the run was too slow to finish the drawer check', code: 'TIME_BUDGET' }));
      }
    }

    // Whatever happened above (an open that was never answered too), close it.
    await step('drawer_close', async () => {
      const mine = (await readHeld()).filter((d) => isProbeDrawer(d, config));
      if (!mine.length) return id ? { ok: false, detail: 'the drawer is no longer open', code: 'DRAWER_MISSING' } : { detail: 'nothing was opened' };
      const problems = [];
      for (const drawer of mine) {
        const res = await post({ action: 'close', drawer_id: drawer.id, counted_cash: EXPECTED, note: allOk ? PASS_NOTE : INCOMPLETE_NOTE });
        if (!answeredOk(res)) problems.push(describe(res));
        else if (allOk && (toCents(res.body.data?.expected_cash) !== toCents(EXPECTED) || toCents(res.body.data?.variance) !== 0)) {
          problems.push(`expected ${res.body.data?.expected_cash}, counted ${EXPECTED}, variance ${res.body.data?.variance}`);
        }
      }
      return verdict(problems, 'DRAWER_CLOSE_WRONG', allOk ? `counted ${EXPECTED}, nothing over or short` : 'closed, not counted as checked');
    });
    if (id) {
      await step('drawer_close_confirm', async () => {
        const [stored, held] = await Promise.all([seen(id), readHeld()]);
        const problems = [];
        if (held.length) problems.push('the probe staff row still holds a drawer');
        if (stored?.status !== 'closed') problems.push(`the drawer is ${stored?.status || 'missing'}`);
        else if (allOk && !isPassedDrawer(stored)) {
          problems.push(`stored expected ${stored.expected_cash}, counted ${stored.counted_cash}, variance ${stored.variance}`);
        }
        return verdict(problems, 'DRAWER_CLOSE_WRONG', 'closed and kept');
      });
    }
    return restored;
  }

  return { run, recover, readHeld };
}
