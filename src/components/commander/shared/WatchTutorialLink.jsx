import { CirclePlay } from 'lucide-react';

// Keep the active Commander workspace in this tab, including on the Hub proxy.
export default function WatchTutorialLink({ className, closeMenu }) {
  return (
    <a
      className={className}
      data-commander-guide=""
      aria-label="Watch Tutorial"
      href="https://smarter.poker/hub?guide=club-commander"
      target="_blank"
      rel="noopener noreferrer"
      onClick={closeMenu}
    >
      <CirclePlay size={26} aria-hidden="true" />
      <span>Watch Tutorial<small>Club Commander Guide</small></span>
    </a>
  );
}
