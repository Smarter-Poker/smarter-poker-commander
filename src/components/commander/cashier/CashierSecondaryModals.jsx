import dynamic from 'next/dynamic';
import { Lock, Loader2, Delete, Search, CheckCircle2, ChevronRight } from 'lucide-react';
import { useConfirmationClub } from '../../../lib/commander/clubConfirmation';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import { resolveTxType } from './cashierUtils';
import { cageOffline, OFFLINE_CAGE_TEXT } from '../../../lib/commander/cageFetch';
import { PIN_PAD_KEYS } from '../../../lib/commander/usePinPadKeys';
import { DialogHead, CashierPinSubmitButton } from './CashierDialogParts';
import { JAQK_SAMPLE_PLAYER_CARDS, isClubJaqkDemoBrowserSession } from '../../../lib/commander/clubJaqkDemoSession';
import { CashierTransactionLogPanel } from './CashierTransactionLogPanel';
import { CashierAddTimeModal } from './CashierAddTimeModal';
import { CashierBuyInModal } from './CashierBuyInModal';
import { CashierMembershipModal } from './CashierMembershipModal';
import dlg from './CashierDialogs.module.css';

// Named exports preserved for direct unit test imports; pages/commander/cashier.js
// lazy-loads individual dialog chunks via next/dynamic({ ssr: false }).
export {
  CashierPinSubmitButton,
  CashierTransactionLogPanel,
  CashierAddTimeModal,
  CashierBuyInModal,
  CashierMembershipModal,
};

const LazyTransactionLogPanel = dynamic(() => import('./CashierTransactionLogPanel'), { ssr: false });
const LazyBuyInModal = dynamic(() => import('./CashierBuyInModal'), { ssr: false });
const LazyAddTimeModal = dynamic(() => import('./CashierAddTimeModal'), { ssr: false });
const LazyMembershipModal = dynamic(() => import('./CashierMembershipModal'), { ssr: false });

export function CashierSuccessOverlay({ successOverlay }) {
  if (!successOverlay) return null;
  return (
    <div className={`cmd-satin-scrim fixed inset-0 z-[99999] ${dlg.scrim} ${dlg.scrimKeypad}`} style={{ animation: 'fadeIn 0.2s ease-out' }}>
      <div className={`cmd-satin-sheet ${dlg.sheet} ${dlg.sheetNarrow}`} style={{ animation: 'scaleIn 0.3s ease-out' }}>
        <div className={dlg.success}>
          <div className={dlg.successIcon}>
            <CheckCircle2 className="w-12 h-12" aria-hidden="true" />
          </div>
          <h2 className={dlg.successTitle}>{successOverlay.title}</h2>
          <p className={dlg.successAmount}>{successOverlay.amount}</p>
          <p className={dlg.successDetail}>{successOverlay.detail}</p>
          {successOverlay.balance && (
            <SatinPanel as="p" depth="row" className={dlg.successBalance}>
              {successOverlay.balance}
            </SatinPanel>
          )}
        </div>
      </div>
    </div>
  );
}

