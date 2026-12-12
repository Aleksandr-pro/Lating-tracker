#!/usr/bin/env bash
# Локальная проверка «как в CI»: миграции + wrangler dev + интеграционные и UI-тесты.
set -euo pipefail

PORT="${PORT:-8790}"
BASE="http://127.0.0.1:${PORT}"
LOG="$(mktemp)"

echo "▸ node $(node -v), wrangler $(npx wrangler --version 2>/dev/null | tail -1)"
echo "▸ Применяю миграции к локальной БД"
npx wrangler d1 migrations apply lating-db --local || { echo "✘ Миграции не применились"; exit 1; }

echo "▸ Запускаю wrangler dev на ${BASE}"
# MAX_ACCOUNTS повышаем: тесты создают аккаунты при каждом запуске
npx wrangler dev --local --port "${PORT}" --var MAX_ACCOUNTS:200 > "${LOG}" 2>&1 &
WPID=$!
cleanup() {
  kill "${WPID}" 2>/dev/null || true
  wait "${WPID}" 2>/dev/null || true
  rm -f "${LOG}"
}
trap cleanup EXIT

for _ in $(seq 1 120); do
  if curl -sf "${BASE}/api/health" > /dev/null 2>&1; then break; fi
  sleep 1
done

if ! curl -sf "${BASE}/api/health" > /dev/null 2>&1; then
  echo "✘ Сервер не поднялся (порт ${PORT})"; echo "— ps —"; ps aux | grep -i wrangler | grep -v grep || true; echo "— лог —"; cat "${LOG}"; exit 1
fi

echo "▸ Интеграционные тесты API"
if ! node tests/api.integration.mjs "${BASE}"; then echo "— лог воркера —"; cat "${LOG}"; exit 1; fi

echo "▸ Дымовой тест интерфейса"
if ! node tests/ui.smoke.mjs "${BASE}"; then echo "— лог воркера —"; cat "${LOG}"; exit 1; fi

echo "▸ PIN: окно ввода для правок и отмены"
if ! node tests/pin.smoke.mjs "${BASE}"; then echo "— лог воркера —"; cat "${LOG}"; exit 1; fi

echo "▸ Дымовой тест кабинета директора (.exe)"
if ! node tests/desktop.smoke.mjs "${BASE}"; then echo "— лог воркера —"; cat "${LOG}"; exit 1; fi

echo "▸ Т9: распознавание опечаток в ФИО"
if ! node tests/fuzzy.smoke.mjs "${BASE}"; then echo "— лог воркера —"; cat "${LOG}"; exit 1; fi

echo "▸ Раннее распознавание по первым буквам"
if ! node tests/early.smoke.mjs "${BASE}"; then echo "— лог воркера —"; cat "${LOG}"; exit 1; fi

echo "▸ Смены: классы только текущей смены"
if ! node tests/shift.smoke.mjs "${BASE}"; then echo "— лог воркера —"; cat "${LOG}"; exit 1; fi

echo "✅ E2E пройден"
