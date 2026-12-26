/**
 * Extended hourly cashier probe checks (Phase 3, Item 14):
 *  - `opening_bank_check`: saves an opening bank via `PATCH /api/commander/cashier`
 *    (`action: 'set_opening_bank'`), verifies `GET /api/commander/cashier`
 *    `summary.opening_bank` reflects it, and restores the original `last_open_day`
 *    record so zero residue remains.
 *  - `chip_preorder_check`: creates a $10 chip pre-order in the sandbox via
 *    `pages/api/cashier/chip-preorder.js`, verifies it appears in
 *    `GET /api/commander/cashier/chip-preorder`, cancels and deletes its own
 *    sandbox pre-order entry, and confirms 0 leftover pre-orders.
 *  - `player_box_check`: deposits $10 into sandbox box `PROBE-BOX-1` via
 *    `pages/api/cashier/player-boxes.js` with an idempotency key, replays the
 *    exact same idempotency key to verify `replayed: true` (balance stays $10,
 *    never $20), withdraws $10 back to $0, and removes `PROBE-BOX-1` from
 *    `desk_customization` (and `commander_player_boxes` when installed) so zero
 *    residue accumulates.
 *
 * Includes startup leftover detection and cleanup if a prior run was interrupted.
 */
import cashierHandler from '../../../pages/api/cashier.js';
import chipPreorderHandler, { parseChipPreorderRow } from '../../../pages/api/cashier/chip-preorder.js';
import playerBoxesHandler from '../../../pages/api/cashier/player-boxes.js';
import { DESK_VERSION_COLUMNS, patchDeskKeyIfUnchanged } from '../commander/deskCustomizationWrite.js';
import { isMissingTableError } from '../commander/dedicatedLedgerAdapter.js';
import { answeredOk, refusedStep, single, toCents, verdict } from './cashierProbeShared.mjs';
import { PROBE_TICKET_NOTE } from './cashierProbeTicket.mjs';

export const PROBE_BOX_NUMBER = 'PROBE-BOX-1';
export const PROBE_DEFAULT_OPENING_BANK = 250;
export const PROBE_ALT_OPENING_BANK = 275;

const OPEN_DAY_PATH = ['tc_config', 'last_open_day'];
const PLAYER_BOXES_PATH = ['tc_config', 'player_boxes'];

async function callInProcess(handler, { method, url, query = {}, body = {}, session, headers: extraHeaders = {} }) {
  const captured = { status: 200, body: null };
  const headers = {};
  const res = {
    statusCode: 200,
    headersSent: false,
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; return this; },
    getHeader(k) { return headers[String(k).toLowerCase()]; },
    status(code) { this.statusCode = code; captured.status = code; return this; },
    json(payload) { captured.body = payload; captured.status = this.statusCode; this.headersSent = true; return this; },
    end() { this.headersSent = true; return this; },
  };
  const req = {
    method,
    url,
    query,
    body,
    headers: {
      'content-type': 'application/json',
      'x-staff-session': JSON.stringify(session),
      'user-agent': 'commander-cashier-probe',
      ...extraHeaders,
    },
  };
  await handler(req, res);
  return captured;
}

export function isProbeOpeningBankRecord(rec, config) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return false;
  const staffId = String(config.staffId || '').toLowerCase();
  if (!staffId) return false;
  return (
    String(rec.opened_by || '').toLowerCase() === staffId ||
    String(rec.bank_updated_by || '').toLowerCase() === staffId
  );
}

export function isProbePreorderRow(row, config) {
  if (!row || String(row.venue_id) !== String(config.venueId)) return false;
  if (String(row.reason || '') !== 'chip_fill') return false;
  const parsed = parseChipPreorderRow(row);
  if (!parsed) return false;
  return String(parsed.notes || '').startsWith(PROBE_TICKET_NOTE);
}

export function isProbePlayerBox(box) {
  if (!box || typeof box !== 'object') return false;
  return String(box.box_number || '').trim().toUpperCase() === PROBE_BOX_NUMBER;
}

