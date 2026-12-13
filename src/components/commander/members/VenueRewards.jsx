import { useCallback, useEffect, useRef, useState } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { DEFAULT_REWARD_RULES, REWARD_RULE_FIELDS, REWARD_TIERS } from '../../../lib/commander/venueRewards';

const fieldStyle = 'w-full rounded-md border border-[#445E77] bg-[#0A1829] px-3 py-2 text-white';
// The shared satin key, the same control Membership Plans uses beside this panel.
const buttonStyle = 'sd-button';

// Each tier is a solid-middle satin plate with slight top/bottom edge shading only.
// No gold paint and no washed-out middle gradient: steel, silver and Add Player cobalt.
const TIER_PLATE = {
  Standard: { background: 'var(--sd-control)', color: '#BDD0E2' },
  Gold: { background: 'linear-gradient(180deg, #4b6886 0%, #243e5a 7%, #142b44 13%, #132941 50%, #10243a 85%, #274463 95%, #162e49 100%)', color: '#F2F7FF' },
  Platinum: { background: 'linear-gradient(180deg, #748da6 0%, #435b73 7%, #2a4159 13%, #283f56 50%, #23384d 85%, #46607a 95%, #2c445c 100%)', color: '#F2F7FF' },
  VIP: { background: 'var(--sd-cobalt)', color: '#FFFFFF' },
};

function TierPlate({ tier, detail }) {
  const plate = TIER_PLATE[tier] || TIER_PLATE.Standard;
  const isDarkPlate = tier !== 'Standard';
  return (
    <li
      className="min-w-0 rounded-md border border-[#445E77] px-3 py-2 text-center"
      data-dark-surface={isDarkPlate ? '' : undefined}
      style={{ background: plate.background, boxShadow: 'var(--sd-key-depth)', color: isDarkPlate ? plate.color : 'var(--sd-text, #BDD0E2)' }}
    >
      <span className="block text-lg font-bold uppercase tracking-wider" style={{ fontFamily: 'var(--sd-type)', textShadow: isDarkPlate ? '0 1px 0 #01050D' : 'var(--sd-text-shadow, 0 1px 0 #01050D)' }}>{tier}</span>
      {detail && <span className="block text-xs font-semibold">{detail}</span>}
    </li>
  );
}

function pointsLabel(value) {
  const points = Number(value);
  return Number.isFinite(points) && points > 0 ? `${points.toLocaleString()} Points` : null;
}

function TierLadder({ rules }) {
  const floors = { Standard: 'Starting Tier', Gold: pointsLabel(rules?.gold_points), Platinum: pointsLabel(rules?.platinum_points), VIP: pointsLabel(rules?.vip_points) };
  return (
    <ol aria-label="Rewards Tier Ladder" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {REWARD_TIERS.map((tier) => <TierPlate key={tier} tier={tier} detail={floors[tier]} />)}
    </ol>
  );
}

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
      <TierLadder rules={active} />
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

function TierProgress({ points, remaining, nextTier }) {
  const goal = points + remaining;
  const percent = goal > 0 ? Math.max(0, Math.min(100, Math.round((points / goal) * 100))) : 0;
  return (
    <div
      role="progressbar" aria-label={`Progress To ${nextTier}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
      className="h-3 overflow-hidden rounded-full bg-[#040D18]" style={{ boxShadow: 'var(--sd-field-depth)' }}
    >
      <div className="h-full rounded-full" style={{ width: `${percent}%`, background: 'var(--sd-cobalt)' }} />
    </div>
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
            : <div className="space-y-3 text-sm">
              <div className="flex flex-wrap items-center gap-4">
                <ol aria-label="Earned Tier" className="w-44"><TierPlate tier={data.tier} detail={`${Number(data.points).toLocaleString()} Points`} /></ol>
                <div className="space-y-1">
                  <p>{Number(data.hours).toLocaleString()} Tracked Play Hours</p>
                  {data.next_tier && <p className="font-semibold text-[#F2F7FF]">{Number(data.points_to_next).toLocaleString()} Points To {data.next_tier}</p>}
                </div>
              </div>
              {data.next_tier && <TierProgress points={Number(data.points)} remaining={Number(data.points_to_next)} nextTier={data.next_tier} />}
            </div>}
    </section>
  );
}
