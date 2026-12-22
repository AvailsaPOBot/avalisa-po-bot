import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const extensionPath = new URL('../', import.meta.url);
const configPath = new URL('../config.js', import.meta.url);
const popupPath = new URL('../popup.js', import.meta.url);
const popupHtmlPath = new URL('../popup.html', import.meta.url);

test('affiliate URL literal appears exactly once across extension scripts', async () => {
  const files = (await readdir(extensionPath)).filter((file) => file.endsWith('.js'));
  const occurrences = await Promise.all(files.map(async (file) => {
    const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    return source.match(/u3\.shortink\.io/g) || [];
  }));

  assert.equal(occurrences.flat().length, 1);
});

test('popup loads the shared config before using AFFILIATE_LINK', async () => {
  const [config, popup, popupHtml] = await Promise.all([
    readFile(configPath, 'utf8'),
    readFile(popupPath, 'utf8'),
    readFile(popupHtmlPath, 'utf8'),
  ]);

  assert.match(config, /const AFFILIATE_LINK = 'https:\/\/u3\.shortink\.io/);
  assert.match(popup, /data\.affiliateLink \|\| AFFILIATE_LINK/);
  assert.ok(
    popupHtml.indexOf('src="config.js"') < popupHtml.indexOf('src="popup.js"'),
    'popup loads config.js before popup.js'
  );
});

// Up to 2.4.25 the extension shipped with DASHBOARD_URL declared in both files. Each file was fine alone;
// together popup.js died on load and every popup link stayed "#". Run them as the popup does.
test('popup scripts run together and set every link and the version', async () => {
  const html = await readFile(popupHtmlPath, 'utf8');
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  const elements = {};
  const run = async (stored) => {
    const context = vm.createContext({
      document: { getElementById: (id) => (elements[id] ||= {}) },
      chrome: {
        runtime: { getManifest: () => ({ version: '9.9.9' }) },
        storage: { local: { get: (_key, done) => done(stored) } },
      },
    });
    for (const file of scripts) {
      vm.runInContext(await readFile(new URL(`../${file}`, import.meta.url), 'utf8'), context, { filename: file });
    }
  };
  await run({});
  assert.equal(elements['dashboard-link'].href, 'https://avalisabot.vercel.app');
  assert.equal(elements['site-link'].href, 'https://avalisabot.vercel.app');
  assert.equal(elements['support-link'].href, 'https://avalisabot.vercel.app/support');
  assert.match(elements['affiliate-link'].href, /^https:\/\/u3\.shortink\.io\/register/);
  assert.equal(elements['version-line'].textContent, 'v9.9.9');
  await run({ affiliateLink: 'https://example.com/refreshed' });
  assert.equal(elements['affiliate-link'].href, 'https://example.com/refreshed');
});
