/**
 * Проверка собранного .exe: внутри app.asar должен быть интерфейс кабинета
 * и зашитый адрес сервера. Иначе приложение установится, но не подключится.
 */
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import * as asar from '@electron/asar';

const dist = path.resolve('dist-desktop');
const files = await readdir(dist).catch(() => []);
const asarFiles = files.filter((f) => f.endsWith('.asar'));

const candidates = [
  ...asarFiles.map((f) => path.join(dist, f)),
  path.join(dist, 'win-unpacked', 'resources', 'app.asar'),
];

let archive = '';
for (const candidate of candidates) {
  try {
    await readFile(candidate);
    archive = candidate;
    break;
  } catch {
    /* пробуем следующий */
  }
}

if (!archive) {
  console.error('✘ Не найден app.asar. Содержимое dist-desktop:', files.join(', ') || '(пусто)');
  process.exit(1);
}

const pick = (name) => asar.listPackage(archive).find((f) => f.endsWith(name));
const configEntry = pick(path.join('desktop', 'web', 'config.js'));
const pageEntry = pick(path.join('desktop', 'web', 'desktop.html'));

if (!configEntry) {
  console.error('✘ В app.asar нет desktop/web/config.js');
  process.exit(1);
}
if (!pageEntry) {
  console.error('✘ В app.asar нет desktop/web/desktop.html');
  process.exit(1);
}

const config = asar.extractFile(archive, configEntry.replace(/^[/\\]/, '')).toString('utf8');
console.log(config.trim());

if (!/LATING_API_BASE\s*=\s*"https:\/\/[^"]+"/.test(config)) {
  console.error('✘ В .exe не зашит адрес сервера — приложение не сможет подключиться');
  process.exit(1);
}

const html = asar.extractFile(archive, pageEntry.replace(/^[/\\]/, '')).toString('utf8');
if (!html.includes('auth-screen') || !html.includes('rows-table')) {
  console.error('✘ desktop.html внутри .exe повреждён');
  process.exit(1);
}

console.log('✓ Адрес сервера зашит, интерфейс кабинета на месте');
