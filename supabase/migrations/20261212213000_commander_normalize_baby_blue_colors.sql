-- Normalize legacy unauthorized baby-blue / cyan hexes stored in Club Commander
-- configuration tables to the approved Add Player royal blue (#1054AE).
-- Idempotent data migration (owner direction 2026-12-12); no DDL / no new tables.

UPDATE public.commander_game_types
SET color = '#1054AE'
WHERE upper(trim(color)) IN (
  '#22D3EE', '#3A8FC0', '#86DAFF', '#5AA9FF', '#1981EC',
  '#38BDF8', '#60A5FA', '#7DD3FC', '#00D4FF', '#06B6D4',
  '#0EA5E9', '#0EA5C6', '#67E8F9', '#69E7FC', '#B5E8FF', '#9CCBFF'
);

UPDATE public.commander_membership_plans
SET color = '#1054AE'
WHERE upper(trim(color)) IN (
  '#22D3EE', '#3A8FC0', '#86DAFF', '#5AA9FF', '#1981EC',
  '#38BDF8', '#60A5FA', '#7DD3FC', '#00D4FF', '#06B6D4',
  '#0EA5E9', '#0EA5C6', '#67E8F9', '#69E7FC', '#B5E8FF', '#9CCBFF'
);

UPDATE public.commander_clock_presets
SET theme = jsonb_set(theme, '{accent}', '"#1054AE"'::jsonb, false)
WHERE theme ? 'accent'
  AND upper(trim(theme->>'accent')) IN (
    '#22D3EE', '#3A8FC0', '#86DAFF', '#5AA9FF', '#1981EC',
    '#38BDF8', '#60A5FA', '#7DD3FC', '#00D4FF', '#06B6D4',
    '#0EA5E9', '#0EA5C6', '#67E8F9', '#69E7FC', '#B5E8FF', '#9CCBFF'
  );

UPDATE public.commander_venue_settings
SET desk_customization = jsonb_set(desk_customization, '{headerColor}', '"#1054AE"'::jsonb, false)
WHERE desk_customization ? 'headerColor'
  AND upper(trim(desk_customization->>'headerColor')) IN (
    '#22D3EE', '#3A8FC0', '#86DAFF', '#5AA9FF', '#1981EC',
    '#38BDF8', '#60A5FA', '#7DD3FC', '#00D4FF', '#06B6D4',
    '#0EA5E9', '#0EA5C6', '#67E8F9', '#69E7FC', '#B5E8FF', '#9CCBFF'
  );

UPDATE public.commander_venue_settings
SET desk_customization = jsonb_set(desk_customization, '{accentColor}', '"#1054AE"'::jsonb, false)
WHERE desk_customization ? 'accentColor'
  AND upper(trim(desk_customization->>'accentColor')) IN (
    '#22D3EE', '#3A8FC0', '#86DAFF', '#5AA9FF', '#1981EC',
    '#38BDF8', '#60A5FA', '#7DD3FC', '#00D4FF', '#06B6D4',
    '#0EA5E9', '#0EA5C6', '#67E8F9', '#69E7FC', '#B5E8FF', '#9CCBFF'
  );
