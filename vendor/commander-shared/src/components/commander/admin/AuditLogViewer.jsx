/**
 * AuditLogViewer Component
 * Reference: IMPLEMENTATION_PHASES.md - Phase 6
 * Dark industrial sci-fi gaming theme
 */
import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Shield, User, Filter, Search, ChevronDown, X,
  LogIn, UserPlus, Play,
  DollarSign, Gift, Settings, Download, AlertCircle
} from 'lucide-react';
import { legibleText } from '../../../lib/commander/sdBlue';

const ACTION_ICONS = {
  auth: LogIn,
  waitlist: User,
  game: Play,
  table: Settings,
  tournament: Shield,
  player: UserPlus,
  promotion: Gift,
  comp: DollarSign,
  settings: Settings,
  staff: UserPlus,
  export: Download,
  admin: Shield
};

const ACTION_COLORS = {
  auth: '#2D53D3',
  waitlist: '#2D53D3',
  game: '#2D53D3',
  table: '#6B7280',
  tournament: '#2D53D3',
  player: '#2D53D3',
  promotion: '#EF4444',
  comp: '#2D53D3',
  settings: '#2D53D3',
  staff: '#F97316',
  export: '#2D53D3',
  admin: '#DC2626'
};

const CATEGORIES = [
  { value: '', label: 'All Categories' },
  { value: 'auth', label: 'Authentication' },
  { value: 'waitlist', label: 'Waitlist' },
  { value: 'game', label: 'Games' },
  { value: 'table', label: 'Tables' },
  { value: 'tournament', label: 'Tournaments' },
  { value: 'player', label: 'Players' },
  { value: 'promotion', label: 'Promotions' },
  { value: 'comp', label: 'Comps' },
  { value: 'settings', label: 'Settings' },
  { value: 'staff', label: 'Staff' },
  { value: 'export', label: 'Exports' },
  { value: 'admin', label: 'Admin' }
];

function resolveActorName(log) {
  if (!log) return 'System';
  if (log.commander_staff?.display_name) return log.commander_staff.display_name;
  if (log.commander_staff?.name) return log.commander_staff.name;
  if (log.staff_name) return log.staff_name;
  if (log.staff?.display_name) return log.staff.display_name;
  if (log.staff?.name) return log.staff.name;
  if (log.profiles?.display_name) return log.profiles.display_name;
  if (log.actor_name) return log.actor_name;
  if (log.metadata?.staff_name) return log.metadata.staff_name;
  if (log.metadata?.actor_name) return log.metadata.actor_name;
  return log.actor_type || 'System';
}

