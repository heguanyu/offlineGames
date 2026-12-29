// Run with the same Edge and Puppeteer setup as the browser tests.
import { launchBrowser } from '../test/harness.mjs';
import { fileURLToPath } from 'node:url';

const source = new URL('../icons/icon-source.html', import.meta.url);
const browser = await launchBrowser();
try {
  const page = await browser.newPage();
  await page.goto(source.href);
  // Render each size separately so the favicon uses the simplified SVG.
  for (const size of [32, 180, 192, 512]) {
    await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
    await page.screenshot({ path: fileURLToPath(new URL(`icon-${size}.png`, source)) });
  }
} finally {
  await browser.close();
}
