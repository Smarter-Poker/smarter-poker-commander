import { describe, it, expect } from 'vitest';
import { shouldPreserveTvDocument, markTvUpdatePending, silkMayRefresh, SILK_FAILING_AFTER_MS, SILK_WINDOWED_AFTER_MS } from '../../src/lib/commander/tvFullscreenPolicy';
import { measureTvVisibleViewport } from '../../src/lib/commander/tvViewportFit';

describe('TV document lifetime preserves browser fullscreen', () => {
  const stage = { querySelector: (q) => (q.includes('pairing') ? null : {}) };
  it('retains Silk across software updates, even after browser fullscreen was lost', () => {
    const win = {navigator:{userAgent:'Mozilla/5.0 Silk/112.1 AFTMA08C15'}};
    expect(shouldPreserveTvDocument(stage,win)).toBe(true);
    expect(shouldPreserveTvDocument({...stage,fullscreenElement:{}},win)).toBe(true);
  });
  it('preserves a standard fullscreen TV but allows native kiosk and standalone updates', () => {
    expect(shouldPreserveTvDocument({...stage,fullscreenElement:{}},{})).toBe(true);
    expect(shouldPreserveTvDocument(stage,{__COMMANDER_NATIVE_TV_KIOSK__:true})).toBe(false);
    expect(shouldPreserveTvDocument(stage,{navigator:{standalone:true}})).toBe(false);
    expect(shouldPreserveTvDocument(stage,{matchMedia:()=>({matches:true})})).toBe(false);
    const fullscreenMode = {matchMedia: query => ({matches: query.includes('(display-mode: fullscreen)')})};
    expect(shouldPreserveTvDocument(stage,fullscreenMode)).toBe(false);
    expect(shouldPreserveTvDocument({...stage,fullscreenElement:{}},fullscreenMode)).toBe(true);
    expect(shouldPreserveTvDocument(stage,{})).toBe(false);
    expect(shouldPreserveTvDocument({querySelector:()=>null},{navigator:{userAgent:'Silk/112'}})).toBe(false);
  });
  it('records a pending update without losing unrelated telemetry', () => {
    const win={__commanderTvTelemetry:{viewport_w:960,is_fullscreen:true}};
    markTvUpdatePending(win);
    expect(win.__commanderTvTelemetry).toEqual({viewport_w:960,is_fullscreen:true,update_pending:true});
  });
});

describe('a Silk TV with nothing to lose takes the release that repairs it', () => {
  const t0 = Date.UTC(2026, 11, 22, 18);
  const good = (at) => ({ last_good_at: at });
  it('a healthy fullscreen TV keeps its page for as long as it stays healthy', () => {
    const win = { __commanderTvTelemetry: { is_fullscreen: true, audio_unlocked: true }, __commanderTvFeedHealth: good(t0) };
    expect(silkMayRefresh(win, t0 + 60_000)).toBe(false);
    win.__commanderTvFeedHealth = good(t0 + 9 * 3_600_000);
    expect(silkMayRefresh(win, t0 + 9 * 3_600_000)).toBe(false);
  });
  it('a board with no good data for five minutes, or that only ever failed, may refresh even in fullscreen', () => {
    const win = { __commanderTvTelemetry: { is_fullscreen: true }, __commanderTvFeedHealth: good(t0) };
    expect(silkMayRefresh(win, t0 + SILK_FAILING_AFTER_MS - 1)).toBe(false);
    expect(silkMayRefresh(win, t0 + SILK_FAILING_AFTER_MS)).toBe(false);
    expect(silkMayRefresh(win, t0 + SILK_FAILING_AFTER_MS + 240_000)).toBe(true);
    const never = { __commanderTvTelemetry: { is_fullscreen: true }, __commanderTvFeedHealth: { last_error_at: new Date(t0).toISOString() } };
    expect(silkMayRefresh(never, t0)).toBe(false);
    expect(silkMayRefresh(never, t0 + 240_000)).toBe(true);
  });
  it('a stick waking from sleep is not failing: its next refresh clears the first look', () => {
    const win = { __commanderTvTelemetry: { is_fullscreen: true }, __commanderTvFeedHealth: good(t0) };
    const woke = t0 + 8 * 3_600_000;
    expect(silkMayRefresh(win, woke)).toBe(false);
    win.__commanderTvFeedHealth = good(woke + 5_000);
    expect(silkMayRefresh(win, woke + 240_000)).toBe(false);
    expect(silkMayRefresh(win, woke + 2 * 3_600_000)).toBe(false);
  });
  it('a TV out of fullscreen for ten minutes may refresh; a passing toolbar or allowed sound keeps it', () => {
    const win = { __commanderTvTelemetry: { is_fullscreen: false }, __commanderTvFeedHealth: good(t0) };
    expect(silkMayRefresh(win, t0)).toBe(false);
    win.__commanderTvFeedHealth = good(t0 + SILK_WINDOWED_AFTER_MS);
    win.__commanderTvTelemetry.is_fullscreen = true;
    expect(silkMayRefresh(win, t0 + 60_000)).toBe(false);
    win.__commanderTvTelemetry.is_fullscreen = false;
    expect(silkMayRefresh(win, t0 + SILK_WINDOWED_AFTER_MS)).toBe(false);
    const later = t0 + 2 * SILK_WINDOWED_AFTER_MS;
    win.__commanderTvFeedHealth = good(later);
    expect(silkMayRefresh(win, later)).toBe(true);
    win.__commanderTvTelemetry.audio_unlocked = true;
    expect(silkMayRefresh(win, later)).toBe(false);
  });
  it('the pairing screen always takes a release unless it is in browser fullscreen', () => {
    const win = { navigator: { userAgent: 'Mozilla/5.0 Silk/112.1' } };
    expect(shouldPreserveTvDocument({ querySelector: () => ({}) }, win)).toBe(false);
    expect(shouldPreserveTvDocument({ querySelector: (q) => (q.includes('pairing') ? null : {}) }, win)).toBe(true);
    expect(shouldPreserveTvDocument({ fullscreenElement: {}, querySelector: () => ({}) }, win)).toBe(true);
  });
});

describe('Silk visual viewport intersection', () => {
  const rect={left:0,top:0,width:960,height:540};
  it('uses the visible height when CSS viewport still includes the browser toolbar', () => {
    expect(measureTvVisibleViewport(rect,{width:960,height:484})).toEqual({width:960,height:484,offsetX:0,offsetY:0});
    expect(measureTvVisibleViewport(rect,{width:960,height:484,offsetTop:56})).toEqual({width:960,height:484,offsetX:0,offsetY:56});
  });
  it('reserves an actual header and rounds inward without inflating fractional bounds', () => {
    expect(measureTvVisibleViewport({left:0,top:60,width:960,height:480},{width:960,height:500})).toEqual({width:960,height:440,offsetX:0,offsetY:0});
    expect(measureTvVisibleViewport(rect,{width:959.9,height:483.9}).height).toBe(483);
  });
});
