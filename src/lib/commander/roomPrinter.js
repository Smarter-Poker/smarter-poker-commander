/**
 * The room printer: whichever print station prints Table Break slips also prints
 * add-on receipts (owner, 2026-12-24). The dealer takes the add-on at the table and
 * the receipt comes out where the seat change slips do.
 */
const FOLLOWS = { addon: 'table_break' };

/** Does a station set to these job types print this one? No types chosen means all of them. */
export function stationPrintsJobType(stationTypes, jobType) {
  if (!Array.isArray(stationTypes) || stationTypes.length === 0) return true;
  return stationTypes.includes(FOLLOWS[jobType] || jobType);
}

/** The job types a station's own choice stands for. */
export function stationJobTypes(stationTypes, allTypes) {
  if (!Array.isArray(stationTypes) || stationTypes.length === 0) return [];
  return allTypes.filter((type) => stationPrintsJobType(stationTypes, type));
}

/**
 * A slip still waiting this long is yesterday's paper: a station that is turned
 * on after a quiet week must not print all of it over the first receipt of the
 * day. It stays in the queue, to print or close by hand.
 */
export const OLD_PRINT_JOB_MS = 6 * 60 * 60 * 1000;
export const isOldPrintJob = (job, now = Date.now()) => {
  const at = Date.parse(job?.created_at || '');
  return Number.isFinite(at) && now - at > OLD_PRINT_JOB_MS;
};

/** What the dealer is told about an add-on's receipt. `saved` is the add-on route's answer. */
export function addonReceiptNotice(saved) {
  if (saved?.receipt_queued === false) return { ok: false, text: 'The Receipt Could Not Be Sent To The Room Printer. Call The Floor' };
  if (saved?.room_printer_online === false) return { ok: false, text: 'The Room Printer Is Not On. The Receipt Is Waiting For It. Call The Floor' };
  return { ok: true, text: 'Receipt Sent To The Room Printer' };
}
