/** The camera while a card is being scanned. */
import { SatinButton } from '../shared/Satin';

export default function CashierCameraView({ videoRef, cancelScan }) {
  return (
    <div className="mx-2 mb-2 rounded-2xl overflow-hidden border-2 border-[#445E77] bg-black relative">
      <video ref={videoRef} className="w-full aspect-[4/3] object-cover" playsInline muted />
      <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
        <div className="w-48 h-48 border-2 border-white/30 rounded-2xl" />
      </div>
      <SatinButton
        variant="danger"
        size="sm"
        onClick={cancelScan}
        className="absolute top-3 right-3 px-4 py-2 text-sm font-bold z-10"
      >
        Stop Scanning
      </SatinButton>
    </div>
  );
}
