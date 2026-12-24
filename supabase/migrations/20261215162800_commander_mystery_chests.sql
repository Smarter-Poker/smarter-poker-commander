-- @live-proof: to_regclass('public.commander_mystery_chest_draws') is not null and public.commander_release_rpc_ready('{"commander_claim_mystery_finish":["p_entry_id","p_tournament_id","p_eliminated_by","p_table_number","p_seat_number","p_winner_seat"],"commander_mystery_chests":["p_tournament_id","p_action","p_draw_id","p_pick","p_table_number","p_actor"]}'::jsonb) and not has_function_privilege('anon','public.commander_mystery_chests(uuid,text,uuid,integer,integer,text)','EXECUTE') and not has_function_privilege('authenticated','public.commander_claim_mystery_finish(uuid,uuid,uuid,integer,integer,integer)','EXECUTE')
-- A knockout and its ticket are one operation. Inventory and the entry credit
-- settle together under the SAME event lock. Never store hidden choices in a
-- public feed, the tournament settings or the browser.
BEGIN;
SET LOCAL lock_timeout = '4s';

CREATE TABLE public.commander_mystery_chest_draws (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL REFERENCES public.commander_tournaments(id) ON DELETE CASCADE,
  victim_id uuid NOT NULL,
  winner_id uuid NOT NULL,
  table_number integer NOT NULL CHECK (table_number > 0),
  player_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  paused boolean NOT NULL DEFAULT false,
  selected integer CHECK (selected BETWEEN 0 AND 2),
  prizes numeric[],
  revealed_at timestamptz,
  expires_at timestamptz,
  actor text,
  UNIQUE (tournament_id, victim_id),
  CHECK (victim_id <> winner_id),
  CHECK ((selected IS NULL AND prizes IS NULL AND revealed_at IS NULL AND expires_at IS NULL)
    OR (selected IS NOT NULL AND prizes IS NOT NULL AND cardinality(prizes) = 3
        AND revealed_at IS NOT NULL AND expires_at IS NOT NULL AND actor IS NOT NULL))
);
CREATE INDEX commander_mystery_round_order ON public.commander_mystery_chest_draws(tournament_id,created_at,id);
ALTER TABLE public.commander_mystery_chest_draws ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commander_mystery_chest_draws FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT,INSERT,UPDATE ON public.commander_mystery_chest_draws TO service_role;

