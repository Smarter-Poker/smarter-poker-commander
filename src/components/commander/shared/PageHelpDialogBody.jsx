import { useEffect, useRef } from 'react';
import { SatinButton } from './Satin';

/** Loaded only while help is open; the parent retains the dialog lifecycle.
 *  Its keys are satin primitives, so the raised edge and lower shadow do not
 *  depend on a page sweep reaching the help sheet's portal. */
export default function PageHelpDialogBody({ titleId, step, index, tour, last, close, setIndex, labels, caption }) {
  const rootRef = useRef(null);
  useEffect(() => {
    const dialogEl = rootRef.current?.closest?.('[role=dialog], [data-satin-dialog]');
    if (dialogEl && typeof document !== 'undefined' && !dialogEl.contains(document.activeElement)) {
      const firstBtn = dialogEl.querySelector('button:not([disabled])');
      (firstBtn || dialogEl).focus?.({ preventScroll: true });
    }
  }, []);

  return (
    <div ref={rootRef}>
      <div className="flex items-center justify-between gap-3">
        <span className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-[#F2F7FF]">
          {caption}
        </span>
        <SatinButton
          variant="ghost"
          size="sm"
          className="text-xs text-[#BDD0E2] hover:text-white"
          aria-label={labels.close}
          onClick={close}
        >
          Close
        </SatinButton>
      </div>
      <h2 id={titleId} className="mt-2 text-lg font-extrabold leading-tight text-[#F2F7FF]">
        {step.title}
      </h2>
      <p className="mt-1.5 text-sm leading-relaxed text-[#BDD0E2]">{step.body}</p>
      <div className="mt-3.5 flex flex-wrap gap-1.5" aria-hidden="true">
        {tour.map((s, i) => (
          <span
            key={`${s.title}-${i}`}
            className={`h-1.5 w-1.5 rounded-full ${i === index ? 'bg-[#0C55C0]' : 'bg-[#BDD0E2] opacity-40'}`}
          />
        ))}
      </div>
      <div className="mt-3.5 grid grid-cols-2 gap-2.5">
        {index > 0 ? (
          <SatinButton
            variant="secondary"
            size="lg"
            className="text-sm"
            onClick={() => setIndex((i) => Math.max(0, i - 1))}
          >
            {labels.back}
          </SatinButton>
        ) : (
          <SatinButton
            variant="secondary"
            size="lg"
            className="text-sm"
            onClick={close}
          >
            {labels.dismiss}
          </SatinButton>
        )}
        {last ? (
          <SatinButton
            variant="primary"
            size="lg"
            className="text-sm"
            onClick={close}
          >
            {labels.done}
          </SatinButton>
        ) : (
          <SatinButton
            variant="primary"
            size="lg"
            className="text-sm"
            onClick={() => setIndex((i) => Math.min(tour.length - 1, i + 1))}
          >
            {index === 0 ? labels.start : labels.next}
          </SatinButton>
        )}
      </div>
    </div>
  );
}
