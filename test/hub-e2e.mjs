// Checks the hub page: version is displayed and all game cards are present.
// Usage: node test/hub-e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const PORT = 8124;
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  let file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(PORT, r));

const browser = await puppeteer.launch({ executablePath: EDGE, headless: 'new' });
try {
  const page = await browser.newPage();
  // Pin the language before the hub renders the card labels.
  await page.evaluateOnNewDocument(() => { try { localStorage.setItem('hub-lang', 'en'); } catch {} });
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle0' });

  const version = await page.$eval('#app-version', (el) => el.textContent);
  if (!/^v\d+\.\d+\.\d+ · $/.test(version)) throw new Error(`bad version display: "${version}"`);
  console.log('version shown:', version.replace(' · ', ''));

  const cards = await page.$$eval('.card [data-i18n]', (els) => els.map((e) => e.textContent.trim()));
  console.log('cards:', cards.join(' | '));
  for (const expected of ['File Sharing', 'Tianjin Mahjong', 'Guobiao (MCR)', 'Guobiao (no minimum)',
    'Tianjin Mahjong · Online', 'Guobiao (MCR) · Online', 'Guobiao (no min) · Online',
    'Dou Dizhu', 'Guandan', 'Dou Dizhu · Online', '8-Ball Pool', 'Snooker']) {
    if (!cards.includes(expected)) throw new Error(`missing card: ${expected}`);
  }

  for (const width of [1024, 390]) {
    await page.setViewport({ width, height: 768 });
    const visible = await page.$eval('#sidebar .brand img', async (img) => {
      await img.decode();
      const rect = img.getBoundingClientRect();
      return rect.width > 0 && rect.width === rect.height && rect.right <= img.closest('aside').getBoundingClientRect().right;
    });
    if (!visible) throw new Error(`sidebar logo missing or clipped at width ${width}`);
  }

  console.log('HUB E2E PASS');
} finally {
  await browser.close();
  server.close();
}
