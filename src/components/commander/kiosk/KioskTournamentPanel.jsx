/**
 * KioskTournamentPanel (Phase 4 - P4-13)
 *
 * Self-service tournament registration workflow for `/commander/kiosk`:
 *  - Displays open / late-reg venue tournaments
 *  - Lets players enter their name & phone (or use their scanned member profile)
 *  - Reserves their tournament seat via POST `/api/commander/kiosk/tournament-register`
 *  - Issues an instant cage payment/seat slip confirmation receipt code
 *  - Built exclusively with SatinPanel and SatinButton (zero raw HTML button elements)
 *
 * Rule 0: Zero em-dashes or en-dashes anywhere.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { Trophy, ArrowLeft, CheckCircle2, Loader2, Users, DollarSign } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { DEVICE_CREDENTIAL_HEADER } from '../../../lib/commander/tabletCredentialClient';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { t } from '../../../lib/commander/i18n';
import { normalizePlayerLocale } from '@smarter-poker/commander-shared/lib/commander/playerApiContracts';

function extractKioskError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error;
  if (json.error && typeof json.error === 'object' && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message;
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message;
  return fallback;
}

export default function KioskTournamentPanel({
  venueId,
  member = null,
  locale = 'en',
  authHeaders = null,
  deviceCredential = '',
  staffHeader = '',
  initialTournamentId = null,
  onBack,
}) {
  const safeLocale = normalizePlayerLocale(locale);
  const [tournaments, setTournaments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [playerName, setPlayerName] = useState(
    member ? `${member.first_name || ''} ${member.last_name || ''}`.trim() : '',
  );
  const [playerPhone, setPlayerPhone] = useState(member?.phone || '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState(null);

  const requestHeaders = useMemo(() => {
    const merged = { ...(authHeaders && typeof authHeaders === 'object' ? authHeaders : {}) };
    if (deviceCredential && !merged[DEVICE_CREDENTIAL_HEADER]) {
      merged[DEVICE_CREDENTIAL_HEADER] = deviceCredential;
    }
    if (staffHeader && !merged['x-staff-session']) {
      merged['x-staff-session'] = staffHeader;
    }
    return merged;
  }, [authHeaders, deviceCredential, staffHeader]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = venueId ? `?venue_id=${encodeURIComponent(venueId)}` : '';
      const res = await commanderFetch(`/api/commander/kiosk/tournament-register${q}`, {
        headers: requestHeaders,
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const payload = apiData(json);
        const list = asArray(payload?.tournaments ?? payload);
        setTournaments(list);
        if (initialTournamentId != null) {
          const preselected = list.find((tr) => String(tr?.id) === String(initialTournamentId)) || null;
          if (preselected) setSelected((cur) => cur || preselected);
        }
        setError('');
      } else {
        setError(extractKioskError(json, 'Unable To Load Tournaments'));
      }
    } catch {
      setError('Unable To Load Tournaments');
    } finally {
      setLoading(false);
    }
  }, [venueId, requestHeaders, initialTournamentId]);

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
        headers: { 'Content-Type': 'application/json', ...requestHeaders },
        body: JSON.stringify({
          venue_id: venueId || undefined,
          tournament_id: selected.id,
          member_id: member?.id || undefined,
          player_name: playerName.trim(),
          player_phone: playerPhone.trim() || undefined,
          preferred_locale: safeLocale,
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
      <SatinPanel depth="raised" className="max-w-lg mx-auto rounded-2xl border border-[#1054AE] p-6 text-center space-y-4">
        <CheckCircle2 className="w-14 h-14 text-[#F2F7FF] mx-auto" />
        <h2 className="text-2xl font-bold text-[#F2F7FF]">
          {t(safeLocale, 'tournamentSeatReserved', 'Tournament Seat Reserved')}
        </h2>
        <p className="text-sm text-[#BDD0E2]">{receipt.tournament_name}</p>
        <div className="rounded-xl bg-[#040D18] border border-[#445E77] p-4">
          <div className="text-xs uppercase tracking-wider text-[#BDD0E2]">
            {t(safeLocale, 'cageConfirmationCode', 'Cage Confirmation Code')}
          </div>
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
        <SatinButton
          variant="primary"
          type="button"
          onClick={onBack}
          className="w-full min-h-[48px] py-3.5 rounded-xl text-base font-bold text-white justify-center"
        >
          {t(safeLocale, 'done', 'Done')} - {t(safeLocale, 'home', 'Return To Kiosk Home')}
        </SatinButton>
      </SatinPanel>
    );
  }

  return (
    <SatinPanel depth="raised" className="max-w-2xl mx-auto rounded-2xl border border-[#445E77] p-6 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <SatinButton
          variant="secondary"
          type="button"
          onClick={onBack}
          className="min-h-[44px] inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold text-[#F2F7FF]"
        >
          <ArrowLeft className="w-4 h-4" />
          {t(safeLocale, 'back', 'Back')}
        </SatinButton>
        <div className="flex items-center gap-2">
          <Trophy className="w-5 h-5 text-[#F2F7FF]" />
          <h2 className="text-lg font-bold text-[#F2F7FF]">
            {t(safeLocale, 'tournamentSelfReg', 'Tournament Self-Registration')}
          </h2>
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
          {tournaments.map((tr) => {
            const totalBuyin = (Number(tr.buyin_amount) || 0) + (Number(tr.buyin_fee) || 0);
            return (
              <SatinButton
                key={tr.id}
                variant="card"
                type="button"
                onClick={() => setSelected(tr)}
                className="w-full min-h-[64px] text-left rounded-xl p-4 flex items-center justify-between gap-4"
              >
                <div>
                  <div className="text-base font-bold text-[#F2F7FF]">{tr.name}</div>
                  <div className="text-xs text-[#BDD0E2] mt-1 flex flex-wrap gap-3">
                    <span className="inline-flex items-center gap-1">
                      <DollarSign className="w-3.5 h-3.5 text-[#F2F7FF]" />
                      ${totalBuyin.toLocaleString()} Buy-In
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Users className="w-3.5 h-3.5 text-[#F2F7FF]" />
                      {tr.current_entries || 0}{tr.max_entries ? `/${tr.max_entries}` : ''} Entries
                    </span>
                    {tr.guaranteed_pool ? (
                      <span className="text-[#F2F7FF] font-semibold">
                        ${Number(tr.guaranteed_pool).toLocaleString()} GTD
                      </span>
                    ) : null}
                  </div>
                </div>
                <span className="px-3.5 py-2 rounded-lg bg-[#0C55C0] text-xs font-bold text-white shrink-0">
                  {t(safeLocale, 'registerAction', 'Register')}
                </span>
              </SatinButton>
            );
          })}
        </div>
      ) : (
        <form onSubmit={handleRegister} className="space-y-4">
          <div className="rounded-xl bg-[#040D18] border border-[#445E77] p-4">
            <div className="text-base font-bold text-[#F2F7FF]">{selected.name}</div>
            <div className="text-xs text-[#BDD0E2] mt-1">
              Buy-In: ${((Number(selected.buyin_amount) || 0) + (Number(selected.buyin_fee) || 0)).toLocaleString()} · Starting Stack: {Number(selected.starting_chips || 0).toLocaleString()}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">
              {t(safeLocale, 'yourName', 'Full Name')}
            </label>
            <input
              type="text"
              required
              value={playerName}
              onChange={(e) => setPlayerName(e.target.value)}
              placeholder={t(safeLocale, 'yourName', 'Enter Your Full Name')}
              className="w-full min-h-[44px] px-4 py-3 rounded-xl bg-[#040D18] border border-[#445E77] text-base text-[#F2F7FF]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">
              {t(safeLocale, 'mobilePhone', 'Mobile Number (SMS Seat Updates)')}
            </label>
            <input
              type="tel"
              value={playerPhone}
              onChange={(e) => setPlayerPhone(e.target.value)}
              placeholder="(555) 123-4567"
              className="w-full min-h-[44px] px-4 py-3 rounded-xl bg-[#040D18] border border-[#445E77] text-base text-[#F2F7FF]"
            />
          </div>

          <div className="flex gap-3 pt-2">
            <SatinButton
              variant="secondary"
              type="button"
              onClick={() => setSelected(null)}
              className="min-h-[48px] px-4 py-3 rounded-xl text-sm font-semibold text-[#F2F7FF]"
            >
              {t(safeLocale, 'changeEvent', 'Change Event')}
            </SatinButton>
            <SatinButton
              variant="primary"
              type="submit"
              disabled={submitting || !playerName.trim()}
              className="flex-1 min-h-[48px] py-3 rounded-xl text-base font-bold text-white disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              {t(safeLocale, 'confirmKioskRegistration', 'Confirm Kiosk Registration')}
            </SatinButton>
          </div>
        </form>
      )}
    </SatinPanel>
  );
}
