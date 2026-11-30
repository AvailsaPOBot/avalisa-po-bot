import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

vi.mock('../lib/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

import api from '../lib/api';
import { AuthProvider, useAuth } from './useAuth';

const cached = { id: 1, email: 'a@example.com' };

function Probe() {
  const { user, loading } = useAuth();
  return <div data-testid="state">{loading ? 'loading' : user ? `user:${user.email}` : 'none'}</div>;
}

function renderProvider() {
  render(<AuthProvider><Probe /></AuthProvider>);
}

async function settled() {
  await waitFor(() => expect(screen.getByTestId('state').textContent).not.toBe('loading'));
}

describe('AuthProvider session check', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('jwt', 'test-jwt');
    localStorage.setItem('user', JSON.stringify(cached));
    api.get.mockReset();
  });

  it('keeps the session when the request gets no response (offline or timeout)', async () => {
    api.get.mockRejectedValue(Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }));
    renderProvider();
    await settled();
    expect(screen.getByTestId('state').textContent).toBe('user:a@example.com');
    expect(localStorage.getItem('jwt')).toBe('test-jwt');
    expect(JSON.parse(localStorage.getItem('user'))).toEqual(cached);
  });

  it('clears the session when the server refuses the token with 401', async () => {
    api.get.mockRejectedValue(Object.assign(new Error('401'), { response: { status: 401 } }));
    renderProvider();
    await settled();
    expect(screen.getByTestId('state').textContent).toBe('none');
    expect(localStorage.getItem('jwt')).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
  });

  it('keeps the session when the server fails with 500', async () => {
    api.get.mockRejectedValue(Object.assign(new Error('500'), { response: { status: 500 } }));
    renderProvider();
    await settled();
    expect(screen.getByTestId('state').textContent).toBe('user:a@example.com');
    expect(localStorage.getItem('jwt')).toBe('test-jwt');
    expect(JSON.parse(localStorage.getItem('user'))).toEqual(cached);
  });
});
