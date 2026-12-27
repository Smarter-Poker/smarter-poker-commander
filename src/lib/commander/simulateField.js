import { dealerStrings } from './dealerStrings';
import { prizePoolCounts, tournamentEntryTotal } from './prizePoolCounts';
import { rebuyPrice } from './rebuyPrice';
import { roundPayoutsToDenomination } from './payoutRounding';
import { payoutCode, readPayoutCode } from './payoutScan';

// No network, storage, printer, staff credentials or real ticket IDs.
// Fixed scenario so failures are reproducible across releases.
export function simulateField(size) {
  if (!Number.isInteger(size) || size < 10 || size > 10000) throw new RangeError('Invalid Field Size');
  const rows = Array.from({length:size}, (_,i) => ({
    id:i, status:'active', current_chips:15000, rebuy_count:0, addon_taken:false,
  }));
  const tables = Array.from({length:Math.ceil(size / 9)}, (_,i) => ({
    table_number:i+1, seats:[],
  }));
  rows.forEach((row,i) => tables[i % tables.length].seats.push(row));
  const groups = dealerStrings(tables);
  const checks = [];
  const check = (name,pass) => checks.push({name,pass:Boolean(pass)});
  check('Opening Seats', tables.every(t => t.seats.length <= 9) &&
    new Set(tables.flatMap(t=>t.seats)).size === size);
  check('Dealer Breaks', groups.every(g => g.length <= 6) && groups.flat().length === tables.length);
  const event = { rebuy_amount:100, buyin_fee:20 };
  const rebuys = Math.floor(size / 5);
  const addons = Math.floor(size / 4);
  let gross = size * 120;
  for (let i=0; i<rebuys; i++) {
    rows[size-1].current_chips += rows[i].current_chips;
    rows[i].current_chips = 15000;
    rows[i].rebuy_count++;
    gross += rebuyPrice(event);
  }
  for (let i=0; i<addons; i++) {
    rows[i].addon_taken = true;
    rows[i].current_chips += 10000;
    gross += 50;
  }
  const counts = prizePoolCounts(rows);
  const entries = tournamentEntryTotal(counts);
  const pool = 100 * entries + counts.addons * 50;
  const fees = gross - pool;
  const chips = (size+rebuys)*15000 + addons*10000;
  check('Entry And Fee Totals', entries === size+rebuys && fees === (size+rebuys)*20 && counts.addons === addons);
  const places = Math.ceil(entries/10);
  // A descending sample ladder, rounded by the same code as the cage.
  const weights = Array.from({length:places},(_,i)=>1/Math.sqrt(i+1));
  const total = weights.reduce((sum,w)=>sum+w,0);
  const awards = roundPayoutsToDenomination(weights.map(w=>pool*w/total),pool,5).amounts;
  check('Award Reconciliation', awards.every(a=>a>0) && awards.reduce((s,a)=>s+a,0)===pool);
  const finishes = new Set();
  let moves = 0, valid = true, tableIndex = 0;
  for (let left=size;left>1;left--) {
    const table = tables[tableIndex % tables.length];
    const out = table.seats.pop();
    const recipient = table.seats[0] || tables.find(t=>t.seats.length).seats[0];
    recipient.current_chips += out.current_chips;
    out.current_chips = 0;
    out.status = 'eliminated';
    finishes.add(out.id);
    if (left-1 <= (tables.length-1)*9) {
      const broken = tables.pop();
      let destination = 0;
      for (const player of broken.seats) {
        while (tables[destination].seats.length>=9) destination++;
        tables[destination].seats.push(player);
        moves++;
      }
    }
    tableIndex = (tableIndex + 1) % tables.length;
    valid = valid && table.seats.length<=9;
  }
  const winner = tables[0].seats[0];
  check('Table Closures', valid && tables.length===1 && tables[0].seats.length===1 && finishes.size===size-1 && !finishes.has(winner.id));
  check('Chip Conservation', winner.current_chips===chips);
  const tickets = new Set();
  const eventId = '00000000-0000-4000-8000-000000000000';
  const redeem = raw => {
    const ticket = readPayoutCode(raw);
    if (!ticket || ticket.tournamentId!==eventId || tickets.has(ticket.entryId)) return false;
    tickets.add(ticket.entryId);
    return true;
  };
  check('Sample Ticket Replay', awards.every((_,i)=>{
    const code = payoutCode(eventId, '00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
    return redeem(code) && !redeem(code);
  }));
  return {size, entries, rebuys, addons, pool, fees, chips, places, moves,
    tables:Math.ceil(size/9), strings:groups.length, checks};
}
