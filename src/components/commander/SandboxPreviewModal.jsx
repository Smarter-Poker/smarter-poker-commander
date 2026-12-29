/**
 * Zero-Leak "60-Second Guided Sandbox" Preview Modal
 * Lazy-loaded inside DistributionHealthCard via next/dynamic({ ssr: false }).
 *
 * STRICT ZERO-LEAK INVARIANT:
 * Uses ONLY `src/lib/commander/sandboxPreview.js` pure in-memory reducers.
 * ZERO network calls, ZERO Supabase writes, ZERO social posts, ZERO PNM updates.
 */
import { useState, useMemo } from 'react';
import { FlaskConical, X, Plus, PhoneCall, Trophy, Tv, RotateCcw, CheckCircle2 } from 'lucide-react';
import { SatinDialog } from './shared/Satin';
import {
  SANDBOX_TOUR_STEPS,
  createSandboxState,
  sandboxOpenTable,
  sandboxCallNextPlayer,
  sandboxPostHighHand,
  sandboxBuildTvBoard,
} from '../../lib/commander/sandboxPreview';

export default function SandboxPreviewModal({ isOpen, onClose, venueName }) {
  const [state, setState] = useState(() => createSandboxState(venueName || 'Demo Poker Room'));
  const [showTvBoard, setShowTvBoard] = useState(false);

  const tvBoard = useMemo(() => sandboxBuildTvBoard(state), [state]);

  if (!isOpen) return null;

  const handleOpenTable = () => {
    setState((prev) => sandboxOpenTable(prev, { gameType: 'NLH', stakes: '$2/$5' }));
  };

  const handleCallNext = () => {
    setState((prev) => sandboxCallNextPlayer(prev));
  };

  const handlePostHighHand = () => {
    setState((prev) =>
      sandboxPostHighHand(prev, {
        playerName: 'Sam P.',
        handRank: 'Straight Flush To The King',
        prizeAmount: 1000,
        tableNumber: prev.tables[0]?.table_number || 1,
      })
    );
  };

  const handlePreviewTv = () => {
    setShowTvBoard(true);
    setState((prev) => ({
      ...prev,
      completedSteps: prev.completedSteps.includes('preview_tv')
        ? prev.completedSteps
        : [...prev.completedSteps, 'preview_tv'],
    }));
  };

  const handleReset = () => {
    setShowTvBoard(false);
    setState(createSandboxState(venueName || 'Demo Poker Room'));
  };

  return (
    <SatinDialog
      id="sandbox-guided-preview"
      open={isOpen}
      onDismiss={onClose}
      label="60-Second Guided Sandbox Preview"
      className="z-[95] bg-black/75 p-4"
      sheetClassName="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl bg-[#0A1829] border border-[#1054AE]/60 !p-0 shadow-2xl"
    >
        <div className="p-4 border-b border-[#445E77] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#1054AE]/15 flex items-center justify-center">
              <FlaskConical className="w-5 h-5 text-[#F2F7FF]" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white">60-Second Guided Sandbox Preview</h2>
              <p className="text-xs text-[#F2F7FF] font-semibold">
                100% In-Memory Simulation: Zero Database, Social, Or Poker Near Me Writes
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleReset}
              className="px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Sandbox Modal"
              className="p-2 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-4 space-y-4">
          {/* Guided 4-Step Action Bar */}
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {SANDBOX_TOUR_STEPS.map((s) => {
              const done = state.completedSteps.includes(s.id);
              const onClick =
                s.id === 'open_table'
                  ? handleOpenTable
                  : s.id === 'call_waitlist'
                    ? handleCallNext
                    : s.id === 'post_high_hand'
                      ? handlePostHighHand
                      : handlePreviewTv;
              const Icon =
                s.id === 'open_table'
                  ? Plus
                  : s.id === 'call_waitlist'
                    ? PhoneCall
                    : s.id === 'post_high_hand'
                      ? Trophy
                      : Tv;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={onClick}
                  className={`p-3 rounded-xl border text-left transition-colors ${
                    done
                      ? 'bg-[#0C55C0]/15 border-[#1054AE]/60'
                      : 'bg-[#040D18] border-[#2A4560] hover:border-[#1054AE]/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-xs font-bold text-[#F2F7FF]">Step {s.step}</span>
                    {done ? (
                      <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" />
                    ) : (
                      <Icon className="w-4 h-4 text-[#F2F7FF]" />
                    )}
                  </div>
                  <p className="text-xs font-bold text-white">{s.title}</p>
                </button>
              );
            })}
          </div>

          {/* Simulated Live Floor & Waitlist */}
          <div className="grid md:grid-cols-2 gap-3">
            <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3.5 space-y-2">
              <h3 className="text-xs font-bold text-[#9FB3C8] uppercase">
                Simulated Open Tables ({state.tables.length})
              </h3>
              <div className="space-y-1.5">
                {state.tables.map((t) => (
                  <div
                    key={t.id}
                    className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#0A1829] border border-[#2A4560] text-xs"
                  >
                    <span className="font-bold text-white">
                      Table {t.table_number}: {t.stakes} {t.game_type}
                    </span>
                    <span className="text-[#F2F7FF] font-semibold">
                      {t.seated}/{t.max_seats} Seated
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3.5 space-y-2">
              <h3 className="text-xs font-bold text-[#9FB3C8] uppercase">
                Simulated Waitlist ({state.waitlist.length})
              </h3>
              <div className="space-y-1.5">
                {state.waitlist.map((w) => (
                  <div
                    key={w.id}
                    className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#0A1829] border border-[#2A4560] text-xs"
                  >
                    <span className="font-semibold text-white">
                      {w.player_name} ({w.stakes} {w.game_type})
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                        w.status === 'called'
                          ? 'bg-[#1054AE]/15 text-[#F2F7FF]'
                          : w.status === 'seated'
                            ? 'bg-[#0C55C0]/15 text-[#F2F7FF]'
                            : 'bg-[#132A42] text-[#BDD0E2]'
                      }`}
                    >
                      {w.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Live Wall-TV Board Preview */}
          {showTvBoard && (
            <div className="rounded-xl bg-[#000000] border-2 border-[#1054AE] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-extrabold text-[#F2F7FF] uppercase tracking-wider">
                  Wall-TV Board Preview: {tvBoard.venueName}
                </h3>
                <span className="text-xs font-bold text-[#F2F7FF]">
                  {tvBoard.totalOpenTables} Tables | {tvBoard.totalWaiting} Waiting
                </span>
              </div>
              <div className="grid sm:grid-cols-3 gap-2">
                {tvBoard.games.map((g) => (
                  <div key={g.label} className="rounded-lg bg-[#0A1829] border border-[#2A4560] p-2.5">
                    <p className="text-sm font-bold text-white">{g.label}</p>
                    <p className="text-xs text-[#BDD0E2] mt-0.5">
                      {g.tables} Table{g.tables === 1 ? '' : 's'} | {g.waiting} Waiting | {g.called} Called
                    </p>
                  </div>
                ))}
              </div>
              {tvBoard.highHand && (
                <div className="rounded-lg bg-[#132A42] border border-[#1054AE]/50 px-3 py-2 flex items-center justify-between text-xs">
                  <span className="font-bold text-white">
                    High Hand: {tvBoard.highHand.player_name} ({tvBoard.highHand.hand_rank})
                  </span>
                  <span className="font-extrabold text-[#F2F7FF]">
                    ${Number(tvBoard.highHand.prize_amount || 0).toLocaleString()}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Action Log */}
          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3">
            <h3 className="text-xs font-bold text-[#9FB3C8] uppercase mb-1.5">Local Sandbox Event Log</h3>
            <ul className="space-y-1">
              {state.actionLog.slice(0, 5).map((entry, idx) => (
                <li key={idx} className="text-xs text-[#BDD0E2]">
                  {entry}
                </li>
              ))}
            </ul>
          </div>
        </div>
    </SatinDialog>
  );
}
