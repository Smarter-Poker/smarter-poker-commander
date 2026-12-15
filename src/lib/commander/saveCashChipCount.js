import { apiData, apiError } from './apiShape';

export async function saveCashChipCount(fetchFn, { venueId, tableNumber, player, chipCount }) {
  const request = {
    venue_id: venueId, table_number: Number(tableNumber), seat_number: Number(player.seat_number),
    action: 'cash_chip_update', chip_count: chipCount,
    expected_session_id: player.is_untimed_seat ? null : player.session_id,
    expected_occupancy_id: player.is_untimed_seat ? player.occupancy_id : null,
    expected_chip_count: player.current_chips ?? null,
  };
  let response;
  let json;
  try {
    response = await fetchFn('/api/commander/dealer/session-action', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
    });
    json = await response.json();
  } catch {
    throw new Error('Could Not Confirm The Saved Count. Refresh This Table Before Retrying.');
  }
  if (!response.ok || json?.success !== true) {
    const error = new Error(apiError(json, 'Chip Count Could Not Be Saved'));
    error.status = response.status;
    error.response = json;
    throw error;
  }
  const data = apiData(json);
  if (data?.chip_count !== chipCount
    || (request.expected_session_id && data.session_id !== request.expected_session_id)
    || (request.expected_occupancy_id && data.occupancy_id !== request.expected_occupancy_id)) {
    throw new Error('The Saved Chip Count Could Not Be Confirmed. Refresh This Table.');
  }
  return { ...data, current_chips: data.chip_count, member_id: player.member_id };
}
