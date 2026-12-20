const test = require('node:test');
const assert = require('node:assert/strict');
const { createQrPreviewServer } = require('../src/services/qrPreview');

test('QR preview serves fresh images privately with cache disabled and clears stale QR', async () => {
  const preview = createQrPreviewServer({ port: 0 });
  const address = await preview.listen();

  try {
    assert.equal(address.address, '127.0.0.1');

    const page = await fetch(`http://127.0.0.1:${address.port}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Perangkat tertaut/);

    const empty = await fetch(`http://127.0.0.1:${address.port}/qr.png`);
    assert.equal(empty.status, 503);

    const image = Buffer.from('fake-png');
    preview.setImage(image);
    const available = await fetch(`http://127.0.0.1:${address.port}/qr.png`);
    assert.equal(available.status, 200);
    assert.equal(available.headers.get('content-type'), 'image/png');
    assert.equal(available.headers.get('cache-control'), 'no-store, max-age=0');
    assert.deepEqual(Buffer.from(await available.arrayBuffer()), image);

    preview.clear();
    const cleared = await fetch(`http://127.0.0.1:${address.port}/qr.png`);
    assert.equal(cleared.status, 503);
  } finally {
    await preview.close();
  }
});
