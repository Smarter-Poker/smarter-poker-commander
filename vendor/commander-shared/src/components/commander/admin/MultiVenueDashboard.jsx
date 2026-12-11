/**
 * MultiVenueDashboard Component
 * Reference: IMPLEMENTATION_PHASES.md - Phase 6
 * Dark industrial sci-fi gaming theme
 */
import React, { useState } from 'react';
import {
  Building2, Users, DollarSign, Activity,
  TrendingUp, TrendingDown, ChevronRight, MapPin, LayoutGrid, LayoutList
} from 'lucide-react';

function asNumber(v, fallback = 0) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function firstNumber(candidates, fallback = 0) {
  for (const val of candidates) {
    if (val !== null && val !== undefined && val !== '') {
      const n = Number(val);
      if (Number.isFinite(n)) return n;
    }
  }
  return fallback;
}

function getVenueMetrics(venue) {
  const stats = (venue && typeof venue.stats === 'object' && venue.stats) ? venue.stats : {};
  const today = (stats.today && typeof stats.today === 'object')
    ? stats.today
    : ((venue?.today && typeof venue.today === 'object') ? venue.today : {});
  const week = (stats.week && typeof stats.week === 'object')
    ? stats.week
    : ((venue?.week && typeof venue.week === 'object') ? venue.week : null);

  return {
    activeGames: firstNumber([
      stats.active_games,
      stats.activeGames,
      venue?.active_games,
      venue?.active_games_count,
    ], 0),
    waitlistCount: firstNumber([
      stats.waitlist_count,
      stats.waitlist,
      stats.waiting_count,
      venue?.waitlist_count,
      venue?.waiting_count,
    ], 0),
    todaySessions: firstNumber([
      today.sessions,
      stats.today_sessions,
      venue?.today_sessions,
    ], 0),
    todayPlayers: firstNumber([
      today.players,
      today.unique_players,
      stats.today_players,
      stats.active_players,
      venue?.today_players,
      venue?.active_players,
    ], 0),
    todayBuyin: firstNumber([
      today.buyin,
      today.buy_ins,
      today.total_buyin,
      today.total_buy_ins,
      stats.today_buyin,
      venue?.today_buyin,
    ], 0),
    week: week
      ? {
          sessions: firstNumber([week.sessions, week.total_sessions], 0),
          players: firstNumber([week.players, week.unique_players], 0),
          hours: firstNumber([week.hours, week.play_hours, week.total_hours], 0),
          buyin: firstNumber([week.buyin, week.buy_ins, week.total_buyin, week.total_buy_ins], 0),
        }
      : null,
  };
}

