import { useEffect } from 'react';
import { installSingleFieldFocus } from '../../../lib/singleFieldFocus.mjs';

// The installer also picks up fields focused before this chunk arrived.
export default function FieldFocusBridge() {
  useEffect(() => installSingleFieldFocus(document), []);
  return null;
}
