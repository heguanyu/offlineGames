// Exercise the shared HTTP/WS boundary with a real listener and isolated persistence.
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';

const dir = await mkdtemp(join(tmpdir(), 'games-mount-'));
process.env.SCORES_FILE = join(dir, 'mahjong.db');
// Panoply's own settings must not change the embedded game's static root or allowed origins.
process.env.STATIC_ROOT = dir;
process.env.ALLOWED_ORIGINS = 'https://panoply.azurewebsites.net';
const mount = await import('../server/mount.js');
const { server: gamesServer } = await import('../server/index.js');
assert.equal(gamesServer.listening, false, 'embedding must not open a second port');
const server = http.createServer((req, res) => {
  if (mount.handleRequest(req, res)) return;
  res.end('panoply ok');
});
const parentWs = new WebSocketServer({ noServer: true });
parentWs.on('connection', (ws) => ws.send('panoply socket'));
server.on('upgrade', (req, socket, head) => {
  if (mount.handleUpgrade(req, socket, head)) return;
  parentWs.handleUpgrade(req, socket, head, (ws) => parentWs.emit('connection', ws));
});
const sockets = [];
let gateway;
const originalHttpsRequest = https.request;
const message = (ws, predicate = () => true) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('message timeout')), 5000);
  const listener = (data) => {
    let msg; try { msg = JSON.parse(data); } catch { msg = String(data); }
    if (predicate(msg)) { clearTimeout(timer); ws.off('message', listener); resolve(msg); }
  };
  ws.on('message', listener);
});
const connect = (path, origin) => {
  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}${path}`, { origin });
  sockets.push(ws);
  return ws;
};
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal(await (await fetch(base + '/health')).text(), 'panoply ok');
  assert.equal(await (await fetch(base + '/offline-games/health')).text(), 'mahjong-online ok');
  const redirect = await fetch(base + '/offline-games?x=1', { redirect: 'manual' });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get('location'), '/offline-games/?x=1');
  assert.match(await (await fetch(base + '/offline-games/')).text(), /Offline Games/);
  assert.match(await (await fetch(base + '/offline-games/games/mahjong-common-online/server-url.js')).text(), /panoply.azurewebsites.net/);
  assert.deepEqual(Buffer.from(await (await fetch(base + '/offline-games/sw.js')).arrayBuffer()), await readFile(new URL('../sw.js', import.meta.url)));
  const parent = connect('/api/tube/agent', 'https://panoply.azurewebsites.net');
  assert.equal(await message(parent), 'panoply socket');
  const host = connect('/offline-games/', 'https://offlinegames.azurewebsites.net');
  const lobby = await message(host, (msg) => msg.type === 'lobby');
  assert.deepEqual(lobby.tables.map((t) => t.game), ['tianjin', 'guobiao', 'guobiao-free', 'doudizhu']);
  const created = message(host, (msg) => msg.type === 'fs-created');
  host.send(JSON.stringify({ type: 'fs-create' }));
  const { room } = await created;
  const guest = connect('/offline-games/', 'https://panoply.azurewebsites.net');
  await message(guest, (msg) => msg.type === 'lobby');
  const paired = message(host, (msg) => msg.type === 'fs-peer');
  guest.send(JSON.stringify({ type: 'fs-join', room }));
  await paired;
  const signal = message(guest, (msg) => msg.type === 'fs-signal');
  host.send(JSON.stringify({ type: 'fs-signal', data: { description: { type: 'offer', sdp: 'test' } } }));
  assert.equal((await signal).data.description.sdp, 'test');
  const blocked = connect('/offline-games/', 'https://untrusted.example');
  const [error] = await once(blocked, 'error');
  assert.match(error.message, /403/);

  // Exercise the retired hostname's stateless HTTP/WS bridge against this mounted server.
  https.request = (options, callback) => http.request({ ...options, hostname: '127.0.0.1', port: server.address().port }, callback);
  ({ server: gateway } = await import('../server/legacy.js'));
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  const oldBase = `http://127.0.0.1:${gateway.address().port}`;
  const forwarded = await fetch(oldBase + '/health');
  assert.equal(await forwarded.text(), 'mahjong-online ok');
  assert.equal(forwarded.headers.get('x-offlinegames-gateway'), 'panoply');
  // fetch controls Sec-Fetch-Mode; use a raw HTTP request to model a document navigation.
  const document = await new Promise((resolve) => http.get(oldBase + '/mj/?test=1', { headers: { 'sec-fetch-mode': 'navigate' } }, resolve));
  assert.equal(document.statusCode, 200);
  assert.equal(document.headers['x-offlinegames-gateway'], 'panoply');
  document.resume();
  const legacySocket = new WebSocket(oldBase.replace('http:', 'ws:') + '/', { origin: 'https://offlinegames.azurewebsites.net' });
  sockets.push(legacySocket);
  assert.equal((await message(legacySocket)).type, 'lobby');

  // Both service workers share an origin. Activating either must preserve the other's cache.
  for (const [file, own, foreign] of [
    ['../sw.js', 'offline-games-', 'panoply-2.8.6'],
    ['../../panoply/sw.js', 'panoply-', 'offline-games-1.2.6'],
  ]) {
    const source = await readFile(new URL(file, import.meta.url), 'utf8');
    const handlers = {}, deleted = [];
    const self = { addEventListener: (name, fn) => { handlers[name] = fn; }, clients: { claim() {} } };
    const caches = { keys: async () => [own + '0.0.1', foreign, 'mj-hub-1.2.6'], delete: async (key) => deleted.push(key) };
    new Function('self', 'caches', 'importScripts', source)(self, caches, () => {});
    let pending; handlers.activate({ waitUntil: (promise) => { pending = promise; } });
    await pending;
    assert.deepEqual(deleted, [own + '0.0.1']);
  }
  console.log('PANOPLY MOUNT TEST PASS: HTTP, WS routing, all games, fileshare, origins, legacy gateway, cache isolation');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  for (const ws of sockets) ws.terminate();
  https.request = originalHttpsRequest;
  gateway?.close();
  parentWs.close();
  server.close();
  await rm(dir, { recursive: true, force: true }).catch(() => {});
  // The embedded game owns timers for the lifetime of the production process.
  process.exit(process.exitCode || 0);
}
