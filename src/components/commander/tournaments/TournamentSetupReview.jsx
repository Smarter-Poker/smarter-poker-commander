import { analyzeBlindStructure } from './tournamentTemplates';
import { normalizeStructure } from '../../../lib/commander/structureValidation';

export default function TournamentSetupReview({ template, form, timeZone, presetName, displayName, onEdit, locked }) {
    const levels = normalizeStructure(form.blind_structure);
    const stats = analyzeBlindStructure(levels, template.starting_chips, Number(form.late_registration_levels));
    const rows = [
        ['Event', form.name, 'event-name'],
        ['Start', form.scheduled_start.replace('T', ' ') + ' · ' + timeZone, 'event-start'],
        ['Buy-In + Fee', '$' + Number(form.buyin_amount) + ' + $' + Number(form.buyin_fee), 'event-buyin'],
        ['Structure', template.name + ' · ' + stats.playLevels + ' Levels · ' + stats.startingBB + ' BB', 'event-structure'],
        ['Registration Closes', Number(form.late_registration_levels) > 0 ? 'After Level ' + form.late_registration_levels + ' (About ' + stats.lateRegMinutes + ' Min After Start)' : 'At The Start', 'event-cutoff'],
        ['Clock Preset', presetName || 'Default Theme', 'event-preset'],
        ['Club Announcement', form.broadcast_to_smarter ? 'Publish On Smarter.Poker' : 'Do Not Publish', 'event-publish'],
        ['Assigned Screen', displayName || 'Assign Later', 'event-screen'],
    ];
    return <dl className="space-y-2">
        {rows.map(([label, value, target]) => <div key={target} className="flex gap-3 items-center justify-between border-b border-[#1E3A5F] pb-2">
            <div><dt className="text-xs text-[#BDD0E2]">{label}</dt><dd className="text-sm font-semibold text-white">{value}</dd></div>
            {!locked && <button type="button" className="cmd-btn px-3 py-1" aria-label={'Edit ' + label} onClick={() => onEdit(target)}>Edit</button>}
        </div>)}
    </dl>;
}
