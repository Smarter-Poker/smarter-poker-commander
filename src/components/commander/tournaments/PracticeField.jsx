import { useState } from 'react';
import { SatinButton } from '../shared/Satin';
import { simulateField } from '../../../lib/commander/simulateField';

export default function PracticeField() {
  const [size, setSize] = useState('100');
  const [report, setReport] = useState(null);
  const valid = Number.isInteger(Number(size)) && Number(size)>=10 && Number(size)<=10000;
  return (
    <section className="cmd-card p-4 mb-4 space-y-3" aria-label="Tournament Simulation">
      <h2 className="text-xl font-bold">Tournament Simulation</h2>
      <p>Local Practice Only. No Live Entries, Payments, Printing Or Posts.</p>
      <p>$100 + $20 • 15,000 Chips • 20% Rebuys • 25% Add-Ons At $50 • Top 10% Paid</p>
      <div className="flex flex-wrap gap-3 items-end">
        <label>Players (10 To 10,000)
          <input className="block rounded-lg p-3 mt-1" type="number" min="10" max="10000" value={size}
            onChange={e=>{setSize(e.target.value);setReport(null);}} />
        </label>
        <SatinButton variant="primary" disabled={!valid} onClick={()=>setReport(simulateField(Number(size)))}>Run Simulation</SatinButton>
      </div>
      <div role="status">
        {report && <>
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-4 my-4">
            {Object.entries({Entries:report.entries,Rebuys:report.rebuys,'Add-Ons':report.addons,
              'Prize Pool':report.pool,'House Fees':report.fees,'Paid Places':report.places,
              'Total Chips':report.chips,'Opening Tables':report.tables,'Dealer Strings':report.strings,
              'Seat Changes':report.moves}).map(([label,value])=>(
              <div key={label}><dt>{label}</dt><dd className="text-lg font-bold">
                {['Prize Pool','House Fees'].includes(label) ? '$' : ''}{value.toLocaleString('en-US')}
              </dd></div>
            ))}
          </dl>
          <ul className="grid gap-2 sm:grid-cols-2">{report.checks.map(c=>(
            <li key={c.name}>{c.name} • <strong>{c.pass?'Passed':'Failed'}</strong></li>
          ))}</ul>
          <p className="mt-3">Sample Payout Ladder And Ticket Lookup Only. Verify Cashier Devices Separately.</p>
        </>}
      </div>
    </section>
  );
}
