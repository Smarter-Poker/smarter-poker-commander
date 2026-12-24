/**
 * Everything the waitlist desk loads after first paint to merge, name, split,
 * move and break games, as ONE lazy file.
 *
 * Each separate lazy file adds its name to the webpack runtime that every
 * page downloads, so seven dialogs and two rule modules on their own pushed
 * the dashboard over its first load budget (scripts/ci/first-load-budget.json,
 * 2026-12-23). Add the next desk game tool here, not as another import().
 */
export { default as MergeGameDialog } from './MergeGameDialog';
export { default as MergePrompt } from './MergePrompt';
export { default as UndoMergeBar } from './UndoMergeBar';
export { default as FeederMoveAlerts } from './FeederMoveAlerts';
export { default as SplitTableDialog } from './SplitTableDialog';
export { default as BreakFeederDialog } from './BreakFeederDialog';
export { default as RunningGameSheet } from './RunningGameSheet';
export { renamePlan, splitBody } from '../../../lib/commander/waitlistRename';
export { feederBreakConfirmBody, feederBreakPath, feederBreakPreviewBody } from '../../../lib/commander/feederBreak';
