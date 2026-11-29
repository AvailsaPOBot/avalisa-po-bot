const API_BASE = import.meta.env.REACT_APP_API_URL || 'https://avalisa-backend.onrender.com';

// Fire-and-forget funnel beacon with no body. Never throws, never blocks navigation.
function postFunnelBeacon(path) {
  const url = `${API_BASE}/api/funnel/${path}`;

  try {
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
