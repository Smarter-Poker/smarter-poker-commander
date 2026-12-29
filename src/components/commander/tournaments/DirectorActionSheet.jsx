import { SatinDialog } from '../shared/Satin';

export default function DirectorActionSheet({ label, onClose, busy, children }) {
  return (
    <SatinDialog
      id="tournaments-director-action-sheet"
      open
      onDismiss={() => { if (!busy) onClose?.(); }}
      disableEscape={Boolean(busy)}
      label={label}
      className="!items-end !justify-center !p-0"
      sheetClassName="!w-full !max-w-lg !overflow-y-auto !rounded-t-2xl !rounded-b-none !p-5 !max-h-[90dvh] text-white"
    >
      {children}
    </SatinDialog>
  );
}
