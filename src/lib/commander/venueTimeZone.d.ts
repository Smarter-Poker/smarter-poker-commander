export function fetchVenueBusinessContext(
  supabase: unknown,
  venueId: number | string,
): Promise<{ timeZone: string; rolloverHour: number }>;
export function fetchVenueTimeZone(supabase: unknown, venueId: number | string): Promise<string>;
