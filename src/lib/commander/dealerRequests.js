// These messages ask the floor for assistance. They never mutate seats, tables or games.
export const DEALER_REQUESTS = Object.freeze({
  floor_assistance: 'Floor Assistance',
  chip_fill: 'Chip Runner',
  brush: 'Brush',
  time_collection: 'Time Collection',
  dealer_relief: 'Dealer Relief',
  request_player: 'Request Player',
  empty_seat: 'Empty Seat',
  table_break: 'Table Break',
  game_change: 'Game Change',
  player_departure: 'Player Departure',
});

export const OPEN_REQUESTS = Object.freeze({
  pending: 'Pending',
  acknowledged: 'Claimed',
  en_route: 'En Route',
});
