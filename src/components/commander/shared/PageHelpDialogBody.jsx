/** Loaded only while help is open; the parent retains the dialog lifecycle. */
export default function PageHelpDialogBody({ titleId, step, index, tour, last, close, setIndex, labels, caption }) {
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <span className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-[#F2F7FF]">
          {caption}
        </span>
        <button
          type="button"
          className="min-h-[32px] rounded-lg px-3 text-xs font-semibold text-[#BDD0E2] hover:text-white active:bg-[#132A42]"
          aria-label={labels.close}
          onClick={close}
        >
          Close
        </button>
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
          <button
            type="button"
            className="min-h-[44px] rounded-xl bg-[#132A42] text-sm font-semibold text-[#F2F7FF] active:bg-[#1B3753]"
            onClick={() => setIndex((i) => Math.max(0, i - 1))}
          >
            {labels.back}
          </button>
        ) : (
          <button
            type="button"
            className="min-h-[44px] rounded-xl bg-[#132A42] text-sm font-semibold text-[#F2F7FF] active:bg-[#1B3753]"
            onClick={close}
          >
            {labels.dismiss}
          </button>
        )}
        {last ? (
          <button
            type="button"
            className="min-h-[44px] rounded-xl bg-[#0C55C0] text-sm font-semibold text-white active:bg-[#0A4AA8]"
            onClick={close}
          >
            {labels.done}
          </button>
        ) : (
          <button
            type="button"
            className="min-h-[44px] rounded-xl bg-[#0C55C0] text-sm font-semibold text-white active:bg-[#0A4AA8]"
            onClick={() => setIndex((i) => Math.min(tour.length - 1, i + 1))}
          >
            {index === 0 ? labels.start : labels.next}
          </button>
        )}
      </div>
    </>
  );
}
