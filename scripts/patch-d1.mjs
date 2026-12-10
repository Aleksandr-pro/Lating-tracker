/**
 * Выполняется автоматически перед `wrangler deploy` (поле build.command в wrangler.jsonc).
 * Нужен, чтобы деплой работал «как есть», без ручного создания базы:
 *
 *  1. читает CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID (в Cloudflare Builds они есть всегда);
 *  2. находит D1-базу из wrangler.jsonc по имени, при отсутствии — создаёт;
 *  3. записывает её database_id в wrangler.jsonc.
 *
 * Если переменных окружения нет (локальный запуск) — ничего не меняет.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Конфиг может лежать не в текущем каталоге — учитываем WRANGLER_CONFIG_DIR.
const CONFIG = process.env.WRANGLER_CONFIG_DIR
  ? join(process.env.WRANGLER_CONFIG_DIR, 'wrangler.jsonc')
  : 'wrangler.jsonc';
const PLACEHOLDER = '00000000-0000-0000-0000-000000000000';

const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;

if (!token || !account) {
  console.log('· D1: переменные Cloudflare недоступны, конфиг не меняю');
  process.exit(0);
}

const raw = readFileSync(CONFIG, 'utf8');
const nameMatch = raw.match(/"database_name":\s*"([^"]+)"/);
if (!nameMatch) {
  console.log('· D1: в конфиге нет database_name — пропуск');
  process.exit(0);
}
const dbName = nameMatch[1];

const API = `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database`;
const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

async function findDatabase() {
  // Поиск по имени среди всех баз аккаунта (постранично).
  for (let page = 1; page <= 10; page++) {
    const res = await fetch(`${API}?page=${page}&per_page=100`, { headers });
    if (!res.ok) throw new Error(`поиск базы: HTTP ${res.status} ${await res.text()}`);
    const body = await res.json();
    const list = body?.result ?? [];
    const found = list.find((db) => db.name === dbName);
    if (found) return found.uuid;
    if (list.length < 100) return null;
  }
  return null;
}

async function createDatabase() {
  const res = await fetch(API, { method: 'POST', headers, body: JSON.stringify({ name: dbName }) });
  const body = await res.json();
  if (!res.ok || !body?.success) throw new Error(`создание базы: HTTP ${res.status} ${JSON.stringify(body?.errors ?? body)}`);
  return body.result.uuid;
}

// Флаг «жёстко» — когда БД создаём отдельным шагом (deploy command), чтобы ошибка
// сети/прав не ломала сам деплой.
const strict = process.env.D1_STRICT === '1';

const configuredId = raw.match(/"database_id"\s*:\s*"([^"]*)"/)?.[1] ?? '';

try {
  let uuid = await findDatabase();
  if (uuid) {
    console.log(`✓ D1: база «${dbName}» найдена — ${uuid}`);
  } else {
    console.log(`· D1: базы «${dbName}» нет, создаю…`);
    uuid = await createDatabase();
    console.log(`✓ D1: база создана — ${uuid}`);
  }

  if (!uuid) throw new Error('пустой идентификатор базы');

  if (configuredId && configuredId !== PLACEHOLDER && configuredId === uuid) {
    console.log('· D1: database_id в конфиге уже верный — ничего не меняю');
    process.exit(0);
  }

  let patched;
  if (/"database_id"\s*:/.test(raw)) {
    patched = raw.replace(/"database_id"\s*:\s*"[^"]*"/, `"database_id": "${uuid}"`);
  } else {
    patched = raw.replace(
      /("binding"\s*:\s*"DB"\s*,\s*"database_name"\s*:\s*"[^"]+"\s*,)/,
      `$1\n      "database_id": "${uuid}",`,
    );
  }

  if (patched === raw) {
    console.log('· D1: database_id уже актуален');
  } else {
    writeFileSync(CONFIG, patched);
    console.log('✓ D1: database_id записан в wrangler.jsonc');
  }
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`✘ D1: ${message}`);
  console.error(
    `  Проверьте, что у токена Cloudflare есть права D1 Edit, или создайте базу вручную:\n` +
      `    npx wrangler d1 create ${dbName}\n` +
      `  и вставьте её database_id в wrangler.jsonc (${PLACEHOLDER} — заглушка).`,
  );
  // Без strict конфиг остаётся как есть — деплой продолжится и покажет свою ошибку по БД.
  process.exit(strict ? 1 : 0);
}