export function CashierPinKeypad({ pinDigits, pinError, pinVerifying, onDigit, onDelete, onSubmit, onClose, color = '#0C55C0' }) {
  const club = useConfirmationClub();
  const offline = cageOffline();
  const canSubmit = !offline && !pinVerifying && pinDigits.length === 4 && Boolean(color);
  return (
    <SatinDialog
      id="cashier-pin-keypad"
      onDismiss={onClose}
      disableEscape
      focusSheet
      label="Enter Employee PIN"
      className={`fixed inset-0 ${dlg.scrim} ${dlg.scrimKeypad}`}
      sheetClassName={`${dlg.sheet} ${dlg.sheetNarrow} ${dlg.sheetKeypad}`}
    >
      <div className={dlg.body}>
        <div className={dlg.pinHead}>
          <span className={dlg.pinTitle}>
            <Lock className="w-5 h-5" aria-hidden="true" />
            <span>Enter Employee PIN</span>
          </span><span className={`normal-case ${dlg.pinClub}`}>{club.name}</span>
        </div>
        <div className={dlg.pinDots}>
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className={`${dlg.pinDot} ${i < pinDigits.length ? dlg.pinDotOn : ''}`}
            />
          ))}
        </div>
        {offline && <p role="alert" className={`${dlg.alertText} ${dlg.hintCenter}`}>{OFFLINE_CAGE_TEXT}</p>}
        {pinError && !offline && <p role="alert" className={`${dlg.alertText} ${dlg.hintCenter}`}>{pinError}</p>}
        {pinVerifying ? (
          <div className={dlg.status}>
            <Loader2 className="w-6 h-6 animate-spin" aria-hidden="true" />
          </div>
        ) : (
          <>
            <div className={dlg.pinPad}>
              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
                <SatinButton
                  key={d}
                  {...PIN_PAD_KEYS}
                  variant="secondary"
                  size="lg"
                  disabled={pinVerifying || pinDigits.length >= 4}
                  onClick={() => onDigit(String(d))}
                  className={dlg.pinKey}
                >
                  {d}
                </SatinButton>
              ))}
              <SatinButton
                variant="ghost"
                size="lg"
                onClick={onClose}
                className={`${dlg.pinKey} ${dlg.pinKeyText}`}
              >
                Cancel
              </SatinButton>
              <SatinButton
                {...PIN_PAD_KEYS}
                variant="secondary"
                size="lg"
                disabled={pinVerifying || pinDigits.length >= 4}
                onClick={() => onDigit('0')}
                className={dlg.pinKey}
              >
                0
              </SatinButton>
              <SatinButton
                variant="ghost"
                size="lg"
                {...PIN_PAD_KEYS}
                aria-label="Delete Digit"
                onClick={onDelete}
                className={dlg.pinKey}
              >
                <Delete className="w-6 h-6" aria-hidden="true" />
              </SatinButton>
            </div>
            <SatinButton
              variant="primary"
              size="lg"
              onClick={() => onSubmit?.()}
              disabled={!canSubmit}
              className={dlg.submit}
            >
              Confirm PIN
            </SatinButton>
          </>
        )}
      </div>
    </SatinDialog>
  );
}

