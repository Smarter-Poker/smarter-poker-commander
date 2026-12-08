-- @live-proof: Measured on production 2026-12-08: 606 of 722 commander_audit_logs rows had no actor_name (595 with a staff_id, 2 with a user_id); the QA room 3708 Arena Ledger showed "User" for every staff action.
-- 2026-12-08 Commander: every audit row names who did it.
--
-- log_audit_event() resolves the staff row but never wrote actor_name, and
-- marked staff actions actor_type 'user'. 606 of 722 rows had no name, so the
-- Arena Ledger and Activity screens said "User" for every staff action. Some
-- routes also insert into commander_audit_logs directly, so the name is filled
-- in at the table, not in the function: no writer can leave it out.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.commander_audit_logs_fill_actor()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.staff_id IS NOT NULL THEN
    IF NEW.actor_name IS NULL OR btrim(NEW.actor_name) = '' THEN
      SELECT s.display_name INTO NEW.actor_name FROM public.commander_staff s WHERE s.id = NEW.staff_id;
    END IF;
    IF NEW.actor_type IS NULL OR NEW.actor_type = 'user' THEN
      NEW.actor_type := 'staff';
    END IF;
  ELSIF NEW.user_id IS NOT NULL AND (NEW.actor_name IS NULL OR btrim(NEW.actor_name) = '') THEN
    SELECT COALESCE(NULLIF(btrim(p.display_name), ''), NULLIF(btrim(p.full_name), ''), p.username)
      INTO NEW.actor_name
      FROM public.profiles p WHERE p.id = NEW.user_id;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS commander_audit_logs_fill_actor ON public.commander_audit_logs;
CREATE TRIGGER commander_audit_logs_fill_actor
  BEFORE INSERT ON public.commander_audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.commander_audit_logs_fill_actor();

-- Name the rows already written. Only the derived display name is added; what
-- happened, when and by which id are untouched.
UPDATE public.commander_audit_logs a
   SET actor_name = s.display_name
  FROM public.commander_staff s
 WHERE a.staff_id = s.id
   AND (a.actor_name IS NULL OR btrim(a.actor_name) = '');

UPDATE public.commander_audit_logs a
   SET actor_name = COALESCE(NULLIF(btrim(p.display_name), ''), NULLIF(btrim(p.full_name), ''), p.username)
  FROM public.profiles p
 WHERE a.staff_id IS NULL
   AND a.user_id = p.id
   AND (a.actor_name IS NULL OR btrim(a.actor_name) = '');

COMMIT;
