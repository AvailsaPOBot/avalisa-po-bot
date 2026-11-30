import { act, fireEvent, render, screen } from '@testing-library/react';
import Register from './Register';

const { registerMock, navigateMock } = vi.hoisted(() => ({ registerMock: vi.fn(), navigateMock: vi.fn() }));
vi.mock('react-router-dom', () => ({
  Link: ({ children, to, ...props }) => <a href={to} {...props}>{children}</a>,
  useNavigate: () => navigateMock,
  useSearchParams: () => [new URLSearchParams('')],
}));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ register: registerMock }) }));
vi.mock('../lib/api', () => ({ API_BASE: 'https://api.example.test' }));

afterEach(() => { vi.useRealTimers(); });

test('a slow sign-up shows a waking-server hint after 8 s and clears it when the request settles', async () => {
  vi.useFakeTimers();
  let settle;
  registerMock.mockReset().mockImplementation(() => new Promise((resolve) => { settle = resolve; }));
  render(<Register />);
  fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'buyer@example.com' } });
  fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: 'password123' } });
  fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: 'password123' } });
  fireEvent.click(screen.getByRole('button', { name: /create avalisa account/i }));
  expect(registerMock).toHaveBeenCalledTimes(1);

  act(() => { vi.advanceTimersByTime(7000); });
  expect(screen.queryByText(/waking the server/i)).toBeNull();
  act(() => { vi.advanceTimersByTime(1500); });
  expect(screen.getByRole('status')).toHaveTextContent(/waking the server - this can take up to a minute/i);

  await act(async () => { settle({}); });
  expect(screen.queryByText(/waking the server/i)).toBeNull();
  expect(registerMock).toHaveBeenCalledTimes(1);
});
