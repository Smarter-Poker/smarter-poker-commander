/**
 * Member Import review panels (2026-12-28, wave 2): shown in Step 3 of
 * /commander/member-import, between the duplicate check and the import button.
 *
 *  - TierRemapPanel: tier words the room does not use, each mapped to a Commander tier.
 *  - NearDuplicatePanel: likely-same-person matches with the existing roster.
 *  - ScreeningPanel: sister-club BOLO and OFAC watchlist flags, acknowledged before import.
 *  - FixRowsPanel: failed rows edited in place and checked again, no trip back to Excel.
 *
 * No emoji (per /no-emoji-commander).
 */
import { useState } from 'react';
import { AlertTriangle, ShieldAlert, Users, Wrench } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { VALID_MEMBERSHIP_TIERS } from '../../../lib/commander/memberImportFields';

const TIER_LABELS = {
  standard: 'Standard (No Plan)',
  gold: 'Gold',
  platinum: 'Platinum',
  vip: 'VIP',
  daily: 'Daily Plan',
  weekly: 'Weekly Plan',
  monthly: 'Monthly Plan',
  yearly: 'Yearly Plan',
};

export function TierRemapPanel({ unknownTiers, remap, onChange }) {
  if (!Array.isArray(unknownTiers) || unknownTiers.length === 0) return null;
  return (
    <div data-testid="tier-remap-panel" className="bg-[#0A1829] border border-[#1054AE] rounded-xl p-4 space-y-2.5">
      <div className="flex items-center gap-2">
        <AlertTriangle className="w-4 h-4 text-[#F2F7FF] shrink-0" />
        <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Match Your Membership Tiers</p>
      </div>
      <p className="text-xs text-[#BDD0E2]">
        These Tier Names Are Not Commander Tiers. Pick The Tier Each One Becomes, Then The Preview Checks Again.
      </p>
      {unknownTiers.map((t) => (
        <div key={t.key} className="flex flex-wrap items-center gap-2">
          <span className="flex-1 min-w-[140px] text-sm text-white truncate">
            {t.label} <span className="text-xs text-[#9FB3C8]">({t.count} {t.count === 1 ? 'Row' : 'Rows'})</span>
          </span>
          <select
            aria-label={`Commander Tier For ${t.label}`}
            value={remap[t.key] || ''}
            onChange={(e) => onChange({ ...remap, [t.key]: e.target.value })}
            className="bg-[#132A42] border border-[#5A7590] rounded-lg px-3 py-2 text-sm text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
          >
            <option value="">Choose A Tier</option>
            {VALID_MEMBERSHIP_TIERS.map((tier) => (
              <option key={tier} value={tier}>{TIER_LABELS[tier] || tier}</option>
            ))}
          </select>
        </div>
      ))}
      <p className="text-[11px] text-[#9FB3C8]">Daily, Weekly, Monthly And Yearly Plans Also Need A Membership Expires Date, Or The Member Starts With No Plan.</p>
    </div>
  );
}

