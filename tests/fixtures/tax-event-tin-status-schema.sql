-- Production shape of commander_tax_events before the TIN status migration.
create table public.commander_tax_events (
  id uuid primary key, venue_id integer, player_id uuid, event_type text not null, gross_amount numeric not null,
  buy_in numeric, net_amount numeric, withholding_required boolean, withholding_amount numeric, w2g_generated boolean,
  created_at timestamptz default now(), event_date date, withholding_rate numeric, w2g_document_url text,
  player_acknowledged boolean, acknowledged_at timestamptz, notes text, tournament_id uuid, entry_id uuid
);
alter table public.commander_tax_events enable row level security;
create policy commander_tax_events_service_only on public.commander_tax_events for all to service_role using (true);
grant select on public.commander_tax_events to anon, authenticated;
grant all on public.commander_tax_events to service_role;
insert into public.commander_tax_events (id, venue_id, event_type, gross_amount, buy_in, net_amount)
values ('30000000-0000-0000-0000-000000000001', 71, 'tournament_win', 25000, 550, 24450);
