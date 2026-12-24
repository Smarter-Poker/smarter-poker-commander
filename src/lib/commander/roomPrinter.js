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
