import { describe, it, expect } from 'vitest';
import { shouldPreserveTvDocument, markTvUpdatePending } from '../../src/lib/commander/tvFullscreenPolicy';
import { measureTvVisibleViewport } from '../../src/lib/commander/tvViewportFit';

describe('TV document lifetime preserves browser fullscreen', () => {
  const stage = { querySelector: () => ({}) };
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
