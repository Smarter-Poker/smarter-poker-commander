-- @live-proof: (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_members' AND column_name IN ('card_printed_at','card_print_count','card_version','previous_qr_codes'))=4 AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND tablename='commander_members' AND indexname='idx_commander_members_previous_qr_codes')
--
-- Member card printing lifecycle & lost-card QR rotation audit columns (2026-12-13).
--
-- Tracks when each club member's physical sticker/card was last printed, how many
-- copies/reprints were issued, the active card version, and all previously rotated
-- QR codes so scanning a lost or replaced physical card returns an explicit
-- CARD_REPLACED rejection instead of a generic not-found error.
-- Additive only: existing rows default cleanly without table rewrites.
BEGIN;
set local lock_timeout = '2s';

alter table public.commander_members
  add column if not exists card_printed_at timestamptz,
  add column if not exists card_print_count integer not null default 0,
  add column if not exists card_version integer not null default 1,
  add column if not exists previous_qr_codes text[] not null default '{}'::text[];

comment on column public.commander_members.card_printed_at is
  'Timestamp when this member physical card sticker was most recently printed.';
comment on column public.commander_members.card_print_count is
  'Total number of physical card prints/reprints recorded for this member.';
comment on column public.commander_members.card_version is
  'Monotonic card generation counter incremented whenever a lost card QR code is rotated.';
comment on column public.commander_members.previous_qr_codes is
  'Historical retired QR codes for this member; scanning any entry returns CARD_REPLACED.';

create index if not exists idx_commander_members_previous_qr_codes
  on public.commander_members using gin (previous_qr_codes);

COMMIT;
