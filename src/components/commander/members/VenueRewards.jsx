import { useCallback, useEffect, useRef, useState } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { DEFAULT_REWARD_RULES, REWARD_RULE_FIELDS, REWARD_TIERS } from '../../../lib/commander/venueRewards';

const fieldStyle = 'w-full rounded-md border border-[#445E77] bg-[#0A1829] px-3 py-2 text-white';
// The shared satin key, the same control Membership Plans uses beside this panel.
const buttonStyle = 'sd-button';

async function loadRewards(path, options) {
  const res = await commanderFetch(path, options);
  const json = await res.json();
  if (!res.ok || !json?.success || !json.data) {
    throw new Error(typeof json?.error === 'string' ? json.error : 'Could Not Verify Venue Rewards');
  }
  return json.data;
}

function useRewardResource(path) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const generation = useRef(0);
  const read = useCallback(async () => {
    const id = ++generation.current;
    setError(null);
    try {
      const next = await loadRewards(path);
      if (generation.current === id) setData(next);
    } catch (err) {
      if (generation.current === id) setError(err.message || 'Could Not Load Venue Rewards');
    }
  }, [path]);
  useEffect(() => {
    read();
    return () => { generation.current += 1; };
  }, [read]);
  return { data, setData, error, read };
}

export function VenueRewardRules({ venueId }) {
  const path = `/api/commander/memberships/rewards?venue_id=${encodeURIComponent(venueId)}`;
  const { data, setData, error, read } = useRewardResource(path);
  const [draft, setDraft] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [saving, setSaving] = useState(false);
  const active = draft || data?.rules;

  async function save(event) {
    event.preventDefault();
    if (!draft || saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      const body = Object.fromEntries(REWARD_RULE_FIELDS
        .filter(({ key }) => draft[key] !== undefined && draft[key] !== null && draft[key] !== '')
        .map(({ key }) => [key, Number(draft[key])]));
      const result = await loadRewards(path, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, enabled: draft.enabled, expected_revision: draft.revision }),
      });
      setData(result);
      setDraft(null);
      setFeedback({ message: 'Rewards Rules Saved' });
    } catch (err) {
      setFeedback({ message: err.message || 'Could Not Save Rewards Rules', error: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="sd-panel mb-4 space-y-3 p-4" aria-label="Earned Venue Rewards">
      <h2 className="text-lg font-bold text-white">Earned Venue Rewards</h2>
      <p className="text-sm text-[#BDD0E2]">Players Earn Points For Completed, Member-Linked Play At This Venue. The Hourly Rate Recalculates Lifetime Points. Changes To Thresholds Update Member Tier Status. A Single Sitting Never Counts For Longer Than The Limit Set Here.</p>
      <p className="text-sm text-[#86DAFF]">{REWARD_TIERS.join(' · ')}</p>
      {error && <div role="alert" className="space-x-2"><span>{error}</span><button type="button" className={buttonStyle} onClick={read}>Retry</button></div>}
      {!active && !error && <p role="status">Loading Rewards Rules</p>}
      {active && (
        <form onSubmit={save} className="space-y-3">
          <fieldset disabled={saving || !data.can_edit} className="space-y-3">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={active.enabled} onChange={(e) => setDraft({ ...active, enabled: e.target.checked })} />
              Enable Earned Rewards
            </label>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {REWARD_RULE_FIELDS.map(({ key, label, max }) => (
                <label key={key} className="text-sm">
                  {label}
                  <input type="number" className={fieldStyle} required min={1} max={max} step={1} value={active[key] ?? DEFAULT_REWARD_RULES[key]} onChange={(e) => setDraft({ ...active, [key]: e.target.value })} />
                </label>
              ))}
            </div>
          </fieldset>
          {data.can_edit && <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={!draft || saving} className="sd-button sd-primary">{saving ? 'Saving Rewards' : 'Save Rewards Rules'}</button>
            {draft && <button type="button" disabled={saving} className={buttonStyle} onClick={() => { setDraft(null); setFeedback(null); read(); }}>Discard And Reload</button>}
          </div>}
        </form>
      )}
      {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
    </section>
  );
}

export function MemberPlayRewards({ venueId, memberId }) {
  const { data, error, read } = useRewardResource(
    `/api/commander/memberships/rewards?venue_id=${encodeURIComponent(venueId)}&member_id=${encodeURIComponent(memberId)}`,
  );
  return (
    <section className="sd-panel space-y-2 p-4" aria-label="Earned Venue Rewards">
      <h3 className="font-bold text-white">Earned Venue Rewards</h3>
      {error ? <div role="alert" className="space-x-2"><span>{error}</span><button type="button" className={buttonStyle} onClick={read}>Retry</button></div>
        : !data ? <p role="status">Loading Play Rewards</p>
          : !data.enabled ? <p>Earned Rewards Are Disabled At This Venue.</p>
            : <div className="space-y-1 text-sm">
              <p className="font-semibold text-[#86DAFF]">{data.tier} · {Number(data.points).toLocaleString()} Points</p>
              <p>{Number(data.hours).toLocaleString()} Tracked Play Hours</p>
              {data.next_tier && <p>{Number(data.points_to_next).toLocaleString()} Points To {data.next_tier}</p>}
            </div>}
    </section>
  );
}
