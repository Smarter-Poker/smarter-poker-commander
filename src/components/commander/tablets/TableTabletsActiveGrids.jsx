/**
 * Active Tournament & Cash Table Cards Grid (Phase-5 P5-06 monolith modularization).
 * Extracted from `pages/commander/table-tablets.js` so the main fleet page stays
 * lean and modular.
 */
import { SatinButton } from '../shared/Satin';

export default function TableTabletsActiveGrids({
  activeTournamentTables,
  activeCashTables,
  tableHeading,
  pendingDirectivesByTable,
  getTableGame,
  getSeatedCount,
  formatStakes,
  getFullGameName,
  openTableFullscreen,
  openDealerScan,
  renderTableVisual,
  renderCardTelemetryStrip,
}) {
  return (
    <>
      {activeTournamentTables.length > 0 && (
        <>
          <h2 style={{ fontSize: 15, fontWeight: 700, color: '#F2F7FF', textTransform: 'uppercase', letterSpacing: 1, margin: '0 0 6px', display: 'flex', alignItems: 'center', gap: 8 }}>
            Tournament Tables ({activeTournamentTables.length})
          </h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(510px, 100%), 1fr))', gap: 18, marginBottom: 22 }}>
            {activeTournamentTables.map((table) => {
              const tNum = table.table_number || table.number;
              const maxSeats = table.max_seats || 9;
              const seatedCount = getSeatedCount(table);

              return (
                <div
                  key={table.id || tNum}
                  data-dark-surface="true"
                  onClick={() => openTableFullscreen(table)}
                  style={{
                    background: 'var(--sd-navy)',
                    boxShadow: 'var(--sd-panel-depth)',
                    border: '1px solid #527698',
                    borderRadius: 16,
                    cursor: 'pointer',
                    overflow: 'hidden',
                    transition: 'border-color 0.2s, transform 0.2s',
                  }}
                >
                  <div className={`${tableHeading.heading} ${tableHeading.tablet}`} style={{ padding: '6px 12px' }}>
                    <div>
                      <div style={{ fontSize: 18, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6 }}>
                        {table.tournament?.name || 'Tournament'}
                      </div>
                      <div style={{ fontSize: 14, opacity: 0.9 }}>
                        Table {tNum} · {table.tournament?.buyin_amount > 0 ? `$${table.tournament.buyin_amount}${table.tournament.buyin_fee ? `+$${table.tournament.buyin_fee}` : ''}  Buy-In` : 'Freeroll'} · {maxSeats}-Max
                      </div>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 16, fontWeight: 700 }}>
                        {seatedCount}/{maxSeats} Seated
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <div style={{ width: 8, height: 8, borderRadius: '50%', background: '#fff', animation: 'pulse 2s infinite' }} />
                        <span style={{ fontSize: 11, fontWeight: 700, opacity: 0.9 }}>TOURNAMENT</span>
                      </div>
                      {pendingDirectivesByTable[tNum] > 0 && (
                        <span
                          style={{
                            marginTop: 2,
                            padding: '2px 7px',
                            borderRadius: 999,
                            background: '#061321',
                            border: '1px solid #1054AE',
                            color: '#F2F7FF',
                            fontSize: 10,
                            fontWeight: 800,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          {pendingDirectivesByTable[tNum]} Pending
                        </span>
                      )}
                    </div>
                  </div>
                  <div style={{ padding: '4px 8px 6px' }}>
                    {renderTableVisual(table)}
                  </div>
                  {renderCardTelemetryStrip(tNum)}
                </div>
              );
            })}
          </div>
        </>
      )}

      {activeCashTables.length > 0 && (
        <>
          <h2 style={{ fontSize: 14, fontWeight: 700, color: '#BDD0E2', textTransform: 'uppercase', letterSpacing: 1, margin: '0 0 12px', display: 'flex', alignItems: 'center', gap: 8 }}>
            Active Cash Tables ({activeCashTables.length})
          </h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(380px, 100%), 1fr))', gap: 18, marginBottom: 24 }}>
            {activeCashTables.map((table) => {
              const tNum = table.table_number || table.number;
              const maxSeats = table.max_seats || 9;
              const game = getTableGame(table);
              const seatedCount = getSeatedCount(table);

              return (
                <div
                  key={table.id || tNum}
                  data-dark-surface="true"
                  onClick={() => openTableFullscreen(table)}
                  style={{
                    background: 'var(--sd-navy)',
                    boxShadow: 'var(--sd-panel-depth)',
                    border: '1px solid #527698',
                    borderRadius: 16,
                    cursor: 'pointer',
                    overflow: 'hidden',
                    transition: 'border-color 0.2s, transform 0.2s',
                  }}
                >
                  <div className={`${tableHeading.heading} ${tableHeading.tablet}`} style={{ padding: '12px 16px' }}>
                    <div>
                      <div style={{ fontSize: 16, fontWeight: 800 }}>
                        {formatStakes(game?.stakes || table.stakes)} {getFullGameName(game?.game_type || table.game_type)}
                      </div>
                      <div style={{ fontSize: 13, opacity: 0.9 }}>
                        Table {tNum}{table.table_name && table.table_name !== `Table ${tNum}` ? ` · ${table.table_name}` : ''} · {maxSeats}-Max
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      {pendingDirectivesByTable[tNum] > 0 && (
                        <span
                          style={{
                            padding: '3px 8px',
                            borderRadius: 999,
                            fontSize: 11,
                            fontWeight: 800,
                            background: '#061321',
                            border: '1px solid #1054AE',
                            color: '#F2F7FF',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          {pendingDirectivesByTable[tNum]} Pending
                        </span>
                      )}
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        onClick={(e) => { e.stopPropagation(); openDealerScan(tNum); }}
                        style={{ minHeight: 44 }}
                        title="Scan Dealer QR Code"
                      >
                        Dealer
                      </SatinButton>
                      <span
                        style={{
                          padding: '4px 10px',
                          borderRadius: 20,
                          fontSize: 11,
                          fontWeight: 700,
                          background: 'rgba(255,255,255,0.2)',
                          textTransform: 'uppercase',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 4,
                        }}
                      >
                        {seatedCount}/{maxSeats} Seated
                      </span>
                    </div>
                  </div>
                  {renderTableVisual(table, false)}
                  {renderCardTelemetryStrip(tNum)}
                </div>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}
