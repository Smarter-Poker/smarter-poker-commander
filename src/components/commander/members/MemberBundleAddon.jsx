/**
 * Optional bundle on the Add Member payment step (2026-12-13):
 * "Membership + First Seat Time" or "Membership + Open Tournament Entry".
 * One payment, one PIN, one combined receipt. Prices come from the same
 * sources the Cashier sells from (Time Billing settings, open tournaments);
 * the database re-checks both when the sale is posted.
 */
import { useEffect, useState } from 'react';
import { Clock, Trophy, CreditCard, Loader2, RefreshCw } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, extractErrorMessage } from '../../../lib/commander/apiShape';
import { bundleSeatTimeOptions, bundleOpenTournaments, tournamentBuyInTotal } from '../../../lib/commander/memberBundle';
import { OPEN_REG_QUERY, sortOpenTournaments } from '../cashier/cashierRegistrationRules';
import { splitTournamentsByStaleness } from '../../../lib/commander/cashierDialogRules';
import { SatinButton } from '../shared/Satin';

function money(n) {
  const v = Number(n);
  return Number.isFinite(v) ? `$${v.toFixed(2)}` : '$0.00';
}

function startLabel(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}

const MODES = [
  { id: 'none', label: 'Membership Only', icon: CreditCard },
  { id: 'seat_time', label: 'Membership + First Seat Time', icon: Clock },
  { id: 'tournament', label: 'Membership + Open Tournament Entry', icon: Trophy },
];

export default function MemberBundleAddon({ venueId, value, onChange, disabled = false }) {
  const mode = value?.kind || 'none';
  const [pendingMode, setPendingMode] = useState(mode);
  const [seatOptions, setSeatOptions] = useState(null);
  const [tournaments, setTournaments] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => { setPendingMode(value?.kind || 'none'); }, [value?.kind]);

  useEffect(() => {
    if (!venueId || pendingMode === 'none') return undefined;
    if (pendingMode === 'seat_time' && seatOptions && !reloadNonce) return undefined;
    if (pendingMode === 'tournament' && tournaments && !reloadNonce) return undefined;
    let active = true;
    setLoading(true);
    setLoadError('');
    const url = pendingMode === 'seat_time'
      ? '/api/commander/settings'
      : `/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}&${OPEN_REG_QUERY}`;
    commanderFetch(url, {})
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (!active) return;
        if (!res.ok || !json || json.success === false) {
          setLoadError(extractErrorMessage(json, pendingMode === 'seat_time' ? 'Could Not Load Seat Time Pricing' : 'Could Not Load Tournaments'));
          return;
        }
        const data = apiData(json);
        if (pendingMode === 'seat_time') {
          setSeatOptions(bundleSeatTimeOptions({ rate: data.time_billing_rate, packages: data.bulk_time_packages }));
        } else {
          const list = asArray(data.tournaments).length > 0 ? asArray(data.tournaments) : asArray(json.data);
          const split = splitTournamentsByStaleness(sortOpenTournaments(bundleOpenTournaments(list)));
          setTournaments([...split.open, ...split.stale]);
        }
      })
      .catch(() => { if (active) setLoadError('Could Not Reach The Server'); })
      .finally(() => { if (active) { setLoading(false); setReloadNonce(0); } });
    return () => { active = false; };
  }, [venueId, pendingMode, seatOptions, tournaments, reloadNonce]);

  const pickMode = (id) => {
    setPendingMode(id);
    if (id === 'none' || (value && value.kind !== id)) onChange(null);
  };

  const options = pendingMode === 'seat_time' ? (seatOptions || []) : (tournaments || []);

  return (
    <div data-testid="member-bundle-addon" className="space-y-2 pt-1">
      <p className="text-xs text-[#BDD0E2]">Add To This Payment (Optional)</p>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
        {MODES.map(({ id, label, icon: Icon }) => (
          <SatinButton
            key={id}
            type="button"
            size="sm"
            variant={pendingMode === id ? 'primary' : 'secondary'}
            disabled={disabled}
            data-testid={`bundle-mode-${id}`}
            onClick={() => pickMode(id)}
            className="py-2 text-[11px] justify-center"
          >
            <Icon className="w-3.5 h-3.5" /> {label}
          </SatinButton>
        ))}
      </div>

      {pendingMode !== 'none' && loading && (
        <p className="text-[11px] text-[#BDD0E2] flex items-center gap-1.5">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading Prices
        </p>
      )}
      {pendingMode !== 'none' && !loading && loadError && (
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] text-[#FCA5A5]">{loadError}</p>
          <SatinButton type="button" size="sm" variant="secondary" onClick={() => setReloadNonce((n) => n + 1)} className="px-2 py-1 text-[11px]">
            <RefreshCw className="w-3 h-3" /> Retry
          </SatinButton>
        </div>
      )}
      {pendingMode !== 'none' && !loading && !loadError && options.length === 0 && (
        <p className="text-[11px] text-[#BDD0E2]">
          {pendingMode === 'seat_time' ? 'No Seat Time Pricing Is Set Up. Configure Time Billing In Settings.' : 'No Tournaments Are Open For Registration.'}
        </p>
      )}
      {pendingMode === 'seat_time' && !loading && options.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
          {options.map((opt) => {
            const selected = value?.kind === 'seat_time' && value.minutes === opt.minutes && value.price === opt.price;
            return (
              <SatinButton
                key={opt.key}
                type="button"
                size="sm"
                variant={selected ? 'primary' : 'secondary'}
                disabled={disabled}
                data-testid={`bundle-seat-${opt.key}`}
                onClick={() => onChange({ kind: 'seat_time', minutes: opt.minutes, price: opt.price, label: opt.label })}
                className="py-2 text-[11px] justify-between"
              >
                <span>{opt.label}</span><span className="font-bold">{money(opt.price)}</span>
              </SatinButton>
            );
          })}
        </div>
      )}
      {pendingMode === 'tournament' && !loading && options.length > 0 && (
        <div className="space-y-1.5 max-h-48 overflow-y-auto">
          {options.map((t) => {
            const price = tournamentBuyInTotal(t);
            const selected = value?.kind === 'tournament' && value.tournament_id === t.id;
            return (
              <SatinButton
                key={t.id}
                type="button"
                size="sm"
                variant={selected ? 'primary' : 'secondary'}
                disabled={disabled}
                data-testid={`bundle-tournament-${t.id}`}
                onClick={() => onChange({ kind: 'tournament', tournament_id: t.id, price, label: t.name || 'Tournament', tournament: t })}
                className="w-full py-2 text-[11px] justify-between"
              >
                <span className="truncate text-left">{t.name || 'Tournament'}{startLabel(t.scheduled_start) ? ` - ${startLabel(t.scheduled_start)}` : ''}</span>
                <span className="font-bold flex-shrink-0">{money(price)}</span>
              </SatinButton>
            );
          })}
        </div>
      )}
      {value && (
        <p className="text-[11px] text-[#F2F7FF]" data-testid="bundle-addon-line">
          {value.kind === 'seat_time' ? 'Seat Time' : 'Tournament Entry'}: {value.label} ({money(value.price)}) Is Added To This Payment.
        </p>
      )}
    </div>
  );
}

