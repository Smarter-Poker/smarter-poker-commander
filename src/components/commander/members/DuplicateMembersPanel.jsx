/**
 * Duplicate Members review (Members page, managers only), 2026-12-18.
 *
 * Lists likely duplicate member records from
 * GET /api/commander/members/duplicates and, for a chosen pair, the read-only
 * merge plan from GET /api/commander/members/merge-plan: every table that
 * points at the member being merged, with counts, and what would stop the
 * merge. It never writes.
 *
 * The merge action sits in the `renderMergeAction` slot
 * (data-slot="merge-members-action"). By default it is MergeMembersAction:
 * shown only when the server's plan says `action.ready` (no blocker), it asks
 * for a reason and an explicit "cannot be undone" confirmation, then POSTs
 * /api/commander/members/merge once. The database function decides and makes
 * every refusal; its message is shown as it is.
 *
 * Satin primitives only (docs/design/COMMANDER-SATIN-STANDARD.md section 5).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { mergeRequestReady } from '../../../lib/commander/memberMergeAction';
import { AlertTriangle, ChevronLeft, ChevronRight, GitMerge, Loader2, RefreshCw, Users } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, extractErrorMessage, readJson } from '../../../lib/commander/apiShape';

export const DUPLICATE_PAGE_SIZE = 10;

function dateOnly(value) {
  const s = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

function fullName(m) {
  return `${m?.first_name || ''} ${m?.last_name || ''}`.trim() || 'Unnamed Member';
}

function MemberLine({ member, isKeep, onKeep, onReview, reviewing }) {
  return (
    <SatinPanel depth="row" className="flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg" data-testid="duplicate-member-row">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-[#F2F7FF] truncate">{fullName(member)}</p>
        <p className="text-xs text-[#BDD0E2] flex flex-wrap gap-x-3">
          {member.member_number ? <span>Member Number {member.member_number}</span> : null}
          {dateOnly(member.created_at) ? <span>Joined {dateOnly(member.created_at)}</span> : null}
          {dateOnly(member.date_of_birth) ? <span>Born {dateOnly(member.date_of_birth)}</span> : null}
          {member.id_number_masked ? <span>ID {member.id_number_masked} {member.id_state || ''}</span> : null}
          {member.linked ? <span>Linked Account</span> : null}
        </p>
      </div>
      <SatinChip selected={isKeep} onClick={onKeep}>
        {isKeep ? 'Kept Record' : 'Keep This Record'}
      </SatinChip>
      {!isKeep && (
        <SatinButton
          variant="secondary"
          size="sm"
          pressed={reviewing}
          onClick={onReview}
          data-testid="duplicate-review-merge-button"
          className="gap-1.5 px-3 text-xs font-semibold"
        >
          <GitMerge className="w-3.5 h-3.5" aria-hidden="true" /> Review Merge
        </SatinButton>
      )}
    </SatinPanel>
  );
}

export function MergePlanView({ plan, renderMergeAction }) {
  const refs = asArray(plan?.references);
  const withRows = refs.filter((r) => !r.available || r.merge_count > 0 || r.keep_count > 0);
  const emptyCount = refs.length - withRows.length;
  const blockers = asArray(plan?.blockers);
  return (
    <SatinPanel depth="inset" className="mt-2 p-3 rounded-lg space-y-3" data-testid="merge-plan-view">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-sm font-bold text-[#F2F7FF]">Merge Plan</h4>
        <p className="text-xs text-[#BDD0E2]">
          Merge <strong className="text-[#F2F7FF]">{fullName(plan?.merge)}</strong> Into <strong className="text-[#F2F7FF]">{fullName(plan?.keep)}</strong>
        </p>
      </div>
      <p className="text-xs text-[#BDD0E2]">
        Rows To Move: <strong className="text-[#F2F7FF]" data-testid="merge-plan-rows-to-move">{Number(plan?.rows_to_move || 0)}</strong>
        {plan?.unavailable ? <span className="text-[#FCA5A5]"> {' '}Tables Not Counted: {plan.unavailable}</span> : null}
      </p>
      {blockers.length > 0 && (
        <div role="alert" className="space-y-1" data-testid="merge-plan-blockers">
          <p className="text-xs font-bold text-[#FCA5A5] flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" /> This Merge Would Be Refused
          </p>
          <ul className="list-disc pl-5 text-xs text-[#FCA5A5]">
            {blockers.map((b) => <li key={b.code}>{b.message}</li>)}
          </ul>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="cmd-satin-table w-full text-xs">
          <thead>
            <tr className="text-left text-[#9FB3C8]">
              <th className="px-2 py-1 font-semibold">Record</th>
              <th className="px-2 py-1 font-semibold">Table</th>
              <th className="px-2 py-1 font-semibold text-right">Merged Member</th>
              <th className="px-2 py-1 font-semibold text-right">Kept Member</th>
              <th className="px-2 py-1 font-semibold">On Conflict</th>
            </tr>
          </thead>
          <tbody>
            {withRows.map((r) => (
              <tr key={`${r.table}.${r.column}`} className="text-[#F2F7FF]" data-testid="merge-plan-reference-row">
                <td className="px-2 py-1">
                  {r.label}
                  {!r.in_merge_function ? <span className="block text-[11px] text-[#FCA5A5]">Not Moved By The Current Merge Function</span> : null}
                </td>
                <td className="px-2 py-1 font-mono text-[11px] text-[#BDD0E2]">{r.table}.{r.column}</td>
                <td className="px-2 py-1 text-right">{r.available ? r.merge_count : 'Not Counted'}</td>
                <td className="px-2 py-1 text-right">{r.available ? r.keep_count : 'Not Counted'}</td>
                <td className="px-2 py-1 text-[#BDD0E2]">{COLLISION_LABELS[r.on_collision] || r.on_collision}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {emptyCount > 0 && (
        <p className="text-[11px] text-[#9FB3C8]">Other Tables Checked With No Rows For Either Member: {emptyCount}</p>
      )}
      <div data-slot="merge-members-action">
        {typeof renderMergeAction === 'function' ? renderMergeAction(plan) : null}
      </div>
    </SatinPanel>
  );
}

/** The merge button: one request, a reason and a confirmation first. */
export function MergeMembersAction({ plan, venueId, onMerged }) {
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!plan?.action?.ready) return null;
  const ready = mergeRequestReady({ reason, confirmed, busy });
  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      const res = await commanderFetch('/api/commander/members/merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, keep: plan.keep?.id, merge: plan.merge?.id, reason: reason.trim() }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setError(extractErrorMessage(json, 'The Merge Could Not Be Completed'));
        setBusy(false);
        return;
      }
      onMerged?.(apiData(json));
    } catch {
      setError('The Merge Result Is Unknown. Refresh The List Before Trying Again.');
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2" data-testid="merge-members-action">
      <label className="block text-xs text-[#BDD0E2]">
        Reason For The Merge
        <input
          type="text"
          value={reason}
          maxLength={300}
          onChange={(e) => setReason(e.target.value)}
          className="mt-1 w-full px-3 py-2 bg-[#0A1829] border border-[#445E77] rounded-lg text-[#F2F7FF] text-sm"
          data-testid="merge-members-reason"
        />
      </label>
      <label className="flex items-start gap-2 text-xs text-[#FCA5A5]">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} data-testid="merge-members-confirm" />
        <span>I Understand {fullName(plan.merge)} Will Be Removed And Everything Moves To {fullName(plan.keep)}. This Cannot Be Undone.</span>
      </label>
      {error && <p role="alert" className="text-xs text-[#FCA5A5]">{error}</p>}
      <SatinButton variant="danger" size="sm" disabled={!ready} onClick={submit} data-testid="merge-members-submit" className="gap-1.5 px-3 text-xs font-semibold">
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <GitMerge className="w-3.5 h-3.5" aria-hidden="true" />} Merge Into {fullName(plan.keep)}
      </SatinButton>
    </div>
  );
}

