#!/usr/bin/env bash
# Локальная проверка «как в CI»: миграции + wrangler dev + интеграционные и UI-тесты.
set -euo pipefail

PORT="${PORT:-8790}"
BASE="http://127.0.0.1:${PORT}"
LOG="$(mktemp)"

echo "▸ Применяю миграции к локальной БД"
npx wrangler d1 migrations apply lating-db --local > /dev/null

echo "▸ Запускаю wrangler dev на ${BASE}"
npx wrangler dev --local --port "${PORT}" --ip 127.0.0.1 > "${LOG}" 2>&1 &
WPID=$!
cleanup() {
  kill "${WPID}" 2>/dev/null || true
  wait "${WPID}" 2>/dev/null || true
  rm -f "${LOG}"
}
trap cleanup EXIT

for _ in $(seq 1 40); do
  if curl -sf "${BASE}/api/health" > /dev/null 2>&1; then break; fi
  sleep 1
done

if ! curl -sf "${BASE}/api/health" > /dev/null 2>&1; then
  echo "✘ Сервер не поднялся:"; tail -40 "${LOG}"; exit 1
fi

echo "▸ Интеграционные тесты API"
if ! node tests/api.integration.mjs "${BASE}"; then tail -60 "${LOG}"; exit 1; fi

echo "▸ Дымовой тест интерфейса"
if ! node tests/ui.smoke.mjs "${BASE}"; then tail -60 "${LOG}"; exit 1; fi

echo "✅ E2E пройден"
