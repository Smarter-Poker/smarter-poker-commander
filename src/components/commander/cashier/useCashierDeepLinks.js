/**
 * Cashier URL deep-link and venue-capability cleanup effects:
 * - Clears club-only modals and pending targets when a venue does not use paid time/memberships
 * - Resolves ?action=addtime|buy_time|membership|cashout|register_tournament&member_id=UUID
 * - Auto-opens Satellite Voucher redemption when routed via ?voucher=<token>
 */
import { useEffect } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { withoutClubOnlyTarget } from '../../../lib/commander/cashierFlow';
import { parseCashierDeepLink } from '../../../lib/commander/cashierFlowDeferred';
import { extractErrorMessage } from './cashierPageBasics';

export function useCashierDeepLinks({
  router,
  venueId,
  venueConfiguration,
  pricingLoading,
  showClubFeatures,
  pendingAction,
  setPendingAction,
  setPinStep,
  setShowAddTime,
  setShowMembership,
  setSelectedTime,
  setSelectedTier,
  pendingModalRef,
  setSelectedPlayer,
  openCashierFlow,
  setMessage,
  setPendingVoucherToken,
  setSeatOrTournMode,
}) {
  useEffect(() => {
    if (showClubFeatures) return;
    setShowAddTime(false);
    setShowMembership(false);
    setSelectedTime(null);
    setSelectedTier(null);
    pendingModalRef.current = withoutClubOnlyTarget(pendingModalRef.current);
    if (['addtime', 'membership'].includes(pendingAction)) {
      setPendingAction(null);
      setPinStep(false);
    }
  }, [showClubFeatures, pendingAction, pendingModalRef, setPendingAction, setPinStep, setSelectedTier, setSelectedTime, setShowAddTime, setShowMembership]);

  // URL param handler (?action=addtime|buy_time|membership|cashout|register_tournament&member_id=UUID).
  // The link carries the member id only, never a name (browser history, server logs).
  useEffect(() => {
    if (!router.isReady || !venueId) return undefined;
    // A link that names only the member (global search "Cashier") selects that player and opens nothing.
    const intent = parseCashierDeepLink(router.query);
    if (!intent) return undefined;
    const resolvedMemberId = intent.memberId;
    const needsClub = intent.needsClubFeatures;
    if (needsClub && (!venueConfiguration || venueConfiguration.venueId !== venueId || pricingLoading)) return undefined;
    if (needsClub && !showClubFeatures) {
      router.replace('/commander/cashier', undefined, { shallow: true });
      return undefined;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await commanderFetch(
          `/api/commander/members/${encodeURIComponent(resolvedMemberId)}?venue_id=${venueId}`,
          {}
        );
        const json = await readJson(res);
        if (!cancelled && !apiFailed(res, json)) {
          const payload = apiData(json);
          const m = payload.member || payload;
          if (m?.id) {
            const name = `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Member';
            setSelectedPlayer({
              id: m.id,
              member_id: m.id,
              player_name: name,
              user_id: m.user_id || null,
              qr_code: m.qr_code || null,
              membership_tier: m.membership_tier,
              membership_status: m.membership_status,
              membership_expires: m.membership_expires,
              time_balance_minutes: m.time_balance_minutes || 0,
              comp_balance: m.comp_balance || 0,
              comp_lifetime_earned: m.comp_lifetime_earned || 0,
              member_number: m.member_number,
              phone: m.phone,
              id_expiry: m.id_expiry || null,
              ...(typeof m.id_expired === 'boolean' ? { id_expired: m.id_expired } : {}),
            });
            if (intent.flow === 'addtime') setSelectedTime(null);
            if (intent.flow) openCashierFlow(intent.flow);
          } else {
            setMessage({ type: 'error', text: 'Could Not Load That Member. Find The Player Here.' });
          }
        } else if (!cancelled) {
          setMessage({ type: 'error', text: extractErrorMessage(json, 'Could Not Load That Member. Find The Player Here.') });
        }
      } catch (err) {
        console.warn('[Cashier] Auto-load member error:', err);
        if (!cancelled) setMessage({ type: 'error', text: 'Could Not Load That Member. Find The Player Here.' });
      }
      if (!cancelled) {
        router.replace('/commander/cashier', undefined, { shallow: true });
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [router.isReady, venueId, router.query.action, router.query.member_id, router.query.memberId, venueConfiguration, pricingLoading, showClubFeatures]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-open Satellite Voucher redemption when routed via ?voucher=<token>
  useEffect(() => {
    if (!router.isReady || !venueId) return;
    const qVoucher = typeof router.query?.voucher === 'string' ? router.query.voucher.trim() : '';
    if (!qVoucher) return;
    setPendingVoucherToken(qVoucher);
    setSeatOrTournMode('register_tournament');
    router.replace('/commander/cashier', undefined, { shallow: true }).catch(() => {});
  }, [router.isReady, router.query?.voucher, venueId, router, setPendingVoucherToken, setSeatOrTournMode]);
}
