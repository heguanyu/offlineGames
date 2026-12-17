// Compatibility gateway for the retired offlineGames App Service. No game state or database.
// Old installed PWAs can update and old WebSockets reach the authoritative Panoply backend.
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = 'panoply.azurewebsites.net';
const PREFIX = '/offline-games';
const target = (url) => PREFIX + (url || '/');
export const server = http.createServer((req, res) => {
  // Keep old-origin storage/identities usable for installed PWAs while they update.
  const upstream = https.request({ hostname: HOST, path: target(req.url), method: req.method,
    headers: { ...req.headers, host: HOST } }, (reply) => {
    res.writeHead(reply.statusCode, { ...reply.headers, 'x-offlinegames-gateway': 'panoply' });
    reply.pipe(res);
  });
  upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  req.on('aborted', () => upstream.destroy());
  req.pipe(upstream);
});
server.on('upgrade', (req, socket, head) => {
  const upstream = https.request({ hostname: HOST, path: PREFIX + '/',
    headers: { ...req.headers, host: HOST } });
  upstream.on('upgrade', (reply, remote, remoteHead) => {
    socket.write(`HTTP/1.1 ${reply.statusCode} ${reply.statusMessage}\r\n` +
      Object.entries(reply.headers).map(([name, value]) => `${name}: ${value}`).join('\r\n') + '\r\n\r\n');
    if (remoteHead.length) socket.write(remoteHead);
    if (head.length) remote.write(head);
    remote.on('error', () => socket.destroy());
    socket.on('error', () => remote.destroy());
    socket.on('close', () => remote.destroy());
    remote.on('close', () => socket.destroy());
    socket.pipe(remote).pipe(socket);
  });
  upstream.on('response', (reply) => { reply.resume(); socket.end(`HTTP/1.1 ${reply.statusCode} ${reply.statusMessage}\r\nConnection: close\r\n\r\n`); });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
  upstream.end();
});
if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  server.listen(process.env.PORT || 18012, () => console.log('Offline Games gateway -> Panoply'));
}
