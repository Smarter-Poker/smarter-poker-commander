// @vitest-environment jsdom
/**
 * Desk Stations panel: "This Computer Is:" applies the whole station in one
 * step, managers can add and save stations, desk staff cannot edit, and the
 * Scanner Health card shows this computer's numbers.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const fetchMock = vi.fn();
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: (...a) => fetchMock(...a) }));

const { default: DeskStationsPanel } = await import('../../src/components/commander/settings/DeskStationsPanel.jsx');
const { recordScannerTelemetryEvent } = await import('../../src/lib/commander/scannerHealthTelemetry');

const STATIONS = [
  { id: 'front-desk-1', name: 'Front Desk 1', scanner_type: 'eseek_m280', flatbed_auto_trigger: false, printer_protocol: 'escpos', scanner_baud: 9600, printer_format: 'cr80' },
  { id: 'cage', name: 'Cage', role: 'cage', scanner_type: 'usb_serial' },
];
const ok = (data) => ({ ok: true, status: 200, json: async () => ({ success: true, data }) });

afterEach(() => { cleanup(); localStorage.clear(); fetchMock.mockReset(); });

describe('DeskStationsPanel', () => {
  it('picking a station applies its printer, card and scanner settings on this computer', async () => {
    fetchMock.mockResolvedValueOnce(ok({ desk_customization: { desk_stations: STATIONS } }));
    localStorage.setItem('commander_staff', JSON.stringify({ role: 'cashier' }));
    render(createElement(DeskStationsPanel));
    const picker = await screen.findByTestId('desk-station-picker');
    await waitFor(() => expect(picker.querySelectorAll('option')).toHaveLength(3));
    await act(async () => { fireEvent.change(picker, { target: { value: 'front-desk-1' } }); });
    await waitFor(() => expect(localStorage.getItem('commander_active_desk_station_v1')).toBe('front-desk-1'));
    expect(localStorage.getItem('commander_flatbed_auto_trigger')).toBe('0');
    expect(localStorage.getItem('commander_id_scanner_baud')).toBe('9600');
    expect(localStorage.getItem('commander_thermal_printer_protocol')).toBe('escpos');
    expect(JSON.parse(localStorage.getItem('commander_card_print_prefs')).format).toBe('cr80');
    expect(await screen.findByText('This Computer Is Now Front Desk 1')).toBeTruthy();
    // Desk staff do not get the edit controls.
    expect(screen.queryByTestId('desk-station-add')).toBeNull();
    expect(screen.queryByTestId('desk-station-save')).toBeNull();
  });

  it('a manager adds a station and saves the list through the settings API', async () => {
    fetchMock.mockResolvedValueOnce(ok({ desk_customization: { desk_stations: STATIONS } }));
    localStorage.setItem('commander_staff', JSON.stringify({ role: 'manager' }));
    render(createElement(DeskStationsPanel));
    const add = await screen.findByTestId('desk-station-add');
    await waitFor(() => expect(screen.getByTestId('desk-station-row-cage')).toBeTruthy());
    fireEvent.click(add);
    expect(screen.getByTestId('desk-station-editor')).toBeTruthy();
    const nameInput = screen.getByLabelText('Station Name');
    fireEvent.change(nameInput, { target: { value: 'Kiosk' } });
    fetchMock.mockImplementationOnce(async (url, init) => {
      const body = JSON.parse(init.body);
      return ok({ desk_customization: { desk_stations: body.desk_customization.desk_stations } });
    });
    await act(async () => { fireEvent.click(screen.getByTestId('desk-station-save')); });
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe('/api/commander/settings');
    expect(init.method).toBe('PUT');
    const sent = JSON.parse(init.body).desk_customization.desk_stations;
    expect(sent.map((s) => s.name)).toEqual(['Front Desk 1', 'Cage', 'Kiosk']);
    expect(await screen.findByText('Desk Stations Saved')).toBeTruthy();
  });

  it('shows a Scanner Health card per station from this computer\'s scan log', async () => {
    recordScannerTelemetryEvent({ station_id: 'cage', success: true, capture_ms: 500 });
    recordScannerTelemetryEvent({ station_id: 'cage', success: false, capture_ms: 900 });
    recordScannerTelemetryEvent({ station_id: 'cage', hardware_error: true, error_code: 'Device Lost', scanner_type: 'usb_serial' });
    fetchMock.mockResolvedValueOnce(ok({ desk_customization: { desk_stations: STATIONS } }));
    render(createElement(DeskStationsPanel));
    const card = await screen.findByTestId('station-health-cage');
    expect(card.textContent).toContain('33.3%');
    expect(card.textContent).toContain('500ms');
    expect(card.textContent).toContain('Device Lost');
    expect(screen.getByTestId('station-health-front-desk-1').textContent).toContain('No Scans Recorded On This Computer Yet');
  });
});
