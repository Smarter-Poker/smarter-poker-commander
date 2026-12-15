/**
 * Weekly social recap card (2026-12-13). Draws a 1080 x 1350 branded image
 * of the current Top 10, the week's biggest movers and the next event, ready
 * for Instagram, Facebook or the club's Smarter.Poker page. Browser-only
 * (canvas); returns a PNG data URL.
 */

import { parseLeagueConfig } from './leagueConfig';

const W = 1080;
const H = 1350;

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fit(ctx, text, maxWidth) {
  let t = String(text || '');
  while (t.length > 1 && ctx.measureText(t).width > maxWidth) t = t.slice(0, -1);
  return t.length < String(text || '').length ? `${t.slice(0, -1)}.` : t;
}

/** Pure: what the card says. Exported for tests. */
export function recapCardContent({ league, board }) {
  const standings = Array.isArray(board?.standings) ? board.standings : [];
  const movers = [...standings].filter(s => Number(s.rank_delta) > 0).sort((a, b) => b.rank_delta - a.rank_delta).slice(0, 3);
  const week = Number(board?.summary?.total_events) || 0;
  return {
    title: league?.name || 'Poker League',
    subtitle: `${league?.season ? `${league.season} · ` : ''}Week ${week} Standings`,
    top: standings.slice(0, 10).map(s => ({ rank: s.rank, name: s.player_name || 'Player', points: Number(s.points) || 0, delta: s.rank_delta, clinched: Boolean(s.clinched) })),
    movers: movers.map(s => ({ name: s.player_name || 'Player', delta: s.rank_delta })),
    sponsor: parseLeagueConfig(league?.scoring_system).sponsor?.name || null,
    sponsor_logo_url: parseLeagueConfig(league?.scoring_system).sponsor?.logo_url || null,
    footer: board?.summary?.events_remaining > 0 ? `${board.summary.events_remaining} Events Left · Cut Line Top ${board.summary.cut_line_rank || '-'}` : 'Final Standings',
  };
}

export async function drawLeagueRecapCard({ league, board }) {
  if (typeof document === 'undefined') throw new Error('Recap Card Needs A Browser');
  const c = recapCardContent({ league, board });
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#061224');
  bg.addColorStop(0.55, '#0B2447');
  bg.addColorStop(1, '#0C55C0');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Satin frame
  ctx.strokeStyle = 'rgba(189,208,226,0.55)';
  ctx.lineWidth = 6;
  roundRect(ctx, 30, 30, W - 60, H - 60, 36);
  ctx.stroke();

  ctx.fillStyle = '#F2F7FF';
  ctx.font = 'bold 64px Inter, Arial, sans-serif';
  ctx.fillText(fit(ctx, c.title, W - 160), 80, 150);
  ctx.fillStyle = '#9FB3C8';
  ctx.font = '36px Inter, Arial, sans-serif';
  ctx.fillText(fit(ctx, c.subtitle, W - 160), 80, 205);

  let y = 270;
  for (const row of c.top) {
    roundRect(ctx, 70, y, W - 140, 70, 16);
    ctx.fillStyle = row.rank <= 3 ? 'rgba(16,84,174,0.55)' : 'rgba(13,25,46,0.75)';
    ctx.fill();
    ctx.fillStyle = '#F2F7FF';
    ctx.font = 'bold 34px Inter, Arial, sans-serif';
    ctx.fillText(String(row.rank), 100, y + 46);
    ctx.font = '34px Inter, Arial, sans-serif';
    ctx.fillText(fit(ctx, row.name, 560), 170, y + 46);
    if (row.delta) {
      ctx.fillStyle = row.delta > 0 ? '#1054AE' : '#F87171';
      ctx.font = 'bold 28px Inter, Arial, sans-serif';
      ctx.fillText(`${row.delta > 0 ? '+' : '-'}${Math.abs(row.delta)}`, 760, y + 45);
    }
    ctx.fillStyle = '#F2F7FF';
    ctx.font = 'bold 34px Inter, Arial, sans-serif';
    const pts = `${row.points.toLocaleString()} PTS`;
    ctx.fillText(pts, W - 100 - ctx.measureText(pts).width, y + 46);
    y += 82;
  }

  y += 20;
  ctx.fillStyle = '#1054AE';
  ctx.font = 'bold 34px Inter, Arial, sans-serif';
  ctx.fillText('BIGGEST MOVERS', 80, y);
  ctx.fillStyle = '#F2F7FF';
  ctx.font = '32px Inter, Arial, sans-serif';
  ctx.fillText(fit(ctx, c.movers.length ? c.movers.map(m => `${m.name} +${m.delta}`).join('   ') : 'Everyone Held Their Spot', W - 160), 80, y + 48);

  ctx.fillStyle = '#9FB3C8';
  ctx.font = '30px Inter, Arial, sans-serif';
  ctx.fillText(fit(ctx, c.footer, W - 160), 80, H - 120);
  if (c.sponsor) {
    ctx.fillStyle = '#BDD0E2';
    ctx.font = '28px Inter, Arial, sans-serif';
    ctx.fillText(fit(ctx, `Presented By ${c.sponsor}`, W - 160), 80, H - 75);
  }
  if (c.sponsor_logo_url && typeof Image !== 'undefined') {
    try {
      const logoImg = await new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        const timer = setTimeout(() => reject(new Error('timeout')), 2500);
        img.onload = () => { clearTimeout(timer); resolve(img); };
        img.onerror = (e) => { clearTimeout(timer); reject(e); };
        img.src = c.sponsor_logo_url;
      });
      ctx.drawImage(logoImg, W - 220, 76, 130, 64);
    } catch { /* non-blocking if CORS or offline */ }
  }
  ctx.fillStyle = '#F2F7FF';
  ctx.font = 'bold 30px Inter, Arial, sans-serif';
  const brand = 'SMARTER.POKER';
  ctx.fillText(brand, W - 80 - ctx.measureText(brand).width, H - 120);

  return canvas.toDataURL('image/png');
}
