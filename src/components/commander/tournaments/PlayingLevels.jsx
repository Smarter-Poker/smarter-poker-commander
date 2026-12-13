import { useEffect, useState } from 'react';
import { SatinButton } from '../shared/Satin';
import { attachLimitStudFields } from '../../../lib/commander/tournamentAnalytics';
import { extendBlindStructure } from './tournamentTemplates';

export function resizeLevels(rows, target, gameVariant) {
    if (!Number.isSafeInteger(target) || target < 1) throw new Error('Enter A Positive Whole Number.');
    let count = 0;
    for (let i = 0; i < rows.length; i++) {
        if (rows[i].is_break) continue;
        if (++count > target) {
            let end = i;
            while (end && rows[end - 1].is_break) end--;
            return rows.slice(0, end);
        }
    }
    // Use the existing structure editor's progression. Stop when automatically
    // generated blinds no longer have exact chip values, never at a preset count.
    let result = rows;
    while (count < target) {
        result = extendBlindStructure(result, 1);
        const last = attachLimitStudFields(result[result.length - 1], gameVariant);
        result[result.length - 1] = last;
        if (!Number.isSafeInteger(last.big_blind) || !Number.isSafeInteger(last.small_blind) || (last.big_bet != null && !Number.isSafeInteger(last.big_bet))) {
            throw new Error('Automatic Blinds Exceed Exact Chip Values. Adjust The Last Blinds First.');
        }
        count++;
    }
    return result;
}

export default function PlayingLevels({ rows, gameVariant, onChange, onPending }) {
    const count = rows.filter(row => !row.is_break).length;
    const [draft, setDraft] = useState(null);
    const [error, setError] = useState('');
    const value = draft ?? String(count);
    const target = Number(value);
    const shorter = target > 0 && target < count;
    useEffect(() => { onPending(draft !== null && target !== count); }, [count, draft, onPending, target]);
    function apply() {
        try {
            onChange(resizeLevels(rows, target, gameVariant));
            setDraft(null);
            setError('');
        } catch (e) {
            setError(e.message);
        }
    }
    return <div className="mb-3">
        <div className="flex flex-wrap items-end gap-2">
            <label className="text-sm font-semibold">Playing Levels
                <input type="number" min="1" step="1" inputMode="numeric" value={value}
                    onChange={e => { setDraft(e.target.value); setError(''); }}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); apply(); } }}
                    className="block mt-1 p-2 w-28 h-10 rounded" />
            </label>
            <SatinButton onClick={apply} disabled={target === count} className="px-3">
                {shorter ? 'Trim To ' + target : 'Apply Count'}
            </SatinButton>
            {draft !== null && <SatinButton onClick={() => { setDraft(null); setError(''); }}>Reset</SatinButton>}
        </div>
        <p className="text-xs mt-2 text-[#BDD0E2]" role="status">
            {error || (shorter ? 'Trimming Removes Later Levels And Their Breaks.' : 'Breaks Do Not Count As Playing Levels.')}
        </p>
    </div>;
}
