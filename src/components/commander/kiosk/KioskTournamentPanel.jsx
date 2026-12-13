/**
 * KioskTournamentPanel
 *
 * Self-service tournament registration workflow for `/commander/kiosk`:
 *  - Displays open / late-reg venue tournaments
 *  - Lets players enter their name & phone (or use their scanned member profile)
 *  - Reserves their tournament seat via POST `/api/commander/kiosk/tournament-register`
 *  - Issues an instant cage payment/seat slip confirmation receipt code
 */
import { useState, useEffect, useCallback } from 'react';
import { Trophy, ArrowLeft, CheckCircle2, Loader2, Users, DollarSign } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';

function extractKioskError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error;
  if (json.error && typeof json.error === 'object' && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message;
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message;
  return fallback;
}

export default function KioskTournamentPanel({ venueId, member = null, onBack }) {
  const [tournaments, setTournaments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [playerName, setPlayerName] = useState(
    member ? `${member.first_name || ''} ${member.last_name || ''}`.trim() : ''
  );
  const [playerPhone, setPlayerPhone] = useState(member?.phone || '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = venueId ? `?venue_id=${encodeURIComponent(venueId)}` : '';
      const res = await commanderFetch(`/api/commander/kiosk/tournament-register${q}`);
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const payload = apiData(json);
        setTournaments(asArray(payload?.tournaments ?? payload));
        setError('');
      } else {
        setError(extractKioskError(json, 'Unable To Load Tournaments'));
      }
    } catch {
      setError('Unable To Load Tournaments');
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleRegister = async (e) => {
    e.preventDefault();
    if (!selected) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await commanderFetch('/api/commander/kiosk/tournament-register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId || undefined,
          tournament_id: selected.id,
          member_id: member?.id || undefined,
          player_name: playerName.trim(),
          player_phone: playerPhone.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const payload = apiData(json);
        if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
          setReceipt(payload);
        }
      } else {
        setError(extractKioskError(json, 'Registration Could Not Be Completed'));
      }
    } catch {
      setError('Connection Error - Registration Could Not Be Completed');
    } finally {
      setSubmitting(false);
    }
  };

  if (receipt) {
    return (
      <div className="max-w-lg mx-auto rounded-2xl bg-[#0A1829] border border-[#1054AE] p-6 text-center space-y-4">
        <CheckCircle2 className="w-14 h-14 text-[#F2F7FF] mx-auto" />
        <h2 className="text-2xl font-bold text-[#F2F7FF]">Tournament Seat Reserved</h2>
        <p className="text-sm text-[#BDD0E2]">{receipt.tournament_name}</p>
        <div className="rounded-xl bg-[#040D18] border border-[#445E77] p-4">
          <div className="text-xs uppercase tracking-wider text-[#BDD0E2]">Cage Confirmation Code</div>
          <div className="text-3xl font-mono font-extrabold text-[#F2F7FF] tracking-widest mt-1">
            {receipt.receipt_code}
          </div>
          <div className="text-sm text-[#F2F7FF] mt-2">
            Total Buy-In Due At Cage: <strong>${Number(receipt.total_due_at_cage || 0).toLocaleString()}</strong>
          </div>
        </div>
        <p className="text-xs text-[#BDD0E2]">
          Present This Confirmation Code At The Poker Cage To Complete Buy-In And Receive Your Seat Assignment Card.
        </p>
        <button
          type="button"
          onClick={onBack}
          className="w-full py-3.5 rounded-xl bg-[#0C55C0] hover:bg-[#166FE5] text-base font-bold text-white"
        >
          Done - Return To Kiosk Home
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto rounded-2xl bg-[#0A1829] border border-[#445E77] p-6 space-y-4">
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#132A42] text-sm font-semibold text-[#F2F7FF]"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>
        <div className="flex items-center gap-2">
          <Trophy className="w-5 h-5 text-[#F2F7FF]" />
          <h2 className="text-lg font-bold text-[#F2F7FF]">Tournament Self-Registration</h2>
        </div>
        <div className="w-16" />
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-sm text-[#FCA5A5]">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-10 text-sm text-[#BDD0E2] gap-2">
          <Loader2 className="w-5 h-5 animate-spin" /> Loading Open Tournaments...
        </div>
      ) : tournaments.length === 0 ? (
        <div className="py-10 text-center text-sm text-[#BDD0E2]">
          No Tournaments Are Currently Open For Kiosk Registration. Please Check With The Poker Desk.
        </div>
      ) : !selected ? (
        <div className="space-y-3">
          {tournaments.map((t) => {
            const totalBuyin = (Number(t.buyin_amount) || 0) + (Number(t.buyin_fee) || 0);
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSelected(t)}
                className="w-full text-left rounded-xl bg-[#040D18] hover:bg-[#1F242D] border border-[#445E77] hover:border-[#1054AE] p-4 transition-colors flex items-center justify-between gap-4"
              >
                <div>
                  <div className="text-base font-bold text-[#F2F7FF]">{t.name}</div>
                  <div className="text-xs text-[#BDD0E2] mt-1 flex flex-wrap gap-3">
                    <span className="inline-flex items-center gap-1">
                      <DollarSign className="w-3.5 h-3.5 text-[#F2F7FF]" />
                      ${totalBuyin.toLocaleString()} Buy-In
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Users className="w-3.5 h-3.5 text-[#F2F7FF]" />
                      {t.current_entries || 0}{t.max_entries ? `/${t.max_entries}` : ''} Entries
                    </span>
                    {t.guaranteed_pool ? (
                      <span className="text-[#F2F7FF] font-semibold">
                        ${Number(t.guaranteed_pool).toLocaleString()} GTD
                      </span>
                    ) : null}
                  </div>
                </div>
                <span className="px-3.5 py-2 rounded-lg bg-[#0C55C0] text-xs font-bold text-white shrink-0">
                  Register
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <form onSubmit={handleRegister} className="space-y-4">
          <div className="rounded-xl bg-[#040D18] border border-[#445E77] p-4">
            <div className="text-base font-bold text-[#F2F7FF]">{selected.name}</div>
            <div className="text-xs text-[#BDD0E2] mt-1">
              Buy-In: ${((Number(selected.buyin_amount) || 0) + (Number(selected.buyin_fee) || 0)).toLocaleString()} • Starting Stack: {Number(selected.starting_chips || 0).toLocaleString()}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Full Name</label>
            <input
              type="text"
              required
              value={playerName}
              onChange={(e) => setPlayerName(e.target.value)}
              placeholder="Enter Your Full Name"
              className="w-full px-4 py-3 rounded-xl bg-[#040D18] border border-[#445E77] text-base text-[#F2F7FF]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Mobile Number (SMS Seat Updates)</label>
            <input
              type="tel"
              value={playerPhone}
              onChange={(e) => setPlayerPhone(e.target.value)}
              placeholder="(555) 123-4567"
              className="w-full px-4 py-3 rounded-xl bg-[#040D18] border border-[#445E77] text-base text-[#F2F7FF]"
            />
          </div>

          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={() => setSelected(null)}
              className="px-4 py-3 rounded-xl bg-[#132A42] text-sm font-semibold text-[#F2F7FF]"
            >
              Change Event
            </button>
            <button
              type="submit"
              disabled={submitting || !playerName.trim()}
              className="flex-1 py-3 rounded-xl bg-[#0C55C0] hover:bg-[#285681] text-base font-bold text-white disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              Confirm Kiosk Registration
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
