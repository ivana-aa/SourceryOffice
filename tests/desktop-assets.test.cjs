const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createAssetHandler } = require('../desktop/assets.cjs');
const serve = createAssetHandler(path.resolve(__dirname, '..'));

test('app protocol serves the built editor and separate draft with a restrictive CSP', async () => {
  const response = await serve(new Request('app://officelab/index.html'));
  assert.equal(response.status, 200);
  assert.ok((await response.text()).includes('id="documents"'));
  assert.match(response.headers.get('content-security-policy'), /object-src 'none'/);
  assert.equal((await serve(new Request('app://officelab/draft.html'))).status, 200);
  assert.equal((await serve(new Request('app://draft/draft.html'))).status, 200);
  assert.equal((await serve(new Request('app://draft/index.html'))).status, 403);
  assert.equal((await serve(new Request('app://draft/samples/basic.docx'))).status, 403);
});

test('app protocol cannot expose source files, escape docs or serve another host', async () => {
  for (const url of ['app://officelab/docs/..%2fpackage.json', 'app://officelab/../package.json', 'app://other/index.html']) {
    assert.ok([403, 404].includes((await serve(new Request(url))).status));
  }
});

test('app protocol rejects mutation methods and malformed escapes', async () => {
  assert.equal((await serve(new Request('app://officelab/index.html', { method: 'POST' }))).status, 405);
  assert.equal((await serve(new Request('app://officelab/%zz'))).status, 400);
});
