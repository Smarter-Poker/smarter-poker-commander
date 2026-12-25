/** The live event a tournament window was opened for. It goes when that window closes, so a tile, a key or a scan lists every event. */
import { useEffect, useState } from 'react';

export function useTournamentWindows({ seatOrTournMode, setSeatOrTournMode, showTournamentCashOut, setShowTournamentCashOut }) {
  const [liveTournaments, setLiveTournaments] = useState([]);
  const [focus, setFocus] = useState(null);
  const [cashOutEventId, setCashOutEventId] = useState('');
  useEffect(() => { if (!seatOrTournMode) setFocus(null); }, [seatOrTournMode]);
  useEffect(() => { if (!showTournamentCashOut) setCashOutEventId(''); }, [showTournamentCashOut]);
  const open = (intent) => (t, entry = null) => { setFocus({ id: t.id, intent, entry }); setSeatOrTournMode('register_tournament'); };
  return {
    liveTournaments, focus, cashOutEventId,
    tournamentKeys: { onRegister: open('register'), onRebuy: open('rebuy') },
    board: { onTournaments: setLiveTournaments, onCashOut: (t) => { setCashOutEventId(t.id); setShowTournamentCashOut(true); } },
  };
}
