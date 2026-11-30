import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

// The panel close button used to contain only "✕", which screen readers announce as
// "multiplication x" with no hint that it closes the panel.
test('the overlay close button has an accessible name and hides the glyph', async () => {
  const src = await readFile(new URL('../overlayView.js', import.meta.url), 'utf8');
  const ctx = { chrome: { runtime: { getURL: p => `chrome-extension://x/${p}`, getManifest: () => ({ version: '0.0.0' }) } } };
  vm.runInNewContext(src, ctx);
  const html = ctx.getOverlayHTML();
  const button = html.match(/<button id="av-close"[^>]*>[\s\S]*?<\/button>/);
  assert.ok(button, 'close button rendered');
  assert.match(button[0], /aria-label="Close Avalisa panel"/);
  assert.match(button[0], /type="button"/);
  assert.match(button[0], /<span aria-hidden="true">✕<\/span>/);
});
