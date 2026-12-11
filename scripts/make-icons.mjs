/**
 * Генерация иконок приложения (PNG) без внешних картинок.
 * Использование: node scripts/make-icons.mjs
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const OUT = path.resolve('web/icons');
const ANDROID_RES = path.resolve('android/app/src/main/res');

const ICON_SVG = (size, { maskable = false } = {}) => {
  const padding = maskable ? size * 0.18 : size * 0.1;
  const inner = size - padding * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#1e3a8a"/>
      <stop offset="0.55" stop-color="#1d4ed8"/>
      <stop offset="1" stop-color="#2563eb"/>
    </linearGradient>
  </defs>
  <rect width="${size}" height="${size}" rx="${maskable ? 0 : size * 0.22}" fill="url(#bg)"/>
  <g transform="translate(${padding} ${padding}) scale(${inner / 100})" fill="none" stroke="#ffffff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="50" cy="50" r="33" opacity="0.95"/>
    <path d="M50 30v22l15 9"/>
  </g>
  <g transform="translate(${padding} ${padding}) scale(${inner / 100})">
    <circle cx="72" cy="28" r="13" fill="#f59e0b"/>
    <path d="M66.5 28l4 4 7-8" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
  </g>
</svg>`;
};

/**
 * Иконка для .exe: Windows ждёт .ico с размерами 16…256,
 * Electron Builder собирает его из PNG 256×256.
 */
async function makeDesktopIcon() {
  const dir = path.resolve('desktop/build');
  await mkdir(dir, { recursive: true });
  const png256 = path.join(dir, 'icon.png');
  await sharp(Buffer.from(ICON_SVG(512))).resize(256, 256).png().toFile(png256);
  await sharp(Buffer.from(ICON_SVG(256))).resize(256, 256).png().toFile(path.join(dir, 'icon-256.png'));
  console.log('✓ desktop/build/icon.png (256×256)');
}

async function renderPng(size, opts = {}) {
  const svg = Buffer.from(ICON_SVG(size, opts));
  return sharp(svg).png({ compressionLevel: 9 }).toBuffer();
}

async function render(size, file, opts = {}) {
  const png = await renderPng(size, opts);
  await writeFile(path.join(OUT, file), png);
  return png;
}

const SPLASH_SIZES = {
  drawable: [480, 320],
  'drawable-port-mdpi': [320, 480],
  'drawable-port-hdpi': [480, 800],
  'drawable-port-xhdpi': [720, 1280],
  'drawable-port-xxhdpi': [960, 1600],
  'drawable-port-xxxhdpi': [1280, 1920],
  'drawable-land-mdpi': [480, 320],
  'drawable-land-hdpi': [800, 480],
  'drawable-land-xhdpi': [1280, 720],
  'drawable-land-xxhdpi': [1600, 960],
  'drawable-land-xxxhdpi': [1920, 1280],
};

const ANDROID_SIZES = {
  'mipmap-mdpi': 48,
  'mipmap-hdpi': 72,
  'mipmap-xhdpi': 96,
  'mipmap-xxhdpi': 144,
  'mipmap-xxxhdpi': 192,
  'mipmap-anydpi-v26': 0, // adaptive icon задаётся XML
};

function ANDROID_ROOT_EXISTS() {
  return existsSync(ANDROID_RES);
}

async function main() {
  await mkdir(OUT, { recursive: true });
  await render(192, 'icon-192.png');
  await render(512, 'icon-512.png');
  await render(512, 'icon-maskable-512.png', { maskable: true });
  await render(180, 'apple-touch-icon.png');
  await render(32, 'favicon-32.png');
  console.log('✓ web/icons готовы');

  // Иконки для Android (если папка android уже создана через `npx cap add android`)
  for (const [dir, size] of Object.entries(ANDROID_SIZES)) {
    if (!size) continue;
    const target = path.join(ANDROID_RES, dir);
    try {
      await mkdir(target, { recursive: true });
      const png = await renderPng(size);
      await writeFile(path.join(target, 'ic_launcher.png'), png);
      await writeFile(path.join(target, 'ic_launcher_round.png'), png);
      const fg = await sharp(Buffer.from(ICON_SVG(size * 2, { maskable: true }))).png().toBuffer();
      await writeFile(path.join(target, 'ic_launcher_foreground.png'), fg);

    } catch (err) {
      console.log(`· пропуск ${dir}: ${err.message}`);
    }
  }
  console.log('✓ иконки Android обновлены');

  // Splash-экраны: фон цвета бренда + иконка по центру
  if (ANDROID_ROOT_EXISTS()) {
    for (const [dir, [w, h]] of Object.entries(SPLASH_SIZES)) {
      try {
        const target = path.join(ANDROID_RES, dir);
        await mkdir(target, { recursive: true });
        const markSize = Math.round(Math.min(w, h) * 0.3);
        const mark = await renderPng(markSize);
        const canvas = await sharp({
          create: { width: w, height: h, channels: 4, background: '#1e3a8a' },
        })
          .composite([{ input: mark, gravity: 'center' }])
          .png({ compressionLevel: 9 })
          .toBuffer();
        await writeFile(path.join(target, 'splash.png'), canvas);
      } catch (err) {
        console.log(`· пропуск splash ${dir}: ${err.message}`);
      }
    }
    console.log('✓ splash-экраны обновлены');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

await makeDesktopIcon();
