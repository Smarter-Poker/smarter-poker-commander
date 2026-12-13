import { useEffect, useRef, useState } from 'react';
import { Printer, X, ArrowRightLeft, Loader2 } from 'lucide-react';
import { useRouter } from 'next/router';
import { SatinButton, SatinPanel } from '../shared/Satin';
import DirectorActionSheet from '../tournaments/DirectorActionSheet';
import { money } from './DirectorUI';
import { useDirectorFloorSafety } from '../../../hooks/useDirectorFloorSafety';
import { apiData, extractErrorMessage, readJson } from '../../../lib/commander/apiShape';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useConfirmationClub, CLUB_CHANGED } from '../../../lib/commander/clubConfirmation';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { ticketNumber, assignmentLabel } from '../../../lib/commander/tournamentTicket';
import { seatMap, reviewedBreak } from '../../../lib/commander/directorDesk';
import { readActiveReceiptVenueBrand } from '../../../lib/commander/receiptVenueBrand';
import { resolveConfiguredReceiptCopies } from '../../../lib/commander/receiptCopyPolicy';
import styles from '../../../../styles/Director.module.css';

const titles = { move: 'Move Player', break: 'Break Table', print: 'Print Receipt', assign: 'Assign Tables', release: 'Release Empty Table' };

async function getData(url, signal) {
  const response = await commanderFetch(url, { signal });
  const json = await readJson(response);
  if (!response.ok || !json?.success) throw new Error(extractErrorMessage(json, 'Could Not Verify The Floor'));
  return apiData(json);
}

async function roster(base, signal) {
  const rows = new Map();
  let total;
  for (let i = 0; i < 50; i++) {
    const page = await getData(base + '/floor-view?include=entries&entries_limit=1000&entries_offset=' + rows.size, signal);
    const cursor = page.entries_page;
    if (!Array.isArray(page.entries) || cursor?.offset !== rows.size ||
        !Number.isSafeInteger(cursor.total) || cursor.returned !== page.entries.length ||
        (i && cursor.total !== total)) break;
    total = cursor.total;
    for (const item of page.entries) {
      if (!item?.entry_id || rows.has(item.entry_id)) throw new Error('Roster Changed. Reopen To Refresh.');
      rows.set(item.entry_id, item);
    }
    if (rows.size === total && !cursor.has_more) return [...rows.values()];
    if (!cursor.has_more || !cursor.returned || cursor.next_offset !== rows.size) break;
  }
  throw new Error('Incomplete Roster. Reopen To Refresh.');
}

