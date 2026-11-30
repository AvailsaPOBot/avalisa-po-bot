import { describe, it, expect, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import { usePageMeta } from './usePageMeta';

function Page(props) {
  usePageMeta(props);
  return null;
}

const canonical = () => document.head.querySelector('link[rel="canonical"]');
const description = () => document.head.querySelector('meta[name="description"]').getAttribute('content');

describe('usePageMeta', () => {
  beforeEach(() => {
    document.head.innerHTML = '<meta name="description" content="Site default" />';
    document.title = 'Shell title';
  });

  it('gives each public route its own title, description and canonical', () => {
    const { rerender } = render(<Page title="Home" description="Home desc" path="/" />);
    expect(document.title).toBe('Home');
    expect(description()).toBe('Home desc');
    expect(canonical().getAttribute('href')).toBe('https://avalisabot.vercel.app/');

    rerender(<Page title="Pricing" description="Pricing desc" path="/pricing" />);
    expect(document.title).toBe('Pricing');
    expect(description()).toBe('Pricing desc');
    expect(canonical().getAttribute('href')).toBe('https://avalisabot.vercel.app/pricing');
    expect(document.head.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
  });

  it('a title-only route leaves no stale canonical or description behind', () => {
    const { rerender } = render(<Page title="Guide" description="Guide desc" path="/guide" />);
    rerender(<Page title="Welcome back" />);
    expect(document.title).toBe('Welcome back');
    expect(canonical()).toBeNull();
    expect(description()).toBe('Site default');
  });

  it('leaving a page for a route without the hook restores the shell title and drops the canonical', () => {
    const { unmount } = render(<Page title="Pricing" description="Pricing desc" path="/pricing" />);
    unmount();
    expect(document.title).toBe('Shell title');
    expect(canonical()).toBeNull();
    expect(description()).toBe('Site default');
  });
});
