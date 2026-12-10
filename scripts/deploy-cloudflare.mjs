/**
 * Деплой в Cloudflare из «Connected Build» (Workers Builds) без ручной настройки.
 *
 * Что делает:
 *  1. находит (или создаёт) D1-базу из wrangler.jsonc;
 *  2. подставляет её database_id в конфиг;
 *  3. применяет миграции;
 *  4. деплоит воркер.
 *
 * В Workers Builds переменные CLOUDFLARE_API_TOKEN и CLOUDFLARE_ACCOUNT_ID
 * доступны автоматически. Локально можно передать их через окружение.
 *
 * Использование: node scripts/deploy-cloudflare.mjs
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const CONFIG = 'wrangler.jsonc';

function run(cmd, args, { capture = false } = {}) {
  return execFileSync(cmd, args, {
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    env: process.env,
  });
}

function parseJsonSafe(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const raw = readFileSync(CONFIG, 'utf8');
const dbNameMatch = raw.match(/"database_name":\s*"([^"]+)"/);
if (!dbNameMatch) {
  console.error('✘ В wrangler.jsonc не найдена d1_databases[0].database_name');
  process.exit(1);
}
const dbName = dbNameMatch[1];
console.log(`▸ База D1: ${dbName}`);

if (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID) {
  console.error('✘ Нужны переменные окружения CLOUDFLARE_API_TOKEN и CLOUDFLARE_ACCOUNT_ID');
  process.exit(1);
}

// 1. Ищем базу
let dbId = '';
try {
  const listRaw = run('npx', ['wrangler', 'd1', 'list', '--json'], { capture: true });
  const list = parseJsonSafe(listRaw) ?? [];
  const found = list.find((db) => db.name === dbName);
  if (found) {
    dbId = found.uuid || found.id || '';
    console.log(`▸ Найдена существующая база: ${dbId}`);
  }
} catch (err) {
  console.warn('· Не удалось получить список баз:', err.message?.split('\n')[0]);
}

// 2. Создаём при необходимости
if (!dbId) {
  console.log('▸ База не найдена — создаю…');
  const createRaw = run('npx', ['wrangler', 'd1', 'create', dbName, '--json'], { capture: true });
  const created = parseJsonSafe(createRaw);
  dbId = created?.uuid || created?.id || '';
  if (!dbId) {
    console.error('✘ Не удалось создать базу. Вывод:', createRaw.slice(0, 500));
    process.exit(1);
  }
  console.log(`▸ База создана: ${dbId}`);
}

// 3. Подставляем database_id
const patched = raw.replace(/"database_id":\s*"[^"]*"/, `"database_id": "${dbId}"`);
if (patched !== raw) {
  writeFileSync(CONFIG, patched);
  console.log('▸ database_id записан в wrangler.jsonc');
}

// 4. Миграции
console.log('▸ Применяю миграции…');
try {
  run('npx', ['wrangler', 'd1', 'migrations', 'apply', dbName, '--remote'], { capture: false });
} catch {
  console.warn('· Миграции не применились — таблицы создадутся автоматически при первом запросе');
}

// 5. Деплой
console.log('▸ Деплой воркера…');
run('npx', ['wrangler', 'deploy'], { capture: false });
console.log('✅ Готово');