-- Accept both the wizard (count/drawn) and TD vault (total_count/drawn_count)
-- inventory. There is only one spendable pool even if both keys exist.
CREATE FUNCTION public.commander_chest_inventory(s jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH items AS (
    SELECT x, n, round((x->>'amount')::numeric) AS amount,
      greatest(0,coalesce(x->>'total_count',x->>'count',x->>'total')::integer) AS qty,
      greatest(0,coalesce(x->>'drawn_count',x->>'drawn',x->>'claimed')::integer) AS used
    FROM jsonb_array_elements(CASE
      WHEN jsonb_typeof(s#>'{mystery_bounty,tiers}')='array' AND s#>'{mystery_bounty,tiers}' <> '[]'::jsonb
        THEN s#>'{mystery_bounty,tiers}'
      WHEN jsonb_typeof(s->'mystery_bounty_envelopes')='array' THEN s->'mystery_bounty_envelopes'
      ELSE '[]'::jsonb END) WITH ORDINALITY AS a(x,n)
  )
  SELECT coalesce(jsonb_agg(x || jsonb_build_object(
    'id',coalesce(nullif(x->>'id',''),'tier_'||amount||'_'||(n-1)),
    'label',coalesce(nullif(x->>'label',''),'Mystery Envelope'),
    'amount',amount,'total_count',qty,'drawn_count',used,'drawn',used,
    'remaining_count',greatest(0,qty-used)) ORDER BY n),'[]'::jsonb)
  FROM items WHERE amount > 0 AND qty > 0;
$$;
REVOKE ALL ON FUNCTION public.commander_chest_inventory(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_chest_inventory(jsonb) TO service_role;

CREATE FUNCTION public.commander_claim_mystery_finish(
  p_entry_id uuid, p_tournament_id uuid, p_eliminated_by uuid,
  p_table_number integer, p_seat_number integer, p_winner_seat integer
) RETURNS TABLE(finish_position integer, remaining_after integer, entry jsonb)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  t public.commander_tournaments%ROWTYPE;
  knocked public.commander_tournament_entries%ROWTYPE;
  winner public.commander_tournament_entries%ROWTYPE;
  s jsonb;
  cfg jsonb;
  gate text;
  live boolean;
  places integer;
  field_count integer;
  available bigint;
  result record;
BEGIN
  SELECT * INTO t FROM public.commander_tournaments WHERE id=p_tournament_id FOR UPDATE;
  IF NOT FOUND OR t.tournament_type IS DISTINCT FROM 'mystery_bounty' THEN RAISE EXCEPTION 'MYSTERY_SEAT_CHANGED'; END IF;
  SELECT * INTO knocked FROM public.commander_tournament_entries
    WHERE id=p_entry_id AND tournament_id=t.id AND status IN ('active','seated','registered','bagged') FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF knocked.table_number IS DISTINCT FROM p_table_number OR knocked.seat_number IS DISTINCT FROM p_seat_number
    THEN RAISE EXCEPTION 'MYSTERY_SEAT_CHANGED'; END IF;
  s := coalesce(t.settings,'{}'::jsonb);
  cfg := s->'mystery_bounty';
  gate := lower(coalesce(cfg->>'activation_mode',s->>'mystery_bounty_activation_mode',
      s->>'mystery_bounty_activation_gate',s->>'mystery_bounty_activation','itm'));
  places := coalesce(nullif(t.paying_places,0),
    CASE WHEN jsonb_typeof(t.payout_structure)='array' THEN nullif(jsonb_array_length(t.payout_structure),0) END,
    CASE WHEN t.current_entries<=4 THEN 1 WHEN t.current_entries<=10 THEN 2 WHEN t.current_entries<=17 THEN 3
      WHEN t.current_entries<=27 THEN 4 WHEN t.current_entries<=39 THEN 5 WHEN t.current_entries<=51 THEN 6
      WHEN t.current_entries<=67 THEN 8 WHEN t.current_entries<=88 THEN 9 WHEN t.current_entries<=100 THEN 10
      ELSE least(100,ceil(t.current_entries*0.12)::int) END);
  SELECT count(*) INTO field_count FROM public.commander_tournament_entries
    WHERE tournament_id=t.id AND status IN ('active','seated','registered','bagged');
  -- A bubble bust does not itself qualify as an in-the-money knockout.
  live := coalesce(s->>'mystery_bounty_unlocked','false')='true' OR coalesce(cfg->>'unlocked','false')='true' OR
    CASE WHEN gate IN ('always','immediate') THEN true WHEN gate='day2' THEN coalesce(t.current_day,1)>=2
      WHEN gate='level' THEN coalesce(t.current_level,0)+1 >=
          coalesce(cfg->>'activation_level',s->>'mystery_bounty_activation_level',cfg->>'active_from_level','1')::int
      ELSE field_count<=places END;
  IF live THEN
    IF p_eliminated_by IS NULL THEN RAISE EXCEPTION 'MYSTERY_WINNER_REQUIRED'; END IF;
    SELECT * INTO winner FROM public.commander_tournament_entries
      WHERE tournament_id=t.id AND id=p_eliminated_by AND id<>knocked.id AND table_number=p_table_number
        AND table_number>0 AND seat_number=p_winner_seat AND seat_number>0 AND seat_number<>p_seat_number
        AND status IN ('active','seated','registered') AND paid_at IS NULL AND payout_status IS DISTINCT FROM 'paid'
        FOR UPDATE;
    IF NOT FOUND OR EXISTS (SELECT 1 FROM public.commander_cash_transactions
          WHERE tournament_id=t.id AND type='cash_out' AND voided_at IS NULL
            AND idempotency_key LIKE 'tournament-payout:'||p_eliminated_by||'%')
        THEN RAISE EXCEPTION 'MYSTERY_WINNER_INVALID'; END IF;
    SELECT coalesce(sum((v->>'remaining_count')::integer),0) INTO available
      FROM jsonb_array_elements(public.commander_chest_inventory(s)) v;
    IF available <= (SELECT count(*) FROM public.commander_mystery_chest_draws
                     WHERE tournament_id=t.id AND selected IS NULL)
      THEN RAISE EXCEPTION 'MYSTERY_POOL_EMPTY'; END IF;
  END IF;
  SELECT * INTO result FROM public.commander_claim_finish_position(p_entry_id,t.id,p_eliminated_by);
  IF NOT FOUND THEN RETURN; END IF;
  IF live THEN
    INSERT INTO public.commander_mystery_chest_draws(tournament_id,victim_id,winner_id,table_number,player_name)
      VALUES (t.id,knocked.id,winner.id,knocked.table_number,coalesce(winner.player_name,'Player'));
  END IF;
  RETURN QUERY SELECT result.finish_position, result.remaining_after, result.entry;
END;
$$;
REVOKE ALL ON FUNCTION public.commander_claim_mystery_finish(uuid,uuid,uuid,integer,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_claim_mystery_finish(uuid,uuid,uuid,integer,integer,integer) TO service_role;

-- Restoring a bust invalidates its unplayed ticket and the old draw ID. A
-- completed award is immutable. Payout must wait for that player's last draw.
CREATE FUNCTION public.commander_chest_entry_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF OLD.status='eliminated' AND NEW.status IN ('seated','registered','active','bagged') THEN
    DELETE FROM public.commander_mystery_chest_draws
      WHERE tournament_id=OLD.tournament_id AND victim_id=OLD.id AND selected IS NULL;
    IF NOT FOUND AND EXISTS (SELECT 1 FROM public.commander_mystery_chest_draws
        WHERE tournament_id=OLD.tournament_id AND victim_id=OLD.id AND selected IS NOT NULL)
      THEN RAISE EXCEPTION 'MYSTERY_PRIZE_SETTLED'; END IF;
  END IF;
  IF (NEW.payout_status='paid' OR NEW.paid_at IS NOT NULL OR NEW.status='cancelled')
    AND EXISTS (SELECT 1 FROM public.commander_mystery_chest_draws
      WHERE tournament_id=OLD.tournament_id AND winner_id=OLD.id AND selected IS NULL)
    THEN RAISE EXCEPTION 'MYSTERY_DRAW_PENDING'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.commander_chest_entry_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER commander_chest_entry_guard BEFORE UPDATE OF status,payout_status,paid_at
  ON public.commander_tournament_entries FOR EACH ROW
  WHEN (OLD.status = 'eliminated' OR NEW.payout_status = 'paid' OR NEW.paid_at IS NOT NULL OR NEW.status='cancelled')
  EXECUTE FUNCTION public.commander_chest_entry_guard();

-- The cashier posts its ledger row before setting paid_at. Serialize that
-- first write with the knockout as well, including early deals.
CREATE FUNCTION public.commander_chest_cash_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.commander_tournaments
    WHERE id=NEW.tournament_id AND tournament_type='mystery_bounty' FOR UPDATE;
  IF FOUND AND EXISTS (SELECT 1 FROM public.commander_mystery_chest_draws
      WHERE tournament_id=NEW.tournament_id AND selected IS NULL
        AND winner_id::text=split_part(NEW.idempotency_key,':',2))
    THEN RAISE EXCEPTION 'MYSTERY_DRAW_PENDING'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.commander_chest_cash_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER commander_chest_cash_guard BEFORE INSERT ON public.commander_cash_transactions
  FOR EACH ROW WHEN (NEW.type='cash_out' AND NEW.tournament_id IS NOT NULL AND NEW.idempotency_key LIKE 'tournament-payout:%')
  EXECUTE FUNCTION public.commander_chest_cash_guard();

CREATE FUNCTION public.commander_mystery_chests(
  p_tournament_id uuid, p_action text, p_draw_id uuid DEFAULT NULL,
  p_pick integer DEFAULT NULL, p_table_number integer DEFAULT NULL, p_actor text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  t public.commander_tournaments%ROWTYPE;
  d public.commander_mystery_chest_draws%ROWTYPE;
  inv jsonb;
  cfg jsonb;
  item jsonb;
  counts integer[];
  chosen integer[] := '{}';
  amounts numeric[] := '{}';
  total bigint;
  left_count bigint;
  max_prize numeric;
  rand bigint;
  i integer;
  j integer;
  ts timestamptz;
  summary jsonb;
  history jsonb;
  active jsonb;
  waiting integer;
  currency_code text;
  recorded_id text;
BEGIN
  IF p_action = 'status' THEN
    SELECT id,settings->>'currency' INTO t.id,currency_code FROM public.commander_tournaments
      WHERE id=p_tournament_id AND tournament_type='mystery_bounty';
  ELSE
    SELECT * INTO t FROM public.commander_tournaments
      WHERE id=p_tournament_id AND tournament_type='mystery_bounty' FOR UPDATE;
  END IF;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','NOT_FOUND'); END IF;
  ts := clock_timestamp();
  IF p_action IS DISTINCT FROM 'status' THEN
    SELECT * INTO d FROM public.commander_mystery_chest_draws
      WHERE tournament_id=t.id AND (selected IS NULL OR expires_at>ts)
      ORDER BY created_at,id LIMIT 1 FOR UPDATE;
    IF NOT FOUND OR p_draw_id IS DISTINCT FROM d.id THEN RETURN jsonb_build_object('error','DRAW_CHANGED'); END IF;
    IF p_table_number IS NOT NULL AND (p_action <> 'pick' OR p_table_number<>d.table_number)
      THEN RETURN jsonb_build_object('error','WRONG_TABLE'); END IF;
    IF p_action='next' THEN
      IF d.selected IS NULL THEN RETURN jsonb_build_object('error','NOT_REVEALED'); END IF;
      IF ts < d.revealed_at + interval '4 seconds' THEN RETURN jsonb_build_object('error','CONFLICT'); END IF;
      UPDATE public.commander_mystery_chest_draws SET expires_at=ts WHERE id=d.id;
    ELSIF d.selected IS NOT NULL THEN
      -- Retry after a lost response returns the same credit and reveal.
      IF p_action IS DISTINCT FROM 'pick' OR d.selected IS DISTINCT FROM p_pick
        THEN RETURN jsonb_build_object('error','ALREADY_REVEALED'); END IF;
    ELSIF p_action IN ('pause','resume') THEN
      UPDATE public.commander_mystery_chest_draws SET paused=(p_action='pause') WHERE id=d.id;
    ELSIF p_action='pick' THEN
      IF d.paused THEN RETURN jsonb_build_object('error','PAUSED'); END IF;
      IF p_pick IS NULL OR p_pick NOT BETWEEN 0 AND 2 OR nullif(p_actor,'') IS NULL
        THEN RETURN jsonb_build_object('error','INVALID_PICK'); END IF;
      PERFORM 1 FROM public.commander_tournament_entries
        WHERE id=d.winner_id AND tournament_id=t.id AND status<>'cancelled'
          AND payout_status IS DISTINCT FROM 'paid' AND paid_at IS NULL FOR UPDATE;
      IF NOT FOUND THEN RETURN jsonb_build_object('error','WINNER_UNAVAILABLE'); END IF;
      inv := public.commander_chest_inventory(t.settings);
      -- One ticket per remaining physical prize, no expansion into a giant
      -- array. Sample uniformly without replacement. For the last two or
      -- one, refill only the hypothetical sample after every ticket was seen.
      FOR i IN 1..3 LOOP
        IF i=1 OR total=0 THEN
          SELECT array_agg((x->>'remaining_count')::int ORDER BY ord),sum((x->>'remaining_count')::int)
            INTO counts,total FROM jsonb_array_elements(inv) WITH ORDINALITY a(x,ord);
        END IF;
        IF coalesce(total,0)<=0 OR total>4294967296 THEN RETURN jsonb_build_object('error','MYSTERY_POOL_EMPTY'); END IF;
        -- Reject the partial final bucket to avoid modulo bias.
        LOOP
          rand := ('x'||encode(extensions.gen_random_bytes(4),'hex'))::bit(32)::bigint;
          EXIT WHEN rand < (4294967296 / total) * total;
        END LOOP;
        rand := rand % total;
        FOR j IN 1..cardinality(counts) LOOP
          IF rand<counts[j] THEN
            chosen:=array_append(chosen,j-1);
            amounts:=array_append(amounts,(inv->(j-1)->>'amount')::numeric);
            counts[j]:=counts[j]-1;
            total:=total-1;
            EXIT;
          END IF;
          rand:=rand-counts[j];
        END LOOP;
      END LOOP;
      j:=chosen[p_pick+1];
      item:=inv->j;
      i:=(item->>'drawn_count')::int+1;
      inv:=jsonb_set(inv,ARRAY[j::text],item||jsonb_build_object('drawn_count',i,'drawn',i,
          'remaining_count',(item->>'total_count')::int-i));
      SELECT sum((x->>'remaining_count')::int),
        coalesce(max((x->>'amount')::numeric) FILTER (WHERE (x->>'remaining_count')::int>0),0)
        INTO left_count,max_prize FROM jsonb_array_elements(inv) x;
      ts:=clock_timestamp();
      cfg:=coalesce(nullif(t.settings->'mystery_bounty','null'::jsonb),'{}'::jsonb);
      history:=jsonb_build_object('id',d.id,'tier_id',item->>'id','label',item->>'label',
        'amount_usd',amounts[p_pick+1],'is_top_prize',coalesce((item->>'is_top_prize')::boolean,false),
        'winner_name',d.player_name,'winner_entry_id',d.winner_id,'table_number',d.table_number,
        'eliminated_entry_id',d.victim_id,'drawn_at',ts,'drawn_by',p_actor,'chest_index',p_pick);
      summary:=jsonb_build_object('amount',amounts[p_pick+1],'label',item->>'label','tier_label',item->>'label',
        'player_name',d.player_name,'remaining_envelopes',left_count,'top_remaining',max_prize,'revealed_at',ts);
      cfg:=cfg||jsonb_build_object('enabled',true,'tiers',inv,'draws',jsonb_build_array(history)||
        coalesce(nullif(cfg->'draws','null'::jsonb),'[]'::jsonb),'updated_at',ts,'last_chest_id',d.id);
      UPDATE public.commander_tournament_entries SET bounty_winnings=coalesce(bounty_winnings,0)+amounts[p_pick+1],
        bounties_collected=coalesce(bounties_collected,0)+1 WHERE id=d.winner_id AND tournament_id=t.id;
      UPDATE public.commander_mystery_chest_draws
        SET selected=p_pick,prizes=amounts,actor=p_actor,revealed_at=ts,expires_at=ts+interval '14 seconds'
        WHERE id=d.id;
      UPDATE public.commander_tournaments SET settings=t.settings||jsonb_build_object('mystery_bounty',cfg,
        'mystery_bounty_envelopes',inv,'latest_mystery_reveal',summary),updated_at=ts WHERE id=t.id
        RETURNING settings#>>'{mystery_bounty,last_chest_id}' INTO recorded_id;
      IF recorded_id IS DISTINCT FROM d.id::text THEN RAISE EXCEPTION 'MYSTERY_SETTLEMENT_CONFLICT'; END IF;
    ELSE RETURN jsonb_build_object('error','INVALID_ACTION');
    END IF;
  END IF;
  SELECT jsonb_build_object('id',q.id,'playerName',q.player_name,'tableNumber',q.table_number,
    'paused',q.paused,'selected',q.selected,'prizes',q.prizes,'expiresAt',q.expires_at)
    INTO active FROM public.commander_mystery_chest_draws q
    WHERE q.tournament_id=t.id AND (q.selected IS NULL OR q.expires_at>ts) ORDER BY q.created_at,q.id LIMIT 1;
  SELECT count(*) INTO waiting FROM public.commander_mystery_chest_draws WHERE tournament_id=t.id AND selected IS NULL;
  RETURN jsonb_build_object('draw',active,'pending',waiting,
    'currency',coalesce(CASE WHEN p_action='status' THEN currency_code ELSE t.settings->>'currency' END,'USD'));
END;
$$;
REVOKE ALL ON FUNCTION public.commander_mystery_chests(uuid,text,uuid,integer,integer,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_mystery_chests(uuid,text,uuid,integer,integer,text) TO service_role;

-- Other clock/room callers sometimes send an older full settings document.
-- Keep the latest awarded inventory in that case, without discarding their
-- unrelated settings. Never let a manual envelope spend a reserved prize.
CREATE FUNCTION public.commander_chest_pool_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  old_id text:=OLD.settings#>>'{mystery_bounty,last_chest_id}';
  new_id text:=NEW.settings#>>'{mystery_bounty,last_chest_id}';
BEGIN
  IF new_id IS DISTINCT FROM old_id AND new_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.commander_mystery_chest_draws WHERE tournament_id=OLD.id AND id::text=new_id AND revealed_at IS NOT NULL AND NEW.settings#>>'{mystery_bounty,draws,0,id}'=new_id AND (OLD.settings#>'{mystery_bounty,draws}' IS NULL OR jsonb_array_length(NEW.settings#>'{mystery_bounty,draws}')>jsonb_array_length(OLD.settings#>'{mystery_bounty,draws}'))
  ) THEN RETURN NEW; END IF;
  IF old_id IS NOT NULL AND old_id IS DISTINCT FROM new_id THEN
    NEW.settings:=coalesce(NEW.settings,'{}'::jsonb)||jsonb_build_object('mystery_bounty',OLD.settings->'mystery_bounty',
      'mystery_bounty_envelopes',OLD.settings->'mystery_bounty_envelopes','latest_mystery_reveal',OLD.settings->'latest_mystery_reveal');
  ELSIF NEW.settings->'mystery_bounty' IS NOT DISTINCT FROM OLD.settings->'mystery_bounty' AND NEW.settings->'mystery_bounty_envelopes' IS NOT DISTINCT FROM OLD.settings->'mystery_bounty_envelopes' THEN RETURN NEW;
  ELSIF (NEW.settings#>'{mystery_bounty,draws}' IS DISTINCT FROM OLD.settings#>'{mystery_bounty,draws}'
      OR public.commander_chest_inventory(OLD.settings) IS DISTINCT FROM public.commander_chest_inventory(NEW.settings))
    AND EXISTS (SELECT 1 FROM public.commander_mystery_chest_draws WHERE tournament_id=OLD.id AND selected IS NULL)
    THEN RAISE EXCEPTION 'MYSTERY_DRAW_PENDING';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.commander_chest_pool_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER commander_chest_pool_guard BEFORE UPDATE OF settings ON public.commander_tournaments
  FOR EACH ROW WHEN (OLD.tournament_type='mystery_bounty' AND OLD.settings IS DISTINCT FROM NEW.settings)
  EXECUTE FUNCTION public.commander_chest_pool_guard();
NOTIFY pgrst, 'reload schema';
COMMIT;
