import { SITE_ORIGIN } from './site';

const API_BASE = import.meta.env.REACT_APP_API_URL || 'https://avalisa-backend.onrender.com';

// Same token source every other dashboard API call uses: the axios interceptor in
// dashboard/src/lib/api.js:9-11 reads localStorage 'jwt' and attaches it as a Bearer
// header. navigator.sendBeacon cannot carry headers, so a signed-in caller must go
// through fetch to attribute the funnel event to the user.
function getLoginToken() {
  try {
    return typeof window !== 'undefined' && window.localStorage
      ? window.localStorage.getItem('jwt')
      : null;
  } catch (err) {
    return null;
  }
}

// Fire-and-forget funnel signal. Signed-in: fetch POST with the Bearer token.
// Anonymous (no token): keep the original sendBeacon path, falling back to a plain
// keepalive fetch. Never throws, never blocks navigation.
function postFunnelBeacon(path) {
  const url = `${API_BASE}/api/funnel/${path}`;

  try {
    const token = getLoginToken();
    if (token) {
      fetch(url, {
        method: 'POST',
        keepalive: true,
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
      return;
    }

    const beacon = typeof navigator !== 'undefined' ? navigator.sendBeacon : null;
    if (typeof beacon === 'function' && beacon.call(navigator, url)) {
      return;
    }
    fetch(url, {
      method: 'POST',
      keepalive: true,
    }).catch(() => {});
  } catch (err) {
    // The dashboard must not depend on analytics.
  }
}

export function trackNextStepView() {
  postFunnelBeacon('next-step-view');
}

export function trackNextStepClick() {
  postFunnelBeacon('next-step-click');
}

// Playable home page. Counted on the live site only, so previews and local checks do not
// add to the numbers. `event` is one of the fixed names in backend/src/routes/funnel.js.
export function trackPlay(event) {
  if (typeof window === 'undefined' || window.location.origin !== SITE_ORIGIN) return;
  postFunnelBeacon(`play-${event}`);
}
