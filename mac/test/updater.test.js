const test = require('node:test');
const assert = require('node:assert');
const { newest } = require('../updater');

const R = 'https://github.com/soiwibu/mynote/releases/download/';
const rel = (tag, over = {}, more = {}) => ({ tag_name: tag, assets: [{ name: 'MyNote-Mac-2026-12-22_0100.zip', browser_download_url: R + tag + '/x.zip', digest: 'sha256:' + 'a'.repeat(64), size: 5, ...over }], ...more });

test('picks the newest Mac release and skips Android ones', () => {
  assert.equal(newest([rel('app-v99'), rel('mac-v9'), rel('mac-v10')]).code, 10);
  assert.equal(newest([rel('app-v99')]), null);
  assert.equal(newest({ message: 'rate limit' }), null);
});
test('refuses files from elsewhere, without a checksum, or drafts', () => {
  assert.equal(newest([rel('mac-v3', { browser_download_url: 'https://evil.test/x.zip' })]), null);
  assert.equal(newest([rel('mac-v3', { digest: null })]), null);
  assert.equal(newest([rel('mac-v3', {}, { draft: true })]), null);
});
