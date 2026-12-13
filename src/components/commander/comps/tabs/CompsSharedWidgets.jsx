/**
 * Shared compact UI widgets used across Comp System tabs.
 */
import { Search, Loader2, Users } from 'lucide-react';
import CommanderMetricCard from '../../shared/CommanderMetricCard';
import { SatinButton } from '../../shared/Satin';
import { asNumber } from '../../../../lib/commander/apiShape';
import { formatDurationMinutes } from './compsShared';

export function MemberSearchPanel({ searchQuery, setSearchQuery, searching, searchResults, noMatches, onSelect }) {
  return (
    <>
      <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">Step 1: Select Member</p>
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#BDD0E2]" />
        <input
          type="text"
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
          placeholder="Search By Name Or Phone..."
          autoFocus
          className="w-full pl-10 pr-4 py-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-[#F2F7FF] placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
        />
        {searching && <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#F2F7FF] animate-spin" />}
      </div>

      {noMatches && (
        <p className="py-4 text-center text-sm text-[#BDD0E2]">No Members Found. Check The Spelling Or Try A Phone Number.</p>
      )}

      {searchResults.length > 0 && (
        <div className="space-y-1.5">
          {searchResults.map(m => (
            <SatinButton
              key={m.id}
              variant="card"
              onClick={() => onSelect(m)}
              className="w-full px-4 py-3 text-left flex items-center gap-3"
            >
              <div className={`w-10 h-10 rounded-full flex items-center justify-center ${m._is_staff ? 'bg-[#1054AE]/20' : 'bg-[#0C55C0]/20'}`}>
                <Users className="w-5 h-5 text-[#F2F7FF]" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-white truncate">
                  {m._is_staff && <span className="text-[#F2F7FF] font-semibold">{(m._staff_role || 'STAFF').toUpperCase()} · </span>}
                  {m.first_name} {m.last_name}
                </p>
                <p className="text-xs text-[#BDD0E2] truncate">{m.phone || m.email || m.member_number || ''}</p>
              </div>
              <span className="text-sm font-bold text-[#F2F7FF] font-mono">${asNumber(m.comp_balance, 0).toFixed(2)}</span>
            </SatinButton>
          ))}
        </div>
      )}
    </>
  );
}

export function SelectedMemberBanner({ member, onClear }) {
  return (
    <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 flex items-center gap-3">
      <div className={`w-12 h-12 rounded-full flex items-center justify-center shrink-0 ${member._is_staff ? 'bg-[#1054AE]/20' : 'bg-[#0C55C0]/20'}`}>
        <Users className="w-6 h-6 text-[#F2F7FF]" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-lg font-bold text-white truncate">
          {member.first_name} {member.last_name}
          {member._is_staff && (
            <span className="ml-2 text-xs px-2 py-0.5 rounded-full bg-[#1054AE]/20 text-[#F2F7FF] font-semibold align-middle">
              {(member._staff_role || 'STAFF').toUpperCase()}
            </span>
          )}
        </p>
        <p className="text-xs text-[#BDD0E2]">
          Comp Balance: <span className="text-[#F2F7FF] font-bold font-mono">${asNumber(member.comp_balance, 0).toFixed(2)}</span>
          {asNumber(member.time_balance_minutes, 0) > 0 && (
            <span className="ml-2 text-[#F2F7FF]">· Time: {formatDurationMinutes(member.time_balance_minutes)}</span>
          )}
        </p>
      </div>
      <SatinButton variant="secondary" size="sm" onClick={onClear} className="text-xs px-2.5 py-1.5">
        Change
      </SatinButton>
    </div>
  );
}

export function StatCard({ label, value, icon: Icon, color }) {
  return (
    <CommanderMetricCard
      label={label}
      value={value}
      labelFirst
      className="p-4 text-xl"
      header={<Icon className="w-4 h-4 mx-auto mb-1" style={{ color }} />}
    />
  );
}
