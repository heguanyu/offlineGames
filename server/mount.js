// Run inside Panoply's HTTP process, with a separate static root and SQLite database.
import { server } from './index.js';

export const PREFIX = '/offline-games';
const matches = (url) => url === PREFIX || url.startsWith(PREFIX + '/') || url.startsWith(PREFIX + '?');

export function handleRequest(req, res) {
  if (!matches(req.url)) return false;
  if (req.url === PREFIX || req.url.startsWith(PREFIX + '?')) {
    res.writeHead(308, { location: PREFIX + '/' + req.url.slice(PREFIX.length) });
    res.end();
    return true;
  }
  req.url = req.url.slice(PREFIX.length);
  server.emit('request', req, res);
  return true;
}

export function handleUpgrade(req, socket, head) {
  if (!matches(req.url)) return false;
  req.url = req.url.slice(PREFIX.length) || '/';
  server.emit('upgrade', req, socket, head);
  return true;
}
