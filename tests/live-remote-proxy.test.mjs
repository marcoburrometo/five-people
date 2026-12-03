import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer as createHttpServer, request } from 'node:http';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { remoteProxy } from '../apps/web/vite.config.mjs';

const require = createRequire(
  new URL('../apps/web/package.json', import.meta.url),
);
const { createServer } = await import(require.resolve('vite'));

test('legal contact is rendered into HTML and missing configuration stays visible', async (t) => {
  const keys = ['PUBLIC_LEGAL_OPERATOR_NAME', 'PUBLIC_LEGAL_CONTACT_EMAIL'];
  const previous = keys.map((key) => process.env[key]);
  t.after(() => {
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
  });
  process.env.PUBLIC_LEGAL_OPERATOR_NAME = 'Operator & Co';
  process.env.PUBLIC_LEGAL_CONTACT_EMAIL = 'support@example.com';
  const root = fileURLToPath(new URL('../apps/web/', import.meta.url));
  const vite = await createServer({
    root,
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const template = await readFile(
    new URL('../apps/web/legal/index.html', import.meta.url),
    'utf8',
  );
  const html = await vite.transformIndexHtml('/legal/index.html', template);
  assert.ok(html.includes('Operator &amp; Co'));
  assert.ok(html.includes('href="mailto:support%40example.com"'));
  assert.ok(!html.includes('<!-- public-legal-contact -->'));
  keys.forEach((key) => {
    delete process.env[key];
  });
  const unconfigured = await vite.transformIndexHtml(
    '/legal/index.html',
    template,
  );
  assert.ok(unconfigured.includes('role="alert"'));
  assert.ok(unconfigured.includes('contact information is not configured'));
});

function send(port, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path: '/api/events', headers },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      },
    );
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
}

test('remote proxy forwards only permitted HTTP and WebSocket requests', async (t) => {
  const received = [];
  const upstream = createHttpServer((req, res) => {
    received.push(req.headers.origin);
    res.end('ok');
  });
  upstream.on('upgrade', (req, socket) => {
    received.push(req.headers.origin);
    socket.end(
      'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
    );
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));

  const proxy = remoteProxy(
    'https://api.example.com',
    'https://web.example.com',
  );
  proxy.target = `http://127.0.0.1:${upstream.address().port}`;
  const vite = await createServer({
    configFile: false,
    server: {
      host: '127.0.0.1',
      port: 0,
      hmr: false,
      proxy: { '/api': proxy },
    },
  });
  await vite.listen();
  t.after(() => vite.close());
  const port = vite.httpServer.address().port;
  const origin = 'http://127.0.0.1:5173';
  const upgrade = { connection: 'Upgrade', upgrade: 'websocket' };

  assert.equal(await send(port, { origin }), 200);
  assert.equal(await send(port, { origin, ...upgrade }), 101);
  assert.equal(await send(port, { origin: 'https://evil.example' }), 404);
  assert.equal(await send(port, { 'sec-fetch-site': 'same-site' }), 404);
  assert.equal(
    await send(port, { origin: 'https://evil.example', ...upgrade }),
    404,
  );
  assert.equal(await send(port, upgrade), 404);
  assert.deepEqual(received, [
    'https://web.example.com',
    'https://web.example.com',
  ]);
});
