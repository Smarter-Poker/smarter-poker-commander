import { Search, ChevronDown, Users, CheckCircle2, AlertTriangle, Printer, Crown } from 'lucide-react';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import { displayTxNotes } from './cashierUtils';
import { DialogHead, PaymentMethodGrid, CashierPinSubmitButton } from './CashierDialogParts';
import dlg from './CashierDialogs.module.css';

export function CashierMembershipModal({
  selectedPlayer,
  membershipTiers = [],
  selectedTier,
  setSelectedTier,
  memberPayMethod,
  setMemberPayMethod,
  membershipQuote = null,
  membershipQuoteError = '',
  membershipQuoteLoading = false,
  onRetryMembershipQuote,
  membershipPromoInput = '',
  setMembershipPromoInput = () => {},
  membershipPromo = '',
  onApplyMembershipPromo = () => {},
  onClearMembershipPromo = () => {},
  membershipPricingUnavailable,
  pricingLoading,
  recentMembershipTxs = [],
  showRecentMembership,
  setShowRecentMembership,
  formatCurrency,
  onClose,
  onFindPlayer,
  onLoadHistory,
  onRetryPricing,
  onVoidTransaction,
  onPrintNewCard,
  pinSubmitNode,
  pinCached,
  verifiedStaff,
  actionLoading,
  onLockPin,
  onRequestPin,
}) {
  const activeTier = selectedTier ? membershipTiers.find((t) => t.planId === selectedTier) : null;
  const quote = membershipQuote && activeTier && membershipQuote.plan_id === activeTier.planId ? membershipQuote : null;
  const dueAmount = quote ? Number(quote.final_price) : (activeTier?.price || 0);
  const credit = quote ? Number(quote.upgrade_credit || 0) : 0;
  const promoOff = quote ? Number(quote.promo_discount || 0) : 0;
  const promoBlocked = Boolean(membershipPromo) && !quote;
  // A member's price comes from the server quote (credit and promo applied).
  // With no quote there is no price to collect: the list price is not shown as due.
  const quoteMissing = Boolean(activeTier && selectedPlayer?.id && !String(selectedPlayer.id).startsWith('wl-') && !quote);

  return (
    <SatinDialog
      id="cashier-membership"
      onDismiss={onClose}
      disableEscape
      label="Update Membership"
      className={`fixed inset-0 ${dlg.scrim}`}
      sheetClassName={`${dlg.sheet} ${dlg.sheetWide}`}
    >
      <DialogHead title="Update Membership" closeLabel="Close Membership Modal" onClose={onClose} Icon={Crown} art="tool-update-membership.webp" />
      <div className={`${dlg.body} ${dlg.split}`}>
        <div className={`${dlg.stack} ${dlg.splitLead}`}>
          {selectedPlayer ? (
            <SatinPanel depth="inset" className={`${dlg.player} ${dlg.playerWrap}`}>
              <span className={dlg.avatar} aria-hidden="true"><Users className="w-5 h-5" /></span>
              <div className={dlg.playerCopy}>
                <span className={dlg.playerName}>{selectedPlayer.player_name}</span>
                <span className={dlg.playerMeta}>
                  Current: {selectedPlayer.membership_tier ? selectedPlayer.membership_tier.charAt(0).toUpperCase() + selectedPlayer.membership_tier.slice(1) : 'None'}
                </span>
              </div>
              <SatinButton variant="secondary" onClick={onLoadHistory} className={dlg.touch}>
                History
              </SatinButton>
            </SatinPanel>
          ) : (
            <div className={dlg.group}>
              <p className={dlg.alertText}>Select A Player First</p>
              <SatinButton variant="primary" size="lg" onClick={onFindPlayer} className={dlg.block}>
                <Search className="w-4 h-4" aria-hidden="true" /> Scan Or Search For Player
              </SatinButton>
            </div>
          )}

          <div className={dlg.group}>
            <p className={dlg.label}>Select Membership Tier</p>
            <div className={dlg.plans}>
              {membershipTiers.map((t) => {
                const expires = new Date();
                expires.setDate(expires.getDate() + t.duration);
                return (
                  <SatinButton
                    key={t.planId}
                    variant="card"
                    pressed={selectedTier === t.planId}
                    onClick={() => setSelectedTier(t.planId)}
                    className={dlg.plan}
                  >
                    <span className={dlg.planDot} style={{ backgroundColor: t.color }} />
                    <span className={dlg.planCopy}>
                      <span className={dlg.planTop}>
                        <span className={dlg.planName}>{t.label}</span>
                        <span className={dlg.planPrice}>
                          {membershipPricingUnavailable ? 'Unavailable' : (t.price > 0 ? formatCurrency(t.price) : 'Free')}
                        </span>
                      </span>
                      <span className={dlg.planMeta}>Expires {expires.toLocaleDateString()}</span>
                    </span>
                    {selectedTier === t.planId && <CheckCircle2 className={`w-5 h-5 ${dlg.planCheck}`} aria-hidden="true" />}
                  </SatinButton>
                );
              })}
            </div>
          </div>
        </div>

        {activeTier && !membershipPricingUnavailable && selectedPlayer?.id && (
          <div className={dlg.group}>
            <p className={dlg.label}>Promo Code</p>
            <div className={dlg.fieldRow}>
              <SatinInput
                type="text"
                value={membershipPromoInput}
                onChange={(e) => setMembershipPromoInput(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24))}
                onKeyDown={(e) => { if (e.key === 'Enter' && membershipPromoInput) onApplyMembershipPromo(); }}
                placeholder="Enter Code"
                aria-label="Membership Promo Code"
                autoCapitalize="characters"
                className={`${dlg.field} ${dlg.promo}`}
              />
              {membershipPromo ? (
                <SatinButton variant="secondary" onClick={onClearMembershipPromo} className={dlg.touch}>
                  Remove
                </SatinButton>
              ) : (
                <SatinButton variant="primary" onClick={onApplyMembershipPromo} disabled={!membershipPromoInput}
                  className={dlg.touch}>
                  Apply
                </SatinButton>
              )}
            </div>
            {membershipQuoteError && (
              <div role="alert" data-testid="membership-quote-error" className="mt-1.5 flex items-center justify-between gap-2">
                <p className={dlg.alertText}>{membershipQuoteError}</p>
                {quoteMissing && !membershipQuoteLoading && typeof onRetryMembershipQuote === 'function' && (
                  <SatinButton variant="secondary" onClick={onRetryMembershipQuote} className="min-h-[44px] px-4 text-xs font-bold shrink-0">
                    Retry
                  </SatinButton>
                )}
              </div>
            )}
          </div>
        )}

        {activeTier && !membershipPricingUnavailable && (dueAmount > 0 || credit > 0 || promoOff > 0) && (
          <SatinPanel depth="inset" data-testid="membership-price-breakdown" className={dlg.total}>
            {(credit > 0 || promoOff > 0) && (
              <div className={dlg.totalLine}>
                <span>{activeTier.label}</span>
                <span>{formatCurrency(Number(quote?.list_price ?? activeTier.price))}</span>
              </div>
            )}
            {credit > 0 && (
              <div className={`${dlg.totalLine} ${dlg.totalLineStrong}`}>
                <span>Unused Time Credit</span>
                <span>-{formatCurrency(credit)}</span>
              </div>
            )}
            {promoOff > 0 && (
              <div className={`${dlg.totalLine} ${dlg.totalLineStrong}`}>
                <span>{quote?.promo_label || `Promo ${quote?.promo_code}`}</span>
                <span>-{formatCurrency(promoOff)}</span>
              </div>
            )}
            <div className={dlg.totalDue}>
              <span>Total Due</span>
              <span className={dlg.totalAmount}>{membershipQuoteLoading ? '...' : (quoteMissing ? 'Unavailable' : formatCurrency(dueAmount))}</span>
            </div>
            {quote?.expires_at && (
              <div className={dlg.totalFoot}>
                <span>{quote.kind === 'renewal' ? 'Early Renewal, New Expiry' : 'New Expiry'}</span>
                <span>{new Date(quote.expires_at).toLocaleDateString()}</span>
              </div>
            )}
          </SatinPanel>
        )}

        <div className={dlg.group}>
          <p className={dlg.label}>Payment Method</p>
          <PaymentMethodGrid value={memberPayMethod} onChange={setMemberPayMethod} />
        </div>

        {membershipPricingUnavailable && (
          <div className={`${dlg.notice} ${dlg.noticeDanger} ${dlg.noticeRow} ${dlg.noticeBetween}`}>
            <div className={dlg.noticeRow}>
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className={dlg.noticeDangerText}>Pricing Unavailable, Manager Sign-In Required</span>
            </div>
            <SatinButton
              variant="primary"
              onClick={onRetryPricing}
              disabled={pricingLoading}
              className={dlg.touch}
            >
              Retry
            </SatinButton>
          </div>
        )}

        {pinSubmitNode || (
          <CashierPinSubmitButton
            action="membership"
            color="#0C55C0"
            label={
              membershipPricingUnavailable
                ? 'Pricing Unavailable'
                : quoteMissing
                  ? (membershipQuoteLoading ? 'Checking Price...' : 'Price Unavailable')
                  : `Collect ${formatCurrency(dueAmount)} - ${activeTier?.label || '...'}`
            }
            disabled={membershipPricingUnavailable || !selectedTier || !selectedPlayer?.id || membershipQuoteLoading || promoBlocked || quoteMissing}
            pinCached={pinCached}
            verifiedStaff={verifiedStaff}
            actionLoading={actionLoading}
            onLockPin={onLockPin}
            onRequestPin={onRequestPin}
          />
        )}

        {recentMembershipTxs.length > 0 && (
          <div className={`${dlg.group} ${dlg.splitFull}`}>
            <SatinButton
              variant="ghost"
              onClick={() => setShowRecentMembership(!showRecentMembership)}
              className={`${dlg.disclosure} ${showRecentMembership ? dlg.disclosureOpen : ''}`}
            >
              <span>Recent Membership Sales (Void If Mistake)</span>
              <ChevronDown className="w-4 h-4" aria-hidden="true" />
            </SatinButton>
            {showRecentMembership && (
              <div className={dlg.list}>
                {recentMembershipTxs.slice(0, 5).map((tx) => (
                  <SatinPanel key={tx.id} depth="row" className={dlg.row}>
                    <div className={dlg.rowCopy}>
                      <p className={dlg.rowTitle}>{tx.player_name}</p>
                      <p className={dlg.rowMeta}>
                        {displayTxNotes(tx.notes)} • {formatCurrency(parseFloat(tx.amount) || 0)} • {new Date(tx.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </p>
                    </div>
                    <SatinButton
                      variant="danger"
                      onClick={() => onVoidTransaction(tx.id, 'membership', {
                        member_id: tx.member_id, session_id: tx.session_id, prepaid_receipt_id: tx.prepaid_receipt_id,
                        player_name: tx.player_name,
                        amount: parseFloat(tx.amount) || 0,
                        payment_method: tx.payment_method,
                        notes: tx.notes,
                        created_at: tx.created_at,
                      })}
                      className={dlg.touch}
                    >
                      VOID
                    </SatinButton>
                  </SatinPanel>
                ))}
              </div>
            )}
          </div>
        )}

        <div className={`${dlg.footRow} ${dlg.splitFull}`}>
          <SatinButton
            onClick={onPrintNewCard}
            variant="secondary"
            size="lg"
            className={`cmd-print-card ${dlg.footKey}`}
          >
            <Printer size={20} aria-hidden="true" /> Print New Card
          </SatinButton>
        </div>
      </div>
    </SatinDialog>
  );
}

export default CashierMembershipModal;
