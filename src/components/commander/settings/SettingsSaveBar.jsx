import { Loader2, RotateCcw, Save } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import s from './SettingsPage.module.css';

/** The bar under Settings while there are unsaved changes. */
export default function SettingsSaveBar({ problems, activeTab, onShow, onDiscard, onSave, saving, busy }) {
  return (
    <div className={s.saveBar} role="region" aria-label="Unsaved Changes">
      <div className="min-w-0">
        <p className={s.saveBarText}>You Have Unsaved Changes</p>
        <p className={s.saveBarSub}>
          {problems.length > 0
            ? `Fix ${problems.length} Field${problems.length === 1 ? '' : 's'} Before Saving: ${problems[0].text}`
            : 'Nothing Changes For The Room Until You Save.'}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {problems.length > 0 && problems[0].tab !== activeTab && (
          <SatinButton variant="secondary" size="sm" onClick={() => onShow(problems[0].tab)} className="min-h-[44px] px-3.5 text-xs font-semibold">
            Show Me
          </SatinButton>
        )}
        <SatinButton variant="secondary" size="sm" onClick={onDiscard} disabled={busy} className="min-h-[44px] flex items-center gap-1.5 px-3.5 text-xs font-semibold">
          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
          Discard Changes
        </SatinButton>
        <SatinButton variant="primary" size="sm" onClick={onSave} disabled={busy || problems.length > 0} className="min-h-[44px] flex items-center gap-1.5 px-5 text-xs font-bold">
          {saving ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Save className="w-4 h-4" aria-hidden="true" />}
          {saving ? 'Saving...' : 'Save Changes'}
        </SatinButton>
      </div>
    </div>
  );
}
