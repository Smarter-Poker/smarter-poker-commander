import { DEFAULT_TABLET_THEME, TABLET_THEMES, tabletTheme } from '../../../lib/commander/tabletTheme';
import { SatinButton } from '../shared/Satin';
import s from './TabletThemeChoices.module.css';

/** The same five venue designs in Settings and any contextual design picker. */
export default function TabletThemeChoices({ value, onChange, disabled = false }) {
  const selected = tabletTheme(value);

  return (
    <div className={s.choices} role="group" aria-label="Table Tablet Design">
      {TABLET_THEMES.map((theme) => (
        <SatinButton
          key={theme.id}
          variant="card"
          size="lg"
          pressed={selected === theme.id}
          aria-label={theme.name}
          disabled={disabled}
          onClick={() => onChange(theme.id)}
          className={s.choice}
          data-tablet-theme-choice={theme.id}
        >
          <span
            className={s.preview}
            data-theme={theme.id}
            aria-hidden="true"
            style={{
              '--preview-felt': theme.preview.felt,
              '--preview-rail': theme.preview.rail,
              '--preview-trim': theme.preview.trim,
              '--preview-room': theme.preview.room,
            }}
          >
            <span className={s.table}>
              <span className={s.felt} />
              {[0, 1, 2, 3, 4, 5].map((seat) => <span key={seat} className={s.seat} data-seat={seat} />)}
              <span className={s.dealer} />
            </span>
          </span>
          <span className={s.name}>{theme.name}</span>
          <span className={s.description}>{theme.description}</span>
          <span className={s.state}>
            {selected === theme.id ? 'Selected' : theme.id === DEFAULT_TABLET_THEME ? 'Default Design' : 'Choose Design'}
          </span>
        </SatinButton>
      ))}
    </div>
  );
}
