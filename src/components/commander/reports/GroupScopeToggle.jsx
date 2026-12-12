/**
 * GroupScopeToggle
 *
 * Lightweight Multi-Venue / Group Consolidated Reporting scope selector.
 * Split from GroupComparisonPanel so pages can lazy-load the full group table
 * via next/dynamic only when the manager switches to multi-venue Group view.
 */
import { Building2 } from 'lucide-react';
import { SatinChip } from '../shared/Satin';
import { asNumber } from '../../../lib/commander/apiShape';

export function GroupScopeToggle({
  scope = 'venue',
  onChangeScope,
  authorizedVenueCount = 1,
  className = '',
}) {
  const hasGroup = asNumber(authorizedVenueCount, 1) > 1;
  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`} data-group-scope-toggle="">
      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#BDD0E2]">
        <Building2 className="w-4 h-4 text-[#86DAFF]" aria-hidden="true" />
        <span>Scope</span>
      </div>
      <SatinChip
        selected={scope === 'venue'}
        onClick={() => onChangeScope && onChangeScope('venue')}
        className="min-h-[44px] px-3.5 py-2 text-xs font-semibold"
      >
        This Venue
      </SatinChip>
      {hasGroup ? (
        <SatinChip
          selected={scope === 'group'}
          onClick={() => onChangeScope && onChangeScope('group')}
          className="min-h-[44px] px-3.5 py-2 text-xs font-semibold"
        >
          All My Venues (Group · {authorizedVenueCount})
        </SatinChip>
      ) : (
        <span className="text-xs text-[#93A9C0]">
          Single-Venue View (Link Additional Venues For Group Consolidation)
        </span>
      )}
    </div>
  );
}

export default GroupScopeToggle;
