import { useEffect, useState } from 'react';

export const WAKING_SERVER_HINT = 'Waking the server - this can take up to a minute...';

// True once `pending` has stayed true for `delayMs`; false again as soon as it settles.
// The free-tier backend can take up to a minute to wake, so a still-spinning button gets a reason.
export function useSlowHint(pending, delayMs = 8000) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!pending) { setSlow(false); return undefined; }
    const id = setTimeout(() => setSlow(true), delayMs);
    return () => clearTimeout(id);
  }, [pending, delayMs]);
  return pending && slow;
}
