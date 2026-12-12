import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (p) => readFileSync(resolve(__dirname, '../..', p), 'utf8');

describe('TV Displays hub layout', () => {
  const hub = read('pages/commander/displays/index.js');
  const card = hub.slice(hub.indexOf('function DisplayCard('));

  it('keeps every screen action on one row: Copy Link, Preview, Open Display', () => {
    expect(card).toContain("{isCopied ? 'Copied' : 'Copy Link'}");
    expect(card).toContain('onClick={() => onOpen(previewPath)}');
    expect(card).toContain('<ExternalLink className="w-4 h-4" /> Open Display');
    expect(card).toContain('md:flex-row');
    // the full-width bar button is gone
    expect(card).not.toContain('flex-1 py-2.5');
  });

  it('folds the per-table player views into one group and keeps the controls heading', () => {
    expect(hub).toMatch(/<details className="cmd-hub-group" open=\{tables\.length > 0 && tables\.length <= 2\}>/);
    expect(hub).toContain('Player Table Displays ({tables.length})');
    expect(hub).toContain('<details className="cmd-hub-group bg-[#0A1829]');
    expect(hub).toContain('Room-Wide TV Controls');
  });

  it('draws the group headings flat instead of as a second button inside the card', () => {
    const css = read('styles/commander-device-materials.css');
    expect(css).toMatch(/\.cmd-sd \.cmd-hub-group > summary \{[^}]*box-shadow: none;/);
  });
});

describe('promotions and leaderboard palette (synced from commander-shared #132)', () => {
  const OFF = /#(F97316|9A3412|92400E)\b/i;
  for (const f of [
    'vendor/commander-shared/src/components/commander/promotions/PromotionCard.jsx',
    'vendor/commander-shared/src/components/commander/promotions/PromotionBuilder.jsx',
    'vendor/commander-shared/src/components/commander/leaderboards/LeaderboardDisplay.jsx',
  ]) {
    it(`${f.split('/').pop()} has no orange or amber`, () => {
      expect(read(f)).not.toMatch(OFF);
    });
  }

  it('labels the promotion card selection and reorder controls on hover', () => {
    const page = read('src/components/commander/promotions/tabs/PromotionsTab.jsx');
    expect(page).toContain('title="Select For Bulk Pause, Resume Or Delete"');
    expect(page).toContain('title="Show This Promotion Earlier On The TVs"');
  });
});
