/**
 * Full-Floor Training / Shift-Simulator Mode Page (Phase 5 - P5-21)
 * 100% in-memory, zero DB writes, zero network calls.
 */
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import TrainingSimulatorView from '../../src/components/commander/TrainingSimulatorView.jsx';

export default function TrainingSimulatorPage() {
  return (
    <CommanderLayout title="Training Simulator" backHref="/commander/dashboard">
      <TrainingSimulatorView />
    </CommanderLayout>
  );
}
