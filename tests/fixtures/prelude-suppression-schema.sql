-- Canonical public helper definitions captured read-only from kuklfnapbkmacvwxktbh.
-- The local hash implementation is deterministic fixture-only, never production salt.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE EXTENSION pgcrypto;
CREATE SCHEMA smarter_private;
GRANT USAGE ON SCHEMA smarter_private TO service_role;
CREATE TABLE smarter_private.sms_suppressed_numbers (
 number_hash text PRIMARY KEY CHECK(number_hash ~ '^[0-9a-f]{64}$'),
 error_code integer NOT NULL, failures integer NOT NULL DEFAULT 1 CHECK(failures>=1),
 first_suppressed_at timestamptz NOT NULL DEFAULT now(),last_failed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.profiles(id serial PRIMARY KEY,phone text);
CREATE TABLE public.sp_relaunch_awards(id serial PRIMARY KEY,phone text);
CREATE TABLE public.sp_player_announcement_recipients(id serial PRIMARY KEY,phone text);
CREATE TABLE public.sp_signup_welcome_back_awards(id serial PRIMARY KEY,phone text);
CREATE TABLE public.sms_otp_codes(id serial PRIMARY KEY,phone text);
CREATE TABLE public.phone_verification_receipts(id serial PRIMARY KEY,phone text);
CREATE TABLE public.commander_members(id serial PRIMARY KEY,phone text);
CREATE TABLE public.commander_home_members(id serial PRIMARY KEY,phone text);
CREATE TABLE public.commander_staff(id serial PRIMARY KEY,phone text);
CREATE TABLE public.commander_onboarding_leads(id serial PRIMARY KEY,phone text);
CREATE TABLE public.commander_waitlist(id serial PRIMARY KEY,player_phone text);
CREATE TABLE public.commander_tournament_entries(id serial PRIMARY KEY,player_phone text);
CREATE TABLE public.newsletter_subscribers(id serial PRIMARY KEY,email text);
CREATE TABLE public.sms_delivery_receipts(sid text PRIMARY KEY,to_number text,status text NOT NULL,error_code integer,error_message text,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
CREATE OR REPLACE FUNCTION public.fn_sms_e164_digits(p_phone text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE WHEN length(d) = 10 THEN '1' || d ELSE nullif(d, '') END
    FROM (SELECT regexp_replace(coalesce(p_phone, ''), '\D', '', 'g') AS d) x
$function$
;
CREATE FUNCTION public.fn_sms_number_hash(p_phone text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN fn_sms_e164_digits(p_phone) IS NULL THEN NULL ELSE encode(digest(fn_sms_e164_digits(p_phone),'sha256'),'hex') END $$;
CREATE OR REPLACE FUNCTION public.fn_sms_filter_suppressed_phones(p_phones text[])
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(array_agg(DISTINCT u.phone), ARRAY[]::text[])
    FROM unnest(COALESCE(p_phones, ARRAY[]::text[])) AS u(phone)
   WHERE u.phone IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM smarter_private.sms_suppressed_numbers s
        WHERE s.number_hash = public.fn_sms_number_hash(u.phone)
     )
$function$
;
CREATE OR REPLACE FUNCTION public.fn_sms_number_is_suppressed(p_phone text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM smarter_private.sms_suppressed_numbers s
                  WHERE s.number_hash = public.fn_sms_number_hash(p_phone))
$function$
;
CREATE OR REPLACE FUNCTION public.fn_sms_permanent_refusal(p_code integer)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$ SELECT coalesce(p_code = ANY (ARRAY[30004, 30005, 30006, 21211, 21610, 21614]), false) $function$
;
CREATE OR REPLACE FUNCTION public.fn_sms_receipt_suppresses_refused_number()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE h text;
BEGIN
  IF NEW.to_number IS NULL THEN RETURN NEW; END IF;
  h := public.fn_sms_number_hash(NEW.to_number);
  IF h IS NULL THEN RETURN NEW; END IF;
  IF NEW.status IN ('undelivered', 'failed') AND public.fn_sms_permanent_refusal(NEW.error_code) THEN
    INSERT INTO smarter_private.sms_suppressed_numbers AS s (number_hash, error_code)
    VALUES (h, NEW.error_code)
    ON CONFLICT (number_hash) DO UPDATE
       SET failures = s.failures + 1, error_code = EXCLUDED.error_code, last_failed_at = now();
    PERFORM public.fn_sms_scrub_number(NEW.to_number, NEW.sid);
    NEW.to_number := NULL;
  ELSIF NEW.status = 'delivered' THEN
    DELETE FROM smarter_private.sms_suppressed_numbers WHERE number_hash = h;
  END IF;
  RETURN NEW;
END $function$
;
CREATE OR REPLACE FUNCTION public.fn_sms_scrub_number(p_phone text, p_except_sid text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d text := public.fn_sms_e164_digits(p_phone); n integer := 0; k integer;
BEGIN
  IF d IS NULL THEN RETURN 0; END IF;
  UPDATE public.profiles SET phone = NULL WHERE phone IS NOT NULL AND public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.sp_relaunch_awards SET phone = NULL WHERE phone IS NOT NULL AND public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.sp_player_announcement_recipients SET phone = NULL WHERE phone IS NOT NULL AND public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.sp_signup_welcome_back_awards SET phone = NULL WHERE phone IS NOT NULL AND public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  DELETE FROM public.sms_otp_codes WHERE public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  DELETE FROM public.phone_verification_receipts WHERE public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  -- Commander & marketing SMS registries (2026-11-25: 2x 30006 in commander_members,
  -- 1x 30005 in commander_staff survived 20261106203917 because these tables were omitted).
  UPDATE public.commander_members SET phone = NULL WHERE phone IS NOT NULL AND public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.commander_home_members SET phone = NULL WHERE phone IS NOT NULL AND public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.commander_staff SET phone = NULL WHERE phone IS NOT NULL AND public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.commander_onboarding_leads SET phone = NULL WHERE phone IS NOT NULL AND public.fn_sms_e164_digits(phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.commander_waitlist SET player_phone = NULL WHERE player_phone IS NOT NULL AND public.fn_sms_e164_digits(player_phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  UPDATE public.commander_tournament_entries SET player_phone = NULL WHERE player_phone IS NOT NULL AND public.fn_sms_e164_digits(player_phone) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  DELETE FROM public.newsletter_subscribers
   WHERE email LIKE 'sms:%' AND public.fn_sms_e164_digits(substring(email FROM 5)) = d;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  -- Older receipts to the same number keep their status and code, not the number.
  UPDATE public.sms_delivery_receipts SET to_number = NULL
   WHERE to_number IS NOT NULL AND public.fn_sms_e164_digits(to_number) = d
     -- The receipt whose own trigger is running is blanked through NEW.
     AND sid IS DISTINCT FROM p_except_sid;
  GET DIAGNOSTICS k = ROW_COUNT; n := n + k;
  RETURN n;
END $function$
;
CREATE TRIGGER canonical_sms_refusal BEFORE INSERT OR UPDATE ON public.sms_delivery_receipts FOR EACH ROW EXECUTE FUNCTION public.fn_sms_receipt_suppresses_refused_number();