export function extendedChecks({ db, invoke, staff, coSignSession = null, config, step, amount }) {
  const readDesk = async () =>
    await single(
      db.from('commander_venue_settings').select(DESK_VERSION_COLUMNS).eq('venue_id', config.venueId).maybeSingle(),
    );

  const callSetOpeningBank = (body) =>
    typeof invoke.setOpeningBank === 'function'
      ? invoke.setOpeningBank(staff, body)
      : callInProcess(cashierHandler, { method: 'PATCH', url: '/api/commander/cashier', body, session: staff });

  const callReadCashier = (query) =>
    typeof invoke.readCashierSummary === 'function'
      ? invoke.readCashierSummary(staff, query)
      : callInProcess(cashierHandler, { method: 'GET', url: '/api/commander/cashier', query, session: staff });

  const callCreatePreorder = (body) =>
    typeof invoke.createChipPreorder === 'function'
      ? invoke.createChipPreorder(staff, body)
      : callInProcess(chipPreorderHandler, { method: 'POST', url: '/api/commander/cashier/chip-preorder', body, session: staff });

  const callListPreorders = (query) =>
    typeof invoke.listChipPreorders === 'function'
      ? invoke.listChipPreorders(staff, query)
      : callInProcess(chipPreorderHandler, { method: 'GET', url: '/api/commander/cashier/chip-preorder', query, session: staff });

  const callCancelPreorder = (body) =>
    typeof invoke.cancelChipPreorder === 'function'
      ? invoke.cancelChipPreorder(staff, body)
      : callInProcess(chipPreorderHandler, { method: 'PATCH', url: '/api/commander/cashier/chip-preorder', body, session: staff });

  const callPlayerBox = (body) =>
    typeof invoke.playerBox === 'function'
      ? invoke.playerBox(staff, body)
      : callInProcess(playerBoxesHandler, {
          method: 'POST',
          url: '/api/commander/cashier/player-boxes',
          body,
          session: staff,
          headers: {
            ...(body?.idempotency_key ? { 'x-idempotency-key': body.idempotency_key } : {}),
            ...(coSignSession ? { 'x-second-staff-session': JSON.stringify(coSignSession) } : {}),
          },
        });

  const callListPlayerBoxes = (query) =>
    typeof invoke.listPlayerBoxes === 'function'
      ? invoke.listPlayerBoxes(staff, query)
      : callInProcess(playerBoxesHandler, { method: 'GET', url: '/api/commander/cashier/player-boxes', query, session: staff });

  async function readOwnPreorderRows() {
    const { data, error } = await db
      .from('commander_floor_calls')
      .select('id, venue_id, table_number, reason, description, priority, status, called_by, created_at')
      .eq('venue_id', config.venueId)
      .eq('reason', 'chip_fill')
      .like('description', `%${PROBE_TICKET_NOTE}%`)
      .limit(50);
    if (error) {
      if (isMissingTableError(error)) return [];
      throw new Error(error.message || 'failed to read probe pre-orders');
    }
    return (Array.isArray(data) ? data : []).filter((r) => isProbePreorderRow(r, config));
  }

  async function readDedicatedProbeBoxes() {
    const { data, error } = await db
      .from('commander_player_boxes')
      .select('id, venue_id, box_number, updated_at, opened_at')
      .eq('venue_id', config.venueId)
      .eq('box_number', PROBE_BOX_NUMBER)
      .limit(10);
    if (error) {
      if (isMissingTableError(error)) return [];
      throw new Error(error.message || 'failed to read dedicated probe boxes');
    }
    return Array.isArray(data) ? data : [];
  }

  async function readLeftovers() {
    const [desk, preorders, dedicatedBoxes] = await Promise.all([
      readDesk(),
      readOwnPreorderRows(),
      readDedicatedProbeBoxes(),
    ]);
    const rec = desk?.desk_customization?.tc_config?.last_open_day;
    const probeOpeningBank = isProbeOpeningBankRecord(rec, config) ? rec : null;
    const jsonbBoxes = Array.isArray(desk?.desk_customization?.tc_config?.player_boxes)
      ? desk.desk_customization.tc_config.player_boxes.filter(isProbePlayerBox)
      : [];
    const timestamps = [
      ...(probeOpeningBank ? [probeOpeningBank.bank_updated_at || probeOpeningBank.opened_at] : []),
      ...preorders.map((p) => p.created_at),
      ...jsonbBoxes.map((b) => b.updated_at || b.opened_at),
      ...dedicatedBoxes.map((b) => b.updated_at || b.opened_at),
    ].filter(Boolean);
    return {
      probeOpeningBank,
      preorders,
      hasProbeBox: jsonbBoxes.length > 0 || dedicatedBoxes.length > 0,
      timestamps,
    };
  }

  async function restoreOpeningBankState(targetValue) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const desk = await readDesk();
      if (!desk) return { ok: true };
      const current = desk?.desk_customization?.tc_config?.last_open_day ?? null;
      if (targetValue === null && (current === null || current === undefined)) {
        return { ok: true };
      }
      const saved = await patchDeskKeyIfUnchanged(db, {
        venueId: config.venueId,
        readRow: desk,
        path: OPEN_DAY_PATH,
        value: targetValue,
      });
      if (saved.ok) return { ok: true };
      if (saved.error) return { ok: false, detail: saved.error.message || 'could not restore opening bank' };
    }
    return { ok: false, detail: 'opening bank settings kept changing' };
  }

  async function purgeProbePreorders() {
    const rows = await readOwnPreorderRows();
    for (const row of rows) {
      if (row.status !== 'cancelled' && row.status !== 'resolved') {
        const res = await callCancelPreorder({
          venue_id: config.venueId,
          id: row.id,
          stage: 'cancelled',
          resolution: 'Cashier Probe Cleanup',
        });
        if (!answeredOk(res)) return refusedStep(res, 'PREORDER_CANCEL_FAILED');
      }
      const ref = db.from('commander_floor_calls');
      if (typeof ref.delete === 'function') {
        const { error } = await ref
          .delete()
          .eq('id', row.id)
          .eq('venue_id', config.venueId);
        if (error && !isMissingTableError(error)) {
          return { ok: false, detail: error.message || 'could not remove cancelled pre-order', code: 'UNDO_INCOMPLETE' };
        }
      }
    }
    return { ok: true };
  }

  async function purgeProbePlayerBoxes() {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const desk = await readDesk();
      if (!desk) break;
      const list = Array.isArray(desk?.desk_customization?.tc_config?.player_boxes)
        ? desk.desk_customization.tc_config.player_boxes
        : [];
      const kept = list.filter((b) => !isProbePlayerBox(b));
      if (kept.length === list.length) break;
      const saved = await patchDeskKeyIfUnchanged(db, {
        venueId: config.venueId,
        readRow: desk,
        path: PLAYER_BOXES_PATH,
        value: kept.length ? kept : null,
      });
      if (saved.ok) break;
      if (saved.error) {
        return { ok: false, detail: saved.error.message || 'could not remove probe player box', code: 'UNDO_INCOMPLETE' };
      }
    }

    const boxRef = db.from('commander_player_boxes');
    if (typeof boxRef.delete === 'function') {
      const { error: delBoxErr } = await boxRef
        .delete()
        .eq('venue_id', config.venueId)
        .eq('box_number', PROBE_BOX_NUMBER);
      if (delBoxErr && !isMissingTableError(delBoxErr)) {
        return { ok: false, detail: delBoxErr.message || 'could not remove dedicated probe box', code: 'UNDO_INCOMPLETE' };
      }
    }

    const actRef = db.from('commander_activity_log');
    if (typeof actRef.delete === 'function') {
      const { error: delActErr } = await actRef
        .delete()
        .eq('venue_id', config.venueId)
        .like('event_type', 'player_box_%');
      if (delActErr && !isMissingTableError(delActErr)) {
        // Activity log cleanup is best-effort; do not mask primary box cleanup
      }
    }

    return { ok: true };
  }

  async function recover(leftovers) {
    if (leftovers?.probeOpeningBank) {
      await step('no_leftover_opening_bank', async () => ({
        ok: false,
        detail: 'probe opening bank left behind by an earlier run',
        code: 'LEFTOVER_OPENING_BANK',
      }));
      await restoreOpeningBankState(null);
    }
    if (leftovers?.preorders?.length) {
      await step('no_leftover_preorder', async () => ({
        ok: false,
        detail: `${leftovers.preorders.length} chip pre-order(s) left by an earlier run`,
        code: 'LEFTOVER_PREORDER',
      }));
      await purgeProbePreorders();
    }
    if (leftovers?.hasProbeBox) {
      await step('no_leftover_player_box', async () => ({
        ok: false,
        detail: `${PROBE_BOX_NUMBER} left behind by an earlier run`,
        code: 'LEFTOVER_PLAYER_BOX',
      }));
      await purgeProbePlayerBoxes();
    }
  }

  async function runOpeningBank() {
    return (
      await step('opening_bank_check', async () => {
        const beforeDesk = await readDesk();
        const rawPrior = beforeDesk?.desk_customization?.tc_config?.last_open_day;
        const priorRec =
          rawPrior && typeof rawPrior === 'object' && !Array.isArray(rawPrior)
            ? JSON.parse(JSON.stringify(rawPrior))
            : null;
        const targetBank =
          priorRec && toCents(priorRec.opening_bank) === toCents(PROBE_DEFAULT_OPENING_BANK)
            ? PROBE_ALT_OPENING_BANK
            : PROBE_DEFAULT_OPENING_BANK;

        let checkFailure = null;
        try {
          const patchRes = await callSetOpeningBank({
            action: 'set_opening_bank',
            venue_id: config.venueId,
            opening_bank: targetBank,
          });
          if (!answeredOk(patchRes)) {
            checkFailure = refusedStep(patchRes, 'OPENING_BANK_SET_FAILED');
          } else if (toCents(patchRes.body?.data?.opening_bank) !== toCents(targetBank)) {
            checkFailure = {
              ok: false,
              detail: `PATCH answered opening_bank ${patchRes.body?.data?.opening_bank}, expected ${targetBank}`,
              code: 'OPENING_BANK_WRONG',
            };
          } else {
            const getRes = await callReadCashier({ venue_id: String(config.venueId), date: 'today' });
            if (!answeredOk(getRes)) {
              checkFailure = refusedStep(getRes, 'OPENING_BANK_READ_FAILED');
            } else if (toCents(getRes.body?.summary?.opening_bank) !== toCents(targetBank)) {
              checkFailure = {
                ok: false,
                detail: `GET summary.opening_bank is ${getRes.body?.summary?.opening_bank}, expected ${targetBank}`,
                code: 'OPENING_BANK_WRONG',
              };
            }
          }
        } finally {
          const restored = await restoreOpeningBankState(priorRec);
          if (!restored.ok && !checkFailure) {
            checkFailure = { ok: false, detail: restored.detail, code: 'UNDO_INCOMPLETE' };
          }
        }

        if (checkFailure) return checkFailure;
        const afterDesk = await readDesk();
        const afterRec = afterDesk?.desk_customization?.tc_config?.last_open_day ?? null;
        if (JSON.stringify(afterRec) !== JSON.stringify(priorRec)) {
          return { ok: false, detail: 'opening bank state did not return to its prior value', code: 'UNDO_INCOMPLETE' };
        }
        return { detail: `verified ${targetBank} and restored prior opening bank` };
      })
    ).ok;
  }

  async function runChipPreorder(runKey, entrantName) {
    return (
      await step('chip_preorder_check', async () => {
        const note = `${PROBE_TICKET_NOTE}${runKey}`;
        let createdId = null;
        let checkFailure = null;
        try {
          const createRes = await callCreatePreorder({
            venue_id: config.venueId,
            player_name: entrantName || 'Cashier Probe',
            member_id: config.memberId,
            table_number: 1,
            denominations: { '5': 2, '25': 0, '100': 0 },
            total_amount: amount,
            notes: note,
          });
          if (!answeredOk(createRes, 201) || !createRes.body?.data?.order?.id) {
            checkFailure = refusedStep(createRes, 'PREORDER_CREATE_FAILED');
          } else {
            createdId = createRes.body.data.order.id;
            const listRes = await callListPreorders({ venue_id: String(config.venueId) });
            if (!answeredOk(listRes)) {
              checkFailure = refusedStep(listRes, 'PREORDER_LIST_FAILED');
            } else {
              const matching = (listRes.body?.data?.orders || []).filter((o) => o.notes === note);
              const problems = [];
              if (matching.length !== 1) problems.push(`${matching.length} pre-orders found, expected 1`);
              else {
                const [ord] = matching;
                if (String(ord.id) !== String(createdId)) problems.push('listed pre-order id mismatch');
                if (toCents(ord.total_amount) !== toCents(amount)) problems.push(`amount ${ord.total_amount}, expected ${amount}`);
                if (ord.stage !== 'requested') problems.push(`stage ${ord.stage}, expected requested`);
              }
              if (problems.length) {
                checkFailure = { ok: false, detail: problems.join('; '), code: 'PREORDER_WRONG' };
              }
            }
          }
        } finally {
          const cleaned = await purgeProbePreorders();
          if (cleaned.ok === false && !checkFailure) checkFailure = cleaned;
        }

        if (checkFailure) return checkFailure;
        const verifyClean = await callListPreorders({ venue_id: String(config.venueId) });
        if (!answeredOk(verifyClean)) return refusedStep(verifyClean, 'PREORDER_LIST_FAILED');
        const dbRows = await readOwnPreorderRows();
        const leftoverCount =
          (verifyClean.body?.data?.orders || []).filter((o) =>
            String(o?.notes || '').startsWith(PROBE_TICKET_NOTE),
          ).length + dbRows.length;
        return verdict(
          leftoverCount ? [`${leftoverCount} leftover probe pre-order(s)`] : [],
          'UNDO_INCOMPLETE',
          `created ${amount}, listed, cancelled and cleaned`,
        );
      })
    ).ok;
  }

  async function runPlayerBox(runKey, entrantName) {
    return (
      await step('player_box_check', async () => {
        const depositKey = `${runKey}:box:deposit`;
        const withdrawKey = `${runKey}:box:withdraw`;
        const note = `${PROBE_TICKET_NOTE}${runKey}`;
        let checkFailure = null;

        try {
          const depRes = await callPlayerBox({
            venue_id: config.venueId,
            action: 'deposit',
            box_number: PROBE_BOX_NUMBER,
            player_name: entrantName || 'Cashier Probe',
            member_id: config.memberId,
            amount,
            note,
            idempotency_key: depositKey,
          });
          if (!answeredOk(depRes)) {
            checkFailure = refusedStep(depRes, 'PLAYER_BOX_DEPOSIT_FAILED');
          } else if (toCents(depRes.body?.data?.box?.balance) !== toCents(amount)) {
            checkFailure = {
              ok: false,
              detail: `deposit balance ${depRes.body?.data?.box?.balance}, expected ${amount}`,
              code: 'PLAYER_BOX_WRONG',
            };
          } else {
            const replayRes = await callPlayerBox({
              venue_id: config.venueId,
              action: 'deposit',
              box_number: PROBE_BOX_NUMBER,
              player_name: entrantName || 'Cashier Probe',
              member_id: config.memberId,
              amount,
              note,
              idempotency_key: depositKey,
            });
            if (!answeredOk(replayRes)) {
              checkFailure = refusedStep(replayRes, 'PLAYER_BOX_REPLAY_FAILED');
            } else if (
              replayRes.body?.replayed !== true ||
              toCents(replayRes.body?.data?.box?.balance) !== toCents(amount)
            ) {
              checkFailure = {
                ok: false,
                detail: `replay answered replayed=${replayRes.body?.replayed}, balance=${replayRes.body?.data?.box?.balance}`,
                code: 'PLAYER_BOX_REPLAY_WRONG',
              };
            } else {
              const wdRes = await callPlayerBox({
                venue_id: config.venueId,
                action: 'withdraw',
                box_number: PROBE_BOX_NUMBER,
                amount,
                note: `${note}:withdraw`,
                idempotency_key: withdrawKey,
              });
              if (!answeredOk(wdRes)) {
                checkFailure = refusedStep(wdRes, 'PLAYER_BOX_WITHDRAW_FAILED');
              } else if (toCents(wdRes.body?.data?.box?.balance) !== 0) {
                checkFailure = {
                  ok: false,
                  detail: `post-withdraw balance ${wdRes.body?.data?.box?.balance}, expected 0`,
                  code: 'PLAYER_BOX_WRONG',
                };
              }
            }
          }
        } finally {
          const cleaned = await purgeProbePlayerBoxes();
          if (cleaned.ok === false && !checkFailure) checkFailure = cleaned;
        }

        if (checkFailure) return checkFailure;
        const listRes = await callListPlayerBoxes({ venue_id: String(config.venueId) });
        if (!answeredOk(listRes)) return refusedStep(listRes, 'PLAYER_BOX_LIST_FAILED');
        const [afterDesk, dedicatedAfter] = await Promise.all([
          readDesk(),
          readDedicatedProbeBoxes(),
        ]);
        const remainingDesk = Array.isArray(afterDesk?.desk_customization?.tc_config?.player_boxes)
          ? afterDesk.desk_customization.tc_config.player_boxes.filter(isProbePlayerBox).length
          : 0;
        const remaining =
          (listRes.body?.data?.boxes || []).filter(isProbePlayerBox).length +
          remainingDesk +
          dedicatedAfter.length;
        return verdict(
          remaining ? [`${remaining} leftover ${PROBE_BOX_NUMBER} entry`] : [],
          'UNDO_INCOMPLETE',
          `deposited ${amount}, replayed idempotently, withdrew to 0 and removed ${PROBE_BOX_NUMBER}`,
        );
      })
    ).ok;
  }

  return {
    readLeftovers,
    recover,
    runOpeningBank,
    runChipPreorder,
    runPlayerBox,
  };
}
