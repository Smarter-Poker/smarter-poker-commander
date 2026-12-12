/**
 * LoadError - the one "Could Not Load ..., Try Again" panel a staff page shows
 * when its data did not arrive (2026-11-28). Renders via SatinErrorCard inside
 * the page's CommanderLayout so the global header and page image header stay.
 */
import { SatinButton } from './Satin';
import { SatinErrorCard } from './SatinStates';

export default function LoadError({ message, onRetry, children }) {
  return (
    <SatinErrorCard message={message} onRetry={onRetry}>
      {children}
    </SatinErrorCard>
  );
}

export { SatinButton };