function VenueCard({ venue, onSelect, onViewDetails, isSelected }) {
  const metrics = getVenueMetrics(venue);
  const logoUrl = venue.logo_url || venue.logo || null;
  const badgeText = venue.role || venue.staff_role || venue.commander_tier || '';
  const locationText = [venue.city, venue.state].filter(Boolean).join(', ');

  return (
    <div
      onClick={() => onSelect(venue)}
      className={`cmd-panel p-4 cursor-pointer transition-all ${
        isSelected ? 'ring-2 ring-[#2D53D3] border-[#2D53D3]' : 'hover:border-[#2D53D3]'
      }`}
    >
      <div className="flex items-start justify-between mb-3">
        <div className="flex items-center gap-3">
          {logoUrl ? (
            <img
              src={logoUrl}
              alt={venue.name || 'Venue'}
              className="w-10 h-10 rounded-lg object-cover"
            />
          ) : (
            <div className="w-10 h-10 rounded-lg flex items-center justify-center bg-[#0D192E]">
              <Building2 size={20} className="text-[#9FB3C8]" />
            </div>
          )}
          <div>
            <h3 className="font-semibold text-white">{venue.name || 'Unnamed Venue'}</h3>
            {locationText && (
              <div className="flex items-center gap-1 text-xs text-[#8FA6BE]">
                <MapPin size={12} />
                {locationText}
              </div>
            )}
          </div>
        </div>
        {badgeText && (
          <span
            className="px-2 py-1 text-xs font-medium rounded capitalize"
            style={{
              backgroundColor: venue.role === 'owner' ? '#2D53D320' : '#0D192E',
              color: venue.role === 'owner' ? '#F2F7FF' : '#BDD0E2'
            }}
          >
            {String(badgeText).replace(/_/g, ' ')}
          </span>
        )}
      </div>

      {/* Live stats */}
      <div className="grid grid-cols-2 gap-2 mb-3">
        <div className="p-2 rounded-lg bg-[#0D192E]">
          <div className="flex items-center gap-1 text-xs text-[#8FA6BE] mb-1">
            <Activity size={12} />
            Active Games
          </div>
          <div className="text-lg font-bold text-white">{metrics.activeGames}</div>
        </div>
        <div className="p-2 rounded-lg bg-[#0D192E]">
          <div className="flex items-center gap-1 text-xs text-[#8FA6BE] mb-1">
            <Users size={12} />
            Waitlist
          </div>
          <div className="text-lg font-bold text-white">{metrics.waitlistCount}</div>
        </div>
      </div>

      {/* Today's stats */}
      <div className="border-t border-[#445E77] pt-3">
        <div className="text-xs text-[#8FA6BE] mb-2">Today</div>
        <div className="flex justify-between text-sm">
          <span className="text-[#9FB3C8]">{metrics.todaySessions} Sessions</span>
          <span className="text-[#9FB3C8]">{metrics.todayPlayers} Players</span>
          <span className="text-[#F2F7FF]">${metrics.todayBuyin.toLocaleString()}</span>
        </div>
      </div>

      <div className="mt-3 flex items-center justify-end">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (onViewDetails) onViewDetails(venue);
            else onSelect(venue);
          }}
          className="text-xs text-[#F2F7FF] hover:underline flex items-center gap-1"
        >
          View Details <ChevronRight size={14} />
        </button>
      </div>
    </div>
  );
}

function SummaryCard({ icon: Icon, label, value, change, color = '#F2F7FF' }) {
  const isPositive = change > 0;
  const isNegative = change < 0;

  return (
    <div className="cmd-panel p-4">
      <div className="flex items-center justify-between">
        <div
          className="w-10 h-10 rounded-lg flex items-center justify-center"
          style={{ backgroundColor: `${color}20` }}
        >
          <Icon size={20} style={{ color }} />
        </div>
        {change !== undefined && Number.isFinite(change) && (
          <div className={`flex items-center gap-1 text-xs ${
            isPositive ? 'text-[#F2F7FF]' : isNegative ? 'text-red-400' : 'text-[#8FA6BE]'
          }`}>
            {isPositive ? <TrendingUp size={14} /> : isNegative ? <TrendingDown size={14} /> : null}
            {Math.abs(change).toFixed(1)}%
          </div>
        )}
      </div>
      <div className="mt-3">
        <div className="text-2xl font-bold text-white">{value}</div>
        <div className="text-sm text-[#9FB3C8]">{label}</div>
      </div>
    </div>
  );
}

