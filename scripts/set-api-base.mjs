/**
 * Прописывает адрес API в web/config.js перед сборкой APK и .exe.
 * Использование: node scripts/set-api-base.mjs https://lating-tracker.<account>.workers.dev
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Боевой сервер, который используется, если API_BASE_URL не задан.
const FALLBACK_API_BASE = 'https://lating-tracker.unicodeqwirty2006.workers.dev';

const rawArg = (process.argv[2] || '').trim();
// Значение "none" (или "local") — сознательно оставить адрес пустым: запросы пойдут
// на тот же домен, что и интерфейс (нужно для веб-версии и локальных проверок).
const keepRelative = rawArg === 'none' || rawArg === 'local';
const argBase = rawArg.replace(/\/+$/, '');
// Если адрес не передан (нет переменной API_BASE_URL) — подставляем рабочий сервер,
// чтобы собранное приложение не осталось без API.
const base = keepRelative ? '' : argBase || FALLBACK_API_BASE;
const file = path.resolve('web/config.js');

if (base && !/^https?:\/\//.test(base)) {
  console.error('Адрес должен начинаться с https:// — получено:', base);
  process.exit(1);
}

const versionFile = path.resolve('package.json');
const { version } = JSON.parse(await readFile(versionFile, 'utf8'));

const content = `/**
 * Адрес сервера (Cloudflare Worker). Файл формируется при сборке APK:
 * берётся переменная репозитория API_BASE_URL или адрес по умолчанию.
 * Пустая строка = тот же домен, что и у интерфейса (веб-версия).
 */
window.LATING_API_BASE = ${JSON.stringify(base)};
window.LATING_APP_VERSION = ${JSON.stringify(version)};
`;

await writeFile(file, content);
console.log(base ? `✓ API_BASE = ${base}` : '✓ API_BASE пуст (тот же домен)');
