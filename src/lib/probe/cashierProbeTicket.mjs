/**
 * The cashier probe's chip runner ticket (2026-12-18): created, found in the
 * list, cancelled, then taken back out of the list.
 *
 * A cancelled ticket stays in the room's settings, so the route alone has no
 * clean undo. The last step removes the probe's own cancelled tickets with the
 * one writer of that value (deskCustomizationWrite.js, conditional on the
 * version read), so the room's list ends exactly as it began and nothing
 * accumulates. A ticket is the probe's only when its staff row asked for it and
 * the note carries the probe's key; any other ticket is left alone.
 */
import { DESK_VERSION_COLUMNS, patchDeskKeyIfUnchanged } from '../commander/deskCustomizationWrite.js';
import {
  answeredOk, refusedStep, single, toCents, verdict,
} from './cashierProbeShared.mjs';

export const PROBE_TICKET_NOTE = 'cashier-probe:';
const PATH = ['tc_config', 'chip_fills'];

export function isProbeTicket(ticket, config) {
  return Boolean(ticket) && String(ticket.venue_id) === String(config.venueId)
    && String(ticket.requested_by_id || '').toLowerCase() === config.staffId
    && String(ticket.note || '').startsWith(PROBE_TICKET_NOTE);
}

export function ticketCheck({ db, invoke, staff, config, step, amount, tableNumber }) {
  const readDesk = async () => await single(db.from('commander_venue_settings').select(DESK_VERSION_COLUMNS).eq('venue_id', config.venueId).maybeSingle());
  const listOf = (desk) => {
    const list = desk?.desk_customization?.tc_config?.chip_fills;
    return Array.isArray(list) ? list : [];
  };
  const readOwn = async () => listOf(await readDesk()).filter((t) => isProbeTicket(t, config));
  const cancel = async (ticket) => {
    const res = await invoke.fillTicket(staff, { venue_id: config.venueId, action: 'advance', ticket_id: ticket.id, next_status: 'cancelled' });
    return answeredOk(res) && res.body.data?.ticket?.status === 'cancelled' ? { detail: 'cancelled' } : refusedStep(res, 'TICKET_NOT_CANCELLED');
  };

  /** Cancel what is live, then take the probe's cancelled tickets out of the list. */
  async function undo(label) {
    await step(`${label}_undo`, async () => {
      const live = (await readOwn()).filter((t) => t.status !== 'cancelled');
      for (const ticket of live) {
        const out = await cancel(ticket);
        if (out.ok === false) return out;
      }
      return { detail: `${live.length} cancelled` };
    });
    return (await step(`${label}_undo_confirm`, async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const desk = await readDesk();
        const list = listOf(desk);
        // A ticket that could not be cancelled stays, for the next run to cancel.
        const kept = list.filter((t) => !(isProbeTicket(t, config) && t.status === 'cancelled'));
        const live = kept.filter((t) => isProbeTicket(t, config)).length;
        const left = live ? { ok: false, detail: `${live} probe ticket(s) are still live`, code: 'UNDO_INCOMPLETE' } : { detail: 'the list is as before' };
        if (kept.length === list.length) return left;
        const saved = await patchDeskKeyIfUnchanged(db, { venueId: config.venueId, readRow: desk, path: PATH, value: kept.length ? kept : null });
        if (saved.ok) return left;
        if (saved.error) return { ok: false, detail: saved.error.message || 'the list could not be saved', code: 'UNDO_INCOMPLETE' };
      }
      return { ok: false, detail: 'the settings kept changing', code: 'UNDO_INCOMPLETE' };
    })).ok;
  }

  async function run(note) {
    const sent = await step('fill_ticket', async () => {
      const res = await invoke.fillTicket(staff, { venue_id: config.venueId, action: 'create', ticket_type: 'table_fill', table_number: tableNumber, amount, note });
      return answeredOk(res) && res.body.data?.ticket?.id
        ? { detail: `requested ${amount}`, value: res.body.data.ticket.id } : refusedStep(res, 'TICKET_FAILED');
    });
    if (sent.ok) {
      await step('fill_ticket_confirm', async () => {
        const res = await invoke.listTickets(staff, { venue_id: config.venueId });
        if (!answeredOk(res)) return refusedStep(res, 'TICKET_LIST_FAILED');
        const mine = (res.body.data?.tickets || []).filter((t) => t.note === note);
        if (mine.length !== 1) return { ok: false, detail: `${mine.length} tickets in the list for one request`, code: 'TICKET_WRONG' };
        const [t] = mine;
        const problems = [];
        if (String(t.id) !== String(sent.value)) problems.push('the answered ticket is not the stored one');
        if (t.status !== 'requested') problems.push(`status ${t.status}`);
        if (toCents(t.amount) !== toCents(amount)) problems.push(`amount ${t.amount}, expected ${amount}`);
        if (Number(t.table_number) !== tableNumber) problems.push(`table ${t.table_number}`);
        return verdict(problems, 'TICKET_WRONG', 'one ticket, requested');
      });
    }
    return undo('fill_ticket');
  }

  return { run, undo, readOwn };
}
