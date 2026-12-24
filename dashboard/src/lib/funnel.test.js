// Lib-level test for the updated dashboard funnel signal (funnel.dashboard.js).
// Run from dashboard/ with its devDependencies installed (vitest + jsdom):
//   npx vitest run src/lib/funnel.test.js
// (NOT executed in this task: no node_modules present in the worktree.)
//
// Covers: token present -> fetch POST with Bearer header (no sendBeacon);
// no token -> original sendBeacon behaviour; no token + no sendBeacon -> plain
// keepalive fetch fallback with no auth header. An "invalid" token is any string
// the server will reject; the lib forwards whatever 'jwt' holds and never throws.

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackNextStepClick, trackNextStepView, trackPlay } from './funnel';

function setToken(token) {
  if (token === null) window.localStorage.removeItem('jwt');
  else window.localStorage.setItem('jwt', token);
}

let fetchMock;
let beaconMock;

beforeEach(() => {
  fetchMock = vi.fn(() => Promise.resolve());
  vi.stubGlobal('fetch', fetchMock);
  beaconMock = vi.fn(() => true);
  Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: beaconMock });
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test('with a login token, next-step-view goes through fetch with the Bearer header', () => {
  setToken('tok-123');
  trackNextStepView();

  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, options] = fetchMock.mock.calls[0];
  expect(url.endsWith('/api/funnel/next-step-view')).toBe(true);
  expect(options.method).toBe('POST');
  expect(options.keepalive).toBe(true);
  expect(options.headers).toEqual({ Authorization: 'Bearer tok-123' });
  expect(beaconMock).not.toHaveBeenCalled();
});

test('with a login token, next-step-click goes through fetch with the Bearer header', () => {
  setToken('tok-123');
  trackNextStepClick();

  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, options] = fetchMock.mock.calls[0];
  expect(url.endsWith('/api/funnel/next-step-click')).toBe(true);
  expect(options.headers).toEqual({ Authorization: 'Bearer tok-123' });
  expect(beaconMock).not.toHaveBeenCalled();
});

test('without a token, keeps the original sendBeacon behaviour', () => {
  setToken(null);
  trackNextStepView();

  expect(beaconMock).toHaveBeenCalledTimes(1);
  expect(beaconMock.mock.calls[0][0].endsWith('/api/funnel/next-step-view')).toBe(true);
  expect(fetchMock).not.toHaveBeenCalled();
});

test('without a token and no sendBeacon, falls back to a plain keepalive fetch with no auth header', () => {
  setToken(null);
  Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: undefined });
  trackNextStepClick();

  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, options] = fetchMock.mock.calls[0];
  expect(url.endsWith('/api/funnel/next-step-click')).toBe(true);
  expect(options.method).toBe('POST');
  expect(options.keepalive).toBe(true);
  expect(options.headers).toBeUndefined();
});

test('a token the server will reject (invalid) is still forwarded; the lib never throws', () => {
  setToken('not.a.jwt');
  expect(() => trackNextStepView()).not.toThrow();

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][1].headers).toEqual({ Authorization: 'Bearer not.a.jwt' });
});

test('play signals are sent from the live site only, so previews never add to the numbers', () => {
  setToken(null);
  trackPlay('start');
  expect(beaconMock).not.toHaveBeenCalled();

  vi.stubGlobal('location', { origin: 'https://avalisabot.vercel.app' });
  trackPlay('start');
  expect(beaconMock).toHaveBeenCalledTimes(1);
  expect(beaconMock.mock.calls[0][0].endsWith('/api/funnel/play-start')).toBe(true);
});