export function NearDuplicatePanel({ matches, rowLabel, excludedRows, onToggleRow, mergeTargets = {}, onToggleMerge }) {
  if (!Array.isArray(matches) || matches.length === 0) return null;
  return (
    <div data-testid="near-duplicate-panel" className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-2.5">
      <div className="flex items-center gap-2">
        <Users className="w-4 h-4 text-[#F2F7FF] shrink-0" />
        <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Possible Existing Members ({matches.length})</p>
      </div>
      <p className="text-xs text-[#BDD0E2]">
        These New Rows Look Like Players Already On Your Roster. Skip A Row, Merge It Into The Existing Member, Or Keep It Separate.
      </p>
      <div className="max-h-60 overflow-y-auto space-y-1.5">
        {matches.map((m, i) => {
          const skipped = excludedRows.has(m.row);
          const mergedIntoThis = mergeTargets[m.row] === m.member_id;
          return (
            <div key={`${m.row}-${m.member_id}-${i}`} className="flex flex-wrap items-center gap-2 bg-[#132A42] rounded-lg px-3 py-2">
              <div className="flex-1 min-w-[160px]">
                <p className="text-xs text-white">Row {m.row}: {rowLabel(m.row)}</p>
                <p className="text-[11px] text-[#BDD0E2]">
                  Looks Like {m.member_name}{m.member_number ? ` (#${m.member_number})` : ''} - {(m.reasons || []).join(', ')}
                </p>
              </div>
              <a
                href={`/commander/members/${encodeURIComponent(m.member_id)}`}
                target="_blank"
                rel="noreferrer"
                className="text-[11px] font-semibold text-[#F2F7FF] underline"
              >
                Open Member
              </a>
              {typeof onToggleMerge === 'function' && (
                <SatinButton
                  variant={mergedIntoThis ? 'primary' : 'secondary'}
                  size="sm"
                  type="button"
                  pressed={mergedIntoThis}
                  data-testid={`near-dup-merge-${m.row}`}
                  onClick={() => onToggleMerge(m.row, mergedIntoThis ? null : m.member_id)}
                  className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold"
                >
                  {mergedIntoThis ? 'Will Merge Into Existing' : 'Merge Into Existing'}
                </SatinButton>
              )}
              <SatinButton
                variant={skipped ? 'primary' : 'secondary'}
                size="sm"
                type="button"
                pressed={skipped}
                data-testid={`near-dup-skip-${m.row}`}
                onClick={() => onToggleRow(m.row)}
                className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold"
              >
                {skipped ? 'Row Skipped' : 'Skip This Row'}
              </SatinButton>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ScreeningPanel({ flags, unavailable, acknowledged, onAcknowledge }) {
  const list = Array.isArray(flags) ? flags : [];
  if (list.length === 0 && !unavailable) return null;
  return (
    <div data-testid="screening-panel" className="bg-[#0A1829] border border-[#EF4444]/60 rounded-xl p-4 space-y-2.5">
      <div className="flex items-center gap-2">
        <ShieldAlert className="w-4 h-4 text-[#EF4444] shrink-0" />
        <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Compliance Screening</p>
      </div>
      {unavailable && (
        <p className="text-xs text-[#BDD0E2]">Sister-Club BOLO Records Could Not Be Checked Right Now. The OFAC Watchlist Check Still Ran.</p>
      )}
      {list.length > 0 && (
        <>
          <div className="max-h-40 overflow-y-auto space-y-1">
            {list.map((f, i) => (
              <p key={`${f.row}-${f.kind}-${i}`} className="text-xs text-[#EF4444]">
                Row {f.row}: {f.name} - {f.detail}
              </p>
            ))}
          </div>
          <label className="flex items-center gap-2 text-xs text-[#F2F7FF] min-h-[44px]">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => onAcknowledge(e.target.checked)}
              data-testid="screening-acknowledge-checkbox"
              className="w-5 h-5"
            />
            I Reviewed These Flags And Want To Import These Rows
          </label>
        </>
      )}
    </div>
  );
}

const FIXABLE_FIELDS = [
  ['first_name', 'First Name'],
  ['last_name', 'Last Name'],
  ['email', 'Email'],
  ['phone', 'Phone'],
  ['date_of_birth', 'Date Of Birth'],
  ['membership_tier', 'Tier'],
  ['membership_status', 'Account Status'],
  ['membership_expires', 'Membership Expires'],
  ['comp_balance', 'Comp Balance'],
  ['time_balance_minutes', 'Time Balance'],
];

export function FixRowsPanel({ failedRows, onApply }) {
  const [drafts, setDrafts] = useState({});
  const list = Array.isArray(failedRows) ? failedRows.slice(0, 50) : [];
  if (list.length === 0) return null;
  const changedCount = Object.keys(drafts).length;
  return (
    <div data-testid="fix-rows-panel" className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-3">
      <div className="flex items-center gap-2">
        <Wrench className="w-4 h-4 text-[#F2F7FF] shrink-0" />
        <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Fix Rows Here ({list.length})</p>
      </div>
      <p className="text-xs text-[#BDD0E2]">Correct A Failed Row Below, Then Check The Fixed Rows Again. Your File Is Not Changed.</p>
      <div className="max-h-80 overflow-y-auto space-y-2">
        {list.map((item) => (
          <div key={item.row} className="bg-[#132A42] rounded-lg p-3 space-y-2">
            <p className="text-xs text-[#EF4444]">Row {item.row}: {item.reason}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {FIXABLE_FIELDS.filter(([key]) => key in item.values || item.fields.includes(key)).map(([key, label]) => (
                <label key={key} className="text-[11px] text-[#BDD0E2] space-y-1">
                  <span>{label}</span>
                  <input
                    aria-label={`Row ${item.row} ${label}`}
                    value={drafts[item.row]?.[key] ?? item.values[key] ?? ''}
                    onChange={(e) => setDrafts((d) => ({ ...d, [item.row]: { ...(d[item.row] || {}), [key]: e.target.value } }))}
                    className="w-full px-2.5 py-2 rounded-lg bg-[#040D18] border border-[#5A7590] text-sm text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                  />
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>
      <SatinButton
        variant="primary"
        size="sm"
        type="button"
        disabled={changedCount === 0}
        data-testid="recheck-fixed-rows-btn"
        onClick={() => { onApply(drafts); setDrafts({}); }}
        className="min-h-[44px] px-4 text-xs font-semibold"
      >
        Check Fixed Rows Again
      </SatinButton>
    </div>
  );
}
