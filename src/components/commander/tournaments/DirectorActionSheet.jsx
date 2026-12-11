import { useEffect, useRef } from 'react';

export default function DirectorActionSheet({ label, onClose, busy, children }) {
  const dialog = useRef(null);
  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog ref={dialog} aria-label={label}
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
      onClick={event => { if (event.target === dialog.current && !busy) onClose(); }}
      className="fixed inset-0 m-0 h-full max-h-full w-full max-w-full bg-transparent text-white backdrop:bg-black/60">
      <div className="pointer-events-none flex min-h-full items-end justify-center">
        <div className="pointer-events-auto w-full max-w-lg overflow-y-auto rounded-t-2xl bg-[#0A1829] p-5 max-h-[90dvh]">
          {children}
        </div>
      </div>
    </dialog>
  );
}
