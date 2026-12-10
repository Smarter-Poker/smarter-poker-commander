export function rosterStatus(row) {
  if (row.attendance?.checked_in_at) return 'Checked in';
  if (row.attendance?.registered_at) return 'Registered';
  return row.is_qualified ? 'Qualified' : 'In progress';
}

export function qualificationReason(event, row) {
  if (event.qualification_type === 'tournament_points') return 'Historical qualification';
  if (event.qualification_type === 'open') return 'Open entry';
  if (event.qualification_type === 'cash_hours' && (!row.is_qualified || (event.qualification_threshold > 0 && Number(row.hours_logged) >= Number(event.qualification_threshold)))) {
    return `${row.hours_logged || 0} of ${event.qualification_threshold || 0} cash-game hours`;
  }
  if (row.custom_value) return row.custom_value;
  if (row.is_qualified && row.manually_added) return 'Approved by staff';
  return event.qualification_rules_text || (row.is_qualified ? 'Qualification recorded' : 'Awaiting qualification');
}
