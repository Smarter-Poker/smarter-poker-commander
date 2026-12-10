import { useState } from 'react';
import { normalizeStructure } from '../../../lib/commander/structureValidation';
import { analyzeBlindStructure, estimateDuration, formatChips } from './tournamentTemplates';

export function templateFacts(template) {
    const levels = normalizeStructure(template.blind_structure).filter(Boolean);
    const stats = analyzeBlindStructure(levels, Number(template.starting_chips) || 0, Number(template.late_registration_levels) || 0);
    const lengths = levels.filter(row => !row.is_break).map(row => Number(row.duration)).filter(n => n > 0);
    const firstBreak = levels.findIndex(row => row.is_break);
    const min = Math.min(...lengths);
    const max = Math.max(...lengths);
    return {
        'Buy-In + Fee': '$' + Number(template.buyin_amount || 0) + ' + $' + Number(template.buyin_fee || 0),
        'Starting Stack': formatChips(template.starting_chips || 0) + ' · ' + stats.startingBB + ' BB',
        'Level Length': lengths.length ? (min === max ? min : min + '–' + max) + ' min' : 'Unspecified',
        'First Break': firstBreak < 0 ? 'None Scheduled' : 'After L' + firstBreak + ' · ' + levels[firstBreak].duration + ' min',
        'Est. Duration': template.estimated_duration || estimateDuration(levels),
    };
}

export function TemplateFacts({ template }) {
    return <dl className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-3">
        {Object.entries(templateFacts(template)).map(([label, value]) => <div key={label}>
            <dt className="text-xs text-[#9FB3C8]">{label}</dt>
            <dd className="text-sm font-semibold text-white">{value}</dd>
        </div>)}
    </dl>;
}

export default function TemplateComparison({ templates, onLaunch }) {
    const [ids, setIds] = useState(['', '']);
    const selected = ids.map(id => templates.find(t => String(t.id) === id));
    const facts = selected.map(t => t && templateFacts(t));
    return <details className="cmd-panel p-4">
        <summary className="cursor-pointer font-semibold">Compare Two Templates</summary>
        <div className="grid grid-cols-2 gap-3 my-3">
            {ids.map((id, i) => <label key={i} className="min-w-0 text-sm">Template {i + 1}
                <select className="w-full mt-1 p-2 bg-[#132A42] rounded" value={id}
                    onChange={e => setIds(ids.map((old, index) => index === i ? e.target.value : old))}>
                    <option value="">Choose Template</option>
                    {templates.filter(t => String(t.id) !== ids[1-i]).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
            </label>)}
        </div>
        {selected.every(Boolean) && <table className="w-full text-left text-sm">
            <thead><tr><th scope="col">Structure</th>{selected.map(t => <th scope="col" key={t.id}>{t.name}</th>)}</tr></thead>
            <tbody>{Object.keys(facts[0]).map(label => <tr key={label}>
                <th scope="row" className="py-2 text-[#BDD0E2]">{label}</th>
                {facts.map((values,i) => <td key={i}>{values[label]}</td>)}
            </tr>)}</tbody>
            <tfoot><tr><td></td>{selected.map(t => <td key={t.id}>
                <button className="cmd-btn cmd-btn-primary p-2" onClick={() => onLaunch(t)} aria-label={'Set Up ' + t.name}>Set Up Event</button>
            </td>)}</tr></tfoot>
        </table>}
    </details>;
}
