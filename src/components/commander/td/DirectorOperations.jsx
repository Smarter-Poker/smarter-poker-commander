import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ChevronRight, RefreshCw } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { directorOperations } from '../../../lib/commander/directorOperations';

const chips = value => value.toLocaleString('en-US');
const money = value => '$' + value.toLocaleString('en-US', { maximumFractionDigits: 2 });
const numbers = values => values.map(n => '#' + n).join(', ');
const unavailable = 'Not Verified';

function Check({ title, attention, children, open }) {
  return (
    <SatinButton variant="card" className="min-w-0 text-left flex gap-2 items-center p-3" onClick={open}>
      <span className="flex-1 min-w-0 break-words whitespace-normal">
        <span className="flex gap-1 items-center text-sm font-bold">
          {Boolean(attention) && <AlertTriangle size={16} className="shrink-0" aria-label="Review" />}
          {title}
        </span>
        <span className="block mt-1 text-sm text-[#BDD0E2] tabular-nums">{children}</span>
      </span>
      <ChevronRight size={16} aria-hidden="true" />
    </SatinButton>
  );
}

// Dealer and printer data are snapshots. Recheck when the field changes or
// the director asks, without adding a second clock or a background poll.
export default function DirectorOperations({ floor, navigateTo, router, refreshFloor }) {
  const { id, status } = floor.tournament;
  const done = status === 'completed' || status === 'cancelled';
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState(null);
  const key = [id, status, floor.stats.total_entries, floor.stats.tables_active, revision].join('/');
  useEffect(() => {
    const controller = new AbortController();
    const get = async path => {
      try {
        const response = await commanderFetch('/api/commander/tournaments/' + encodeURIComponent(id) + '/' + path,
          { signal: controller.signal, cache: 'no-store' });
        const json = await readJson(response);
        return apiFailed(response, json) ? null : apiData(json);
      } catch (error) {
        if (!controller.signal.aborted) console.warn('Director snapshot unavailable', path, error);
        return null;
      }
    };
    Promise.all([get('readiness?operations=1'), done ? get('reconciliation?view=closeout') : get('dealers')])
      .then(([room, other]) => {
        if (!controller.signal.aborted) setSnapshot({
          key, checkedAt: new Date(), devices: room?.operations, dealers: done ? null : other, drawer: done ? other : null,
        });
      });
    return () => controller.abort();
  }, [id, key, done]);
  const current = snapshot?.key === key ? snapshot : null;
  const state = useMemo(() => directorOperations(floor, current || {}), [floor, current]);
  const { devices, assigned, payments, drawer, occupied, missingSeats, missingDealers, missingTablets, unassigned, overdue, delta } = state;
  const unknown = current ? unavailable : 'Checking';
  const hasTables = occupied.length > 0;
  const printer = devices?.payout_printer;
  const floorPrinter = devices?.floor_printer;

  return (
    <SatinPanel as="section" data-testid="director-operations" className="p-3 sm:p-4 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="font-bold text-base">{done ? 'Tournament Closeout' : 'Tournament Operations'}</h2>
          <p className="text-xs text-[#BDD0E2]">{current ? <>Last Checked <time dateTime={current.checkedAt.toISOString()}>{current.checkedAt.toLocaleTimeString()}</time></> : 'Checking'}</p>
        </div>
        <SatinButton size="sm" disabled={!current} onClick={() => { setRevision(n => n + 1); refreshFloor(); }}>
          <RefreshCw size={14} /> Check Again
        </SatinButton>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
        {!done && <Check title="Chip Reconciliation" attention={delta !== 0} open={() => navigateTo('chips')}>
          {delta == null ? unavailable : <>
            {chips(floor.stats.total_chips)} Counted · {chips(floor.stats.issued_chips)} Issued
            <br />{delta === 0 ? 'Counts Match' : <>{delta > 0 ? '+' : ''}{chips(delta)} · Recount Stacks</>}
          </>}
        </Check>}
        <Check title="Tournament Tables" attention={!assigned || (done ? assigned.length > 0 : Boolean(unassigned?.length || missingSeats))} open={() => navigateTo('tables')}>
          {assigned ? <>{assigned.length} Assigned · {occupied.length} Occupied</> : unknown}
          {done && assigned?.length > 0 && <><br />Review Assignments {numbers(assigned)}</>}
          {!done && unassigned?.length > 0 && <><br />Unassigned {numbers(unassigned)}</>}
          {missingSeats > 0 && <><br />Without Seats · {missingSeats}</>}
        </Check>
        {!done && <Check title="Dealer Coverage" attention={hasTables && (!missingDealers || missingDealers.length || overdue.length)} open={() => navigateTo('dealers')}>
          {!hasTables ? 'No Occupied Tables' : !missingDealers ? unknown : <>
            {occupied.length - missingDealers.length} / {occupied.length} Staffed
            {missingDealers.length > 0 && <><br />Need Dealer {numbers(missingDealers)}</>}
            {overdue.length > 0 && <><br />Push Overdue {numbers(overdue)}</>}
          </>}
        </Check>}
        {!done && <Check title="Table Tablets" attention={hasTables && (!missingTablets || missingTablets.length)} open={() => router.push('/commander/table-tablets')}>
          {!hasTables ? 'No Occupied Tables' : !missingTablets ? unknown : <>
            {occupied.length - missingTablets.length} / {occupied.length} Reporting
            {missingTablets.length > 0 && <><br />Check Tablets {numbers(missingTablets)}</>}
          </>}
        </Check>}
        <Check title="Print Station" attention={!printer || !floorPrinter || devices?.pending_prints !== 0} open={() => router.push('/commander/print-station')}>
          {printer == null || floorPrinter == null ? unknown : <>
            {printer ? 'Payout Auto Print On' : 'No Payout Station Reporting'}
            <br />{floorPrinter ? 'Floor Auto Print On' : 'No Floor Station Reporting'}
          </>}
          <br />Pending Jobs · {devices?.pending_prints ?? unknown}
        </Check>
        <Check title="Prize Collection" attention={!payments || payments.pending || payments.voided} open={() => navigateTo('results')}>
          {!payments ? unavailable : <>
            {payments.paid} / {payments.count} Paid · {money(payments.awarded)} Awarded
            <br />{payments.pending} Pending · {money(payments.pendingAmount)}
            {payments.voided > 0 && <><br />Voided · {payments.voided}</>}
          </>}
        </Check>
        {done && <Check title="Drawer Reconciliation" attention={!drawer || !drawer.balanced || drawer.exceptions} open={() => navigateTo('reports?tab=closeout')}>
          {!drawer ? unknown : <>
            {drawer.balanced ? 'Balanced' : 'Review Drawer'} · {money(drawer.difference)}
            <br />Report Exceptions · {drawer.exceptions}
          </>}
        </Check>}
      </div>
    </SatinPanel>
  );
}