/** Completion-screen lines for a bundle sale. */
export function MemberBundleSummary({ bundle }) {
  if (!bundle) return null;
  const seat = bundle.seat_assignment;
  return (
    <div className="pt-1.5 border-t border-[#445E77]/50 space-y-1" data-testid="member-bundle-summary">
      <div className="flex items-center justify-between text-[#BDD0E2]">
        <span>Membership</span>
        <span className="font-semibold text-[#F2F7FF]">{money(bundle.membership_amount)}</span>
      </div>
      <div className="flex items-center justify-between text-[#BDD0E2]">
        <span>{bundle.kind === 'seat_time' ? 'Seat Time' : 'Tournament Entry'}</span>
        <span className="font-semibold text-[#F2F7FF]">{money(bundle.amount)}</span>
      </div>
      {bundle.kind === 'seat_time' && Number.isFinite(Number(bundle.balance_minutes)) && bundle.balance_minutes !== null && (
        <p className="text-[11px] text-[#BDD0E2]">Card Time Balance: {Math.floor(bundle.balance_minutes / 60)}h {bundle.balance_minutes % 60}m</p>
      )}
      {bundle.kind === 'tournament' && (
        <p className="text-[11px] text-[#BDD0E2]">
          {bundle.tournament?.name || 'Tournament'}: {seat?.table_number && seat?.seat_number ? `Table ${seat.table_number}, Seat ${seat.seat_number}` : (bundle.is_alternate ? 'Alternates List' : 'Registered')}
          {bundle.ticketPrinted ? ' - Entry Ticket Printed' : ''}
        </p>
      )}
      {bundle.warning && <p className="text-[11px] text-[#FCA5A5]">{bundle.warning}</p>}
    </div>
  );
}
