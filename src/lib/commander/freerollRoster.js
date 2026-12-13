import { calculatePlayerStartingStack, normalizeFreerollSettings } from './freerollTemplates';

export function rosterStatus(row) {
  if (row.attendance?.checked_in_at) return 'Checked In';
  if (row.attendance?.registered_at) return 'Registered';
  if (row.is_alternate) return 'Alternate';
  return row.is_qualified ? 'Qualified' : 'In Progress';
}

export function qualificationReason(event, row) {
  const settings = normalizeFreerollSettings(event?.settings);
  const type = event?.qualification_type || 'cash_hours';
  const threshold = Number(event?.qualification_threshold) || 0;
  const ptsThreshold = Number(settings.points_threshold) || threshold;
  const hours = Number(row.hours_logged) || 0;
  const points = Number(row.points_earned) || 0;

  if (type === 'open') return 'Open Entry';

  if (type === 'cash_hours') {
    if (!row.is_qualified || (threshold > 0 && hours >= threshold)) {
      return `${hours} of ${threshold} cash-game hours`;
    }
  }

  if (type === 'tournament_points') {
    const rankSuffix = row.seat_priority ? ` (Rank #${row.seat_priority})` : '';
    if (ptsThreshold > 0) {
      return `${points} of ${ptsThreshold} points${rankSuffix}`;
    }
    return `${points} points${rankSuffix}`;
  }

  if (type === 'hybrid') {
    const parts = [];
    if (threshold > 0 || hours > 0) parts.push(`${hours}/${threshold} hrs`);
    if (ptsThreshold > 0 || points > 0) parts.push(`${points}/${ptsThreshold} pts`);
    if (parts.length) return parts.join(' · ');
  }

  if (type === 'high_hand') {
    const hits = Number(row.points_earned) || Number(row.custom_value) || 0;
    const needed = Math.max(1, threshold || 1);
    if (hits > 0 || !row.is_qualified) {
      return `${hits} of ${needed} qualifying hit${needed === 1 ? '' : 's'}`;
    }
  }

  if (type === 'vip_tier') {
    if (row.custom_value) return `VIP Tier: ${row.custom_value}`;
    if (row.tier_label) return `VIP Tier: ${row.tier_label}`;
    return 'VIP Member Invitational';
  }

  if (type === 'new_player') {
    if (row.custom_value) return row.custom_value;
    return `New Member (${settings.new_player_window_days || 30}-Day Window)`;
  }

  if (row.custom_value) return row.custom_value;
  if (row.is_qualified && row.manually_added) return 'Approved By Staff';
  return event?.qualification_rules_text || (row.is_qualified ? 'Qualification Recorded' : 'Awaiting Qualification');
}

export function playerStackSummary(event, row) {
  const computed = calculatePlayerStartingStack(event, row);
  const starting = Number(row.starting_chips) > 0 ? Number(row.starting_chips) : computed.tierChips;
  const bonus =
    row.bonus_chips !== undefined && row.bonus_chips !== null && Number.isFinite(Number(row.bonus_chips))
      ? Math.max(0, Number(row.bonus_chips))
      : computed.bonusChips;
  return {
    tierLabel: row.tier_label || computed.tierLabel,
    startingChips: starting,
    bonusChips: bonus,
    totalChips: starting + bonus,
  };
}
