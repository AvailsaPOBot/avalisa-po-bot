import fs from 'fs';
import path from 'path';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Landing from './Landing';
import { AFFILIATE_LINK } from '../lib/affiliate';

vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: null, logout: vi.fn() }) }));

const renderLanding = () => render(<MemoryRouter><Landing /></MemoryRouter>);

describe('homepage landing', () => {
  beforeEach(() => {
    window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  });

  test('renders the hero heading and both hero calls to action', () => {
    renderLanding();
    expect(screen.getByRole('heading', { level: 1, name: /press start and watch me trade\./i })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /start 10 free demo trades/i }).every((link) => link.getAttribute('href') === '/register')).toBe(true);
    expect(screen.getByRole('link', { name: 'View Pro' })).toHaveAttribute('href', '/pricing#pro');
  });

  test('shows the mascot, the real Pocket Option page and every section', () => {
    renderLanding();
    expect(screen.getByRole('img', { name: /avalisa, the avalisa po bot mascot/i })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'The Pocket Option demo page' })).toBeInTheDocument();
    ['top', 'how', 'how-it-works', 'controls', 'phone', 'pricing', 'trust', 'faq'].forEach((id) => expect(document.getElementById(id)).toBeInTheDocument());
    expect(screen.getByRole('link', { name: /open the setup guide/i })).toHaveAttribute('href', '/guide');
    expect(screen.getAllByRole('link', { name: /open phone setup/i }).every((link) => link.getAttribute('href') === '/webapp')).toBe(true);
  });

  test('keeps the plan facts: Demo is 10 Martingale trades, Avalisa Bot 4-rule mode is Pro', () => {
    renderLanding();
    const text = document.body.textContent;
    expect(text).toMatch(/10 Martingale trades/);
    expect(text).toMatch(/Avalisa Bot 4-rule mode is Pro/);
    expect(text).toMatch(/\$69/);
    expect(text).toMatch(/\$119/);
    expect(text).toMatch(/\$29\/month/);
    expect(text.match(/Trading involves risk\. Start on a demo account\./g).length).toBeGreaterThan(0);
  });

  test('the affiliate link carries the commission disclosure', () => {
    renderLanding();
    expect(screen.getByRole('link', { name: /open pocket option/i })).toHaveAttribute('href', AFFILIATE_LINK);
    expect(screen.getByText('We may earn a commission.')).toBeInTheDocument();
  });

  test('excludes prohibited claims and wording from rendered copy', () => {
    renderLanding();
    const text = document.body.textContent;
    expect(text).not.toMatch(/\bguarantee|\bprofit|\bpassive income\b|\bwin[- ]rate\b|\bAI\b|artificial intelligence|machine learning/i);
    expect(text).not.toMatch(/\bv\d+(\.\d+)*\b|version \d/i);
  });

  test('says it is an independent tool', () => {
    renderLanding();
    expect(document.body.textContent).toMatch(/independent tool, not made by Pocket Option/);
  });

  test('keeps the sticky CTA lift for the floating chat button', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '..', 'styles', 'home.css'), 'utf8');
    expect(css).toMatch(/body:has\(\.home-sticky\) \.floating-chat-button/);
  });
});
