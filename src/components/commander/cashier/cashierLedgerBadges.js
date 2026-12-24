/** The counts beside the ledger: Title 31, waiting chip pre-orders, active runner fills and open drawers. A failed read leaves its last count. */
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { practiceOn } from './cashierPageBasics';

export function readLedgerBadges({ venueId, today, setTitle31AlertCount, setPreorderCount, setRunnerFillCount, setDrawerOverview }) {
  const isPractice = practiceOn();
  return Promise.allSettled([
    (async () => {
      const t31Res = await commanderFetch(
        `/api/commander/cashier/title31?venue_id=${venueId}&date=${today}`,
        {}
      );
      const t31Json = await readJson(t31Res);
      if (t31Res.ok && t31Json?.success) {
        const t31Data = apiData(t31Json);
        setTitle31AlertCount((Number(t31Data.ctr_count) || 0) + (Number(t31Data.mtl_count) || 0));
      }
    })(),
    ...(!isPractice ? [
      (async () => {
        const preRes = await commanderFetch(
          `/api/commander/cashier/chip-preorder?venue_id=${encodeURIComponent(venueId)}`,
          {}
        );
        const preJson = await readJson(preRes);
        if (preRes.ok && preJson?.success) {
          const preSummary = apiData(preJson)?.summary;
          setPreorderCount((Number(preSummary?.requested_count) || 0) + (Number(preSummary?.racked_count) || 0));
        }
      })(),
      (async () => {
        const fillRes = await commanderFetch(
          `/api/commander/cashier/fills?venue_id=${encodeURIComponent(venueId)}`,
          {}
        );
        const fillJson = await readJson(fillRes);
        if (fillRes.ok && fillJson?.success) {
          const tickets = asArray(apiData(fillJson)?.tickets);
          const activeCount = tickets.filter((ticket) =>
            ['requested', 'dispatched', 'in_transit'].includes(String(ticket?.status || '').toLowerCase())
          ).length;
          setRunnerFillCount(activeCount);
        }
      })(),
    ] : []),
    (async () => {
      const dRes = await commanderFetch(
        `/api/commander/cashier/drawers?venue_id=${encodeURIComponent(venueId)}`,
        {}
      );
      const dJson = await readJson(dRes);
      if (dRes.ok && dJson?.success) {
        const payload = apiData(dJson);
        const drawers = asArray(payload?.drawers);
        const openDrawers = drawers.filter((d) => d.status === 'open' || d.status === 'counting');
        setDrawerOverview({
          openCount: openDrawers.length,
          drawers: openDrawers,
          mainBank: payload?.room?.main_bank ?? null,
        });
      }
    })(),
  ]);
}
