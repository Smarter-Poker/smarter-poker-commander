/** Find the player by card, camera, name or phone, without leaving the window. */
import { QrCode, Loader2, Search } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import { classifyHardwareScan } from '../../../lib/commander/hardwareWedge';
import { memberSearchRefusal } from './cashierRegistrationRules';
import dlg from './CashierDialogs.module.css';

export default function CashierPlayerLookup({
  scanInputRef, videoRef, scanInput, setScanInput, scanningCode, handleManualCodeScan, cameraOn, startCamera, stopCamera, nameQuery, setNameQuery, nameLoading, nameError, nameResults, nameSearchedFor, resetNameSearch, lookupByCode, handlePickSearchResult,
}) {
  return (
    <div className={dlg.panelStack}>
      <p className={dlg.labelPlain}>
        Scan A Member QR Card (Camera Or Bluetooth / USB Scanner) Or Enter Card Number
      </p>
      <form onSubmit={handleManualCodeScan} className={dlg.fieldRow}>
        <SatinInput
          ref={scanInputRef}
          type="text"
          value={scanInput}
          onChange={(e) => setScanInput(e.target.value)}
          placeholder="Scan QR Code Or Card Number..."
          className={dlg.field}
        />
        <SatinButton variant="primary" type="submit" disabled={scanningCode || !scanInput.trim()} className={dlg.touch}>
          {scanningCode ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Lookup'}
        </SatinButton>
      </form>
      {cameraOn && (
        <div
          data-testid="cashier-seat-tourn-camera"
          className={dlg.camera}
        >
          <video ref={videoRef} playsInline muted />
          <div className={dlg.cameraAim}>
            <div />
          </div>
        </div>
      )}
      <SatinButton
        variant={cameraOn ? 'danger' : 'secondary'}
        onClick={() => (cameraOn ? stopCamera() : startCamera())}
        data-testid="cashier-seat-tourn-camera-toggle"
        className={`${dlg.touch} ${dlg.block}`}
      >
        <QrCode className="w-4 h-4" aria-hidden="true" />
        {cameraOn ? 'Stop Camera' : 'Scan With Camera'}
      </SatinButton>
      <div className={dlg.group} data-testid="cashier-seat-tourn-find-by-name">
        <label htmlFor="cashier-seat-tourn-name-search" className={dlg.labelPlain}>
          Find By Name Or Phone
        </label>
        <div className={dlg.fieldIcon}>
          <Search className="w-4 h-4" aria-hidden="true" />
          <SatinInput
            id="cashier-seat-tourn-name-search"
            data-testid="cashier-seat-tourn-name-search"
            type="search"
            autoComplete="off"
            value={nameQuery}
            onChange={(e) => setNameQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              // A card read that lands in this box is still a card read.
              const typed = (e.currentTarget?.value ?? nameQuery).trim();
              const parsed = classifyHardwareScan(typed);
              if ((parsed.kind === 'member_card' || parsed.kind === 'satellite_voucher') && parsed.code) {
                resetNameSearch();
                lookupByCode(parsed.code);
              }
            }}
            placeholder="Search By Name Or Phone..."
            className={dlg.field}
          />
          {nameLoading && (
            <Loader2 className={`w-4 h-4 animate-spin ${dlg.fieldBusy}`} aria-hidden="true" />
          )}
        </div>
        {nameError && (
          <p role="alert" data-testid="cashier-seat-tourn-name-error" className={dlg.alertText}>{nameError}</p>
        )}
        {nameResults.length > 0 && (
          <ul className={dlg.list} aria-label="Matching Members">
            {nameResults.map((m) => {
              const name = m.name || `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Unknown';
              const refusal = memberSearchRefusal(m);
              return (
                <li key={m.id}>
                  <SatinButton
                    variant="card"
                    disabled={Boolean(refusal)}
                    onClick={() => handlePickSearchResult(m)}
                    data-testid="cashier-seat-tourn-name-result"
                    className={`${dlg.result} ${refusal ? dlg.resultRefused : ''}`}
                  >
                    <span className={dlg.rowCopy}>
                      <span className={dlg.playerName}>{name}</span>
                      <span className={`${dlg.playerMeta} ${dlg.mono}`}>
                        {m.member_number ? `Card #${m.member_number}` : 'No Card Number'}
                      </span>
                    </span>
                    {refusal && (
                      <span className={`${dlg.badge} ${dlg.badgeDanger}`}>
                        {refusal}
                      </span>
                    )}
                  </SatinButton>
                </li>
              );
            })}
          </ul>
        )}
        {!nameLoading && !nameError && nameResults.length === 0 && nameSearchedFor && nameSearchedFor === nameQuery.trim() && (
          <p className={dlg.hint} data-testid="cashier-seat-tourn-name-empty">No Players Found</p>
        )}
      </div>
    </div>
  );
}
