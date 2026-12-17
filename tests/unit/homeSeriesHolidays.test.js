// @vitest-environment jsdom
import { it, expect, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { holidayName, holidayDates } from '../../src/lib/home-games/holidays';
import HomeSeries from '../../src/components/commander/dashboard/HomeSeries';

afterEach(() => { cleanup(); vi.useRealTimers(); });

it('names fixed and floating holidays, and nothing else', () => {
  expect(holidayName('2026-12-25')).toBe('Christmas Day');
  expect(holidayName('2027-01-01')).toBe("New Year's Day");
  expect(holidayName('2027-07-04')).toBe('Independence Day');
  expect(holidayName('2026-11-26')).toBe('Thanksgiving');
  expect(holidayName('2027-11-25')).toBe('Thanksgiving');
  expect(holidayName('2028-11-23')).toBe('Thanksgiving');
  expect(holidayName('2027-05-31')).toBe('Memorial Day');
  expect(holidayName('2026-05-25')).toBe('Memorial Day');
  expect(holidayName('2027-09-06')).toBe('Labor Day');
  expect(holidayName('2026-09-07')).toBe('Labor Day');
  for (const ordinary of ['2026-12-18', '2027-05-24', '2027-11-18', '2027-09-13', '', null, 'soon', '2027-13-40']) expect(holidayName(ordinary)).toBe('');
  expect(holidayDates(['2026-12-18', '2026-12-25', '2027-01-01', '2027-01-08'])).toEqual(['2026-12-25', '2027-01-01']);
  expect(holidayDates(null)).toEqual([]);
});

it('labels holidays in the preview and skips them in one press, keeping the rest', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-10T18:00:00Z'));
  const submit = vi.fn(async (draft) => ({ success: true, data: { created: [1, 2], skipped_dates: [] } }));
  render(createElement(HomeSeries, { group: { name: 'Friday Night Poker', zone: 'America/Chicago' }, submit, reload: () => {} }));
  fireEvent.change(screen.getByLabelText('First Date'), { target: { value: '2026-12-18' } });
  expect(screen.getByLabelText('2026-12-25 · Christmas Day').checked).toBe(true);
  expect(screen.getByLabelText("2027-01-01 · New Year's Day").checked).toBe(true);
  expect(screen.getByText('4 Games Selected')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Skip 2 Holidays' }));
  expect(screen.getByLabelText('2026-12-25 · Christmas Day').checked).toBe(false);
  expect(screen.getByLabelText('2026-12-18').checked).toBe(true);
  expect(screen.getByText('2 Games Selected')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Skip/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Schedule Games' }));
  await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(submit.mock.calls[0][0].skip_dates).toEqual(['2026-12-25', '2027-01-01']);
});

it('never offers to skip every date', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-10T18:00:00Z'));
  render(createElement(HomeSeries, { group: { name: 'Holiday Game', zone: 'America/Chicago' }, submit: vi.fn(), reload: () => {} }));
  fireEvent.change(screen.getByLabelText('First Date'), { target: { value: '2026-12-25' } });
  fireEvent.change(screen.getByLabelText('Dates'), { target: { value: '1' } });
  expect(screen.getByLabelText('2026-12-25 · Christmas Day')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Skip/ })).toBeNull();
});