// Keep work local to one dialog and one event. Every write requires a newer
// server read than the tile that opened it and an explicit confirmation.
export default function FloorDesk({ tournament, task, onClose, onChange, Sheet = DirectorActionSheet }) {
  const router = useRouter();
  const club = useConfirmationClub();
  const safety = useDirectorFloorSafety(tournament.id);
  const base = '/api/commander/tournaments/' + tournament.id;
  const mode = task.mode;
  const [data, setData] = useState(null);
  const [query, setQuery] = useState('');
  const [person, setPerson] = useState(task.player || null);
  const [table, setTable] = useState(task.table || task.destination || null);
  const [seat, setSeat] = useState(null);
  const [chosen, choose] = useState([]);
  const [plan, setPlan] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const source = data?.map?.find(t => t.table_number === table);
  const assignSeat = person?.status === 'registered' || person?.status === 'bagged';
  const validPlan = mode === 'break' && reviewedBreak(plan, table, data?.map || []);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    async function load() {
      if (mode === 'print') {
        if (person) {
          const copy = await getData(base + '/entries/' + person.entry_id + '/receipt', signal);
          if (copy.receipt_num !== ticketNumber(person.entry_id) || !copy.isReprint) throw new Error('Receipt Mismatch');
          if (!signal.aborted) setReceipt(copy);
        } else {
          const players = await roster(base, signal);
          if (!signal.aborted) setData({ players });
        }
        return;
      }
      const [room, floor] = await Promise.all([
        getData(base + '/tables', signal),
        getData(base + '/floor-view?include=tournament,tables,entries', signal)
      ]);
      if (room.tournament_id !== tournament.id || floor.tournament?.id !== tournament.id ||
          !Array.isArray(room.assigned_tables) || !Array.isArray(floor.tables)) throw new Error('Could Not Verify Table Assignments');
      const entries = mode === 'move' && floor.entries_page?.has_more ? await roster(base, signal) : (floor.entries || []);
      const map = seatMap(room.assigned_tables, floor.tables, entries);
      if (!signal.aborted) setData({ map, available: room.available_tables || [], players: entries });
    }
    load().catch(e => { if (!signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [base, mode, tournament.id, mode === 'print' ? person?.entry_id : null]);

  useEffect(() => {
    if (mode !== 'break' || !table || !data) return;
    const controller = new AbortController();
    const { signal } = controller;
    getData(base + '/auto-break?force_table=' + table, signal).then(next => {
      if (signal.aborted) return;
      if (!reviewedBreak(next, table, data.map)) {
        setError(!next.should_break && next.reason || 'Seats Changed Or No Break Is Available. Reopen To Review.');
      } else setPlan(next);
    }).catch(e => { if (!signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [base, mode, table, data]);

  async function run(action) {
    if (locked.current) return;
    if (!club.current()) return setError(CLUB_CHANGED);
    locked.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (err) { setError(err.message || 'Request Failed. Check The Current Record.'); }
    finally { setBusy(false); locked.current = false; }
  }

  async function change(path, body, method = 'POST') {
    const res = await safety.write(base + path, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const json = await readJson(res);
    const info = apiData(json);
    const ok = res.ok && json?.success === true;
    const message = info.message || (ok ? 'Floor Updated' : extractErrorMessage(json, 'Change Refused. Review The Floor.'));
    setResult({ ok, message, cards: Array.isArray(info.receipts) ? info.receipts : [], queued: !!info.print_job_id });
    broadcastChange('tournaments');
    broadcastChange('tables');
    await onChange?.();
  }

  async function print() {
    const { autoPrintReceipt, buildThermalReceiptsForJob, buildBuyinReceiptsHtml } = await import('../../../lib/commander/receiptTemplates');
    const brand = await readActiveReceiptVenueBrand(tournament.venue_id);
    const latest = await getData(base + '/entries/' + person.entry_id + '/receipt');
    if (!club.current() || !latest.isReprint || latest.receipt_num !== receipt.receipt_num ||
        latest.timestamp !== receipt.timestamp || latest.player_name !== receipt.player_name ||
        latest.table_number !== receipt.table_number || latest.seat_number !== receipt.seat_number ||
        latest.buyin_method !== receipt.buyin_method || latest.tournament_name !== receipt.tournament_name ||
        latest.buyin_amount !== receipt.buyin_amount || latest.buyin_fee !== receipt.buyin_fee) {
      throw new Error('Receipt Changed. Reopen To Review.');
    }
    const cfg = tournament.settings?.receipts || {};
    const copies = resolveConfiguredReceiptCopies('tournament', [
      ...(cfg.player !== false ? ['CUSTOMER COPY'] : []), ...(cfg.dealer !== false ? ['DEALER COPY'] : []),
      ...(cfg.cage !== false ? ['CASINO COPY'] : []),
    ]);
    if (!copies.length) throw new Error('No Receipt Copies Enabled');
    const receipts = copies.map(copyLabel => ({ ...latest, copyLabel, venue_name: brand.venueName || tournament.venue_name || club.name,
      venue_logo_url: brand.venueLogoUrl || tournament.venue_logo_url }));
    const title = 'Reprint ' + latest.receipt_num;
    const status = await autoPrintReceipt({
      title, html: buildBuyinReceiptsHtml(receipts, { title, isReprint: true }),
      thermalReceipts: buildThermalReceiptsForJob({ job_type: 'buyin', payload: { receipts } }),
      role: 'tournament', receiptKind: 'buyin', disableDualCopy: true, isReprint: true,
      playerName: latest.player_name, dedupeKey: 'buyin:' + person.entry_id,
    });
    if (status.method === 'review' || status.deliveryUnknown) {
      setResult({ok:false, message:status.error || 'Delivery Unconfirmed. Review This Receipt At The Print Station.'});
      return;
    }
    if (!status.printed) throw new Error(status.error || 'Check The Printer Or Print Station Before Trying Again.');
    setResult({ ok: true, message: 'Reprint Sent For Ticket ' + latest.receipt_num });
  }

  const people = (data?.players || []).filter(p => (mode === 'print' ? p.status !== 'cancelled'
    : ['active', 'seated', 'registered', 'bagged'].includes(p.status)) &&
    [p.player_name, p.entry_id].some(v => v?.toLowerCase().includes(query.trim().toLowerCase())));
  const chooseTables = mode === 'assign' || mode === 'release';
  const options = data && (mode === 'assign' ? data.available : data.map?.filter(t =>
    mode === 'release' ? t.player_count === 0 && !t.players.length : mode === 'break' ? t.players.length : t.open.length));
  const choosePlayer = (mode === 'move' || mode === 'print') && !person;

  return (
    <Sheet label={titles[mode]} busy={busy} onClose={onClose}>
      <div className={styles.desk}>
        <div className={styles.between}>
          <div><h2>{titles[mode]}</h2><small>{tournament.name} · {club.name}</small></div>
          <SatinButton onClick={onClose} disabled={busy} aria-label="Close"><X size={18} /></SatinButton>
        </div>
        {error && <p role="alert">{error}</p>}
        {safety.uncertain || safety.offline ? (
          <SatinButton onClick={() => router.push('/commander/td/' + tournament.id + '/tables')}>Review Unconfirmed Seating</SatinButton>
        ) : result ? (
          <>
            <p role={result.ok ? 'status' : 'alert'}>{result.message}</p>
            {!!result.cards?.length && <>
              <p>{result.queued ? 'Seat Cards Queued At Print Station' : 'Seat Card Queue Unconfirmed'}</p>
              <SatinButton disabled={busy} onClick={() => run(async () => {
                const { autoPrintSeatChangeCards } = await import('../../../lib/commander/receiptTemplates');
                const sent = await autoPrintSeatChangeCards(result.cards);
                if (!sent.printed) throw new Error(sent.error || 'Check The Print Station');
                setResult({ ...result, message: 'Seat Cards Sent To Printer' });
              })}><Printer size={18} />Print Seat Cards Here</SatinButton>
            </>}
            <SatinButton variant="primary" onClick={onClose} disabled={busy}>Done</SatinButton>
          </>
        ) : <>
          {!data && !receipt && !error && <Loader2 className="animate-spin" aria-label="Loading" />}
          {choosePlayer && data && <>
            <input type="search" placeholder="Player Name Or Ticket" aria-label="Player Name Or Ticket"
              value={query} onChange={e => setQuery(e.target.value)} />
            <div className={styles.choices}>
              {people.map(p => <SatinButton key={p.entry_id} onClick={() => setPerson(p)}>
                <span>{p.player_name}<small>{assignmentLabel(p.table_number, p.seat_number)}</small></span>
                <b>{ticketNumber(p.entry_id)}</b>
              </SatinButton>)}
              {!people.length && <p>No Matching Players</p>}
            </div>
          </>}
          {person && <SatinPanel depth="row" className="p-3">
            <b>{receipt?.player_name || person.player_name} · {ticketNumber(person.entry_id)}</b>
            <small>{receipt ? assignmentLabel(receipt.table_number, receipt.seat_number) : assignmentLabel(person.table_number, person.seat_number)}</small>
          </SatinPanel>}
          {receipt && <>
            <dl className={styles.facts}>
              <div><dt>Original Buy-In</dt><dd>{money(receipt.buyin_amount)}</dd></div>
              <div><dt>Fee</dt><dd>{money(receipt.buyin_fee)}</dd></div>
              <div><dt>{new Date(receipt.timestamp).toLocaleString()}</dt><dd>{receipt.buyin_method}</dd></div>
            </dl>
            <SatinButton variant="primary" disabled={busy} onClick={() => run(print)}><Printer size={18}/>Reprint Buy-In Receipt</SatinButton>
          </>}
          {!choosePlayer && mode !== 'print' && options && <>
            <p>{chooseTables ? (mode === 'assign' ? 'Available Tables' : 'Empty Tables') :
              mode === 'break' ? 'Select A Table To Review Moves' : 'Destination Table'}</p>
            <div className={styles.picker}>
              {options.map(t => <SatinButton key={t.table_number} disabled={busy}
                pressed={chooseTables ? chosen.includes(t.table_number) : table === t.table_number}
                onClick={() => {
                  const n = t.table_number;
                  setError(''); setPlan(null); setSeat(null);
                  if (chooseTables) choose(chosen.includes(n) ? chosen.filter(x => x !== n) : [...chosen, n]);
                  else setTable(table === n ? null : n);
                }}>Table {t.table_number}<small>{mode === 'break' ? t.players.length + ' Players' :
                  chooseTables ? t.max_seats + ' Seats' : t.open.length + ' Open'}</small></SatinButton>)}
            </div>
            {!options.length && <p>No Eligible Tables</p>}
          </>}
          {mode === 'move' && person && source && <>
            <div className={styles.picker}>{source.open.map(n => <SatinButton key={n} disabled={busy}
              pressed={seat === n} onClick={() => setSeat(n)}>Seat {n}</SatinButton>)}</div>
            {seat && <p>{assignmentLabel(person.table_number, person.seat_number)} → {assignmentLabel(table, seat)}</p>}
            <SatinButton variant="primary" disabled={busy || !seat} onClick={() => run(() => {
              const expected_table_id = source.id;
              const expected_seat = { table: person.table_number ?? null, seat: person.seat_number ?? null };
              return assignSeat ? change('/entries/' + person.entry_id + '/seat', {table_number: table, seat_number: seat, expected_seat, expected_table_id}, 'PUT')
                : change('/move-player', { entry_id: person.entry_id, to_table: table, to_seat: seat, expected_seat, expected_table_id });
            })}><ArrowRightLeft size={18} />{assignSeat ? 'Confirm Assignment' : 'Confirm Move'}</SatinButton>
          </>}
          {chooseTables && !!chosen.length && <SatinButton variant={mode === 'assign' ? 'primary' : 'danger'} disabled={busy}
            onClick={() => run(() => change('/tables', { table_numbers: chosen }, mode === 'assign' ? 'POST' : 'DELETE'))}>
            {mode === 'assign' ? 'Assign' : 'Release'} {chosen.length} {chosen.length === 1 ? 'Table' : 'Tables'}
          </SatinButton>}
          {mode === 'break' && table && !error && !validPlan && <p>Checking Seats...</p>}
          {validPlan && <>
            <dl className={styles.facts}>{plan.assignments.map(a => <div key={a.entry_id}>
              <dt>{a.player_name || ticketNumber(a.entry_id)} · Seat {a.from_seat}</dt><dd>{assignmentLabel(a.to_table, a.to_seat)}</dd>
            </div>)}</dl>
            <SatinButton variant="danger" disabled={busy} onClick={() => run(() =>
              change('/break-table', { table_number: table, assignments: plan.assignments }))}>
              Break Table {table} &amp; Queue Seat Cards
            </SatinButton>
          </>}
        </>}
      </div>
    </Sheet>
  );
}
