import { describe, expect, it, vi } from 'vitest';
import { openPrintReport } from '../../src/lib/commander/reportExport';
import { openTabletSeatSlipPreview } from '../../src/lib/commander/tabletSeatSlipPreview';

vi.mock('../../src/lib/commander/reportExport', () => ({ openPrintReport: vi.fn() }));

describe('tablet browser print preview', () => {
  it('preserves report fields and renders roster values as text', () => {
    const receipt = {
      venueName: 'Club <Ace>',
      title: 'TABLE "ROSTER" SLIP',
      lines: [{ label: 'Seat 3 & 4', value: "<img src=x onerror='alert(1)'>" }],
    };
    openTabletSeatSlipPreview(receipt);

    expect(openPrintReport).toHaveBeenCalledOnce();
    const [report] = openPrintReport.mock.calls[0];
    expect(report).toMatchObject({
      title: 'Club <Ace> - TABLE "ROSTER" SLIP',
      venueName: receipt.venueName,
      sections: [{
        title: receipt.title,
        headers: ['Field', 'Detail'],
        rows: [['Seat 3 & 4', "<img src=x onerror='alert(1)'>"]],
      }],
    });
    expect(report.html).toContain('Club &lt;Ace&gt;');
    expect(report.html).toContain('TABLE &quot;ROSTER&quot; SLIP');
    expect(report.html).toContain('Seat 3 &amp; 4');
    expect(report.html).toContain('&lt;img src=x onerror=&#39;alert(1)&#39;&gt;');
    expect(report.html).not.toContain('<img');
  });
});
