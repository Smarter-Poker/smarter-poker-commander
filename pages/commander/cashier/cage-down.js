/** Enter Cage Down Slips: manager entry of paper cage rows. See CageDownSlipEntry.jsx. */
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import CageDownSlipEntry from '../../../src/components/commander/cashier/CageDownSlipEntry';

export default function CageDownSlipEntryPage() {
  return (
    <CommanderLayout title="Cage Down Slips" backHref="/commander/cashier">
      <CageDownSlipEntry />
    </CommanderLayout>
  );
}
