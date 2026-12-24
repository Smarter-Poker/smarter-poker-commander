/**
 * Break Feeder dialog for /commander/waitlist/desk and the Must Move page.
 *
 * A short feeder is broken into the game it feeds in one step. Its players
 * are placed longest seated first, into the table it feeds and then the next
 * table up the chain; the players without a seat are the ones who sat down
 * last, and they head the waitlist in that order. The rule is
 * src/lib/commander/feederBreak.js; the break is the atomic table break.
 *
 * The dialog shows the local plan at once, asks the server to review the
 * break (onPreview), shows the server's plan, and confirms exactly that plan
 * (onSubmit with its hash), which is what the break endpoint requires. When
 * the room changed in between, the server refuses and the dialog reviews
 * again. Lazy-loaded by its page.
 *
 * Props: group (one must-move group of GET /games/must-move-status),
 * feederGameId, onDismiss,
 * onPreview(): resolves the data of POST /games/:id/break { dry_run: true, order: 'feeder' },
 * onSubmit({ expected }): confirms with POST /games/:id/break { expected, request_id, order: 'feeder' }.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ListOrdered, MoveUp } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import InlineStyle from '../shared/InlineStyle';
import { feederBreakRows, planFeederBreak, seatedFor } from '../../../lib/commander/feederBreak';

export default function BreakFeederDialog({ group, feederGameId, onDismiss, onPreview, onSubmit }) {
  const local = useMemo(() => planFeederBreak(group, feederGameId), [group, feederGameId]);
  const [reviewed, setReviewed] = useState(null);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const live = useRef(true);
  const preview = useRef(onPreview);
  preview.current = onPreview;

  const review = useCallback(async () => {
    setReviewing(true);
    setReviewed(null);
    try {
      const plan = await preview.current();
      if (!live.current) return;
      if (!plan || typeof plan.preview !== 'string') throw new Error('Could Not Review The Break. Please Try Again.');
      setReviewed(plan);
      setError('');
    } catch (err) {
      if (live.current) setError(err?.message || 'Could Not Review The Break. Please Try Again.');
    } finally {
      if (live.current) setReviewing(false);
    }
  }, []);

  useEffect(() => {
    live.current = true;
    if (local.ok) review();
    return () => { live.current = false; };
  }, [local.ok, review]);

  const rows = feederBreakRows(reviewed || { moves: local.moves, unplaced: local.unplaced });
  const feederTable = local.feeder?.table_number;
  const targetTable = local.target?.table_number;
  const nothingToMove = rows.moves.length === 0 && rows.unplaced.length === 0;

  const submit = async event => {
    event.preventDefault();
    if (busy || reviewing || !reviewed) return;
    setBusy(true);
    setError('');
    try {
      await onSubmit({ expected: reviewed.preview });
    } catch (err) {
      if (!live.current) return;
      setError(err?.message || 'Could Not Break The Table. Please Try Again.');
      // The reviewed plan is spent once the server refuses it: show the room as it is now.
      setReviewed(null);
    } finally {
      if (live.current) setBusy(false);
    }
  };

  return (
    <SatinDialog id="waitlist-break-feeder" labelledBy="wl-fbreak-title" sheetClassName="wl-fbreak"
      onDismiss={busy ? undefined : onDismiss} disableEscape={busy} style={{ maxWidth: 520 }}>
      <form onSubmit={submit} className="wl-fbreak-form">
        <header className="wl-fbreak-head">
          <span className="wl-fbreak-seal" aria-hidden="true"><MoveUp size={20} /></span>
          <div>
            <h2 id="wl-fbreak-title">Break Feeder</h2>
            {local.ok
              ? <p className="wl-fbreak-sub">{`T${feederTable} Into T${targetTable}`} · {`${rows.moves.length + rows.unplaced.length} Players`}</p>
              : <p className="wl-fbreak-sub">This Table Is Not A Feeder</p>}
          </div>
        </header>

        {!local.ok && <p className="wl-fbreak-note">Only A Table That Feeds Another Table Can Be Broken Into It. Refresh And Choose A Feeder.</p>}

        {local.ok && (
          <section className="wl-fbreak-group" aria-live="polite" aria-busy={reviewing}>
            <span className="wl-fbreak-label"><ListOrdered size={14} aria-hidden="true" /> Longest Seated First</span>
            {nothingToMove && <p className="wl-fbreak-note">No Players Are Seated. The Table Closes And Its Feeders Move Up.</p>}
            <ol className="wl-fbreak-list">
              {rows.moves.map((row, index) => (
                <li key={'move-' + row.from_seat} className="wl-fbreak-row">
                  <b className="wl-fbreak-rank">{index + 1}</b>
                  <span className="wl-fbreak-who">
                    <strong>{row.player_name}</strong>
                    <small>{`Seat ${row.from_seat}`}{seatedFor(row.seated_at) && <> · {`Seated ${seatedFor(row.seated_at)}`}</>}</small>
                  </span>
                  <ArrowRight size={16} aria-hidden="true" />
                  <span className="wl-fbreak-to"><b>{`T${row.to_table}`}</b><small>{`Seat ${row.to_seat}`}</small></span>
                </li>
              ))}
              {rows.unplaced.map((row, index) => (
                <li key={'list-' + row.from_seat} className="wl-fbreak-row wl-fbreak-row--list">
                  <b className="wl-fbreak-rank">{rows.moves.length + index + 1}</b>
                  <span className="wl-fbreak-who">
                    <strong>{row.player_name}</strong>
                    <small>{`Seat ${row.from_seat}`}{seatedFor(row.seated_at) && <> · {`Seated ${seatedFor(row.seated_at)}`}</>}</small>
                  </span>
                  <ArrowRight size={16} aria-hidden="true" />
                  <span className="wl-fbreak-to"><b>Waitlist</b><small>{`Place ${index + 1}`}</small></span>
                </li>
              ))}
            </ol>
            {rows.unplaced.length > 0 && (
              <p className="wl-fbreak-note">{`No Open Seat For ${rows.unplaced.length} Of These Players. They Head The Waitlist In This Order.`} A Player With A Timed Session Or A Recorded Buy-In Must Be Settled On The Tablet First.</p>
            )}
            {local.relinked_tables.length > 0 && (
              <p className="wl-fbreak-note">{`Tables That Fed T${feederTable} Then Feed T${targetTable}: ${local.relinked_tables.map(number => 'T' + number).join(' · ')}`}</p>
            )}
            <p className="wl-fbreak-note">{reviewing ? 'Checking The Room' : reviewed ? `Reviewed With The Room As It Is Now. T${feederTable} Closes When You Confirm.` : 'Not Reviewed Yet'}</p>
          </section>
        )}

        {error && <p role="alert" className="wl-fbreak-error">{error}</p>}

        <div className="wl-fbreak-actions">
          <SatinButton disabled={busy} onClick={onDismiss}>Cancel</SatinButton>
          {local.ok && !reviewed && !reviewing
            ? <SatinButton variant="primary" disabled={busy} onClick={review}>Review Again</SatinButton>
            : <SatinButton type="submit" variant="primary" disabled={busy || reviewing || !reviewed || !local.ok}>
                {busy ? 'Breaking' : reviewing ? 'Checking' : 'Break Table'}
              </SatinButton>}
        </div>
      </form>
      <InlineStyle css={`
        /* The window's own colours: the approved values in dark, the shared tokens in the light theme. */
        .wl-fbreak { --wfb-text:#f2f7ff; --wfb-row-text:#d7e6f3; --wfb-row-line:#2f4962; --wfb-row:#0b1c2e; --wfb-row-face:linear-gradient(180deg, #12283f, #0a1727);
          --wfb-list-face:linear-gradient(180deg, #0d1c2c, #07121f); --wfb-chip:#0e2236; --wfb-chip-text:#f2f7ff; --wfb-error:#3a1620; --wfb-error-line:#a26370; --wfb-error-text:#ffd9dd; }
        @media screen {
          html[data-sd-theme="light"] .wl-fbreak { --wfb-text:var(--sd-text, #0b1c2e); --wfb-row-text:var(--sd-text, #0b1c2e); --wfb-row-line:var(--sd-line, #8ea7c0); --wfb-row:#eaf1f8;
            --wfb-row-face:var(--sd-control); --wfb-list-face:linear-gradient(180deg, #f7fafd, #edf3f9); --wfb-chip:#e6eff8; --wfb-chip-text:var(--sd-text, #0b1c2e); --wfb-error:#fff1f2; --wfb-error-line:#dc2626; --wfb-error-text:#7f1d1d; }
        }
        .wl-fbreak-form { display:grid; gap:16px; }
        .wl-fbreak-head { display:flex; align-items:center; gap:12px; }
        .wl-fbreak-head h2 { margin:0; font:italic 800 22px/1.1 Arial, sans-serif; letter-spacing:.01em; color:var(--wfb-text); }
        .wl-fbreak-sub { margin:4px 0 0; font-size:13px; font-weight:700; color:var(--sd-silver, #bdd0e2); }
        .wl-fbreak-seal { flex:none; display:grid; place-items:center; width:44px; height:44px; border-radius:50%; color:#f2f7ff;
          border:1px solid #6e93b8; background-color:#0e2236; background-image:var(--sd-cobalt); box-shadow:var(--sd-key-depth), 0 0 18px #1672e655; }
        .wl-fbreak-group { display:grid; gap:8px; min-width:0; }
        .wl-fbreak-label { display:flex; align-items:center; gap:6px; font-size:12px; font-weight:800; letter-spacing:.08em; text-transform:uppercase; color:var(--sd-silver, #bdd0e2); }
        .wl-fbreak-list { list-style:none; margin:0; padding:2px; display:grid; gap:8px; max-height:min(46dvh, 360px); overflow-y:auto; }
        .wl-fbreak-row { display:grid; grid-template-columns:34px minmax(0, 1fr) 16px 84px; align-items:center; gap:10px; padding:10px 12px;
          border:1px solid var(--wfb-row-line); border-radius:10px; background-color:var(--wfb-row); background-image:var(--wfb-row-face);
          box-shadow:var(--sd-key-depth, 0 2px 0 #050d17, 0 6px 14px #0008); color:var(--wfb-row-text); }
        .wl-fbreak-row--list { border-style:dashed; background-image:var(--wfb-list-face); }
        .wl-fbreak-rank { display:grid; place-items:center; width:30px; height:30px; border-radius:50%; font-size:14px; font-weight:800; color:#f2f7ff;
          border:1px solid #6e93b8; background-image:var(--sd-cobalt); box-shadow:var(--sd-key-depth); }
        .wl-fbreak-row--list .wl-fbreak-rank { background-image:none; background-color:var(--wfb-chip); color:var(--wfb-chip-text); }
        .wl-fbreak-who, .wl-fbreak-to { display:grid; gap:1px; min-width:0; }
        .wl-fbreak-who strong { font-size:16px; font-weight:800; color:var(--wfb-text); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .wl-fbreak-who small, .wl-fbreak-to small { font-size:12px; font-weight:650; color:var(--sd-silver, #bdd0e2); }
        .wl-fbreak-to { justify-items:end; text-align:right; }
        .wl-fbreak-to b { font-size:17px; font-weight:800; color:var(--wfb-text); }
        .wl-fbreak-note { margin:0; font-size:12.5px; line-height:1.4; color:var(--sd-silver, #bdd0e2); }
        .wl-fbreak-error { margin:0; padding:8px 12px; border:1px solid var(--wfb-error-line); border-radius:8px; background:var(--wfb-error); color:var(--wfb-error-text); font-size:13px; font-weight:700; }
        .wl-fbreak-actions { display:grid; grid-template-columns:1fr 1.4fr; gap:10px; }
      `} />
    </SatinDialog>
  );
}
