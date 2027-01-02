/**
 * BbjTableShareScanner - 9-Player Sequential Bad Beat Jackpot Table-Share Roster Scanner
 *
 * Lazy-loaded inside `JackpotPayoutModal.jsx`. Lets floor managers scan all
 * eligible players at the Bad Beat table sequentially with a Socket Mobile S740
 * or USB scanner:
 *  - Scan #1 -> Losing Hand Player (Bad Beat Winner)
 *  - Scan #2 -> Winning Hand Player
 *  - Scans #3..#9 -> Table Share Recipients
 * Cross-checks every scanned card against `/api/commander/high-hands/seated-players`
 * so the cage knows immediately whether each player was actually seated at that table.
 */
import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, QrCode, ShieldAlert, Trash2, Users } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getVenueId } from '../../../lib/commander/clientAuth';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../../lib/commander/hardwareWedge';
import {
  JAQK_SIMULATED_SAMPLE_CARDS,
  canShowClubJaqkScanSimulator,
  dispatchSimulatedHardwareCardScan,
} from '../../../lib/commander/clubJaqkDemoScanSimulator';
import { playScanTone, recordScanTelemetry } from '../../../lib/commander/scanFeedback';
import { SatinButton } from '../shared/Satin';

export default function BbjTableShareScanner({
  tableNumber = '',
  onApplyRoster,
}) {
  const [roster, setRoster] = useState([]);
  const rosterRef = useRef([]);
  rosterRef.current = roster; // [{ id, name, role: 'loser'|'winner'|'table_share', seatNumber, verifiedAtTable }]
  const [seatedPlayers, setSeatedPlayers] = useState([]);
  const [statusNote, setStatusNote] = useState('');
  const sampleCardCursorRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    const vid = getVenueId();
    if (!vid) return undefined;
    let active = true;
    commanderFetch(`/api/commander/high-hands/seated-players?venue_id=${encodeURIComponent(vid)}`)
      .then((r) => (r.ok ? readJson(r) : null))
      .then((json) => {
        if (!active || !json?.success) return;
        const d = apiData(json);
        setSeatedPlayers(asArray(d.players).length > 0 ? asArray(d.players) : asArray(d.seated_players));
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const syncParent = (nextRoster) => {
    const loser = nextRoster.find((p) => p.role === 'loser');
    const winner = nextRoster.find((p) => p.role === 'winner');
    const shareCount = nextRoster.filter((p) => p.role === 'table_share').length;
    onApplyRoster?.({
      loserName: loser?.name || '',
      loserMemberId: loser?.id || '',
      winnerName: winner?.name || '',
      winnerMemberId: winner?.id || '',
      tableSeats: shareCount > 0 ? String(shareCount) : undefined,
      tableNumber: loser?.tableNumber || winner?.tableNumber || undefined,
      roster: nextRoster,
    });
  };

  useEffect(() => {
    const vid = getVenueId();
    if (!vid) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: vid, record_visit: false }),
        });
        const json = await readJson(res);
        if (!mountedRef.current) return;
        const member = apiData(json).member;
        if (!res.ok || !json?.success || !member?.id) {
          playScanTone('error');
          setStatusNote('Member Card Not Recognized For BBJ Roster');
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Player';
        const norm = fullName.toLowerCase();
        const seatedMatch = seatedPlayers.find((sp) => (
          (sp?.member_id && String(sp.member_id) === String(member.id)) ||
          (norm && String(sp?.player_name || sp?.name || '').trim().toLowerCase() === norm)
        ));
        const detectedTable = seatedMatch?.table_number ?? member.active_table_number ?? null;
        const detectedSeat = seatedMatch?.seat_number ?? member.active_seat_number ?? null;
        const targetTable = String(tableNumber || '').trim();
        const verifiedAtTable = Boolean(
          detectedTable != null && (!targetTable || String(detectedTable) === targetTable)
        );

        const prev = rosterRef.current || [];
        if (prev.some((x) => String(x.id) === String(member.id))) {
          playScanTone('duplicate');
          setStatusNote(`${fullName} Is Already On The BBJ Table-Share Roster`);
          return;
        }
        if (prev.length >= 9) {
          playScanTone('alert');
          setStatusNote('BBJ Roster Full (9 Players)');
          return;
        }
        const hasLoser = prev.some((x) => x.role === 'loser');
        const hasWinner = prev.some((x) => x.role === 'winner');
        const role = !hasLoser ? 'loser' : !hasWinner ? 'winner' : 'table_share';
        const next = [
          ...prev,
          {
            id: member.id,
            name: fullName,
            role,
            tableNumber: detectedTable,
            seatNumber: detectedSeat,
            verifiedAtTable,
          },
        ];
        rosterRef.current = next;
        setRoster(next);
        playScanTone(verifiedAtTable ? 'success' : 'alert');
        setStatusNote(
          verifiedAtTable
            ? `Verified ${fullName} At Table ${detectedTable}${detectedSeat ? ` Seat ${detectedSeat}` : ''} (${role.replace('_', ' ')})`
            : `Added ${fullName} (${role.replace('_', ' ')}) - Seat Not Confirmed On Table ${targetTable || 'List'}`
        );
        recordScanTelemetry({
          venueId: vid,
          eventType: 'bbj_table_share_qr_scan',
          message: `BBJ Roster Scan: ${fullName} (${role})`,
          memberId: member.id,
          ...(detectedTable != null ? { tableNumber: Number(detectedTable) } : {}),
        });
        syncParent(next);
      } catch {
        if (mountedRef.current) {
          playScanTone('error');
          setStatusNote('Network Error Verifying BBJ Player Card');
        }
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [seatedPlayers, tableNumber]);

  return (
    <div
      data-testid="bbj-table-share-scanner"
      className="rounded-xl border border-[#2A4560] bg-[#040D18] p-3 space-y-2 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
          <QrCode className="w-4 h-4 text-[#F2F7FF]" />
          <span>BBJ Table-Share QR Roster ({roster.length}/9)</span>
        </p>
        <div className="flex items-center gap-1.5">
          {canShowClubJaqkScanSimulator() && (
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              data-testid="jaqk-bbj-simulate-scan-btn"
              onClick={() => {
                const cards = JAQK_SIMULATED_SAMPLE_CARDS;
                const card = cards[sampleCardCursorRef.current % cards.length];
                sampleCardCursorRef.current += 1;
                dispatchSimulatedHardwareCardScan(
                  typeof window !== 'undefined' ? window : null,
                  card?.code,
                );
              }}
              className="text-[11px]"
            >
              Sample Card Scan
            </SatinButton>
          )}
          {roster.length > 0 && (
            <SatinButton
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => { rosterRef.current = []; setRoster([]); setStatusNote(''); syncParent([]); }}
              className="text-[11px]"
            >
              Clear Roster
            </SatinButton>
          )}
        </div>
      </div>
      <p className="text-[11px] text-[#9FB3C8]">
        Scan Cards Sequentially: 1st = Losing Hand, 2nd = Winning Hand, 3rd-9th = Table Share Players.
      </p>
      {statusNote && (
        <p role="status" className="text-[11px] font-semibold text-[#F2F7FF]">
          {statusNote}
        </p>
      )}
      {roster.length > 0 && (
        <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
          {roster.map((item) => (
            <div
              key={item.id}
              className="flex items-center justify-between gap-2 rounded-lg bg-[#0A1829] border border-[#2A4560] px-2.5 py-1.5"
            >
              <div className="flex items-center gap-2 min-w-0">
                {item.verifiedAtTable ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#F2F7FF] shrink-0" />
                ) : (
                  <ShieldAlert className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
                )}
                <span className="font-semibold text-[#F2F7FF] truncate">{item.name}</span>
                <span className="px-1.5 py-0.5 rounded bg-[#132A42] text-[10px] font-bold uppercase text-[#BDD0E2]">
                  {item.role === 'loser' ? 'Loser' : item.role === 'winner' ? 'Winner' : 'Table Share'}
                </span>
              </div>
              <button
                type="button"
                aria-label={`Remove ${item.name}`}
                onClick={() => {
                  const next = roster.filter((x) => x.id !== item.id);
                  setRoster(next);
                  syncParent(next);
                }}
                className="text-[#9FB3C8] hover:text-white"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
      {roster.length === 0 && (
        <div className="flex items-center gap-1.5 text-[11px] text-[#9FB3C8]">
          <Users className="w-3.5 h-3.5" />
          <span>Scanner Listening - Ready For Bad Beat Table Cards</span>
        </div>
      )}
    </div>
  );
}
