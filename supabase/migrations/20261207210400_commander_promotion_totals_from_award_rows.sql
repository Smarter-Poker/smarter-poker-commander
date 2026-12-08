-- 2026-12-07 Commander: promotion counters come only from the award rows
--
-- QA wave 2, item O-5. Trigger promotion_totals_trigger (function
-- update_promotion_totals) added one award and its value on every award
-- INSERT and again when an award was marked paid. The API now recounts the
-- counters from the award rows after every award write
-- (src/lib/commander/promotionTotals.js), so the trigger only ever double
-- counted: one $250 award recorded and paid read "2 Awarded, $500".
--
-- This migration drops the trigger and its function and then RECOUNTS every
-- promotion, in every venue, from its own award rows (an award counts until it
-- is voided - the same rule as totalsFromAwards()). That is a CORRECTION of
-- counters the trigger inflated; no award row is changed and no money moves.
-- Counters are display totals only; nothing pays from them.

DROP TRIGGER IF EXISTS promotion_totals_trigger ON public.commander_promotion_awards;
DROP FUNCTION IF EXISTS public.update_promotion_totals();

UPDATE public.commander_promotions p
SET total_awarded = t.n,
    total_value_awarded = t.v
FROM (
  SELECT pr.id,
         count(a.id) FILTER (WHERE a.status IS DISTINCT FROM 'void')::integer AS n,
         round(coalesce(sum(a.prize_value) FILTER (WHERE a.status IS DISTINCT FROM 'void'), 0))::integer AS v
  FROM public.commander_promotions pr
  LEFT JOIN public.commander_promotion_awards a ON a.promotion_id = pr.id
  GROUP BY pr.id
) t
WHERE p.id = t.id
  AND (p.total_awarded IS DISTINCT FROM t.n OR p.total_value_awarded IS DISTINCT FROM t.v);
