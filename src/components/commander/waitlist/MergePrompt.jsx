/**
 * "Same Game As T4? Merge" on a waitlist desk card.
 *
 * Shown on a list with no table when it is probably a running game under
 * another name: either its waiting players are tied to that running game
 * (GET /waitlist/split-lists, certain) or the names are one game spelled two
 * ways (mergeSuggestions, likely). One tap opens Merge Game with the running
 * game already chosen. Lazy-loaded so the name matcher stays out of first load.
 */
import { Combine } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { choiceKey } from '../../../lib/commander/waitlistGameChoices';
import { mergeSuggestions } from '../../../lib/commander/waitlistGameMatch';

const tablesText = tables => (tables.length ? tables.map(number => 'T' + number).join(' · ') : '');

export function mergePromptFor(label, columns, venueGameTypes, splits) {
  const own = choiceKey(label);
  const byKey = new Map((columns || []).map(column => [choiceKey(column.label), column]));
  const tied = (splits || []).find(split => choiceKey(split?.from?.label || '') === own && byKey.has(choiceKey(split?.into?.label || '')));
  if (tied) return { into: byKey.get(choiceKey(tied.into.label)), certain: true };
  const likely = mergeSuggestions(columns, venueGameTypes).find(suggestion => choiceKey(suggestion.from.label) === own);
  return likely ? { into: likely.into, certain: false } : null;
}

export default function MergePrompt({ label, columns, venueGameTypes, splits, onMerge }) {
  const prompt = mergePromptFor(label, columns, venueGameTypes, splits);
  if (!prompt) return null;
  const at = tablesText(prompt.into.tables || []);
  return (
    <div data-merge-prompt="" style={{ padding: '8px 10px', borderBottom: '1px solid #2f4962', background: '#040d18', textAlign: 'center' }}>
      <SatinButton variant="primary" size="sm" className="w-full" onClick={() => onMerge(label, prompt.into.label)}
        style={{ minHeight: 44, fontWeight: 800, letterSpacing: '.02em' }}>
        <Combine size={15} /> Same Game As {at || String(prompt.into.title || prompt.into.label).replace('::', ' ')}? Merge
      </SatinButton>
      <span style={{ display: 'block', marginTop: 4, fontSize: 12, fontWeight: 650, color: '#bdd0e2' }}>
        {prompt.certain ? 'These Players Are Waiting For That Table' : 'This Looks Like ' + String(prompt.into.title || prompt.into.label).replace('::', ' ')}
      </span>
    </div>
  );
}
