// @vitest-environment jsdom
import { createElement as h } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { subscribeTvTakeoverStore } from '../../src/lib/commander/tvTakeoverStore';
import { nextSlideBoundary, safeSlideVideoUrl } from '../../src/lib/commander/tvSlides';
import TvSlideRotation, { useVenueDisplaySlides } from '../../src/components/commander/displays/TvSlideRotation';
import TvSlidesManager from '../../src/components/commander/displays/TvSlidesManager';
import TvSponsorManagerPanel from '../../src/components/commander/displays/TvSponsorManagerPanel';

vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn(), commanderFetchJSON: vi.fn() }));
vi.mock('../../src/lib/commander/clientAuth', () => ({ getStaffSession: () => 'staff' }));
vi.mock('../../src/lib/commander/tvTakeoverStore', () => ({ subscribeTvTakeoverStore: vi.fn() }));
vi.mock('../../src/lib/commander/useCommanderSync', () => ({ broadcastChange: vi.fn() }));
vi.mock('../../src/lib/commander/tvRealtime', () => ({ broadcastTvSignal: vi.fn() }));

const ad = { id: 'ad', category: 'sponsor', title: 'Dinner', sponsor_name: 'Garden',
  coupon_url: 'https://smarter.poker/coupon', schedule_mode: 'idle_only',
  weight: 3, time_windows: [{ days: [1], start: '06:00', end: '19:00' }],
  transition: 'fade', video_url: 'https://smarter.poker/ad.mp4', image_url: 'https://smarter.poker/ad.jpg' };
const room = { id: 'room', title: 'House rules', category: 'flyer' };
const library = { success: true, data: { slides: [ad, room], revision: 'a', impressions_by_slide: { ad: 8 } } };
const button = name => screen.getByRole('button', { name });
const payload = index => JSON.parse(commanderFetch.mock.calls[index][1].body);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  delete window.__commanderSlideImpressions;
  delete window.__commanderSlideDeviceId;
  delete window.__commanderLowBandwidth;
});

it('keeps sponsor settings through reorder, undo and edits, and syncs the other editor revision', async () => {
  commanderFetchJSON.mockResolvedValue(library);
  let rev = 0;
  commanderFetch.mockImplementation(async (_url, options) => ({
    ok: true, json: async () => ({ success: true, data: { slides: JSON.parse(options.body).slides, revision: String(++rev) } }),
  }));
  render(h(TvSlidesManager, { venueId: 1 }));
  render(h(TvSponsorManagerPanel, { venueId: 1 }));
  fireEvent.click(await screen.findByRole('button', { name: 'Move Down Dinner' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Undo Last Library Change' }));
  expect(payload(0)).toEqual({ slides: [room, ad], venue_id: 1, revision: 'a' });
  expect(payload(1)).toEqual({ slides: [ad, room], venue_id: 1, revision: '1' });
  await waitFor(() => expect(button('Edit Slide Dinner').disabled).toBe(false));
  fireEvent.click(button('Edit Slide Dinner'));
  fireEvent.click(button('Save Slide Changes'));
  await waitFor(() => expect(button('Edit Slide Dinner').disabled).toBe(false));
  expect(payload(2).slides[0]).toMatchObject(ad);
  expect(screen.getByTestId('sponsor-total-impressions').textContent).toContain('8');
  fireEvent.click(button('Edit Sponsor Dinner'));
  fireEvent.click(screen.getByTestId('save-sponsor-ad-btn'));
  await waitFor(() => expect(commanderFetch).toHaveBeenCalledTimes(4));
  expect(payload(3).revision).toBe('3');
  expect(payload(3).slides[0]).toMatchObject(ad);
});

it('blocks writes after an unavailable library or a competing edit until reloaded', async () => {
  commanderFetchJSON.mockResolvedValueOnce({ success: false }).mockResolvedValue(library);
  commanderFetch.mockResolvedValue({ ok: false, status: 409, json: async () => ({ success: false }) });
  render(h(TvSlidesManager, { venueId: 1 }));
  const reload = 'Reload Library And Discard Edits';
  await screen.findByText(reload);
  expect(button('Add Custom Slide').disabled).toBe(true);
  fireEvent.click(button(reload));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Slide Dinner' }));
  fireEvent.click(button('Save Slide Changes'));
  await screen.findByText(reload);
  expect(button('Save Slide Changes').disabled).toBe(true);
  fireEvent.click(button(reload));
  await waitFor(() => expect(button('Edit Slide Dinner').disabled).toBe(false));
  expect(commanderFetch).toHaveBeenCalledTimes(1);
});

it('uses the actual renderer in preview, falls back to poster and reports a paired play only once', () => {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const props = { slide: ad, venueId: 7, deviceId: 'tv' };
  const view = render(h(TvSlideRotation, { ...props, isPreview: true }));
  const video = view.container.querySelector('video');
  expect(video.src).toBe(ad.video_url);
  fireEvent.error(video);
  expect(screen.getByAltText(ad.title).src).toBe(ad.image_url);
  act(() => vi.advanceTimersByTime(2000));
  expect(window.__commanderSlideImpressions).toBeUndefined();
  view.rerender(h(TvSlideRotation, props));
  act(() => vi.advanceTimersByTime(2000));
  expect(window.__commanderSlideImpressions).toEqual({ ad: 1 });
  expect(window.__commanderSlideDeviceId).toBe('tv');
  view.rerender(h(TvSlideRotation, { ...props, slide: room, deviceId: 'other' }));
  expect(window.__commanderSlideDeviceId).toBe('other');
  expect(window.__commanderSlideImpressions).toEqual({ room: 1 });
  expect(commanderFetch).not.toHaveBeenCalled();
  view.unmount();
  window.__commanderLowBandwidth = true;
  render(h(TvSlideRotation, { ...props, isPreview: true }));
  expect(screen.getByAltText(ad.title).src).toBe(ad.image_url);
});

it('expires time slots and date windows on an offline TV without another settings poll', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 14, 18, 59, 59));
  subscribeTvTakeoverStore.mockImplementation((_venue, receive) => {
    receive({ displaySlides: [ad] });
    return vi.fn();
  });
  const view = renderHook(() => useVenueDisplaySlides(1, null, { isIdle: true }));
  expect(view.result.current[0]).toEqual(ad);
  act(() => vi.advanceTimersByTime(1000));
  expect(view.result.current).toEqual([]);
  expect(subscribeTvTakeoverStore).toHaveBeenCalledTimes(1);
  expect(nextSlideBoundary([{ end_date: '2026-12-14' }])).toBe(new Date(2026, 11, 15).getTime());
});

