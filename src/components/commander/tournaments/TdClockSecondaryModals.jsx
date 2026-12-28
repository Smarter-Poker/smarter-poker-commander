/**
 * TdClockSecondaryModals - Lazy-loaded secondary drawers, Mystery Chest Theme Picker,
 * TDA 2024 Rulings & Seat Penalty Timers, TDA #17 Simultaneous Bubble Bust Resolver,
 * Table-Tablet Shot Clock Controls, Break-End Roll-Call Gate, and Floor Announcement Deck
 * extracted from `pages/commander/td/[tournamentId]/clock.js` (P5-17).
 */
import { useMemo, useState } from 'react';
import {
  Archive,
  Bell,
  BookOpen,
  CheckCircle2,
  Clock,
  Coffee,
  Coins,
  DollarSign,
  Gift,
  Hand,
  Handshake,
  Loader2,
  Megaphone,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  Star,
  Timer,
  UserPlus,
  Users,
  UtensilsCrossed,
  Volume2,
  X,
} from 'lucide-react';
import MysteryChestThemePicker from '../MysteryChestThemePicker';
import { SatinButton } from '../shared/Satin';
import {
  TDA_2024_QUICK_RULES,
  PRESET_FLOOR_ANNOUNCEMENTS,
  formatTournamentCurrency,
  resolveSimultaneousBubbleBusts,
} from '../../../lib/commander/tournamentAnalytics';

export const SCHEDULE_PUSH_ACTIONS = [
  { type: 'late_reg_closing', label: 'Late Reg Closing' },
  { type: 'dinner_break', label: 'Dinner Break' },
  { type: 'dinner_break_ending', label: 'Dinner Ending' },
  { type: 'bag_and_tag', label: 'Bag & Tag' },
  { type: 'day2_seat_draw', label: 'Day 2 Seat Draw' },
];

