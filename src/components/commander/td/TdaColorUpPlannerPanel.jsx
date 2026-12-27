/**
 * TDA Rule 55 Automated Color-Up / Chip-Race Planner & Vault Swap Worksheet Panel
 * Phase 3 Wave 2 - Item #13
 *
 * Expandable SatinPanel mounted via `next/dynamic(..., { ssr: false })` on TD Clock.
 * Computes exact TDA Rule 55 whole multiples, odd-chip race cards, max-1-chip-per-player
 * race wins, and vault replacement chip totals across active tournament tables.
 */
import { useState } from 'react';
import { Coins, ChevronDown, ChevronUp, RefreshCw, CheckCircle2 } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

const DENOM_PAIRS = [
  { retiring: 25, replacement: 100, label: 'T25 -> T100' },
  { retiring: 100, replacement: 500, label: 'T100 -> T500' },
  { retiring: 500, replacement: 1000, label: 'T500 -> T1,000' },
  { retiring: 1000, replacement: 5000, label: 'T1,000 -> T5,000' },
  { retiring: 5000, replacement: 25000, label: 'T5,000 -> T25,000' },
];

export default function TdaColorUpPlannerPanel({ tournamentId, onNotify }) {
  const [expanded, setExpanded] = useState(false);
  const [pairIdx, setPairIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const [worksheet, setWorksheet] = useState(null);
  const [loggedAt, setLoggedAt] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  const selectedPair = DENOM_PAIRS[pairIdx] || DENOM_PAIRS[0];

  const report = (type, text) => {
    if (typeof onNotify === 'function') onNotify({ type, text });
  };

  const fetchPlan = async (persistLog = false) => {
    if (!tournamentId || busy) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const url = `/api/commander/tournaments/${encodeURIComponent(tournamentId)}/color-up-plan${
        persistLog
          ? ''
          : `?retiring_denom=${selectedPair.retiring}&replacement_denom=${selectedPair.replacement}`
      }`;
      const res = await commanderFetch(
        url,
        persistLog
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                retiring_denom: selectedPair.retiring,
                replacement_denom: selectedPair.replacement,
              }),
            }
          : {},
      );
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = json?.error?.message || json?.error || 'Could Not Compute TDA Rule 55 Worksheet';
        setErrorMsg(msg);
        report('error', msg);
        return;
      }
      const d = asObject(apiData(json));
      setWorksheet(asObject(d.worksheet));
      if (d.logged_at) {
        setLoggedAt(d.logged_at);
        report('success', 'TDA Rule 55 Vault Swap Worksheet Logged');
      }
    } catch {
      setErrorMsg('Network Error Computing Color-Up Plan');
    } finally {
      setBusy(false);
    }
  };

  const totals = asObject(worksheet?.totals);
  const tables = asArray(worksheet?.tables);

  return (
    <SatinPanel
      depth="raised"
      data-testid="tda-rule55-color-up-planner-panel"
      className="w-full max-w-lg mb-4 rounded-xl p-3.5 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-[#1054AE]/20 border border-[#1E3A5F] flex items-center justify-center shrink-0">
            <Coins className="w-4 h-4 text-[#F2F7FF]" />
          </div>
          <div>
            <div className="text-xs font-bold text-[#F2F7FF]">TDA Rule 55 Color-Up &amp; Vault Swap Planner</div>
            <div className="text-[11px] text-[#9FB3C8]">
              Whole-Barrel Exchange, Odd-Chip Race Cards (Max 1 Chip Win), And Exact Vault Chip Count.
            </div>
          </div>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => {
            const next = !expanded;
            setExpanded(next);
            if (next && !worksheet) fetchPlan(false);
          }}
          aria-expanded={expanded}
          className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
        >
          {expanded ? 'Hide Planner' : 'Rule 55 Worksheet'}
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </SatinButton>
      </div>

      {expanded && (
        <div className="pt-3 border-t border-[#1E3A5F] space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={pairIdx}
              onChange={(e) => {
                setPairIdx(Number(e.target.value));
                setWorksheet(null);
                setLoggedAt(null);
                setErrorMsg('');
              }}
              aria-label="Select Color-Up Denomination Pair"
              className="min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs font-semibold text-[#F2F7FF] flex-1"
            >
              {DENOM_PAIRS.map((p, idx) => (
                <option key={p.label} value={idx}>
                  {p.label}
                </option>
              ))}
            </select>
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => fetchPlan(false)}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
              Compute
            </SatinButton>
            <SatinButton
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={() => fetchPlan(true)}
              className="min-h-[44px] px-3.5 text-xs font-bold flex items-center gap-1.5"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Log Vault Swap
            </SatinButton>
          </div>

          {errorMsg && (
            <div className="px-3 py-2 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs font-semibold text-[#EF4444]">
              {errorMsg}
            </div>
          )}

          {worksheet && (
            <div className="space-y-2.5">
              <SatinPanel depth="inset" className="p-3 grid grid-cols-3 gap-2 text-center">
                <div>
                  <div className="text-[10px] text-[#9FB3C8] uppercase font-bold">Retiring Collected</div>
                  <div className="text-sm font-bold text-[#F2F7FF]">
                    {asNumber(totals.retiring_chips_collected, 0).toLocaleString()} × T{selectedPair.retiring}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[#9FB3C8] uppercase font-bold">Vault Chips Needed</div>
                  <div className="text-sm font-bold text-[#F2F7FF]">
                    {asNumber(totals.vault_replacement_chips_needed, 0).toLocaleString()} × T{selectedPair.replacement}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[#9FB3C8] uppercase font-bold">Odd Race Chips</div>
                  <div className="text-sm font-bold text-[#F2F7FF]">
                    {asNumber(totals.race_chips_awarded, 0)} (Max 1/Seat)
                  </div>
                </div>
              </SatinPanel>

              {tables.map((tbl) => {
                const tableSeats = asArray(tbl.seats);
                return (
                  <SatinPanel key={tbl.table_number} depth="inset" className="p-2.5 space-y-2">
                    <div className="flex items-center justify-between text-xs font-bold text-[#F2F7FF]">
                      <span>Table {tbl.table_number}</span>
                      <span>
                        Pull {tbl.vault_replacement_chips_needed} × T{tbl.replacement_denom} From Vault
                      </span>
                    </div>
                    <div className="text-[11px] text-[#9FB3C8]">
                      Whole Exchange: {tbl.whole_replacement_chips} · Race Chips: {tbl.race_chips_awarded} · Collected: {tbl.retiring_chips_collected} × T{tbl.retiring_denom}
                    </div>
                    {tableSeats.length > 0 && (
                      <div className="space-y-1 pt-1 border-t border-[#1E3A5F]/60">
                        {tableSeats.map((seat) => {
                          const cards = asArray(seat.race_cards);
                          const wonOddChip = asNumber(seat.odd_chip_won, 0) > 0;
                          const elimProtected = asNumber(seat.elimination_protected_chip, 0) > 0;
                          return (
                            <div
                              key={`t${tbl.table_number}-s${seat.seat_number}`}
                              data-testid={`rule55-seat-t${tbl.table_number}-s${seat.seat_number}`}
                              className="px-2 py-1.5 rounded bg-[#040D18] border border-[#1E3A5F] flex flex-wrap items-center justify-between gap-2 text-[11px]"
                            >
                              <span className="font-semibold text-[#F2F7FF]">
                                Seat {seat.seat_number} · {seat.player_name || `Seat ${seat.seat_number}`}
                              </span>
                              <span className="text-[#BDD0E2]">
                                {cards.length > 0
                                  ? `Cards: ${cards.join(', ')}${seat.highest_card ? ` (High: ${seat.highest_card})` : ''}`
                                  : 'No Odd Chips'}
                                {wonOddChip ? ' · +1 Odd Race Chip Won' : ''}
                                {elimProtected ? ' · +1 Elimination-Protected Chip' : ''}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </SatinPanel>
                );
              })}

              {loggedAt && (
                <div className="text-[11px] text-[#BDD0E2]">
                  Logged To Tournament Audit Snapshot At {new Date(loggedAt).toLocaleTimeString()}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </SatinPanel>
  );
}
