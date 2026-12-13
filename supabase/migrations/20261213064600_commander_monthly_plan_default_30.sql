-- @live-proof: NOT EXISTS (SELECT 1 FROM public.commander_membership_plans WHERE tier = 'monthly' AND price_monthly = 25 AND updated_at = created_at)
BEGIN;
set local lock_timeout = '2s';

-- Raise the default Monthly Membership plan price from $25 to $30 for untouched
-- auto-seeded rows while preserving any room that explicitly edited its plan.
update public.commander_membership_plans
set price_monthly = 30,
    updated_at = transaction_timestamp()
where tier = 'monthly'
  and price_monthly = 25
  and updated_at = created_at;

COMMIT;
