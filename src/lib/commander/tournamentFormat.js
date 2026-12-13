export function isBountyFormat(type) {
  const format = String(type || '').toLowerCase();
  return format === 'bounty' || format === 'pko' || format === 'mystery_bounty';
}
