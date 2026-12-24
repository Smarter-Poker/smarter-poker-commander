/**
 * Every chip ever put on the tables of one event, and how that compares with
 * the stacks as last counted.
 *
 * Average stack is chips issued / players left. The database keeps
 * total_chips_in_play and average_stack as a sum of the last typed counts: a
 * bust sets that player to 0 and nobody recounts the rest, so the average stood
 * still at the starting stack while the field shrank (2026-12-24). Every route
 * that sends those two columns out passes its rows through withChipsIssued:
 * tests/unit/chipsIssued.test.js.
 */
import { readAllPages } from './pagedRead';

const NO_CHIPS = ['cancelled', 'alternate'];
const COUNTED = ['registered', 'seated', 'active', 'bagged'];

/** Opening stacks by entry: the first recorded stack above zero, or 0 while the entry has none. */
export function openingStacks(history) {
  const ordered = [...history].sort((x, y) => String(x.recorded_at || '').localeCompare(String(y.recorded_at || '')) || Number(x.id) - Number(y.id));
  const opening = new Map();
  for (const h of ordered) {
    const id = String(h.entry_id);
    const chips = Math.max(0, Number(h.chips) || 0);
    if (!opening.get(id)) opening.set(id, chips);
  }
  return opening;
}

/** Chips ever issued to an event: opening stacks, rebuys and add-ons of every entry that was not refunded or still waiting. */
export function chipsIssued(tournament, entries, opening) {
  const starting = Number(tournament.starting_chips) || 0;
  let total = 0;
  for (const e of entries) {
    if (NO_CHIPS.includes(e.status)) continue;
    const id = String(e.id);
    total += opening.has(id) ? Math.max(0, Number(opening.get(id)) || 0) : starting;
    total += (Number(e.rebuy_count) || 0) * (Number(tournament.rebuy_chips) || starting);
    if (e.addon_taken) total += Number(tournament.addon_chips) || starting;
  }
  return total;
}

/** { issued, inPlay }: chips put on the tables, and the live stacks as counted. */
export async function chipTotals(sb, tournament) {
  const { rows: entries } = await readAllPages(() => sb
    .from('commander_tournament_entries')
    .select('id, status, current_chips, rebuy_count, addon_taken')
    .eq('tournament_id', tournament.id)
    .neq('status', 'cancelled'));
  const { rows: history } = await readAllPages(() => sb
    .from('commander_tournament_chip_history')
    .select('id, entry_id, chips, recorded_at')
    .eq('tournament_id', tournament.id));
  const issued = chipsIssued(tournament, entries, openingStacks(history));
  const inPlay = entries.filter((e) => COUNTED.includes(e.status)).reduce((t, e) => t + (Number(e.current_chips) || 0), 0);
  return { issued, inPlay };
}

const IN_PLAY = ['running', 'paused', 'break', 'final_table', 'hand_for_hand'];
const CACHE_MAX = 500;
const cache = new Map();

/**
 * Tournament rows with total_chips_in_play and average_stack worked out from
 * chips issued. Only events in play are changed. Every change to an entry
 * restamps updated_at, so a polled clock reads the entries again only then. A
 * row whose entries cannot be read is sent as it is stored.
 */
export async function withChipsIssued(sb, tournaments) {
  return Promise.all((tournaments || []).map(async (t) => {
    const left = Number(t?.players_remaining) || 0;
    if (!t?.id || left <= 0 || !IN_PLAY.includes(t.status)) return t;
    try {
      const stamp = t.updated_at ? `${t.updated_at}|${left}|${t.current_entries}` : null;
      let hit = cache.get(t.id);
      if (!stamp || hit?.stamp !== stamp) {
        hit = { stamp, issued: (await chipTotals(sb, t)).issued };
        if (cache.size >= CACHE_MAX) cache.clear();
        if (stamp) cache.set(t.id, hit);
      }
      if (hit.issued <= 0) return t;
      return { ...t, total_chips_in_play: hit.issued, average_stack: Math.round(hit.issued / left) };
    } catch (err) {
      console.warn('[chips-issued] stored totals sent:', err?.message || err);
      return t;
    }
  }));
}

/** What a person who just saved a count is told when the stacks add up to more than exist, or ''. */
export function overIssuedText(check) {
  const issued = Number(check?.issued) || 0;
  const counted = Number(check?.counted) || 0;
  if (issued <= 0 || counted <= issued) return '';
  return `Stacks Now Add Up To ${counted.toLocaleString('en-US')} Chips, But Only ${issued.toLocaleString('en-US')} Were Issued. Finish Counting, Then Check The Counts.`;
}
