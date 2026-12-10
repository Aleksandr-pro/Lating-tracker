/**
 * Прописывает адрес API в web/config.js перед сборкой APK.
 * Использование: node scripts/set-api-base.mjs https://lating-tracker.<account>.workers.dev
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const base = (process.argv[2] || '').trim().replace(/\/+$/, '');
const file = path.resolve('web/config.js');

if (base && !/^https?:\/\//.test(base)) {
  console.error('Адрес должен начинаться с https:// — получено:', base);
  process.exit(1);
}

const versionFile = path.resolve('package.json');
const { version } = JSON.parse(await readFile(versionFile, 'utf8'));

const content = `/**
 * Адрес API по умолчанию. Записывается автоматически при сборке APK
 * (значение из переменной репозитория API_BASE_URL).
 * Пустая строка = тот же домен, что и у интерфейса (работа в браузере).
 */
window.LATING_API_BASE = ${JSON.stringify(base)};
window.LATING_APP_VERSION = ${JSON.stringify(version)};
`;

await writeFile(file, content);
console.log(base ? `✓ API_BASE = ${base}` : '✓ API_BASE пуст (тот же домен)');
