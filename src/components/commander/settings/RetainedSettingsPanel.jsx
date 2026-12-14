import { useEffect, useState } from 'react';

/** Request a tab's chunk on its first visit, then keep its unsaved forms mounted. */
export default function RetainedSettingsPanel({ active, children }) {
  const [visited, setVisited] = useState(active);
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  return active || visited ? children : null;
}
