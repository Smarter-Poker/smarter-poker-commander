-- The display assignment and the last rendered screen have separate writers.
ALTER TABLE public.commander_table_displays
  ADD COLUMN clock_tournament_id uuid REFERENCES public.commander_tournaments(id) ON DELETE SET NULL,
  ADD COLUMN reported_screen text,
  ADD COLUMN reported_tournament_id uuid REFERENCES public.commander_tournaments(id) ON DELETE SET NULL,
  ADD COLUMN reported_at timestamptz;

CREATE INDEX commander_table_displays_clock_tournament_idx
  ON public.commander_table_displays (clock_tournament_id) WHERE clock_tournament_id IS NOT NULL;
CREATE INDEX commander_table_displays_reported_tournament_idx
  ON public.commander_table_displays (reported_tournament_id) WHERE reported_tournament_id IS NOT NULL;