export const COLLISION_LABELS = Object.freeze({
  move: 'Move',
  drop_merged: 'Keep Kept Row',
  sum_into_kept: 'Add Into Kept Row',
  refuse: 'Stop The Merge',
});

export default function DuplicateMembersPanel({ venueId, renderMergeAction = null }) {
  const [offset, setOffset] = useState(0);
  const [state, setState] = useState({ loading: true, error: '', data: null });
  const [keepByGroup, setKeepByGroup] = useState({});
  const [review, setReview] = useState(null); // { groupKey, keep, merge }
  const [plan, setPlan] = useState({ loading: false, error: '', data: null });
  const [merged, setMerged] = useState('');
  const listReq = useRef(0);
  const planReq = useRef(0);

  const load = useCallback(async () => {
    if (!venueId) return;
    const req = ++listReq.current;
    setState((s) => ({ ...s, loading: true, error: '' }));
    try {
      const res = await commanderFetch(`/api/commander/members/duplicates?venue_id=${encodeURIComponent(venueId)}&limit=${DUPLICATE_PAGE_SIZE}&offset=${offset}`);
      const json = await readJson(res);
      if (req !== listReq.current) return;
      if (apiFailed(res, json)) {
        setState({ loading: false, error: extractErrorMessage(json, 'Could Not Load Duplicate Members'), data: null });
        return;
      }
      setState({ loading: false, error: '', data: apiData(json) });
    } catch (err) {
      if (err?.name === 'AbortError' || req !== listReq.current) return;
      setState({ loading: false, error: 'Could Not Load Duplicate Members', data: null });
    }
  }, [venueId, offset]);

  useEffect(() => { load(); }, [load]);

  const openPlan = useCallback(async (groupKey, keepId, mergeId) => {
    const req = ++planReq.current;
    setReview({ groupKey, keep: keepId, merge: mergeId });
    setPlan({ loading: true, error: '', data: null });
    try {
      const qs = `venue_id=${encodeURIComponent(venueId)}&keep=${encodeURIComponent(keepId)}&merge=${encodeURIComponent(mergeId)}`;
      const res = await commanderFetch(`/api/commander/members/merge-plan?${qs}`);
      const json = await readJson(res);
      if (req !== planReq.current) return;
      if (apiFailed(res, json)) {
        setPlan({ loading: false, error: extractErrorMessage(json, 'Could Not Load The Merge Plan'), data: null });
        return;
      }
      setPlan({ loading: false, error: '', data: apiData(json) });
    } catch (err) {
      if (err?.name === 'AbortError' || req !== planReq.current) return;
      setPlan({ loading: false, error: 'Could Not Load The Merge Plan', data: null });
    }
  }, [venueId]);

  const data = state.data;
  const groups = asArray(data?.groups);
  const total = Number(data?.total || 0);
  const first = total ? offset + 1 : 0;
  const last = offset + groups.length;

  return (
    <SatinPanel className="p-4 rounded-xl space-y-3" data-testid="duplicate-members-panel" aria-labelledby="duplicate-members-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 id="duplicate-members-title" className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
            <Users className="w-4 h-4" aria-hidden="true" /> Duplicate Members
          </h3>
          <p className="text-xs text-[#BDD0E2]">
            Records That Share An ID Number, Or A Date Of Birth And A Similar Name. Review Before Any Merge.
          </p>
        </div>
        <SatinButton variant="secondary" size="sm" onClick={load} disabled={state.loading} className="gap-1.5 px-3 text-xs font-semibold">
          {state.loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />} Refresh
        </SatinButton>
      </div>

      {state.error && <p role="alert" className="text-sm text-[#FCA5A5]">{state.error}</p>}
      {merged && <p role="status" className="text-sm text-[#F2F7FF]" data-testid="merge-members-done">{merged}</p>}
      {data?.scan_truncated && (
        <p role="status" className="text-xs text-[#FCA5A5]">
          This Club Has More Members Than One Check Reads. The Oldest {data.scanned} Records Were Compared.
        </p>
      )}
      {!state.loading && !state.error && data && groups.length === 0 && (
        <p className="text-sm text-[#BDD0E2]" data-testid="duplicate-members-empty">No Likely Duplicates Found</p>
      )}

      <div className="space-y-3">
        {groups.map((g) => {
          const members = asArray(g.members);
          const keepId = keepByGroup[g.key] || members[0]?.id;
          return (
            <SatinPanel key={g.key} depth="inset" className="p-3 rounded-lg space-y-2" data-testid="duplicate-group">
              <p className="text-xs font-semibold text-[#9FB3C8]">{asArray(g.reason_labels).join(' And ')}</p>
              {members.map((m) => (
                <MemberLine
                  key={m.id}
                  member={m}
                  isKeep={m.id === keepId}
                  onKeep={() => {
                    setKeepByGroup((prev) => ({ ...prev, [g.key]: m.id }));
                    if (review?.groupKey === g.key) { planReq.current += 1; setReview(null); }
                  }}
                  reviewing={review?.groupKey === g.key && review?.merge === m.id}
                  onReview={() => openPlan(g.key, keepId, m.id)}
                />
              ))}
              {review?.groupKey === g.key && (
                plan.loading ? (
                  <p className="text-xs text-[#BDD0E2] flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> Loading Merge Plan</p>
                ) : plan.error ? (
                  <p role="alert" className="text-xs text-[#FCA5A5]">{plan.error}</p>
                ) : plan.data ? (
                  <MergePlanView
                    plan={plan.data}
                    renderMergeAction={renderMergeAction || ((p) => (
                      <MergeMembersAction
                        plan={p}
                        venueId={venueId}
                        onMerged={() => {
                          setMerged(`${fullName(p.merge)} Was Merged Into ${fullName(p.keep)}`);
                          planReq.current += 1;
                          setReview(null);
                          load();
                        }}
                      />
                    ))}
                  />
                ) : null
              )}
            </SatinPanel>
          );
        })}
      </div>

      {total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#BDD0E2]">
          <span>Groups {first} To {last} Of {total}</span>
          <div className="flex gap-2">
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={state.loading || offset === 0}
              onClick={() => setOffset((o) => Math.max(0, o - DUPLICATE_PAGE_SIZE))}
              className="gap-1 px-3 text-xs"
            >
              <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" /> Previous
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={state.loading || !data?.truncated}
              onClick={() => setOffset((o) => o + DUPLICATE_PAGE_SIZE)}
              className="gap-1 px-3 text-xs"
            >
              Next <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </SatinButton>
          </div>
        </div>
      )}
    </SatinPanel>
  );
}
