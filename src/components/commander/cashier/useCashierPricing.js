/** What this venue sells and charges: capability, receipt brand, time rates, membership plans and the co-sign threshold. */
import { useState, useRef, useCallback } from 'react';
import { resolveCashierVenueMode } from '../../../lib/commander/cashierVenueMode';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { readJson, apiFailed, apiData, asArray } from '../../../lib/commander/apiShape';
import { loadCashierUtils, DEFAULT_TIME_DURATIONS } from './cashierPageBasics';

export function useCashierPricing({ venueId, venueName }) {
  const [receiptBrand, setReceiptBrand] = useState(null);
  const [venueConfiguration, setVenueConfiguration] = useState(null);
  const pricingRequestRef = useRef(0);
  const activeVenueRef = useRef(venueId);
  activeVenueRef.current = venueId;
  const venueMode = resolveCashierVenueMode(venueConfiguration?.venueId === venueId ? venueConfiguration.settings : null);
  const showClubFeatures = venueMode.showClubFeatures;
  const receiptOptions = receiptBrand?.venueId === venueId ? receiptBrand : { venueName };

  const [dualCustodyThreshold, setDualCustodyThreshold] = useState(500);
  const [payoutDualCustodyThreshold, setPayoutDualCustodyThreshold] = useState(5000);

  // Dynamic pricing from Time Billing settings & Membership Plans
  const [timeBillingRate, setTimeBillingRate] = useState(0);
  const [bulkTimePackages, setBulkTimePackages] = useState([]);
  const [membershipPlans, setMembershipPlans] = useState([]);
  const [timePricingUnavailable, setTimePricingUnavailable] = useState(false);
  const [membershipPricingUnavailable, setMembershipPricingUnavailable] = useState(false);
  const [pricingLoading, setPricingLoading] = useState(false);

  // Pricing and capability settings come from the active venue, never its subscription plan.
  const loadPricing = useCallback(async () => {
    if (!venueId) return;
    const request = ++pricingRequestRef.current;
    const current = () => request === pricingRequestRef.current && activeVenueRef.current === venueId;
    setPricingLoading(true);
    try {
      const [settingsOutcome, plansOutcome] = await Promise.allSettled([
        commanderFetch('/api/commander/settings', {}),
        commanderFetch(`/api/commander/membership-plans?venue_id=${venueId}`, {}),
      ]);
      if (!current()) return;
      let settings = null;
      if (settingsOutcome.status === 'fulfilled') {
        const response = settingsOutcome.value;
        const json = await readJson(response);
        if (!current()) return;
        if (!apiFailed(response, json)) {
          const data = apiData(json);
          const responseVenueId = data.venue_profile?.id || data.venue_id;
          if (!responseVenueId || String(responseVenueId) === String(venueId)) settings = data;
        }
      }
      setVenueConfiguration({ venueId, settings });
      if (settings) {
        setReceiptBrand({ venueId, venueLogoUrl: settings.club_logo_url, venueName: settings.venue_profile?.name || venueName });
        const rate = Number(settings.time_billing_rate) || 0;
        const pkgs = asArray(settings.bulk_time_packages).filter(p => (Number(p?.hours) || 0) > 0 && (Number(p?.price) || 0) > 0);
        setTimeBillingRate(rate);
        setBulkTimePackages(pkgs);
        setTimePricingUnavailable(rate <= 0 && pkgs.length === 0);
        const dcThreshold = Number(settings.dual_custody_threshold);
        if (Number.isFinite(dcThreshold) && dcThreshold >= 0) setDualCustodyThreshold(dcThreshold);
        const payoutDc = Number(settings?.tc_config?.payout_dual_custody_threshold ?? settings?.payout_dual_custody_threshold);
        if (Number.isFinite(payoutDc) && payoutDc >= 0) setPayoutDualCustodyThreshold(payoutDc);
      } else {
        setTimeBillingRate(0);
        setBulkTimePackages([]);
        setTimePricingUnavailable(true);
      }

      if (plansOutcome.status === 'fulfilled' && resolveCashierVenueMode(settings).showClubFeatures) {
        const response = plansOutcome.value;
        const json = await readJson(response);
        if (!current()) return;
        if (!apiFailed(response, json)) {
          const plans = asArray(apiData(json).plans).filter(p => p.is_active !== false);
          const { pricedMembershipTiers } = await loadCashierUtils();
          if (!current()) return;
          const tiers = pricedMembershipTiers(plans);
          setMembershipPlans(tiers);
          setMembershipPricingUnavailable(tiers.length === 0); // none to sell is said, not left blank
        } else {
          setMembershipPlans([]);
          setMembershipPricingUnavailable(true);
        }
      } else {
        setMembershipPlans([]);
        setMembershipPricingUnavailable(true);
      }
    } catch {
      if (current()) {
        setMembershipPlans([]);
        setMembershipPricingUnavailable(true);
      }
    } finally {
      if (current()) setPricingLoading(false);
    }
  }, [venueId, venueName]);

  // Build dynamic time options with unique keys — NEVER emit $0 / Free packages when rate is unavailable (C-P0-4)
  const TIME_OPTIONS = (() => {
    if (timePricingUnavailable) return [];
    const hourlyOpt = timeBillingRate > 0
      ? [{ key: 'hourly-60', label: '1 Hour', minutes: 60, price: Math.round(timeBillingRate * 100) / 100 }]
      : [];
    if (bulkTimePackages.length > 0) {
      const pkgOpts = bulkTimePackages.map((pkg, idx) => {
        const mins = Math.round((Number(pkg.hours) || 0) * 60);
        return {
          key: `pkg-${idx}-${mins}`,
          label: pkg.name || `${pkg.hours} Hr Pack`,
          minutes: mins,
          price: Number(pkg.price) || 0,
        };
      });
      return [...hourlyOpt, ...pkgOpts];
    }
    if (timeBillingRate > 0) {
      return [
        ...hourlyOpt,
        ...DEFAULT_TIME_DURATIONS.slice(1).map(opt => ({
          ...opt,
          key: `default-${opt.minutes}`,
          price: Math.round(timeBillingRate * (opt.minutes / 60) * 100) / 100,
        })),
      ];
    }
    return [];
  })();

  // Build dynamic membership tiers without mutating React state (C-P0-8) — supports custom tiers cleanly
  const MEMBERSHIP_TIERS = membershipPricingUnavailable ? [] : membershipPlans;

  return {
    venueConfiguration, venueMode, showClubFeatures, receiptOptions, dualCustodyThreshold, payoutDualCustodyThreshold,
    timePricingUnavailable, membershipPricingUnavailable, pricingLoading, loadPricing, TIME_OPTIONS,
    MEMBERSHIP_TIERS,
  };
}