export const FLOOR_ANNOUNCEMENTS = [
  {
    key: 'tournament_starting', label: 'Shuffle Up & Deal', icon: Play, color: '#F2F7FF',
    message: 'Tournament Starting - Shuffle Up And Deal', messageType: 'announcement', durationSeconds: 180,
    notifyType: 'custom',
    notifyMessage: 'Attention Players, Welcome To The Tournament. Shuffle Up And Deal.',
    clipKey: 'tournament_starting',
  },
  {
    key: 'break', label: 'Break Time', icon: Coffee, color: '#F2F7FF',
    message: 'Break Time', messageType: 'announcement', durationSeconds: 300,
    notifyType: 'break', clipKey: 'break_started',
  },
  {
    key: 'break_ending', label: 'Break Ending, Two Minutes', icon: Timer, color: '#F2F7FF',
    message: 'Break Ending, Two Minutes', messageType: 'alert', durationSeconds: 120,
    notifyType: 'break_ending', clipKey: 'break_ending',
  },
  {
    key: 'registration_closing', label: 'Registration Closing', icon: UserPlus, color: '#EF4444',
    message: 'Registration Closing', messageType: 'alert', durationSeconds: 300,
    notifyType: 'custom',
    notifyMessage: 'Registration Is Closing. This Is The Last Call To Enter Or Re-Enter.',
    clipKey: 'registration_closing',
  },
  {
    key: 'hand_for_hand', label: 'Hand-For-Hand', icon: Hand, color: '#EF4444',
    message: 'Hand-For-Hand Play Active', messageType: 'hand_for_hand', durationSeconds: 300,
    notifyType: 'custom',
    notifyMessage: 'Attention Players, We Are Now Hand For Hand. Dealers Please Hold After The Current Hand.',
    clipKey: 'hand_for_hand',
  },
  {
    key: 'final_table', label: 'Final Table', icon: Star, color: '#F2F7FF',
    message: 'Final Table', messageType: 'announcement', durationSeconds: 300,
    notifyType: 'final_table', clipKey: 'final_table',
  },
  {
    key: 'color_up', label: 'Color Up', icon: Coins, color: '#F2F7FF',
    message: 'Color Up', messageType: 'announcement', durationSeconds: 300,
    notifyType: 'custom',
    notifyMessage: 'Color Up In Progress. Please Stack Your Chips For The Race.',
    clipKey: 'color_up',
  },
  {
    key: 'last_hand', label: 'Last Hand (3 More Hands)', icon: Clock, color: '#F2F7FF',
    message: 'Last Hand - Deal Three More Hands', messageType: 'alert', durationSeconds: 180,
    notifyType: 'custom',
    notifyMessage: 'Attention Dealers, Please Finish The Current Hand And Deal Three More Hands.',
    clipKey: 'last_hand',
  },
  {
    key: 'seats_open', label: 'Seats Open', icon: Users, color: '#F2F7FF',
    message: 'Seats Open - Check In At Brush Desk', messageType: 'announcement', durationSeconds: 180,
    notifyType: 'custom',
    notifyMessage: 'Attention Poker Players, Seats Are Now Open. Please Check In With The Brush Desk.',
    clipKey: 'seats_open',
  },
  {
    key: 'in_the_money', label: 'In The Money', icon: DollarSign, color: '#F2F7FF',
    message: 'Congratulations Players - In The Money', messageType: 'announcement', durationSeconds: 240,
    notifyType: 'custom',
    notifyMessage: 'Congratulations Players, You Are Now In The Money.',
    clipKey: 'in_the_money',
  },
  {
    key: 'dinner_break', label: 'Dinner Break', icon: UtensilsCrossed, color: '#F2F7FF',
    message: 'Dinner Break In Progress', messageType: 'announcement', durationSeconds: 300,
    notifyType: 'dinner_break',
    notifyMessage: 'Attention Players, Dinner Break Has Started. Please Leave Chips Visible On The Table.',
    clipKey: 'dinner_break',
  },
  {
    key: 'bag_and_tag', label: 'Bag And Tag', icon: Archive, color: '#F2F7FF',
    message: 'End Of Flight - Bag And Tag', messageType: 'alert', durationSeconds: 300,
    notifyType: 'bag_and_tag',
    notifyMessage: 'Attention Players And Dealers, Play Has Concluded For Tonight. Please Bag And Tag Your Chips.',
    clipKey: 'bag_and_tag',
  },
  {
    key: 'final_hands', label: 'Final Hands', icon: Clock, color: '#F2F7FF',
    message: 'Final Hands Of The Night', messageType: 'alert', durationSeconds: 240,
    notifyType: 'custom',
    notifyMessage: 'Attention Dealers And Players, Final Hands Of The Night Are Now Underway.',
    clipKey: 'final_hands',
  },
  {
    key: 'deal_discussion', label: 'Deal Discussion', icon: Handshake, color: '#F2F7FF',
    message: 'Clock Paused For Deal Discussion', messageType: 'announcement', durationSeconds: 300,
    notifyType: 'custom',
    notifyMessage: 'Attention Players, The Tournament Clock Is Paused For A Deal Discussion.',
    clipKey: 'deal_discussion',
  },
];

function formatClockLocal(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s < 0) return '--:--';
  const m = Math.floor(s / 60);
  const rem = Math.floor(s % 60);
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export default function TdClockSecondaryModals(props) {
  const { mode } = props;
  if (mode === 'break-roll-call') return <BreakRollCallGateSection {...props} />;
  if (mode === 'bubble-resolver') return <BubbleBustResolverSection {...props} />;
  if (mode === 'tda-drawer') return <TdaRulingsAndPenaltiesDrawer {...props} />;
  if (mode === 'shot-clock') return <ShotClockControlDrawer {...props} />;
  if (mode === 'mystery-vault') return <MysteryVaultPanel {...props} />;
  if (mode === 'announcements-deck') return <AnnouncementsAndSchedulePushDeck {...props} />;
  return null;
}