function localDateKey(timestamp) {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function LogEntry({ log }) {
  const [expanded, setExpanded] = useState(false);
  const category = log.action_category || log.category || '';
  const Icon = ACTION_ICONS[category] || AlertCircle;
  const color = ACTION_COLORS[category] || '#6B7280';

  const formatTime = (timestamp) => {
    if (!timestamp) return '--';
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return '--';
    const now = new Date();
    const diffMs = now - date;
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return 'Just Now';
    if (diffMins < 60) return `${diffMins}m Ago`;
    if (diffHours < 24) return `${diffHours}h Ago`;
    if (diffDays < 7) return `${diffDays}d Ago`;
    return date.toLocaleDateString();
  };

  const actionLabel = String(log.action || 'Unknown Action').replace(/_/g, ' ');
  const actorName = resolveActorName(log);

  return (
    <div
      className="p-3 border-b border-[#445E77] last:border-b-0 hover:bg-[#132240] transition-colors cursor-pointer"
      onClick={() => setExpanded(!expanded)}
    >
      <div className="flex items-start gap-3">
        {/* Icon */}
        <div
          className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0"
          style={{ backgroundColor: `${color}20` }}
        >
          <Icon size={16} style={{ color: legibleText(color) }} />
        </div>

        {/* Content */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-medium text-white text-sm capitalize">
              {actionLabel}
            </span>
            {category && (
              <span
                className="px-1.5 py-0.5 text-xs rounded capitalize"
                style={{ backgroundColor: `${color}20`, color: legibleText(color) }}
              >
                {category}
              </span>
            )}
            {log.status === 'failure' && (
              <span className="px-1.5 py-0.5 text-xs rounded bg-red-500/20 text-red-400">
                Failed
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 mt-1 text-xs text-[#8FA6BE]">
            <span>{actorName}</span>
            {log.target_type && (
              <>
                <span>-</span>
                <span>{log.target_type}: {log.target_name || log.target_id}</span>
              </>
            )}
          </div>
        </div>

        {/* Time */}
        <div className="text-xs text-[#8FA6BE] flex-shrink-0">
          {formatTime(log.created_at)}
        </div>
      </div>

      {/* Expanded details */}
      {expanded && (
        <div className="mt-3 ml-11 space-y-2">
          {/* Changes */}
          {log.changes && typeof log.changes === 'object' && Object.keys(log.changes).length > 0 && (
            <div className="p-2 rounded-lg text-xs bg-[#0D192E]">
              <div className="text-[#9FB3C8] mb-1">Changes:</div>
              {Object.entries(log.changes).map(([field, change]) => (
                <div key={field} className="flex gap-2">
                  <span className="text-[#8FA6BE]">{field}:</span>
                  {change && typeof change === 'object' && ('old' in change || 'new' in change) ? (
                    <>
                      <span className="text-red-400 line-through">{JSON.stringify(change.old)}</span>
                      <span className="text-[#8FA6BE]">-</span>
                      <span className="text-[#F2F7FF]">{JSON.stringify(change.new)}</span>
                    </>
                  ) : (
                    <span className="text-[#BDD0E2]">{JSON.stringify(change)}</span>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Metadata */}
          {log.metadata && typeof log.metadata === 'object' && Object.keys(log.metadata).length > 0 && (
            <div className="p-2 rounded-lg text-xs bg-[#0D192E]">
              <div className="text-[#9FB3C8] mb-1">Details:</div>
              <pre className="text-gray-300 whitespace-pre-wrap">
                {JSON.stringify(log.metadata, null, 2)}
              </pre>
            </div>
          )}

          {/* Error message */}
          {log.error_message && (
            <div className="p-2 rounded-lg text-xs bg-red-500/10 text-red-400">
              Error: {log.error_message}
            </div>
          )}

          {/* Full timestamp */}
          {log.created_at && (
            <div className="text-xs text-[#8FA6BE]">
              {new Date(log.created_at).toLocaleString()}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function AuditLogViewer({
  logs = [],
  total = 0,
  isLoading = false,
  onFilterChange,
  onLoadMore,
  hasMore = false
}) {
  const [filters, setFilters] = useState({
    category: '',
    search: '',
    dateFrom: '',
    dateTo: ''
  });
  const [showFilters, setShowFilters] = useState(false);
  const searchTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, []);

  const emitFilters = (nextFilters) => {
    onFilterChange?.({
      category: nextFilters.category || '',
      search: (nextFilters.search || '').trim(),
      dateFrom: nextFilters.dateFrom || '',
      dateTo: nextFilters.dateTo || '',
    });
  };

  const handleFilterChange = (key, value) => {
    const newFilters = { ...filters, [key]: value };
    setFilters(newFilters);
    if (key === 'search') {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
      searchTimerRef.current = setTimeout(() => {
        emitFilters(newFilters);
      }, 250);
    } else {
      emitFilters(newFilters);
    }
  };

  const clearFilters = () => {
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    const cleared = { category: '', search: '', dateFrom: '', dateTo: '' };
    setFilters(cleared);
    emitFilters(cleared);
  };

  const activeFilterCount = [
    filters.category,
    filters.search.trim(),
    filters.dateFrom,
    filters.dateTo
  ].filter(Boolean).length;

  const safeLogs = Array.isArray(logs) ? logs : [];

  // Client-side filter guarantee so results stay accurate alongside server filtering
  const visibleLogs = useMemo(() => {
    if (activeFilterCount === 0) return safeLogs;
    const term = filters.search.trim().toLowerCase();
    const catFilter = filters.category.toLowerCase();
    return safeLogs.filter((log) => {
      if (!log) return false;
      if (catFilter) {
        const logCat = String(log.action_category || log.category || '').toLowerCase();
        if (logCat !== catFilter) return false;
      }
      if (filters.dateFrom || filters.dateTo) {
        const dayKey = localDateKey(log.created_at);
        if (filters.dateFrom && (!dayKey || dayKey < filters.dateFrom)) return false;
        if (filters.dateTo && (!dayKey || dayKey > filters.dateTo)) return false;
      }
      if (term) {
        const haystack = [
          log.action,
          log.action_category,
          log.category,
          resolveActorName(log),
          log.target_type,
          log.target_name,
          log.target_id,
          log.error_message,
          log.metadata ? JSON.stringify(log.metadata) : '',
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(term)) return false;
      }
      return true;
    });
  }, [safeLogs, filters, activeFilterCount]);

  if (isLoading && safeLogs.length === 0) {
    return (
      <div className="cmd-panel overflow-hidden">
        <div className="p-4 border-b border-[#445E77]">
          <div className="h-8 w-32 rounded animate-pulse bg-[#0D192E]" />
        </div>
        <div className="divide-y divide-[#445E77]">
          {[1, 2, 3, 4, 5].map(i => (
            <div key={i} className="p-3 flex gap-3">
              <div className="w-8 h-8 rounded-lg animate-pulse bg-[#0D192E]" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-48 rounded animate-pulse bg-[#0D192E]" />
                <div className="h-3 w-32 rounded animate-pulse bg-[#0D192E]" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="cmd-panel overflow-hidden">
      {/* Header */}
      <div className="p-4 border-b border-[#445E77] flex items-center justify-between">
        <div>
          <h3 className="font-semibold text-white">Audit Logs</h3>
          <p className="text-xs text-[#8FA6BE]">
            {activeFilterCount > 0
              ? `Showing ${visibleLogs.length.toLocaleString()} Matching Entries`
              : `${(Number(total) || safeLogs.length).toLocaleString()} Total Entries`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={clearFilters}
              className="flex items-center gap-1 px-2.5 py-2 rounded-lg text-xs text-[#BDD0E2] hover:bg-[#132240] transition-colors"
            >
              <X size={14} />
              Clear Filters
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowFilters(!showFilters)}
            className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm transition-colors ${
              showFilters || activeFilterCount > 0
                ? 'bg-[#0C55C0] text-white'
                : 'text-[#9FB3C8] hover:bg-[#132240]'
            }`}
          >
            <Filter size={16} />
            Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
            <ChevronDown size={14} className={`transition-transform ${showFilters ? 'rotate-180' : ''}`} />
          </button>
        </div>
      </div>

      {/* Filters */}
      {showFilters && (
        <div className="p-4 border-b border-[#445E77] grid grid-cols-1 md:grid-cols-4 gap-3">
          {/* Search */}
          <div className="relative">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#8FA6BE]" />
            <input
              type="text"
              placeholder="Search Action, Staff, Target..."
              value={filters.search}
              onChange={(e) => handleFilterChange('search', e.target.value)}
              className="cmd-input w-full pl-9 pr-3 py-2 text-sm"
            />
          </div>

          {/* Category */}
          <select
            value={filters.category}
            onChange={(e) => handleFilterChange('category', e.target.value)}
            className="cmd-input px-3 py-2 text-sm"
            aria-label="Filter By Category"
          >
            {CATEGORIES.map(cat => (
              <option key={cat.value} value={cat.value}>{cat.label}</option>
            ))}
          </select>

          {/* Date from */}
          <input
            type="date"
            value={filters.dateFrom}
            onChange={(e) => handleFilterChange('dateFrom', e.target.value)}
            className="cmd-input px-3 py-2 text-sm"
            aria-label="From Date"
          />

          {/* Date to */}
          <input
            type="date"
            value={filters.dateTo}
            onChange={(e) => handleFilterChange('dateTo', e.target.value)}
            className="cmd-input px-3 py-2 text-sm"
            aria-label="To Date"
          />
        </div>
      )}

      {/* Logs */}
      {visibleLogs.length === 0 ? (
        <div className="p-8 text-center">
          <Shield size={32} className="mx-auto text-[#8FA6BE] mb-2" />
          <p className="text-[#9FB3C8]">No Audit Logs Found</p>
          <p className="text-xs text-[#8FA6BE]">
            {activeFilterCount > 0
              ? 'Try Adjusting Or Clearing Your Active Filters'
              : 'Logs Will Appear As Actions Are Performed'}
          </p>
        </div>
      ) : (
        <div className="max-h-[600px] overflow-y-auto">
          {visibleLogs.map((log, idx) => (
            <LogEntry key={log.id || idx} log={log} />
          ))}
        </div>
      )}

      {/* Load more */}
      {hasMore && (
        <div className="p-4 border-t border-[#445E77]">
          <button
            type="button"
            onClick={onLoadMore}
            disabled={isLoading}
            className="w-full py-2 text-center text-sm text-[#F2F7FF] hover:bg-[#132240] rounded-lg transition-colors"
          >
            {isLoading ? 'Loading...' : 'Load More Logs'}
          </button>
        </div>
      )}
    </div>
  );
}
