-- timeout-budget-ok: recorded after installation; the installed text had no budget. It replaced one function and locked no table.
-- One comment inside commander_merge_duplicate_members held an en dash. The
-- nightly scheduled-job health check refuses dash characters in any installed
-- function (fn_ca_banned_copy_characters), so it stayed red and could hide a
-- real failure. Only that character changes: the installed body is read, must
-- hash to the one reviewed on 2026-12-22, and is replaced with a hyphen.
-- Owner, grants, security and search_path are kept by CREATE OR REPLACE.
do $fix$
declare
  v_def text;
begin
  select pg_get_functiondef(p.oid) into strict v_def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'commander_merge_duplicate_members';
  if md5(v_def) <> '0c185f47087b857133f34550144b1c36' then
    raise exception 'commander_merge_duplicate_members is not the reviewed body; read it before changing it';
  end if;
  execute replace(v_def, chr(8211), '-');
end
$fix$;