function BreakRollCallGateSection({
  activeTableNumbers = [],
  breakRollCall = {},
  onToggleBreakCheck,
  onMarkAllBreakTablesReady,
}) {
  if (!activeTableNumbers.length) return null;
  const breakReadyCount = activeTableNumbers.filter((tNum) => {
    const rec = breakRollCall[tNum] || {};
    return Boolean(rec.dealer_seated && rec.color_up_verified && rec.bags_unbagged);
  }).length;
  const allBreakTablesReady = breakReadyCount >= activeTableNumbers.length;

  return (
    <div className="mt-3 p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            Break-End &ldquo;All Tables Ready&rdquo; Roll-Call Gate
          </p>
          <p className="text-[11px]" style={{ color: allBreakTablesReady ? '#F2F7FF' : '#A9BDD1' }}>
            {breakReadyCount} / {activeTableNumbers.length} Tables Verified Ready To Resume
          </p>
        </div>
        <SatinButton size="sm" variant="secondary" onClick={onMarkAllBreakTablesReady}>
          Mark All Ready
        </SatinButton>
      </div>
      <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
        {activeTableNumbers.map((tNum) => {
          const rec = breakRollCall[tNum] || {};
          const tableReady = Boolean(rec.dealer_seated && rec.color_up_verified && rec.bags_unbagged);
          return (
            <div
              key={tNum}
              className="p-2 rounded-lg bg-[#0A1829] border flex items-center justify-between gap-2 flex-wrap"
              style={{ borderColor: tableReady ? '#F2F7FF' : '#1E3A5F' }}
            >
              <span className="text-xs font-bold text-[#F2F7FF]">
                Table {tNum} {tableReady ? <CheckCircle2 className="inline w-3.5 h-3.5 align-[-2px]" aria-label="Ready" /> : null}
              </span>
              <div className="flex flex-wrap gap-1.5">
                <SatinButton
                  size="sm"
                  variant={rec.dealer_seated ? 'primary' : 'secondary'}
                  onClick={() => onToggleBreakCheck?.(tNum, 'dealer_seated')}
                >
                  Dealer Seated
                </SatinButton>
                <SatinButton
                  size="sm"
                  variant={rec.color_up_verified ? 'primary' : 'secondary'}
                  onClick={() => onToggleBreakCheck?.(tNum, 'color_up_verified')}
                >
                  Color-Up Verified
                </SatinButton>
                <SatinButton
                  size="sm"
                  variant={rec.bags_unbagged ? 'primary' : 'secondary'}
                  onClick={() => onToggleBreakCheck?.(tNum, 'bags_unbagged')}
                >
                  Bags Unbagged
                </SatinButton>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function BubbleBustResolverSection({
  playersRemaining = 1,
  metaCurrency = 'USD',
}) {
  const [bubbleMode, setBubbleMode] = useState('starting_stack');
  const [bubblePayoutSlotsInput, setBubblePayoutSlotsInput] = useState('500, 0');
  const [bubblePlayers, setBubblePlayers] = useState([
    { id: 'b1', player_name: 'Seat A', table_number: '1', pre_hand_chips: '25000' },
    { id: 'b2', player_name: 'Seat B', table_number: '2', pre_hand_chips: '18000' },
  ]);

  const bubbleResolution = useMemo(
    () =>
      resolveSimultaneousBubbleBusts(
        bubblePlayers.map((p) => ({
          entry_id: p.id,
          player_name: p.player_name,
          table_number: Number(p.table_number) || null,
          pre_hand_chips: Number(p.pre_hand_chips) || 0,
        })),
        {
          payoutSlots: String(bubblePayoutSlotsInput || '')
            .split(/[,\s]+/)
            .map((v) => Number(v))
            .filter((n) => Number.isFinite(n) && n >= 0),
          nextPaidPosition: Math.max(1, (Number(playersRemaining) || 1) - bubblePlayers.length + 1),
          tieBreakMode: bubbleMode,
        }
      ),
    [bubblePlayers, bubblePayoutSlotsInput, playersRemaining, bubbleMode]
  );

  return (
    <div className="p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SatinButton
          size="sm"
          variant={bubbleMode === 'starting_stack' ? 'primary' : 'secondary'}
          onClick={() => setBubbleMode('starting_stack')}
        >
          Rank By Pre-Hand Stack (TDA #17)
        </SatinButton>
        <SatinButton
          size="sm"
          variant={bubbleMode === 'split_bubble' ? 'primary' : 'secondary'}
          onClick={() => setBubbleMode('split_bubble')}
        >
          Even Bubble Split
        </SatinButton>
      </div>
      <label className="block space-y-1">
        <span className="text-[11px] uppercase text-[#A9BDD1] font-semibold">
          Payout Slots For Spanned Positions (Comma-Separated USD, e.g. 500, 0)
        </span>
        <input
          type="text"
          value={bubblePayoutSlotsInput}
          onChange={(e) => setBubblePayoutSlotsInput(e.target.value)}
          className="w-full min-h-[44px] px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
        />
      </label>
      <div className="space-y-1.5">
        {bubblePlayers.map((bp, idx) => (
          <div key={bp.id} className="grid grid-cols-12 gap-1.5 items-center">
            <input
              type="text"
              value={bp.player_name}
              onChange={(e) => setBubblePlayers((prev) => prev.map((r, i) => (i === idx ? { ...r, player_name: e.target.value } : r)))}
              placeholder="Player Name"
              className="col-span-5 min-h-[44px] px-2 py-1.5 rounded bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            />
            <input
              type="number"
              value={bp.table_number}
              onChange={(e) => setBubblePlayers((prev) => prev.map((r, i) => (i === idx ? { ...r, table_number: e.target.value } : r)))}
              placeholder="Tbl"
              className="col-span-2 min-h-[44px] px-2 py-1.5 rounded bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            />
            <input
              type="number"
              value={bp.pre_hand_chips}
              onChange={(e) => setBubblePlayers((prev) => prev.map((r, i) => (i === idx ? { ...r, pre_hand_chips: e.target.value } : r)))}
              placeholder="Pre-Hand Chips"
              className="col-span-4 min-h-[44px] px-2 py-1.5 rounded bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            />
            <SatinButton
              size="sm"
              variant="ghost"
              aria-label="Remove Bubble Player"
              onClick={() => setBubblePlayers((prev) => prev.filter((_, i) => i !== idx))}
              className="col-span-1 min-h-[44px] px-1"
            >
              <X className="w-3.5 h-3.5" />
            </SatinButton>
          </div>
        ))}
        <SatinButton
          size="sm"
          variant="secondary"
          onClick={() => setBubblePlayers((prev) => [...prev, { id: `b${Date.now()}`, player_name: `Seat ${prev.length + 1}`, table_number: String(prev.length + 1), pre_hand_chips: '10000' }])}
          className="min-h-[44px]"
        >
          <Plus className="w-3.5 h-3.5" /> Add Simultaneous Bust
        </SatinButton>
      </div>
      {bubbleResolution.placements.length > 0 && (
        <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] space-y-1">
          {bubbleResolution.placements.map((pl) => (
            <div key={pl.entry_id} className="flex items-center justify-between text-xs text-[#F2F7FF]">
              <span>
                <strong>#{pl.finish_position}</strong> {pl.player_name} (Pre-Hand: {pl.pre_hand_chips.toLocaleString()})
              </span>
              <span className="font-bold text-[#F2F7FF]">
                {formatTournamentCurrency(pl.payout_amount, metaCurrency)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TdaRulingsAndPenaltiesDrawer({
  onClose,
  tdaRules = TDA_2024_QUICK_RULES,
  seatPenalties = [],
  nowMs,
  onAddSeatPenalty,
  onTogglePenaltyPause,
  onRemoveSeatPenalty,
}) {
  const [tdaSearch, setTdaSearch] = useState('');
  const [penaltyTable, setPenaltyTable] = useState('1');
  const [penaltySeat, setPenaltySeat] = useState('1');

  const filteredTdaRules = useMemo(() => {
    const q = tdaSearch.trim().toLowerCase();
    if (!q) return tdaRules;
    return tdaRules.filter(
      (r) => r.rule.toLowerCase().includes(q)
        || r.title.toLowerCase().includes(q)
        || r.summary.toLowerCase().includes(q)
    );
  }, [tdaRules, tdaSearch]);

  return (
    <div className="w-full max-w-lg mt-4 p-4 rounded-2xl bg-[#0A1829] border-2 border-[#1054AE]/50 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BookOpen className="w-5 h-5 text-[#F2F7FF]" />
          <h3 className="text-sm font-bold text-white uppercase tracking-wider">TDA 2024 Rulings &amp; Seat Penalty Timers</h3>
        </div>
        <SatinButton
          variant="secondary"
          type="button"
          onClick={onClose}
          aria-label="Close TDA Drawer"
          className="min-h-[44px] min-w-[44px] p-1.5 rounded-lg text-[#A9BDD1] flex items-center justify-center"
        >
          <X className="w-4 h-4" />
        </SatinButton>
      </div>

      {/* Seat Penalty Countdown Timers */}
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
            className="min-h-[44px] px-2.5 py-1.5 bg-[#0A1829] border border-[#1E3A5F] rounded-lg text-xs text-white"
          />
          <input
            type="number"
            min="1"
            max="10"
            value={penaltySeat}
            onChange={(e) => setPenaltySeat(e.target.value)}
            placeholder="Seat"
            aria-label="Penalty Seat Number"
            className="min-h-[44px] px-2.5 py-1.5 bg-[#0A1829] border border-[#1E3A5F] rounded-lg text-xs text-white"
          />
          <SatinButton
            variant="secondary"
            type="button"
            onClick={() => onAddSeatPenalty?.(penaltyTable, penaltySeat, '1-Orbit', 15 * 60)}
            className="min-h-[44px] py-1.5 px-2 rounded-lg text-xs font-bold text-[#F2F7FF]"
          >
            1-Orbit
          </SatinButton>
          <SatinButton
            variant="secondary"
            type="button"
            onClick={() => onAddSeatPenalty?.(penaltyTable, penaltySeat, '10-Min', 10 * 60)}
            className="min-h-[44px] py-1.5 px-2 rounded-lg text-xs font-bold text-[#F2F7FF]"
          >
            10-Min
          </SatinButton>
          <SatinButton
            variant="danger"
            type="button"
            onClick={() => onAddSeatPenalty?.(penaltyTable, penaltySeat, '20-Min', 20 * 60)}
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
                      {expired ? 'Complete' : formatClockLocal(remSec)}
                    </span>
                    {!expired && (
                      <SatinButton
                        variant="secondary"
                        type="button"
                        onClick={() => onTogglePenaltyPause?.(p.id)}
                        className="min-h-[44px] px-2.5 py-1 rounded text-[11px] font-semibold text-[#F2F7FF]"
                      >
                        {p.pausedRemainingSec != null ? 'Resume' : 'Pause'}
                      </SatinButton>
                    )}
                    <SatinButton
                      variant="secondary"
                      type="button"
                      onClick={() => onRemoveSeatPenalty?.(p.id)}
                      aria-label="Remove Penalty Timer"
                      className="min-h-[44px] px-2.5 py-1 rounded text-[11px] font-semibold text-[#9FB3C8]"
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

      {/* TDA 2024 Quick-Reference Search */}
      <div className="space-y-2">
        <div className="relative">
          <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={tdaSearch}
            onChange={(e) => setTdaSearch(e.target.value)}
            placeholder="Search TDA 2024 Rules (BBA, String Bet, Chip Race, Dead Button)..."
            aria-label="Search TDA 2024 Rules"
            className="w-full min-h-[44px] pl-9 pr-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-white"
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
  );
}

function ShotClockControlDrawer({
  shotClockConfig,
  shotClockPreset,
  shotClockRemaining,
  shotClockRunning,
  showFleetControls = false,
  actionLoading = false,
  onSelectPreset,
  onToggleRunning,
  onAddTimeBank,
  onReset,
  onActivateFleetShotClock,
  onGrantFleetTimeBanks,
}) {
  return (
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
              onClick={() => onSelectPreset?.(sec)}
              className={`min-h-[44px] px-3 py-1 rounded-lg text-xs font-bold ${shotClockPreset === sec ? 'text-white' : 'text-[#9FB3C8]'}`}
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
            onClick={onToggleRunning}
            className="min-h-[44px] px-4 rounded-xl text-sm font-bold flex items-center gap-1.5 text-white"
          >
            {shotClockRunning ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            {shotClockRunning ? 'Pause' : 'Start'}
          </SatinButton>
          <SatinButton
            variant="primary"
            onClick={onAddTimeBank}
            className="min-h-[44px] px-3 rounded-xl text-white text-xs font-bold"
          >
            +{shotClockConfig?.time_bank_seconds || 30}s Time Bank
          </SatinButton>
          <SatinButton
            variant="secondary"
            onClick={onReset}
            aria-label="Reset Shot Clock"
            className="min-h-[44px] px-3 rounded-xl text-[#F2F7FF] flex items-center justify-center"
          >
            <RotateCcw className="w-4 h-4" />
          </SatinButton>
        </div>
      </div>
      {showFleetControls && (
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
              disabled={Boolean(actionLoading)}
              onClick={onActivateFleetShotClock}
              className="min-h-[44px]"
            >
              <Timer className="w-3.5 h-3.5" /> Activate Shot Clock On All Tablets
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={Boolean(actionLoading)}
              onClick={onGrantFleetTimeBanks}
              className="min-h-[44px]"
            >
              <Plus className="w-3.5 h-3.5" /> Grant +3 Time Banks Room-Wide
            </SatinButton>
          </div>
        </div>
      )}
    </div>
  );
}

function MysteryVaultPanel({
  tournament,
  tournamentId,
  mbVault,
  mbActiveState,
  mbBusy,
  mbTokenQueue = [],
  metaCurrency = 'USD',
  isOnline = true,
  onToggleMysteryActivation,
  onThemeSaved,
}) {
  if (!mbVault) return null;
  return (
    <div className="w-full max-w-lg mt-4 p-4 rounded-2xl bg-[#0D192E] border-2 border-[#1E3A5F] space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Gift className="w-5 h-5 text-[#F2F7FF]" />
          <div>
            <h3 className="text-sm font-bold text-[#F2F7FF] uppercase tracking-wider">Mystery Bounty Live Vault</h3>
            <p className="text-xs" style={{ color: mbActiveState ? '#F2F7FF' : '#A9BDD1' }}>
              {mbActiveState ? 'ACTIVE: Pulls Unlocked' : mbVault.activationLabel}
            </p>
          </div>
        </div>
        <SatinButton
          size="sm"
          variant={mbActiveState ? 'danger' : 'primary'}
          disabled={mbBusy || (mbVault.openByRule && mbActiveState)}
          onClick={onToggleMysteryActivation}
          className="min-h-[44px]"
        >
          {mbActiveState ? 'Lock Vault' : 'Unlock Vault'}
        </SatinButton>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
          <div className="text-[10px] uppercase text-[#A9BDD1]">Live Pull EV</div>
          <div className="text-base font-bold text-[#F2F7FF]">
            {formatTournamentCurrency(mbVault.livePullEv, metaCurrency)}
          </div>
        </div>
        <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
          <div className="text-[10px] uppercase text-[#A9BDD1]">Remaining</div>
          <div className="text-base font-bold text-[#F2F7FF]">
            {mbVault.totalRemainingEnvelopes} / {mbVault.totalEnvelopes}
          </div>
        </div>
        <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
          <div className="text-[10px] uppercase text-[#A9BDD1]">Top Envelope</div>
          <div className="text-base font-bold text-[#F2F7FF]">
            {formatTournamentCurrency(mbVault.topRemainingBounty, metaCurrency)}
          </div>
        </div>
      </div>
      {tournament?.id === tournamentId && (
        <MysteryChestThemePicker
          key={tournamentId}
          tournamentId={tournamentId}
          value={tournament?.settings?.mystery_chest_theme}
          disabled={!isOnline}
          onSaved={onThemeSaved}
        />
      )}
      {Array.isArray(mbVault.tiers) && mbVault.tiers.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {mbVault.tiers.map((t) => (
            <span
              key={t.index}
              className="px-2 py-1 rounded-md text-xs font-semibold border"
              style={{
                background: '#0A1829',
                borderColor: t.remaining > 0 ? '#1054AE' : '#1E3A5F',
                color: t.remaining > 0 ? '#F2F7FF' : '#445E77',
              }}
            >
              {t.label}: {t.remaining}/{t.total}
            </span>
          ))}
        </div>
      )}
      {mbTokenQueue.length > 0 && (
        <div className="pt-2 border-t border-[#1E3A5F] space-y-1">
          <div className="text-[11px] font-bold uppercase text-[#A9BDD1]">
            Earned Pull Token Queue ({mbTokenQueue.length})
          </div>
          <div className="flex flex-wrap gap-1.5">
            {mbTokenQueue.slice(0, 8).map((entry) => (
              <span key={entry.id || entry.entry_id} className="px-2 py-0.5 rounded bg-[#132240] text-xs text-[#F2F7FF]">
                {entry.player_name} ({Number(entry.mystery_bounty_tokens ?? entry.metadata?.mystery_bounty_tokens ?? entry.bounties_won ?? 0)})
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function AnnouncementsAndSchedulePushDeck({
  pushBusyType = null,
  onSendSchedulePush,
  showFloorPaDeck = false,
  presetAnnouncements = PRESET_FLOOR_ANNOUNCEMENTS,
  presetBusyId = null,
  actionLoading = false,
  onBroadcastPresetAnnouncement,
  announcing = null,
  onSendFloorAnnouncement,
  customPaClips = [],
  customClipBusyId = null,
  onFireCustomPaClip,
}) {
  return (
    <>
      {/* 1-Click Schedule Push Notify Bar */}
      <div className="w-full max-w-lg mt-4 p-3.5 rounded-2xl bg-[#0A1829] border border-[#1E3A5F] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-[#F2F7FF]" />
            <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">1-Click Schedule Push Notify</h3>
          </div>
          <span className="text-[11px] text-[#9FB3C8]">Instant Player Alerts</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {SCHEDULE_PUSH_ACTIONS.map((item) => {
            const busy = pushBusyType === item.type;
            return (
              <SatinButton
                key={item.type}
                variant="secondary"
                type="button"
                disabled={Boolean(pushBusyType)}
                onClick={() => onSendSchedulePush?.(item.type)}
                className="min-h-[44px] px-3 py-1.5 rounded-lg border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5 disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Bell className="w-3.5 h-3.5" />}
                {item.label}
              </SatinButton>
            );
          })}
        </div>
      </div>

      {/* Preset Tournament Floor PA Announcement Deck */}
      {showFloorPaDeck && (
        <div className="w-full max-w-lg mt-4 p-4 rounded-2xl bg-[#0A1829] border border-[#1E3A5F] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Volume2 className="w-4 h-4 text-[#F2F7FF]" />
              <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Preset Tournament Floor PA Deck</h3>
            </div>
            <span className="text-[11px] text-[#A9BDD1]">1-Tap Broadcast + PA</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {presetAnnouncements.map((preset) => (
              <SatinButton
                key={preset.id}
                variant="secondary"
                size="sm"
                disabled={Boolean(presetBusyId || actionLoading)}
                onClick={() => onBroadcastPresetAnnouncement?.(preset)}
                className="min-h-[44px] justify-start text-left"
              >
                {presetBusyId === preset.id
                  ? <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                  : <Megaphone className="w-3.5 h-3.5 flex-shrink-0" />}
                <span className="truncate">{preset.label}</span>
              </SatinButton>
            ))}
          </div>
        </div>
      )}

      {/* Floor Announcements (single tap: banner + push) */}
      <div className="w-full max-w-lg mt-6">
        <div className="flex items-center gap-2 mb-2">
          <Megaphone className="w-4 h-4 text-[#F2F7FF]" />
          <h2 className="text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider">
            Floor Announcements
          </h2>
        </div>
        <p className="text-xs text-[#BDD0E2] mb-3">
          Each One Sets The Banner On Every Clock Display And Pushes To Every Registered Player.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {FLOOR_ANNOUNCEMENTS.map((item) => {
            const Icon = item.icon;
            const busy = announcing === item.key;
            return (
              <SatinButton
                variant="secondary"
                key={item.key}
                onClick={() => onSendFloorAnnouncement?.(item)}
                disabled={Boolean(announcing)}
                className="min-h-[56px] px-4 rounded-xl border border-[#445E77] text-[#F2F7FF] text-sm font-semibold flex items-center gap-3 text-left active:bg-[#132A42] transition-colors disabled:opacity-50"
              >
                {busy
                  ? <Loader2 className="w-5 h-5 animate-spin flex-shrink-0" style={{ color: item.color }} />
                  : <Icon className="w-5 h-5 flex-shrink-0" style={{ color: item.color }} />}
                <span className="flex-1 min-w-0 truncate">{item.label}</span>
              </SatinButton>
            );
          })}
        </div>

        {Array.isArray(customPaClips) && customPaClips.length > 0 && (
          <div className="mt-4 pt-4 border-t border-[#1E3A5F] space-y-2" data-testid="td-custom-pa-clips">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                Custom Room PA Clips
              </span>
              <span className="text-[11px] text-[#9FB3C8]">Instant Audio Takeover</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {customPaClips.map((clip) => {
                const clipId = clip?.id || clip?.url;
                const busy = customClipBusyId === clipId;
                return (
                  <SatinButton
                    key={clipId}
                    variant="secondary"
                    disabled={Boolean(customClipBusyId)}
                    data-testid={`td-custom-pa-clip-${clip?.id || 'item'}`}
                    onClick={() => onFireCustomPaClip?.(clip)}
                    className="min-h-[44px] px-3.5 rounded-xl text-xs font-bold text-[#F2F7FF] flex items-center gap-2 text-left"
                  >
                    {busy ? <Loader2 className="w-4 h-4 animate-spin flex-shrink-0" /> : <Volume2 className="w-4 h-4 flex-shrink-0" />}
                    <span className="truncate">{clip?.label || 'Custom Clip'}</span>
                  </SatinButton>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
