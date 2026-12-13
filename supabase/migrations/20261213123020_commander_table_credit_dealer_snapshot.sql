-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'commander_cash_transactions' AND column_name = 'receipt_previous_dealer')
-- Existing ledger rows retain their original data. New table credits snapshot the
-- prior dealer rotation at settlement for stable receipt attribution.
alter table public.commander_cash_transactions
  add column if not exists receipt_previous_dealer jsonb;

comment on column public.commander_cash_transactions.receipt_previous_dealer is
  'The venue- and table-scoped previous dealer rotation recorded at table-credit settlement.';
