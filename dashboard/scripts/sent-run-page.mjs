// A sent run (/run/<code>) opens the same app but needs its own picture and words in chat
// apps, which read the raw HTML and never run our code. So the build also writes run.html:
// index.html with these tags swapped. vercel.json sends /run/<code> to it.
export const RUN_PREVIEW = {
  title: 'A friend sent you a run | Avalisa PO Bot',
  description: 'The same 40 trades on recorded Pocket Option prices. Set your own limit and press Start. Practice replay, no sign-up.',
  image: 'https://avalisabot.vercel.app/images/run-card.png',
};

export function toRunPage(html) {
  const { title, description, image } = RUN_PREVIEW;
  const swap = (source, pattern, value) => {
    if (!pattern.test(source)) throw new Error(`run.html: index.html has no match for ${pattern}`);
    return source.replace(pattern, (_, before, after) => `${before}${value}${after}`);
  };
  const tag = (key) => new RegExp(`(<meta\\s+(?:name|property)="${key}"\\s+content=")[^"]*(")`);
  let page = swap(html, /(<title>)[^<]*(<\/title>)/, title);
  page = swap(page, tag('og:title'), title);
  page = swap(page, tag('twitter:title'), title);
  page = swap(page, tag('description'), description);
  page = swap(page, tag('og:description'), description);
  page = swap(page, tag('twitter:description'), description);
  page = swap(page, tag('og:image'), image);
  page = swap(page, tag('twitter:image'), image);
  // With og:url pointing at the home page, Facebook would show the home page's card instead.
  // Sent runs are all the same page to a search engine, so they stay out of the index.
  return page.replace(/\s*<meta property="og:url"[^>]*>/, '\n    <meta name="robots" content="noindex" />');
}

export function sentRunPage() {
  return {
    name: 'sent-run-page',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const index = bundle['index.html'];
      if (!index) throw new Error('run.html: index.html is missing from the build');
      this.emitFile({ type: 'asset', fileName: 'run.html', source: toRunPage(String(index.source)) });
    },
  };
}
