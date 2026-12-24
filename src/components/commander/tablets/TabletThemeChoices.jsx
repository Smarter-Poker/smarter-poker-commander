import { DEFAULT_TABLET_THEME, TABLET_THEMES, tabletTheme } from '../../../lib/commander/tabletTheme';
import { SatinButton } from '../shared/Satin';
import s from './TabletThemeChoices.module.css';
import { tabletTableArt } from '../shared/ClubArenaTable';
import SeatPortrait from './SeatPortrait';
import { TabletActionIcon } from './TabletActionIcon';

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
          <TabletDesignPreview theme={theme.id} />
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

// This non-interactive sample uses the live table artwork, seat frame, brand,
// and service icon classes. No real venue or player information is embedded.
const EXAMPLE_PLAYERS = ['Player One','Player Two','Player Three','Player Four','Player Five','Player Six','Player Seven'];
const EXAMPLE_ACTIONS = [['floor','Call Floor'],['chips','Chip Runner'],['food','Food / Drink'],['high-hand','High Hand'],['tournament-clock','Tournament Clock'],['call-clock','Call Clock']];
function TabletDesignPreview({ theme }) {
  return (
    <span className="tt-premium tt-design-preview" data-tablet-theme={theme} aria-hidden="true">
      <span className="tt-preview-header"><strong>TABLE 04</strong><span>POKER ROOM</span><span>Nightly Bounty</span><span>7 / 9 Seated</span><span>Unlock</span></span>
      <span className="tt-preview-board">
        <span data-tablet-theme-art={theme} style={{position:'absolute',top:'50%',left:'50%',width:'100%',height:'100%',transform:'translate(-50%,-50%)',backgroundImage:`url(${tabletTableArt(theme)})`}} />
        {Array.from({ length: 9 }, (_,i) => {
          const player = EXAMPLE_PLAYERS[i];
          return <span key={i} className="ca-seat" data-seat={i+1} data-empty={player ? undefined : 'true'}>
            <span className="tt-seat-number">{i+1}</span>
            <span className="ca-seat__avatar">{player ? <SeatPortrait player={{}} seat={i+1} /> : <span className="tt-open-plus">+</span>}</span>
            <span className="ca-seat__text">
              <span className="ca-seat__name">{player || 'Open Seat'}</span>
              <span className="ca-seat__meta">{player ? '15,000 Chips' : 'Tap To Seat'}</span>
            </span>
          </span>;
        })}
        <span className="ca-seat-center">
          <span className="tt-felt-identity">
            <span className="tt-felt-wordmark"><span>Smarter.Poker</span></span>
            <span className="tt-felt-venue">POKER ROOM</span>
            <span className="tt-felt-event">$400 Nightly Bounty</span>
          </span>
        </span>
        <span className="ca-seat--dealer"><span className="ca-seat__card">
          <span className="ca-seat__avatar" style={{borderRadius:'50%',display:'grid',placeItems:'center'}}><SeatPortrait player={{}} /></span>
          <span className="ca-seat__text"><span className="tt-dealer-label">DEALER</span><span className="ca-seat__name">Dealer Name</span><span className="ca-seat__meta">Tap To Scan</span></span>
        </span></span>
      </span>
      <span className="tt-preview-dock">{EXAMPLE_ACTIONS.map(([key,label]) => (
        <span key={key} className="tt-preview-key" data-tablet-action={key}>
          <TabletActionIcon action={key} />{label}
        </span>
      ))}</span>
    </span>
  );
}
