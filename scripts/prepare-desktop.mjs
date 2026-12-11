/**
 * Подготовка папки web/ для .exe:
 *  - копирует интерфейс в desktop/web;
 *  - вписывает адрес сервера в config.js (тот же, что в APK);
 *  - добавляет desktop.html в статику (тот же файл отдаёт и сервер).
 */
import { cp, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const src = path.join(root, 'web');
const dest = path.join(root, 'desktop', 'web');

await rm(dest, { recursive: true, force: true });
await mkdir(dest, { recursive: true });
await cp(src, dest, { recursive: true });

// config.js уже сформирован scripts/set-api-base.mjs (вызывается до этого шага)
const config = await readFile(path.join(dest, 'config.js'), 'utf8');
if (!/LATING_API_BASE\s*=\s*"https:\/\//.test(config)) {
  console.error('✘ В web/config.js не записан адрес сервера — .exe не сможет подключиться.');
  console.error('  Запустите: node scripts/set-api-base.mjs');
  process.exit(1);
}

const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
console.log(`✓ desktop/web готов (версия ${version})`);
