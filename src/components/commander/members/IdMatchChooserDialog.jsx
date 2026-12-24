/**
 * WHOSE ID IS THIS? (2026-12-22)
 *
 * A scanned ID can point at more than one record: two players with one name, a
 * duplicate account, or an ID number whose name on file differs. The lookup
 * never guesses. Before this window it only said "Search The Directory", with
 * no names, and the scan was lost. Now staff see the records and choose.
 *
 * No ID number or date of birth is shown; the lookup does not send them.
 */
import { UserCheck, UserPlus, X } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';

const STATUS_LABEL = { active: 'Active', suspended: 'Suspended', expired: 'Expired', banned: 'Banned' };

export default function IdMatchChooserDialog({ candidates = [], scannedName = '', onChoose, onAddNew, onClose }) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  return (
    <SatinDialog
      id="id-match-chooser"
      open
      onDismiss={onClose}
      labelledBy="id-match-chooser-title"
      sheetClassName="p-0 max-w-md w-full"
    >
      <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[#294763]">
        <div className="min-w-0">
          <h2 id="id-match-chooser-title" className="text-base font-bold text-[#F2F7FF]">Whose ID Is This?</h2>
          <p className="text-xs text-[#BDD0E2]">
            {scannedName ? <><span>Scanned Name:</span> <span>{scannedName}</span></> : 'Choose The Record That Belongs To This Player'}
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="p-2 rounded-lg hover:bg-[#132A42]">
          <X className="w-5 h-5 text-[#BDD0E2]" />
        </button>
      </div>
      <div className="px-5 py-4 space-y-2">
        <p className="text-xs text-[#BDD0E2]">
          {candidates.length === 1
            ? 'This Record Is Close, But Its Details Do Not All Match The ID. Check The Player Before Opening It.'
            : 'More Than One Record Could Match This ID. Check The Player Before Opening One.'}
        </p>
        {candidates.map((m) => (
          <button
            key={m.id}
            type="button"
            data-testid="id-match-candidate"
            onClick={() => onChoose(m)}
            className="w-full min-h-[52px] flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] hover:border-[#1054AE] text-left"
          >
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-[#F2F7FF] truncate">
                {`${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Member'}
              </span>
              <span className="block text-xs text-[#BDD0E2] truncate">
                {m.member_number || 'No Member Number'}
                {m.membership_status ? ` · ${STATUS_LABEL[m.membership_status] || m.membership_status}` : ''}
              </span>
            </span>
            <UserCheck className="w-4 h-4 text-[#F2F7FF] shrink-0" />
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 px-5 py-4 border-t border-[#294763]">
        <SatinButton variant="secondary" onClick={onClose}>Cancel</SatinButton>
        {typeof onAddNew === 'function' && (
          <SatinButton variant="primary" data-testid="id-match-add-new" onClick={onAddNew}>
            <UserPlus className="w-4 h-4" /> None Of These - Add Member
          </SatinButton>
        )}
      </div>
    </SatinDialog>
  );
}