export function CashierPlayerSearchModal({
  showClubFeatures = true,
  searchQuery,
  setSearchQuery,
  searchResults,
  searchLoading,
  searchLoadedOnce,
  searchError = false,
  onRetrySearch,
  onClose,
  onScanResult,
  onSelectMember,
}) {
  return (
    <SatinDialog
      id="cashier-player-search"
      onDismiss={onClose}
      disableEscape
      label="Find Player"
      className={`fixed inset-0 ${dlg.scrim} ${dlg.scrimCover}`}
      sheetClassName={`${dlg.sheet} ${dlg.sheetMedium}`}
    >
      <DialogHead title="Find Player" closeLabel="Close Find Player" onClose={onClose} Icon={Search} art="scan-player-card.webp" />
      <div className={dlg.body}>
        <div className={dlg.fieldIcon}>
          <Search className="w-5 h-5" aria-hidden="true" />
          <SatinInput
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              const trimmed = (e.currentTarget?.value ?? searchQuery).trim();
              const upper = trimmed.toUpperCase();
              const looksLikeCardScan =
                upper.startsWith('CMDV2.') ||
                upper.startsWith('CMD-') ||
                upper.startsWith('STAFF-') ||
                upper.startsWith('MBR-') ||
                upper.startsWith('SP-') ||
                trimmed.includes('/check-in/') ||
                /[?&](?:code|qr_code|member_number)=/i.test(trimmed) ||
                (/^[A-Za-z0-9_-]{4,48}$/.test(trimmed) && /\d/.test(trimmed) && trimmed.includes('-'));
              if (e.key === 'Enter' && looksLikeCardScan) {
                e.preventDefault();
                onScanResult(trimmed);
              }
            }}
            placeholder="Search By Name, Phone, Or Scan QR..."
            aria-label="Search By Name Or Phone"
            autoFocus
            className={`${dlg.field} ${dlg.fieldLarge}`}
          />
          {searchLoading && (
            <Loader2 className={`w-4 h-4 animate-spin ${dlg.fieldBusy}`} aria-hidden="true" />
          )}
        </div>

        {typeof window !== 'undefined' && isClubJaqkDemoBrowserSession() && (
          <div data-testid="jaqk-sample-card-picker-cashier-search" className="rounded-xl border border-slate-700/70 bg-slate-900/60 p-2.5 space-y-1.5">
            <p className="text-[11px] font-bold text-slate-300">1-Tap Sample Player Card (Simulates Scanner):</p>
            <div className="flex flex-wrap gap-2">
              {JAQK_SAMPLE_PLAYER_CARDS.map((card) => (
                <SatinButton
                  key={card.code}
                  variant="secondary"
                  size="sm"
                  onClick={() => onScanResult(card.code)}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  {card.label} ({card.cardNumber})
                </SatinButton>
              ))}
            </div>
          </div>
        )}

        {searchResults.length > 0 && (
          <div className={dlg.list}>
            {searchResults.map((m) => {
              const name = m.name || `${m.first_name || ''} ${m.last_name || ''}`.trim();
              return (
                <SatinButton
                  key={m.id}
                  variant="card"
                  onClick={() => onSelectMember(m)}
                  className={dlg.result}
                >
                  <span className={dlg.avatar}>
                    <span>
                      {(name[0] || '?').toUpperCase()}
                    </span>
                  </span>
                  <span className={dlg.rowCopy}>
                    <span className={dlg.playerName}>{name || 'Unknown'}</span>
                    <span className={dlg.playerMeta}>
                      {m._is_staff && (
                        <span className={dlg.strong}>
                          {(m._staff_role || 'Staff').toUpperCase()} •{' '}
                        </span>
                      )}
                      {m.member_number && `Card #${m.member_number} • `}{m.phone || 'No Phone'}
                      {showClubFeatures && m.membership_tier && ` • ${m.membership_tier.charAt(0).toUpperCase() + m.membership_tier.slice(1)} Member`}
                    </span>
                  </span>
                  <ChevronRight className={`w-5 h-5 ${dlg.resultChevron}`} aria-hidden="true" />
                </SatinButton>
              );
            })}
          </div>
        )}

        {searchError && !searchLoading && (
          <SatinPanel depth="inset" role="alert" data-testid="cashier-player-search-error" className={dlg.empty}>
            <p className={dlg.alertText}>Could Not Search Players</p>
            <SatinButton variant="secondary" onClick={onRetrySearch} className="min-h-[44px] px-4 text-xs font-bold">
              Retry
            </SatinButton>
          </SatinPanel>
        )}

        {!searchError && searchQuery.length >= 2 && searchResults.length === 0 && !searchLoading && (
          <SatinPanel depth="inset" className={dlg.empty}>
            <p>No Players Found For &quot;{searchQuery}&quot;</p>
          </SatinPanel>
        )}

        {!searchError && searchResults.length === 0 && !searchQuery && !searchLoading && searchLoadedOnce && (
          <SatinPanel depth="inset" className={dlg.empty}>
            <p>No Recent Members Found</p>
          </SatinPanel>
        )}

        {searchResults.length === 0 && !searchQuery && (searchLoading || !searchLoadedOnce) && (
          <div className={`${dlg.status} ${dlg.statusColumn}`}>
            <Loader2 className="w-6 h-6 animate-spin" aria-hidden="true" />
            <p>Loading Members...</p>
          </div>
        )}
      </div>
    </SatinDialog>
  );
}

