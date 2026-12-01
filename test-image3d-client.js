'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { generateImage3D, image3DStatus, rescaleBinaryStl } = require('./src/image3d-client');

function triangleStl() {
  const b = Buffer.alloc(84 + 50);
  b.writeUInt32LE(1, 80);
  const vertices = [[0, 0, 0], [0, 80, 0], [10, 80, 10]];
  let p = 84 + 12;
  for (const v of vertices) {
    b.writeFloatLE(v[0], p); b.writeFloatLE(v[1], p + 4); b.writeFloatLE(v[2], p + 8);
    p += 12;
  }
  return b;
}

test('image3d client converts one image and scales returned binary STL to 170mm', async (t) => {
  const sourceStl = triangleStl();
  let requests = 0;
  const server = http.createServer(async (req, res) => {
    requests++;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method === 'POST' && req.url === '/api/convert') {
      assert.match(req.headers['content-type'] || '', /^multipart\/form-data; boundary=/);
      assert.match(Buffer.concat(chunks).toString('utf8'), /name="image"/);
      assert.equal(req.headers.authorization, 'Bearer test-token');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ name: 'test-human', base: '/outputs/web/abcd1234/', files: { stl: 'test-human.stl' }, stats: { watertight: true }, seconds: 2.5 }));
      return;
    }
    if (req.method === 'GET' && req.url === '/outputs/web/abcd1234/test-human.stl') {
      assert.equal(req.headers.authorization, 'Bearer test-token');
      res.writeHead(200, { 'content-type': 'model/stl', 'content-length': sourceStl.length });
      res.end(sourceStl);
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const address = server.address();
  const result = await generateImage3D({
    image: 'data:image/png;base64,aGVsbG8=',
    filename: 'portrait.png',
    heightMm: 170,
    env: { IMAGE3D_SERVICE_URL: `http://127.0.0.1:${address.port}`, IMAGE3D_SERVICE_TOKEN: 'test-token' }
  });
  assert.equal(requests, 2);
  assert.equal(result.heightMm, 170);
  assert.equal(result.filename, 'test-human-170mm.stl');
  assert.equal(result.provider, 'image-to-3d-studio/triposr');
  const scaled = rescaleBinaryStl(result.buffer, 170);
  let minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < scaled.triangles; i++) {
    const offset = 84 + i * 50 + 12;
    for (let v = 0; v < 3; v++) {
      const y = result.buffer.readFloatLE(offset + v * 12 + 4);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  assert.equal(Number(minY.toFixed(3)), 0);
  assert.equal(Number(maxY.toFixed(3)), 170);
});

test('image3d status reports missing service without exposing secrets', () => {
  const status = image3DStatus({});
  assert.equal(status.configured, false);
  assert.equal(status.reason, 'IMAGE3D_SERVICE_NOT_CONFIGURED');
});

test('image3d rejects invalid STL geometry', () => {
  assert.throws(() => rescaleBinaryStl(Buffer.alloc(90), 170), /IMAGE3D_STL_FORMAT_UNSUPPORTED|IMAGE3D_STL_INVALID/);
});

test('remote image3d worker requires a forwarded token', () => {
  const status = image3DStatus({ IMAGE3D_SERVICE_URL: 'https://worker.example' });
  assert.equal(status.configured, false);
  assert.equal(status.reason, 'IMAGE3D_SERVICE_TOKEN_REQUIRED');
});
