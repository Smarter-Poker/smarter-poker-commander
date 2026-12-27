import { memo } from 'react';

const times = {
  en: new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'long' }),
  es: new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeStyle: 'long' }),
};

// Clock ticks should never force every historical article to render again.
export default memo(function TournamentStory({
  lang, headline, body, reporter, published, photo, category, level, isBreak, sb, bb, ante,
}) {
  const es = lang === 'es';
  const timestamp = Date.parse(published);
  const number = n => n.toLocaleString(es ? 'es-ES' : 'en-US');
  const tag = category === 'hand_update' ? (es ? 'Crónica' : 'Coverage') : category.replace(/_/g, ' ');
  return (
    <article className="space-y-3 [overflow-wrap:anywhere] py-5 sm:py-7">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-[#132A42] px-3 py-2 text-sm font-semibold tabular-nums text-[#F2F7FF]">
        <span className="uppercase tracking-wider text-xs">{tag}</span>
        {isBreak && <span>{es ? 'Descanso' : 'Break'}</span>}
        {level > 0 && <span>{es ? 'Nivel' : 'Level'} {level}</span>}
        {bb > 0 && <span>{es ? 'Ciegas' : 'Blinds'} {number(sb)} / {number(bb)}</span>}
        {ante > 0 && <span>Ante {number(ante)}</span>}
      </div>
      <h3 className="text-xl sm:text-2xl font-extrabold leading-tight text-white">{headline}</h3>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-[#BDD0E2]">
        <span>{es ? 'Por' : 'By'} {reporter}</span>
        {Number.isFinite(timestamp) && <time dateTime={published}>{times[lang].format(timestamp)}</time>}
      </div>
      {photo && (
        <a href={photo} target="_blank" rel="noopener noreferrer" className="block">
          <img src={photo} alt={headline} loading="lazy" decoding="async"
            className="mx-auto max-h-[75vh] w-full object-contain rounded-lg" />
        </a>
      )}
      {body && body.split(/\r?\n\s*\r?\n/).map((paragraph, index) => (
        <p key={index} className="text-base leading-relaxed whitespace-pre-wrap text-[#F2F7FF]">{paragraph}</p>
      ))}
    </article>
  );
});
