import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';

const exe = await chromium.executablePath();
console.log('chromium:', exe);
const browser = await puppeteer.launch({
  args: [...chromium.args, '--no-sandbox', '--disable-setuid-sandbox'],
  executablePath: exe,
  headless: 'shell',
});
const page = await browser.newPage();
await page.setViewport({ width: 768, height: 1024, deviceScaleFactor: 1 });
await page.goto('http://127.0.0.1:8788/index.html', { waitUntil: 'networkidle2', timeout: 30000 });
await new Promise(r => setTimeout(r, 1500));
await page.screenshot({ path: '/home/user/Lating-tracker/docs/tablet-portrait.png', fullPage: false });
await page.setViewport({ width: 1180, height: 820, deviceScaleFactor: 1 });
await new Promise(r => setTimeout(r, 500));
await page.screenshot({ path: '/home/user/Lating-tracker/docs/tablet-landscape.png', fullPage: false });
console.log('ok');
await browser.close();
