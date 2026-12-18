/** Seat In Cash Game: the table, and a seat or the first open one. */
import { Loader2, Armchair } from 'lucide-react';
import { SatinButton, SatinChip } from '../shared/Satin';
import dlg from './CashierDialogs.module.css';

export default function CashierCashSeatPicker({
  tables, selectedTableNum, setSelectedTableNum, selectedSeatNum, setSelectedSeatNum, selectedPlayer, qrPayload, submitting, handleSeatInCashGame,
}) {
  const currentTable = tables.find((t) => String(t.table_number) === String(selectedTableNum));
  const maxSeats = Number(currentTable?.max_seats) || 9;
  return (
    <div className={`${dlg.stack} ${dlg.tMain}`}>
      {tables.length === 0 ? (
        <p className={dlg.empty}>
          No Active Cash Tables Found At This Club.
        </p>
      ) : (
        <>
          <div className={dlg.group}>
            <label className={dlg.label}>Select Cash Table</label>
            <div className={`${dlg.tiles} ${dlg.tilesTwo}`}>
              {tables.map((t) => {
                const active = String(t.table_number) === String(selectedTableNum);
                return (
                  <SatinChip
                    key={t.id || t.table_number}
                    selected={active}
                    onClick={() => {
                      setSelectedTableNum(String(t.table_number));
                      setSelectedSeatNum('');
                    }}
                    className={`${dlg.chip} ${dlg.block}`}
                  >
                    Table {t.table_number}
                    {t.stakes ? ` (${t.stakes})` : ''}
                  </SatinChip>
                );
              })}
            </div>
          </div>

          <div className={dlg.group}>
            <label className={dlg.label}>
              Seat Number (Optional - Leave Auto For First Open Seat)
            </label>
            <div className={dlg.chipRow}>
              <SatinChip selected={selectedSeatNum === ''} onClick={() => setSelectedSeatNum('')} className={dlg.chip}>
                Auto Seat
              </SatinChip>
              {Array.from({ length: maxSeats }, (_, idx) => String(idx + 1)).map((seat) => (
                <SatinChip
                  key={seat}
                  selected={selectedSeatNum === seat}
                  onClick={() => setSelectedSeatNum(seat)}
                  className={dlg.chip}
                >
                  Seat {seat}
                </SatinChip>
              ))}
            </div>
          </div>

          <SatinButton
            variant="primary"
            size="lg"
            onClick={handleSeatInCashGame}
            disabled={submitting || !selectedPlayer || !qrPayload || !selectedTableNum}
            className={dlg.submit}
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Armchair className="w-4 h-4" />}
            {submitting ? 'Seating Player...' : 'Seat Player In Cash Game'}
          </SatinButton>
        </>
      )}
    </div>
  );
}