export default function CashierSecondaryModals(props) {
  if (props.section === 'log') {
    return (
      <LazyTransactionLogPanel
        venueId={props.venueId} businessDate={props.businessDate}
        transactions={props.transactions} totalCount={props.totalCount}
        onLoadMore={props.onLoadMore} loadingMore={props.loadingMore}
        formatCurrency={props.formatCurrency}
        onPreviewReceipt={props.onPreviewReceipt} onVoidTransaction={props.onVoidTransaction}
      />
    );
  }

  const allTxs = Array.isArray(props.transactions) ? props.transactions : [];
  const recentTimeTxs = props.recentTimeTxs || allTxs.filter(
    (tx) => (resolveTxType(tx) === 'time_purchase' || (tx.notes || '').includes('Time Purchase')) && !tx.voided_at && resolveTxType(tx) !== 'void'
  );
  const recentMembershipTxs = props.recentMembershipTxs || allTxs.filter(
    (tx) => (resolveTxType(tx) === 'membership' || (tx.notes || '').includes('Membership')) && !tx.voided_at && resolveTxType(tx) !== 'void'
  );

  return (
    <>
      {props.showPlayerSearch && (
        <CashierPlayerSearchModal
          showClubFeatures={props.showClubFeatures !== false}
          searchQuery={props.searchQuery} setSearchQuery={props.setSearchQuery}
          searchResults={props.searchResults} searchLoading={props.searchLoading}
          searchLoadedOnce={props.searchLoadedOnce} searchError={props.searchError}
          onRetrySearch={props.onRetrySearch} onClose={props.onClosePlayerSearch}
          onScanResult={props.onScanResult}
          onSelectMember={props.onSelectMember}
        />
      )}
      {props.showBuyIn && (
        <LazyBuyInModal
          venueId={props.venueId} businessDate={props.businessDate}
          selectedPlayer={props.selectedPlayer} activeSession={props.activeSession}
          quickAmounts={props.quickAmounts}
          buyInAmount={props.buyInAmount} setBuyInAmount={props.setBuyInAmount}
          payMethod={props.payMethod} setPayMethod={props.setPayMethod}
          onSplitTenderChange={props.onSplitTenderChange}
          formatCurrency={props.formatCurrency} onClose={props.onCloseBuyIn}
          onFindPlayer={props.onFindPlayerForBuyIn} pinSubmitNode={props.buyInSubmitNode}
          pinCached={props.pinCached} verifiedStaff={props.verifiedStaff}
          actionLoading={props.actionLoading} onLockPin={props.onLockPin} onRequestPin={props.onRequestPin}
        />
      )}
      {props.showClubFeatures !== false && props.showAddTime && (
        <LazyAddTimeModal
          selectedPlayer={props.selectedPlayer} timeOptions={props.timeOptions}
          selectedTime={props.selectedTime} setSelectedTime={props.setSelectedTime}
          timePayMethod={props.timePayMethod} setTimePayMethod={props.setTimePayMethod}
          timePricingUnavailable={props.timePricingUnavailable} pricingLoading={props.pricingLoading}
          recentTimeTxs={recentTimeTxs} showRecentTime={props.showRecentTime}
          setShowRecentTime={props.setShowRecentTime} formatCurrency={props.formatCurrency}
          onClose={props.onCloseAddTime} onFindPlayer={props.onFindPlayerForAddTime}
          onRetryPricing={props.onRetryPricing} onVoidTransaction={props.onVoidTransaction}
          pinCached={props.pinCached} verifiedStaff={props.verifiedStaff}
          actionLoading={props.actionLoading} onLockPin={props.onLockPin} onRequestPin={props.onRequestPin}
          timeRateUnavailableLabel={props.timeRateUnavailableLabel} retryPricingLabel={props.retryPricingLabel}
        />
      )}
      {props.showClubFeatures !== false && props.showMembership && (
        <LazyMembershipModal
          selectedPlayer={props.selectedPlayer} membershipTiers={props.membershipTiers}
          selectedTier={props.selectedTier} setSelectedTier={props.setSelectedTier}
          memberPayMethod={props.memberPayMethod} setMemberPayMethod={props.setMemberPayMethod}
          membershipQuote={props.membershipQuote} membershipQuoteError={props.membershipQuoteError}
          membershipQuoteLoading={props.membershipQuoteLoading} onRetryMembershipQuote={props.onRetryMembershipQuote}
          membershipPromoInput={props.membershipPromoInput} setMembershipPromoInput={props.setMembershipPromoInput}
          membershipPromo={props.membershipPromo} onApplyMembershipPromo={props.onApplyMembershipPromo}
          onClearMembershipPromo={props.onClearMembershipPromo}
          membershipPricingUnavailable={props.membershipPricingUnavailable} pricingLoading={props.pricingLoading}
          recentMembershipTxs={recentMembershipTxs} showRecentMembership={props.showRecentMembership}
          setShowRecentMembership={props.setShowRecentMembership} formatCurrency={props.formatCurrency}
          onClose={props.onCloseMembership} onFindPlayer={props.onFindPlayerForMembership}
          onLoadHistory={props.onLoadHistory} onRetryPricing={props.onRetryPricing}
          onVoidTransaction={props.onVoidTransaction} onPrintNewCard={props.onPrintNewCardFromMembership}
          pinSubmitNode={props.membershipSubmitNode} pinCached={props.pinCached}
          verifiedStaff={props.verifiedStaff} actionLoading={props.actionLoading}
          onLockPin={props.onLockPin} onRequestPin={props.onRequestPin}
        />
      )}
      {props.pinStep && (
        <CashierPinKeypad
          pinDigits={props.pinDigits} pinError={props.pinError} pinVerifying={props.pinVerifying}
          onDigit={props.onPinDigit} onDelete={props.onPinDelete}
          onSubmit={props.onPinSubmit} onClose={props.onClosePin}
        />
      )}
      {props.successOverlay && (
        <CashierSuccessOverlay successOverlay={props.successOverlay} />
      )}
    </>
  );
}
