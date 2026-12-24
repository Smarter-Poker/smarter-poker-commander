-- @live-proof: (SELECT prosrc !~ '[\u2012-\u2015]' FROM pg_proc WHERE oid = 'public.commander_merge_duplicate_members(integer,uuid,uuid,uuid,text,text,jsonb)'::regprocedure)
-- One comment inside commander_merge_duplicate_members held an en dash. The
-- nightly scheduled-job health check refuses dash characters in any installed
-- function (fn_ca_banned_copy_characters), so it stayed red and could hide a
-- real failure. Only that character changes: the installed body is read, must
-- hash to the one reviewed on 2026-12-22, and is replaced with a hyphen.
-- Owner, grants, security and search_path are kept by CREATE OR REPLACE.
--
-- Installed 2026-12-22 as the DO block alone, without the time limits and the
-- "already fixed" exit. Both were added to this record; the effect is the same.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';
do $fix$
declare
  v_def text;
begin
  select pg_get_functiondef('public.commander_merge_duplicate_members(integer,uuid,uuid,uuid,text,text,jsonb)'::regprocedure)
    into strict v_def;
  if strpos(v_def, chr(8211)) = 0 then
    return;
  end if;
  if md5(v_def) <> '0c185f47087b857133f34550144b1c36' then
    raise exception 'commander_merge_duplicate_members is not the reviewed body; read it before changing it';
  end if;
  execute replace(v_def, chr(8211), '-');
end
$fix$;
COMMIT;
