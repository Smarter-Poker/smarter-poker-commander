/**
 * Lazy-Loaded Add Table / Bulk Provision Modal for /commander/tables
 * Extracted via next/dynamic({ ssr: false }) to reduce First-Load JS on /commander/tables.
 */
import { useState } from 'react';
import { X } from 'lucide-react';

export default function AddTableModal({ defaultStartNumber, onClose, onSubmit }) {
  const [tableNumber, setTableNumber] = useState(defaultStartNumber || 1);
  const [tableName, setTableName] = useState('');
  const [maxSeats, setMaxSeats] = useState(9);
  const [bulkCount, setBulkCount] = useState(1);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setSubmitting(true);
    const startNum = parseInt(tableNumber, 10) || 1;
    if (bulkCount > 1) {
      const batch = Array.from({ length: bulkCount }, (_, i) => ({
        table_number: startNum + i,
        table_name: null,
        max_seats: maxSeats,
      }));
      await onSubmit(batch);
    } else {
      await onSubmit({
        table_number: startNum,
        table_name: tableName.trim() || null,
        max_seats: maxSeats,
      });
    }
    setSubmitting(false);
  }

  return (
    <div
      style={{
        position: 'fixed', inset: 0, background: 'rgba(4,13,24,0.75)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 100, padding: '16px',
      }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Add Table"
        style={{ background: '#0A1829', border: '1px solid #2A4560', borderRadius: '12px', width: '100%', maxWidth: '420px' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ padding: '16px', borderBottom: '1px solid #2A4560', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ color: '#fff', fontWeight: 700, fontSize: '16px' }}>Add Table</h2>
          <button type="button" onClick={onClose} aria-label="Close Add Table Modal" style={{ background: 'none', border: 'none', cursor: 'pointer' }}>
            <X size={20} color="#BDD0E2" />
          </button>
        </div>
        <form onSubmit={handleSubmit} style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div>
            <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>
              Add Multiple Tables
            </label>
            <div style={{ display: 'flex', gap: '6px' }}>
              {[1, 5, 10, 20].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setBulkCount(n)}
                  style={{
                    flex: 1, minHeight: 40, padding: '8px', fontSize: '14px', fontWeight: 600,
                    borderRadius: '6px', border: 'none', cursor: 'pointer',
                    background: bulkCount === n ? '#1054AE' : '#132A42',
                    color: bulkCount === n ? '#fff' : '#BDD0E2',
                  }}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>
              {bulkCount > 1
                ? `Starting Table Number (${bulkCount} Tables: ${tableNumber} - ${tableNumber + bulkCount - 1})`
                : 'Table Number'}
            </label>
            <input
              type="number"
              value={tableNumber}
              onChange={(e) => setTableNumber(parseInt(e.target.value, 10) || 1)}
              min="1"
              required
              style={{
                width: '100%', height: '44px', padding: '0 12px',
                background: '#040D18', border: '1px solid #2A4560', borderRadius: '8px',
                color: '#F2F7FF', fontSize: '14px', outline: 'none',
              }}
            />
          </div>
          {bulkCount <= 1 && (
            <div>
              <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>
                Table Name (Optional)
              </label>
              <input
                type="text"
                value={tableName}
                onChange={(e) => setTableName(e.target.value)}
                placeholder="Feature Table, VIP Table"
                style={{
                  width: '100%', height: '44px', padding: '0 12px',
                  background: '#040D18', border: '1px solid #2A4560', borderRadius: '8px',
                  color: '#F2F7FF', fontSize: '14px', outline: 'none',
                }}
              />
            </div>
          )}
          <div>
            <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>
              Max Seats Per Table
            </label>
            <div style={{ display: 'flex', gap: '6px' }}>
              {[6, 8, 9, 10].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setMaxSeats(n)}
                  style={{
                    flex: 1, minHeight: 40, padding: '8px', fontSize: '14px', fontWeight: 600,
                    borderRadius: '6px', border: 'none', cursor: 'pointer',
                    background: maxSeats === n ? '#1054AE' : '#132A42',
                    color: maxSeats === n ? '#fff' : '#BDD0E2',
                  }}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '10px', marginTop: '4px' }}>
            <button
              type="button"
              onClick={onClose}
              style={{
                flex: 1, minHeight: 44, padding: '12px', background: '#132A42', color: '#BDD0E2',
                fontWeight: 600, borderRadius: '8px', border: '1px solid #2A4560', cursor: 'pointer', fontSize: '14px',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              style={{
                flex: 2, minHeight: 44, padding: '12px', background: '#1054AE', color: '#fff',
                fontWeight: 700, borderRadius: '8px', border: 'none', cursor: 'pointer', fontSize: '14px',
                opacity: submitting ? 0.5 : 1,
              }}
            >
              {submitting ? 'Adding...' : bulkCount > 1 ? `Add ${bulkCount} Tables` : 'Add Table'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
