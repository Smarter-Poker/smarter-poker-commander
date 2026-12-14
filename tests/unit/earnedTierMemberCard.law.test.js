import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  resolveEarnedTierLabel,
  sanitizeEarnedTierColor,
} from '../../vendor/commander-shared/src/components/commander/members/MemberCard.jsx';

const root = path.resolve(__dirname, '../..');

describe('Earned tier on the on-screen member card', () => {
  it('the member profile API hands the card both the earned tier label and its color', () => {
    const src = fs.readFileSync(path.join(root, 'pages/api/members/[id].js'), 'utf8');
    expect(src).toMatch(/earned_tier_label:\s*earned_rewards\.tier_label,\s*earned_tier_color:\s*earned_rewards\.tier_color/);
  });

  it('the vendored card renders the earned tier only when it differs from the paid tier', () => {
    expect(resolveEarnedTierLabel({ membership_tier: 'monthly', earned_tier_label: 'Platinum' })).toBe('Platinum');
    expect(resolveEarnedTierLabel({ membership_tier: 'Gold', earned_tier_label: 'gold' })).toBe('');
    expect(resolveEarnedTierLabel({ membership_tier: 'monthly' })).toBe('');
  });

  it('only a real hex color reaches the card accent', () => {
    expect(sanitizeEarnedTierColor('#1054AE')).toBe('#1054AE');
    expect(sanitizeEarnedTierColor('red; background:url(x)')).toBe('');
  });
});
