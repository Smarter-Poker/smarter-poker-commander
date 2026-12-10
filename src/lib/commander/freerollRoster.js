export function rosterStatus(row) {
  if (row.attendance?.checked_in_at) return 'Checked In';
  if (row.attendance?.registered_at) return 'Registered';
  return row.is_qualified ? 'Qualified' : 'In Progress';
}

export function qualificationReason(event, row) {
  if (event.qualification_type === 'tournament_points') return 'Historical Qualification';
  if (event.qualification_type === 'open') return 'Open Entry';
  if (event.qualification_type === 'cash_hours' && (!row.is_qualified || (event.qualification_threshold > 0 && Number(row.hours_logged) >= Number(event.qualification_threshold)))) {
    return `${row.hours_logged || 0} of ${event.qualification_threshold || 0} cash-game hours`;
  }
  if (row.custom_value) return row.custom_value;
  if (row.is_qualified && row.manually_added) return 'Approved By Staff';
  return event.qualification_rules_text || (row.is_qualified ? 'Qualification Recorded' : 'Awaiting Qualification');
}