export default function MultiVenueDashboard({
  venues = [],
  summary = {},
  isLoading = false,
  onVenueSelect,
  onViewDetails
}) {
  const [viewMode, setViewMode] = useState('grid');
  const [selectedVenue, setSelectedVenue] = useState(null);

  const safeVenues = Array.isArray(venues) ? venues : [];
  const safeSummary = (summary && typeof summary === 'object' && !Array.isArray(summary)) ? summary : {};

  // Aggregate venue metrics as fallback when summary omits live/today/week totals
  const venueTotals = safeVenues.reduce(
    (acc, venue) => {
      const m = getVenueMetrics(venue);
      acc.activeGames += m.activeGames;
      acc.waitlist += m.waitlistCount;
      acc.todayBuyin += m.todayBuyin;
      if (m.week) {
        acc.hasWeek = true;
        acc.weekSessions += m.week.sessions;
        acc.weekPlayers += m.week.players;
        acc.weekHours += m.week.hours;
        acc.weekBuyin += m.week.buyin;
      }
      return acc;
    },
    { activeGames: 0, waitlist: 0, todayBuyin: 0, hasWeek: false, weekSessions: 0, weekPlayers: 0, weekHours: 0, weekBuyin: 0 }
  );

  const totalVenues = firstNumber([
    safeSummary.total_venues,
    safeSummary.total,
    safeVenues.length,
  ], safeVenues.length);

  const totalActiveGames = firstNumber([
    safeSummary.total_active_games,
    safeSummary.active_games,
    safeSummary.live?.active_games,
  ], venueTotals.activeGames);

  const totalWaitlist = firstNumber([
    safeSummary.total_waitlist,
    safeSummary.waitlist_count,
    safeSummary.waitlist,
    safeSummary.live?.waitlist_count,
  ], venueTotals.waitlist);

  const todaySummaryObj = (safeSummary.today && typeof safeSummary.today === 'object') ? safeSummary.today : {};
  const todayBuyin = firstNumber([
    todaySummaryObj.buyin,
    todaySummaryObj.buy_ins,
    todaySummaryObj.total_buyin,
    todaySummaryObj.total_buy_ins,
    safeSummary.today_buyin,
    safeSummary.today_buyins,
  ], venueTotals.todayBuyin);

  const rawWeek = (safeSummary.week && typeof safeSummary.week === 'object')
    ? safeSummary.week
    : ((safeSummary.weekly && typeof safeSummary.weekly === 'object') ? safeSummary.weekly : null);

  const weekSummary = rawWeek
    ? {
        sessions: firstNumber([rawWeek.sessions, rawWeek.total_sessions], venueTotals.weekSessions),
        players: firstNumber([rawWeek.players, rawWeek.unique_players], venueTotals.weekPlayers),
        hours: firstNumber([rawWeek.hours, rawWeek.play_hours, rawWeek.total_hours], venueTotals.weekHours),
        buyin: firstNumber([rawWeek.buyin, rawWeek.buy_ins, rawWeek.total_buyin, rawWeek.total_buy_ins], venueTotals.weekBuyin),
      }
    : (venueTotals.hasWeek
        ? {
            sessions: venueTotals.weekSessions,
            players: venueTotals.weekPlayers,
            hours: venueTotals.weekHours,
            buyin: venueTotals.weekBuyin,
          }
        : null);

  const handleVenueSelect = (venue) => {
    setSelectedVenue(venue.id === selectedVenue?.id ? null : venue);
    onVenueSelect?.(venue);
  };

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map(i => (
            <div
              key={i}
              className="h-28 rounded-xl animate-pulse bg-[#0D192E]"
            />
          ))}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map(i => (
            <div
              key={i}
              className="h-48 rounded-xl animate-pulse bg-[#0D192E]"
            />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Overall Summary */}
      <div>
        <h2 className="text-lg font-semibold text-white mb-4">Overview</h2>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <SummaryCard
            icon={Building2}
            label="Total Venues"
            value={totalVenues}
            color="#F2F7FF"
          />
          <SummaryCard
            icon={Activity}
            label="Active Games"
            value={totalActiveGames}
            color="#F2F7FF"
          />
          <SummaryCard
            icon={Users}
            label="Total Waitlist"
            value={totalWaitlist}
            color="#F2F7FF"
          />
          <SummaryCard
            icon={DollarSign}
            label="Today's Buy-Ins"
            value={`$${todayBuyin.toLocaleString()}`}
            color="#F2F7FF"
          />
        </div>
      </div>

      {/* Weekly Summary */}
      {weekSummary && (
        <div className="cmd-panel p-4">
          <h3 className="font-medium text-white mb-3">This Week (All Venues)</h3>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div>
              <div className="text-2xl font-bold text-white">{asNumber(weekSummary.sessions, 0)}</div>
              <div className="text-sm text-[#9FB3C8]">Total Sessions</div>
            </div>
            <div>
              <div className="text-2xl font-bold text-white">{asNumber(weekSummary.players, 0)}</div>
              <div className="text-sm text-[#9FB3C8]">Unique Players</div>
            </div>
            <div>
              <div className="text-2xl font-bold text-white">{asNumber(weekSummary.hours, 0).toFixed(0)}h</div>
              <div className="text-sm text-[#9FB3C8]">Play Hours</div>
            </div>
            <div>
              <div className="text-2xl font-bold text-[#F2F7FF]">${asNumber(weekSummary.buyin, 0).toLocaleString()}</div>
              <div className="text-sm text-[#9FB3C8]">Total Buy-Ins</div>
            </div>
          </div>
        </div>
      )}

      {/* Venues List */}
      <div>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-white">Your Venues</h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={`p-2 rounded-lg transition-colors ${
                viewMode === 'grid' ? 'bg-[#0C55C0] text-white' : 'text-[#9FB3C8] hover:bg-[#132240]'
              }`}
              aria-label="Grid View"
            >
              <LayoutGrid size={18} />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`p-2 rounded-lg transition-colors ${
                viewMode === 'list' ? 'bg-[#0C55C0] text-white' : 'text-[#9FB3C8] hover:bg-[#132240]'
              }`}
              aria-label="List View"
            >
              <LayoutList size={18} />
            </button>
          </div>
        </div>

        {safeVenues.length === 0 ? (
          <div className="cmd-panel p-8 text-center">
            <Building2 size={48} className="mx-auto text-[#8FA6BE] mb-3" />
            <p className="text-[#9FB3C8]">No Venues Found</p>
            <p className="text-sm text-[#8FA6BE]">You Need To Be Added As Staff To A Venue</p>
          </div>
        ) : viewMode === 'grid' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {safeVenues.map(venue => (
              <VenueCard
                key={venue.id}
                venue={venue}
                onSelect={handleVenueSelect}
                onViewDetails={onViewDetails}
                isSelected={selectedVenue?.id === venue.id}
              />
            ))}
          </div>
        ) : (
          <div className="space-y-2">
            {safeVenues.map(venue => {
              const metrics = getVenueMetrics(venue);
              const logoUrl = venue.logo_url || venue.logo || null;
              const locationText = [venue.city, venue.state].filter(Boolean).join(', ');
              return (
                <div
                  key={venue.id}
                  onClick={() => handleVenueSelect(venue)}
                  className={`cmd-panel p-4 cursor-pointer flex items-center justify-between ${
                    selectedVenue?.id === venue.id ? 'ring-2 ring-[#2D53D3] border-[#2D53D3]' : ''
                  }`}
                >
                  <div className="flex items-center gap-3">
                    {logoUrl ? (
                      <img src={logoUrl} alt={venue.name || 'Venue'} className="w-10 h-10 rounded-lg object-cover" />
                    ) : (
                      <div className="w-10 h-10 rounded-lg flex items-center justify-center bg-[#0D192E]">
                        <Building2 size={20} className="text-[#9FB3C8]" />
                      </div>
                    )}
                    <div>
                      <h3 className="font-semibold text-white">{venue.name || 'Unnamed Venue'}</h3>
                      {locationText && <div className="text-xs text-[#8FA6BE]">{locationText}</div>}
                    </div>
                  </div>
                  <div className="flex items-center gap-6 text-sm">
                    <div className="text-center">
                      <div className="text-white font-medium">{metrics.activeGames}</div>
                      <div className="text-xs text-[#8FA6BE]">Games</div>
                    </div>
                    <div className="text-center">
                      <div className="text-white font-medium">{metrics.waitlistCount}</div>
                      <div className="text-xs text-[#8FA6BE]">Waiting</div>
                    </div>
                    <div className="text-center">
                      <div className="text-[#F2F7FF] font-medium">${metrics.todayBuyin.toLocaleString()}</div>
                      <div className="text-xs text-[#8FA6BE]">Today</div>
                    </div>
                    <ChevronRight size={20} className="text-[#8FA6BE]" />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
