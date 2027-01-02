/** Find the player by card, name or phone, without leaving the window. */
import { Loader2, Search } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import { classifyHardwareScan } from '../../../lib/commander/hardwareWedge';
import { JAQK_SAMPLE_PLAYER_CARDS, isClubJaqkDemoBrowserSession } from '../../../lib/commander/clubJaqkDemoSession';
import { memberSearchRefusal } from './cashierRegistrationRules';
import dlg from './CashierDialogs.module.css';

export default function CashierPlayerLookup({
  scanInputRef, scanInput, setScanInput, scanningCode, handleManualCodeScan, nameQuery, setNameQuery, nameLoading, nameError, nameResults, nameSearchedFor, resetNameSearch, lookupByCode, handlePickSearchResult, showNameSearch = true,
}) {
  return (
    <div className={dlg.panelStack}>
      <p className={dlg.labelPlain}>
        Scan Card Or Enter Card Number
      </p>
      <form onSubmit={handleManualCodeScan} className={dlg.fieldRow}>
        <SatinInput
          ref={scanInputRef}
          type="text"
          value={scanInput}
          onChange={(e) => setScanInput(e.target.value)}
          placeholder="Scan QR Code Or Card Number..."
          className={dlg.field}
        />
        <SatinButton variant="primary" type="submit" disabled={scanningCode || !scanInput.trim()} className={dlg.touch}>
          {scanningCode ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Lookup'}
        </SatinButton>
      </form>
      {typeof window !== 'undefined' && isClubJaqkDemoBrowserSession() && (
        <div data-testid="jaqk-sample-card-picker-cashier-lookup" className="rounded-xl border border-slate-700/70 bg-slate-900/60 p-2.5 space-y-1.5">
          <p className="text-[11px] font-bold text-slate-300">1-Tap Sample Player Card:</p>
          <div className="flex flex-wrap gap-2">
            {JAQK_SAMPLE_PLAYER_CARDS.slice(0, 2).map((card) => (
              <SatinButton
                key={card.code}
                variant="secondary"
                size="sm"
                onClick={() => lookupByCode(card.code)}
                className="min-h-[44px] px-3 text-xs font-semibold"
              >
                {card.label} ({card.cardNumber})
              </SatinButton>
            ))}
          </div>
        </div>
      )}
      {showNameSearch && <div className={dlg.group} data-testid="cashier-seat-tourn-find-by-name">
        <label htmlFor="cashier-seat-tourn-name-search" className={dlg.labelPlain}>
          Find By Name Or Phone
        </label>
        <div className={dlg.fieldIcon}>
          <Search className="w-4 h-4" aria-hidden="true" />
          <SatinInput
            id="cashier-seat-tourn-name-search"
            data-testid="cashier-seat-tourn-name-search"
            type="search"
            autoComplete="off"
            value={nameQuery}
            onChange={(e) => setNameQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              // A card read that lands in this box is still a card read.
              const typed = (e.currentTarget?.value ?? nameQuery).trim();
              const parsed = classifyHardwareScan(typed);
              if ((parsed.kind === 'member_card' || parsed.kind === 'satellite_voucher') && parsed.code) {
                resetNameSearch();
                lookupByCode(parsed.code);
              }
            }}
            placeholder="Search By Name Or Phone..."
            className={dlg.field}
          />
          {nameLoading && (
            <Loader2 className={`w-4 h-4 animate-spin ${dlg.fieldBusy}`} aria-hidden="true" />
          )}
        </div>
        {nameError && (
          <p role="alert" data-testid="cashier-seat-tourn-name-error" className={dlg.alertText}>{nameError}</p>
        )}
        {nameResults.length > 0 && (
          <ul className={dlg.list} aria-label="Matching Members">
            {nameResults.map((m) => {
              const name = m.name || `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Unknown';
              const refusal = memberSearchRefusal(m);
              return (
                <li key={m.id}>
                  <SatinButton
                    variant="card"
                    disabled={Boolean(refusal)}
                    onClick={() => handlePickSearchResult(m)}
                    data-testid="cashier-seat-tourn-name-result"
                    className={`${dlg.result} ${refusal ? dlg.resultRefused : ''}`}
                  >
                    <span className={dlg.rowCopy}>
                      <span className={dlg.playerName}>{name}</span>
                      <span className={`${dlg.playerMeta} ${dlg.mono}`}>
                        {m.member_number ? `Card #${m.member_number}` : 'No Card Number'}
                      </span>
                    </span>
                    {refusal && (
                      <span className={`${dlg.badge} ${dlg.badgeDanger}`}>
                        {refusal}
                      </span>
                    )}
                  </SatinButton>
                </li>
              );
            })}
          </ul>
        )}
        {!nameLoading && !nameError && nameResults.length === 0 && nameSearchedFor && nameSearchedFor === nameQuery.trim() && (
          <p className={dlg.hint} data-testid="cashier-seat-tourn-name-empty">No Players Found</p>
        )}
      </div>}
    </div>
  );
}
