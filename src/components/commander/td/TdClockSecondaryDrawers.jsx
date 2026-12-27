/**
 * Below-the-fold collapsible TDA 2024 Rulings & Seat Penalty Timers Drawer
 * plus Table-Tablet Shot Clock Drawer extracted from `pages/commander/td/[tournamentId]/clock.js`
 * for First-Load JS reduction (P3-07).
 */
import { BookOpen, Clock, Pause, Play, Plus, RotateCcw, Search, Timer, X } from 'lucide-react';
import { SatinButton } from '../shared/Satin';

export default function TdClockSecondaryDrawers({
  tdaDrawerOpen,
  setTdaDrawerOpen,
  seatPenalties,
  penaltyTable,
  setPenaltyTable,
  penaltySeat,
  setPenaltySeat,
  addSeatPenalty,
  nowMs,
  formatClock,
  togglePenaltyPause,
  removeSeatPenalty,
  tdaSearch,
  setTdaSearch,
  filteredTdaRules,
  shotClockEnabled,
  shotClockOpen,
  shotClockPreset,
  setShotClockPreset,
  shotClockRemaining,
  setShotClockRemaining,
  shotClockRunning,
  setShotClockRunning,
  timeBankSeconds,
  shotClockFleetEnabled,
  actionLoading,
  clockAction,
}) {
  return (
    <>
      {tdaDrawerOpen && (
        <div className="w-full max-w-lg mt-4 p-4 rounded-2xl bg-[#0A1829] border-2 border-[#1054AE]/50 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-[#F2F7FF]" />
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">TDA 2024 Rulings &amp; Seat Penalty Timers</h3>
            </div>
            <SatinButton
              variant="secondary"
              type="button"
              onClick={() => setTdaDrawerOpen(false)}
              aria-label="Close TDA Drawer"
              className="min-h-[44px] min-w-[44px] p-1.5 rounded-lg text-[#A9BDD1]"
            >
              <X className="w-4 h-4" />
            </SatinButton>
          </div>

          <div className="p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Active Seat Penalty Timers</span>
              <span className="text-[11px] text-[#9FB3C8]">{seatPenalties.length} Active</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              <input
                type="number"
                min="1"
                value={penaltyTable}
                onChange={(e) => setPenaltyTable(e.target.value)}
                placeholder="Table"
                aria-label="Penalty Table Number"
                className="px-2.5 py-1.5 bg-[#0A1829] border border-[#1E3A5F] rounded-lg text-xs text-white"
              />
              <input
                type="number"
                min="1"
                max="10"
                value={penaltySeat}
                onChange={(e) => setPenaltySeat(e.target.value)}
                placeholder="Seat"
                aria-label="Penalty Seat Number"
                className="px-2.5 py-1.5 bg-[#0A1829] border border-[#1E3A5F] rounded-lg text-xs text-white"
              />
              <SatinButton
                variant="secondary"
                type="button"
                onClick={() => addSeatPenalty('1-Orbit', 15 * 60)}
                className="min-h-[44px] py-1.5 px-2 rounded-lg text-xs font-bold text-[#F2F7FF]"
              >
                1-Orbit
              </SatinButton>
              <SatinButton
                variant="secondary"
                type="button"
                onClick={() => addSeatPenalty('10-Min', 10 * 60)}
                className="min-h-[44px] py-1.5 px-2 rounded-lg text-xs font-bold text-[#F2F7FF]"
              >
                10-Min
              </SatinButton>
              <SatinButton
                variant="danger"
                type="button"
                onClick={() => addSeatPenalty('20-Min', 20 * 60)}
                className="min-h-[44px] py-1.5 px-2 rounded-lg text-xs font-bold text-white"
              >
                20-Min
              </SatinButton>
            </div>
            {seatPenalties.length > 0 && (
              <div className="space-y-1.5 pt-1">
                {seatPenalties.map((p) => {
                  const remSec = p.pausedRemainingSec != null
                    ? p.pausedRemainingSec
                    : Math.max(0, Math.ceil((p.endsAtMs - (nowMs || Date.now())) / 1000));
                  const expired = remSec <= 0;
                  return (
                    <div key={p.id} className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border ${expired ? 'bg-[#1054AE]/20 border-[#1054AE]' : 'bg-[#0A1829] border-[#0D192E]'}`}>
                      <div className="text-xs font-semibold text-white">
                        Table {p.table} · Seat {p.seat} <span className="text-[#9FB3C8]">({p.label})</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`font-mono text-sm font-bold tabular-nums ${expired ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
                          {expired ? 'Complete' : formatClock(remSec)}
                        </span>
                        {!expired && (
                          <SatinButton
                            variant="secondary"
                            type="button"
                            onClick={() => togglePenaltyPause(p.id)}
                            className="min-h-[44px] px-2 py-1 rounded text-[11px] font-semibold text-[#F2F7FF]"
                          >
                            {p.pausedRemainingSec != null ? 'Resume' : 'Pause'}
                          </SatinButton>
                        )}
                        <SatinButton
                          variant="secondary"
                          type="button"
                          onClick={() => removeSeatPenalty(p.id)}
                          aria-label="Remove Penalty Timer"
                          className="min-h-[44px] px-2 py-1 rounded text-[11px] font-semibold text-[#9FB3C8]"
                        >
                          Clear
                        </SatinButton>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="relative">
              <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={tdaSearch}
                onChange={(e) => setTdaSearch(e.target.value)}
                placeholder="Search TDA 2024 Rules (BBA, String Bet, Chip Race, Dead Button)..."
                aria-label="Search TDA 2024 Rules"
                className="w-full pl-9 pr-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-white"
              />
            </div>
            <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
              {filteredTdaRules.map((item) => (
                <div key={item.rule} className="p-2.5 rounded-lg bg-[#0D192E] border border-[#0D192E]">
                  <div className="flex items-center gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-[#1054AE]/25 text-[10px] font-bold text-[#F2F7FF] uppercase">
                      {item.rule}
                    </span>
                    <span className="text-xs font-bold text-white">{item.title}</span>
                  </div>
                  <p className="text-xs text-[#A9BDD1] mt-1 leading-relaxed">{item.summary}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {shotClockEnabled && shotClockOpen && (
        <div className="w-full max-w-lg mt-4 p-4 rounded-2xl bg-[#0A1829] border-2 border-[#1054AE]/40">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Clock className="w-5 h-5 text-[#F2F7FF]" />
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">Table-Tablet Shot Clock</h3>
            </div>
            <div className="flex gap-1.5">
              {[15, 30, 60].map((sec) => (
                <SatinButton
                  variant={shotClockPreset === sec ? 'primary' : 'secondary'}
                  key={sec}
                  onClick={() => { setShotClockPreset(sec); setShotClockRemaining(sec); setShotClockRunning(false); }}
                  className={`min-h-[44px] px-2.5 py-1 rounded-lg text-xs font-bold ${shotClockPreset === sec ? 'text-white' : 'text-[#9FB3C8]'}`}
                >
                  {sec}s
                </SatinButton>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between gap-4">
            <div className={`text-4xl font-bold font-mono tabular-nums ${shotClockRemaining <= 5 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
              {shotClockRemaining}s
            </div>
            <div className="flex gap-2">
              <SatinButton
                variant="primary"
                onClick={() => setShotClockRunning((r) => !r)}
                className="min-h-[44px] px-4 rounded-xl text-sm font-bold flex items-center gap-1.5 text-white"
              >
                {shotClockRunning ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                {shotClockRunning ? 'Pause' : 'Start'}
              </SatinButton>
              <SatinButton
                variant="primary"
                onClick={() => setShotClockRemaining((r) => r + timeBankSeconds)}
                className="min-h-[44px] px-3 rounded-xl text-white text-xs font-bold"
              >
                +{timeBankSeconds}s Time Bank
              </SatinButton>
              <SatinButton
                variant="secondary"
                onClick={() => { setShotClockRunning(false); setShotClockRemaining(shotClockPreset); }}
                aria-label="Reset Shot Clock"
                className="min-h-[44px] px-3 rounded-xl text-[#F2F7FF] flex items-center justify-center"
              >
                <RotateCcw className="w-4 h-4" />
              </SatinButton>
            </div>
          </div>
          {shotClockEnabled && shotClockFleetEnabled && (
            <div className="mt-3 pt-3 border-t border-[#1E3A5F] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#F2F7FF]">
                  TD Fleet Controls: Table Tablets Only (Never TVs)
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <SatinButton
                  variant="primary"
                  size="sm"
                  disabled={!!actionLoading}
                  onClick={() => clockAction('fleet_shot_clock_activate', {
                    seconds: shotClockPreset,
                    target: 'table_tablets_only',
                  })}
                >
                  <Timer className="w-3.5 h-3.5" /> Activate Shot Clock On All Tablets
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={!!actionLoading}
                  onClick={() => clockAction('fleet_time_bank_grant', {
                    count: 3,
                    target: 'table_tablets_only',
                  })}
                >
                  <Plus className="w-3.5 h-3.5" /> Grant +3 Time Banks Room-Wide
                </SatinButton>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
