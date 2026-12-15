import { useId, useState } from 'react';
import { UserRound } from 'lucide-react';
import { SatinPanel } from '../shared/Satin';
import { PERSONA_LIMITS, simulatePersona } from '../../../lib/commander/playerPersona';

function weeksText(weeks, seasonal) {
  if (weeks === null) return seasonal ? 'Not This Season' : 'Not Reached';
  if (weeks === 0) return 'From The Start';
  return `Week ${weeks}`;
}

/**
 * Player Persona: sliders for a steady routine, showing the tier that player
 * reaches and when, under the rules on screen (saved or not). Client-side only.
 */
export default function PlayerPersonaSimulator({ rules }) {
  const [hours, setHours] = useState(6);
  const [events, setEvents] = useState(2);
  const id = useId();
  const result = simulatePersona(rules, hours, events);
  const seasonal = Number.isFinite(result.seasonWeeks);

  return (
    <SatinPanel as="section" depth="inset" className="space-y-3 rounded-xl p-3.5" aria-label="Player Persona" data-testid="player-persona">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
          <UserRound className="h-4 w-4" aria-hidden="true" />
          Player Persona
        </span>
        <span className="text-xs text-[#9FB3C8]">{result.weeklyPoints.toLocaleString()} Points Per Week</span>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label htmlFor={`${id}-hours`} className="space-y-1 text-xs font-semibold text-[#BDD0E2]">
          <span className="flex justify-between"><span>Hours Per Week</span><span className="text-[#F2F7FF]">{hours}</span></span>
          <input
            id={`${id}-hours`}
            type="range"
            min={0}
            max={PERSONA_LIMITS.maxHoursPerWeek}
            step={1}
            value={hours}
            onChange={(e) => setHours(Number(e.target.value))}
            className="h-11 w-full accent-[#1054AE]"
          />
        </label>
        <label htmlFor={`${id}-events`} className="space-y-1 text-xs font-semibold text-[#BDD0E2]">
          <span className="flex justify-between"><span>Tournaments Per Month</span><span className="text-[#F2F7FF]">{events}</span></span>
          <input
            id={`${id}-events`}
            type="range"
            min={0}
            max={PERSONA_LIMITS.maxTournamentsPerMonth}
            step={1}
            value={events}
            onChange={(e) => setEvents(Number(e.target.value))}
            className="h-11 w-full accent-[#1054AE]"
          />
        </label>
      </div>
      <p className="text-sm font-bold text-white" aria-live="polite" data-testid="player-persona-result">
        Reaches {result.reached.label}{result.reached.weeks ? ` In ${result.reached.weeks} ${result.reached.weeks === 1 ? 'Week' : 'Weeks'}` : ''}
        {result.next ? ` · ${result.next.label} ${seasonal ? 'Not Reached This Season' : 'Not Reached'}` : ''}
      </p>
      <ol className="grid grid-cols-2 gap-1.5 sm:grid-cols-5" aria-label="Weeks To Each Tier">
        {result.ladder.map((step) => (
          <li key={step.tier} className="rounded-lg border border-[#2A4560] bg-[#0A1829] px-2 py-1.5 text-center">
            <p className="truncate text-[11px] text-[#BDD0E2]">{step.label}</p>
            <p className="text-xs font-bold text-[#F2F7FF]">{weeksText(step.weeks, seasonal)}</p>
          </li>
        ))}
      </ol>
    </SatinPanel>
  );
}
