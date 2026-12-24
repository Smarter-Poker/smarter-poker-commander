/**
 * League badges on a member's profile and at check-in (2026-12-13):
 * "#4 Of 36 In Thursday League", "Clinched", "3x Champion".
 */
import { useEffect, useState } from 'react';
import { Trophy } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, readJson } from '../../../lib/commander/apiShape';

export default function MemberLeagueBadges({ memberId, userId, name, className = '' }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let alive = true;
    const qs = new URLSearchParams();
    if (memberId) qs.set('member_id', memberId);
    if (userId) qs.set('user_id', userId);
    // A member is identified by id; the server reads the name it needs.
    if (!memberId && name) qs.set('name', name);
    if (![...qs.keys()].length) return undefined;
    commanderFetch(`/api/commander/leagues/player-badges?${qs.toString()}`)
      .then(async (res) => { const json = await readJson(res); if (alive && !apiFailed(res, json)) setData(apiData(json)); })
      .catch(() => {});
    return () => { alive = false; };
  }, [memberId, userId, name]);
  if (!data || (!data.titles && !(data.leagues || []).length)) return null;
  return (
    <div className={`flex flex-wrap gap-1.5 ${className}`} aria-label="League Standing">
      {data.titles > 0 && (
        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#1054AE] text-white inline-flex items-center gap-1">
          <Trophy className="w-3 h-3" aria-hidden="true" />{data.titles}x Champion
        </span>
      )}
      {(data.leagues || []).map(l => (
        <span key={l.league_id} className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#1B3753] border border-[#36506E] text-[#F2F7FF]">
          #{l.rank} Of {l.of} · {l.league_name}{l.clinched ? ' · Clinched' : l.qualified ? ' · In The Final' : ''}
        </span>
      ))}
    </div>
  );
}