it('accepts bounded MP4/WebM uploads and refuses mislabeled, corrupt and oversize data URLs', () => {
  const mp4 = 'data:video/mp4;base64,' + btoa('\x00\x00\x00\x18ftypisom');
  expect(safeSlideVideoUrl(mp4)).toBe(mp4);
  expect(safeSlideVideoUrl(mp4.replace('mp4', 'webm'))).toBe('');
  expect(safeSlideVideoUrl(mp4 + 'x')).toBe('');
  expect(safeSlideVideoUrl(mp4 + 'A'.repeat(409600))).toBe('');
});

it('opens a draft preview for a local video, preserves it on save and never records preview plays', async () => {
  commanderFetchJSON.mockResolvedValue(library);
  commanderFetch.mockImplementation(async (_url, options) => ({
    ok: true, json: async () => ({ success: true, data: { slides: JSON.parse(options.body).slides, revision: 'b' } }),
  }));
  const view = render(h(TvSlidesManager, { venueId: 1 }));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Slide House rules' }));
  const clip = new File([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109])], 'demo.mp4', { type: 'video/mp4' });
  fireEvent.change(screen.getByLabelText(/Upload Video/), { target: { files: [clip] } });
  await screen.findByText('Remove Uploaded Video');
  fireEvent.click(screen.getByText('Preview Slide'));
  await waitFor(() => expect(view.container.querySelector('video')?.src).toMatch(/^data:video/));
  expect(window.__commanderSlideImpressions).toBeUndefined();
  fireEvent.click(button('Save Slide Changes'));
  await screen.findByText('Undo Last Library Change');
  expect(payload(0).slides[1].video_url).toMatch(/^data:video/);
});

it('leaves the local draft intact and blocks a stale save when the other editor writes', async () => {
  commanderFetchJSON.mockResolvedValue(library);
  render(h(TvSlidesManager, { venueId: 1 }));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Slide Dinner' }));
  fireEvent.change(screen.getByLabelText('Slide Title'), { target: { value: 'Dinner For Two' } });
  act(() => window.dispatchEvent(new CustomEvent('commander-slide-library', {
    detail: { venueId: 1, revision: 'b', slides: [room] },
  })));
  expect(screen.getByLabelText('Slide Title').value).toBe('Dinner For Two');
  expect(button('Save Slide Changes').disabled).toBe(true);
  expect(commanderFetch).not.toHaveBeenCalled();
});

it('prevents oversized writes before submitting the library', async () => {
  const video_url = 'data:video/mp4;base64,' + btoa('\x00\x00\x00\x18ftypisom') + 'A'.repeat(409584);
  const slides = [1, 2, 3].map(i => ({ ...room, id: String(i), title: 'Room ' + i, video_url }));
  commanderFetchJSON.mockResolvedValue({ success: true, data: { slides, revision: 'a' } });
  render(h(TvSlidesManager, { venueId: 1 }));
  fireEvent.click(await screen.findByRole('button', { name: 'Move Up Room 2' }));
  expect(screen.getByRole('alert').textContent).toContain('Exceeds 1 MB');
  expect(commanderFetch).not.toHaveBeenCalled();
});
