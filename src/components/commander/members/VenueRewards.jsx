import { useCallback, useEffect, useRef, useState } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { readJson } from '../../../lib/commander/apiShape';
import {
  buildRewardRulesFromTemplate,
  parseRewardRules,
} from '../../../lib/commander/venueRewards';
import { SatinButton } from '../shared/Satin';
import RewardProgramCustomizer, {
  TierPlate,
  buildRewardRulesPayload,
} from './RewardProgramCustomizer';

// The shared satin key, the same control Membership Plans uses beside this panel.
const buttonStyle = 'sd-button';

async function loadRewards(path, options) {
  const res = await commanderFetch(path, options);
  const json = await readJson(res);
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

function isRewardsConfigured(data) {
  if (!data) return false;
  if (typeof data.configured === 'boolean') return data.configured;
  return Boolean(data.rules?.revision || data.rules?.enabled);
}

export function VenueRewardRules({ venueId, hideUntilConfigured = false, onStatusChange = null }) {
  const path = `/api/commander/memberships/rewards?venue_id=${encodeURIComponent(venueId)}`;
  const { data, setData, error, read } = useRewardResource(path);
  const [draft, setDraft] = useState(null);
  const [settingUp, setSettingUp] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [saving, setSaving] = useState(false);

  const configured = isRewardsConfigured(data);
  const activeOnPlans = Boolean(configured && data?.rules?.enabled);
  const active = draft || data?.rules;

  useEffect(() => {
    if (typeof onStatusChange === 'function') {
      onStatusChange(activeOnPlans);
    }
  }, [onStatusChange, activeOnPlans]);

  // On Membership Plans, hide the entire Earned Venue Rewards section until
  // the owner has explicitly set up and enabled a rewards program.
  if (hideUntilConfigured) {
    if (!data) return null;
    if (!activeOnPlans && !draft) return null;
  }

  function startSetup() {
    setFeedback(null);
    setSettingUp(true);
    setDraft({
      ...buildRewardRulesFromTemplate('classic_club'),
      revision: data?.rules?.revision ?? null,
    });
  }

  function cancelEdits() {
    setDraft(null);
    setSettingUp(false);
    setFeedback(null);
    read();
  }

  async function save(event) {
    event.preventDefault();
    if (!draft || saving) return;
    const payload = buildRewardRulesPayload(draft);
    const validated = parseRewardRules(payload);
    if (!validated) {
      setFeedback({
        message: 'Enter A Valid Program Name, Tier Names, Hourly Rate, And Increasing Tier Thresholds',
        error: true,
      });
      return;
    }

    setSaving(true);
    setFeedback(null);
    try {
      const result = await loadRewards(path, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...validated,
          expected_revision: draft.revision ?? data?.rules?.revision ?? null,
        }),
      });
      setData(result);
      setDraft(null);
      setSettingUp(false);
      setFeedback({ message: 'Rewards Rules Saved' });
    } catch (err) {
      setFeedback({ message: err.message || 'Could Not Save Rewards Rules', error: true });
    } finally {
      setSaving(false);
    }
  }

  const headingTitle = active?.program_name && configured
    ? active.program_name
    : 'Earned Venue Rewards';

  return (
    <section className="sd-panel mb-4 space-y-3 p-4" aria-label="Earned Venue Rewards">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold text-white">{headingTitle}</h2>
        {configured && (
          <span className="rounded-full border border-[#445E77] bg-[#132A42] px-2.5 py-0.5 text-xs font-semibold text-[#F2F7FF]">
            {active?.enabled ? 'Active Program' : 'Disabled'}
          </span>
        )}
      </div>

      {error && (
        <div role="alert" className="space-x-2">
          <span>{error}</span>
          <button type="button" className={buttonStyle} onClick={read}>Retry</button>
        </div>
      )}

      {!data && !error && <p role="status">Loading Rewards Rules</p>}

      {data && !configured && !settingUp && (
        <div className="space-y-3">
          <p className="text-sm text-[#BDD0E2]">
            Earned Venue Rewards Is Not Set Up Yet And Is Hidden From Your Membership Plans Page. Choose From 5 Pre-Made Templates And Customize Every Tier, Rate, And Perk Whenever You Are Ready.
          </p>
          {data.can_edit && (
            <SatinButton variant="primary" type="button" onClick={startSetup}>
              Set Up Earned Rewards Program
            </SatinButton>
          )}
        </div>
      )}

      {data && (configured || settingUp) && active && (
        <>
          <p className="text-sm text-[#BDD0E2]">
            Players Earn Points For Completed, Member-Linked Play At This Venue. The Hourly Rate Recalculates Lifetime Points. Changes To Thresholds Update Member Tier Status. A Single Sitting Never Counts For Longer Than The Limit Set Here.
          </p>
          <form onSubmit={save} className="space-y-4">
            <fieldset disabled={saving || !data.can_edit} className="space-y-3">
              <RewardProgramCustomizer
                rules={active}
                disabled={saving || !data.can_edit}
                showEnableToggle={true}
                onChange={(next) => setDraft({ ...next, revision: active.revision ?? data?.rules?.revision ?? null })}
              />
            </fieldset>
            {data.can_edit && (
              <div className="flex flex-wrap gap-2">
                <button type="submit" disabled={!draft || saving} className="sd-button sd-primary">
                  {saving ? 'Saving Rewards' : 'Save Rewards Rules'}
                </button>
                {(draft || settingUp) && (
                  <button type="button" disabled={saving} className={buttonStyle} onClick={cancelEdits}>
                    Discard And Reload
                  </button>
                )}
              </div>
            )}
          </form>
        </>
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
      role="progressbar"
      aria-label={`Progress To ${nextTier}`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className="h-3 overflow-hidden rounded-full bg-[#040D18]"
      style={{ boxShadow: 'var(--sd-field-depth)' }}
    >
      <div className="h-full rounded-full" style={{ width: `${percent}%`, background: 'var(--sd-cobalt)' }} />
    </div>
  );
}

export function MemberPlayRewards({ venueId, memberId }) {
  const { data, error, read } = useRewardResource(
    `/api/commander/memberships/rewards?venue_id=${encodeURIComponent(venueId)}&member_id=${encodeURIComponent(memberId)}`,
  );

  // Stay hidden on member profiles when the venue has never set up Earned Rewards.
  if (data && data.configured === false) return null;

  const displayTier = data?.tier_label || data?.tier || 'Standard';
  const displayNextTier = data?.next_tier_label || data?.next_tier || null;
  const title = data?.program_name || 'Earned Venue Rewards';

  return (
    <section className="sd-panel space-y-2 p-4" aria-label="Earned Venue Rewards">
      <h3 className="font-bold text-white">{title}</h3>
      {error ? (
        <div role="alert" className="space-x-2">
          <span>{error}</span>
          <button type="button" className={buttonStyle} onClick={read}>Retry</button>
        </div>
      ) : !data ? (
        <p role="status">Loading Play Rewards</p>
      ) : !data.enabled ? (
        <p>Earned Rewards Are Disabled At This Venue.</p>
      ) : (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-4">
            <ol aria-label="Earned Tier" className="w-44">
              <TierPlate
                tier={data.tier}
                label={displayTier}
                detail={`${Number(data.points).toLocaleString()} Points`}
                perk={data.tier_perk || ''}
              />
            </ol>
            <div className="space-y-1">
              <p>{Number(data.hours).toLocaleString()} Tracked Play Hours</p>
              {displayNextTier && (
                <p className="font-semibold text-[#F2F7FF]">
                  {Number(data.points_to_next).toLocaleString()} Points To {displayNextTier}
                </p>
              )}
            </div>
          </div>
          {displayNextTier && (
            <TierProgress
              points={Number(data.points)}
              remaining={Number(data.points_to_next)}
              nextTier={displayNextTier}
            />
          )}
        </div>
      )}
    </section>
  );
}
