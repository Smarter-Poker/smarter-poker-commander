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
import InlineStyle from '../shared/InlineStyle';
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
    <div data-merge-prompt="" className="wl-mprompt">
      <SatinButton variant="primary" size="sm" className="w-full" onClick={() => onMerge(label, prompt.into.label)}
        style={{ minHeight: 44, fontWeight: 800, letterSpacing: '.02em' }}>
        <Combine size={15} /> Same Game As {at || String(prompt.into.title || prompt.into.label).replace('::', ' ')}? Merge
      </SatinButton>
      <span className="wl-mprompt-why">
        {prompt.certain ? 'These Players Are Waiting For That Table' : 'This Looks Like ' + String(prompt.into.title || prompt.into.label).replace('::', ' ')}
      </span>
      {/* The approved dark values; the light theme takes the shared tokens so the reason is not pale on a light card. */}
      <InlineStyle css={`
        .wl-mprompt { --wmp-well:#040d18; --wmp-line:#2f4962; --wmp-soft:#bdd0e2; padding:8px 10px; border-bottom:1px solid var(--wmp-line); background-color:var(--wmp-well); text-align:center; }
        .wl-mprompt-why { display:block; margin-top:4px; font-size:12px; font-weight:650; color:var(--wmp-soft); }
        @media screen { html[data-sd-theme="light"] .wl-mprompt { --wmp-well:var(--sd-surface-inset, #ffffff); --wmp-line:var(--sd-border, #b4c7da); --wmp-soft:var(--sd-silver, #334d68); } }
      `} />
    </div>
  );
}
