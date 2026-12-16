/** Real-browser layout regression: Android header with/without a pending queue. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const executablePath = process.env.CHROME_PATH;
if (!executablePath) throw new Error('CHROME_PATH must point to an installed Chrome/Chromium');
const root = path.resolve('web');
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  try {
    const ext = path.extname(file);
    res.setHeader('content-type', { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' }[ext] || 'application/octet-stream');
    res.end(await readFile(file));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await puppeteer.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  for (const width of [320, 768]) {
    const page = await browser.newPage();
    await page.setViewport({ width, height: 700 });
    await page.evaluateOnNewDocument(() => {
      window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} };
      localStorage.setItem('lating.pending.v1', JSON.stringify([{ name: 'Один' }, { name: 'Два' }]));
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !document.querySelector('#tablet-connection').hidden);
    await page.evaluate(() => {
      document.querySelector('#school-name').textContent = 'Очень длинное название нашей школы';
      window.dispatchEvent(new Event('offline'));
    });
    // Wait for the ResizeObserver-driven sticky header offset.
    await new Promise(resolve => setTimeout(resolve, 100));
    for (const scroll of [0, 250]) {
      await page.evaluate(y => window.scrollTo(0, y), scroll);
      const layout = await page.evaluate(() => {
        const rect = s => document.querySelector(s).getBoundingClientRect();
        return { header: rect('.topbar').toJSON(), tabs: rect('.tabs').toJSON(), label: rect('#tablet-connection').toJSON(),
          brand: rect('.brand').toJSON(), clock: rect('.clock').toJSON(),
          text: document.querySelector('#tablet-connection').textContent, width: document.documentElement.scrollWidth, viewport: innerWidth };
      });
      assert.match(layout.text, /Ожидают отправки: 2/);
      assert.ok(layout.label.bottom <= layout.header.bottom + 1, `${width}: status outside header`);
      assert.ok(layout.tabs.top >= layout.header.bottom - 1, `${width}: tabs overlap sticky header`);
      assert.ok(layout.brand.right <= layout.clock.left + 1, `${width}: title overlaps time`);
      assert.ok(layout.width <= layout.viewport, `${width}: horizontal overflow`);
    }
    console.log(`✓ Android header ${width}px`);
    await page.close();
  }
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
