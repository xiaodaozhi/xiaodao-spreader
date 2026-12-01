import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';

test('published entries expose the Vue component, utilities and CSS to consumers', async () => {
  const { name } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const { default: Spreader, StylePool } = await import(name);
  const require = createRequire(import.meta.url);
  const cjs = require(name);
  assert.equal(cjs.Spreader, cjs.default);
  assert.equal(typeof cjs.StylePool, 'function');
  assert.ok(new StylePool());
  assert.ok(require.resolve(name + '/style.css').endsWith('style.css'));
  const html = await renderToString(createSSRApp({ render: () => h(Spreader) }));
  assert.match(html, /role="grid"/);
});
