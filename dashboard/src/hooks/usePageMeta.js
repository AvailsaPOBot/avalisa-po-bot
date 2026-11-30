import { useEffect } from 'react';

export const SITE_ORIGIN = 'https://avalisabot.vercel.app';

// The description index.html ships with, captured once so title-only routes can put it back.
let defaultDescription = null;

function descriptionTag() {
  return document.head.querySelector('meta[name="description"]');
}

// Sets this route's title, meta description and canonical link. Every public route calls it,
// so each page overwrites what the previous one left behind (no stale values). Routes that pass
// no `path` (sign-in, sign-up) drop the canonical and fall back to the site's default description.
export function usePageMeta({ title, description, path } = {}) {
  useEffect(() => {
    const desc = descriptionTag();
    if (desc && defaultDescription === null) defaultDescription = desc.getAttribute('content') || '';
    if (title) document.title = title;
    if (desc) desc.setAttribute('content', description || defaultDescription || '');

    let link = document.head.querySelector('link[rel="canonical"]');
    if (path) {
      if (!link) {
        link = document.createElement('link');
        link.setAttribute('rel', 'canonical');
        document.head.appendChild(link);
      }
      link.setAttribute('href', `${SITE_ORIGIN}${path}`);
    } else if (link) {
      link.remove();
    }
  }, [title, description, path]);
}
