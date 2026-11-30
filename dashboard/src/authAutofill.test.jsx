/**
 * Phone sign-in/sign-up must let the password manager and the keyboard help:
 * email fields are tagged as email with no auto-capitalise/auto-correct, the
 * sign-in password is the saved one, and every password being set is a new one
 * (so iOS/Android offer a strong password instead of autofilling the old one).
 */
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Login from './pages/Login';
import Register from './pages/Register';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';

vi.mock('./hooks/useAuth', () => ({
  useAuth: () => ({ login: vi.fn(), register: vi.fn(), user: null, loading: false }),
}));
vi.mock('./lib/api', () => ({ default: { post: vi.fn(), get: vi.fn() }, API_BASE: 'https://backend.test' }));

const renderAt = (Page, path = '/') => render(<MemoryRouter initialEntries={[path]}><Page /></MemoryRouter>);

const expectEmailField = (container) => {
  const email = container.querySelector('input[type="email"]');
  expect(email).not.toBeNull();
  expect(email.getAttribute('autocomplete')).toBe('email');
  expect(email.getAttribute('autocapitalize')).toBe('none');
  expect(email.getAttribute('autocorrect')).toBe('off');
  expect(email.getAttribute('spellcheck')).toBe('false');
};

test('Login: email is autofill-friendly and the password is the saved one', () => {
  const { container } = renderAt(Login, '/login');
  expectEmailField(container);
  const pw = container.querySelectorAll('input[type="password"]');
  expect(pw).toHaveLength(1);
  expect(pw[0].getAttribute('autocomplete')).toBe('current-password');
});

test('Register: email is autofill-friendly and passwords are new ones', () => {
  const { container } = renderAt(Register, '/register');
  expectEmailField(container);
  const pw = container.querySelectorAll('input[type="password"]');
  expect(pw.length).toBeGreaterThan(0);
  pw.forEach((el) => expect(el.getAttribute('autocomplete')).toBe('new-password'));
});

test('ForgotPassword: email is autofill-friendly', () => {
  const { container } = renderAt(ForgotPassword, '/forgot-password');
  expectEmailField(container);
});

test('ResetPassword: both fields are new passwords', () => {
  const { container } = renderAt(ResetPassword, '/reset-password?token=t');
  const pw = container.querySelectorAll('input[type="password"]');
  expect(pw).toHaveLength(2);
  pw.forEach((el) => expect(el.getAttribute('autocomplete')).toBe('new-password'));
});
