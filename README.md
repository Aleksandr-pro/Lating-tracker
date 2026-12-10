# Lating Tracker — учёт опоздавших

Приложение для школы: ученик один раз вводит фамилию, имя и класс — дальше система узнаёт его при вводе имени и сама подставляет класс и время. Отчётность по дням и месяцам, история и выгрузка в таблицу (CSV) с отправкой в WhatsApp/на почту.

Работает на **Android** (APK) и в браузере как PWA. Бэкенд — **Cloudflare Worker + D1 (SQLite)**, бесплатный тариф.

```
web/                 интерфейс (HTML/CSS/JS, PWA) — отдаётся воркером
worker/src/          API на Cloudflare Workers (TypeScript)
worker/migrations/   схема БД D1
android/             Android-проект Capacitor (WebView-обёртка)
scripts/             генерация иконок, подстановка адреса API
tests/               тесты логики (node --test)
.github/workflows/   деплой воркера и сборка APK
```

---

## 1. Как это работает

**Новый ученик.** Вводит «Иванов Иван» → система не знает такого → появляется поле «Класс» → отметка сохраняется, ученик запоминается. Время берётся с сервера (часовой пояс школы).

**Уже отмеченный.** Начинает вводить «ива…» → появляется подсказка «Иванов Иван, 8А» → выбирает её → кнопка «Отметить». Класс подставляется автоматически, вводить его не нужно. Время — автоматически.

**Повторная отметка в тот же день** не создаёт дубль: приложение показывает «Уже отмечен сегодня, в 08:12».

**Планшеты.** С 780 px (портрет) и 960 px (ландшафт) интерфейс перестраивается в две колонки:
слева ввод и фильтры, справа отчёт; таблицы прокручиваются внутри панели.

**Сервер — часть приложения.** Адрес API не настраивается в интерфейсе: в APK он зашивается
при сборке, в веб-версии совпадает с адресом страницы. Экран «О приложении» (шестерёнка)
показывает только состояние: сервер, часовой пояс, очередь неотправленных отметок.

**Отчётность.** На главном экране — таблица «ФИО / класс / точное время» за сегодня. В разделе «История» — любой день, месяц или период; там же кнопки **«Скачать CSV»**, **«Поделиться»** (WhatsApp и любые приложения) и **«На почту»**.

---

## 2. Установка сервера (Cloudflare, бесплатно)

### 2.1. Секреты в GitHub

Settings → Secrets and variables → Actions:

| Тип | Имя | Что это |
|---|---|---|
| Secret | `CLOUDFLARE_API_TOKEN` | токен Cloudflare с правами **Workers Scripts: Edit**, **D1: Edit** |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | ID аккаунта Cloudflare (правая колонка на дашборде) |
| Variable | `API_BASE_URL` | адрес воркера; если не задана — используется `FALLBACK_API_BASE` из `scripts/set-api-base.mjs` |

Токен: Cloudflare Dashboard → My Profile → API Tokens → Create Token → шаблон **Edit Cloudflare Workers** (добавить разрешение D1 Edit).

### 2.2. Первый деплой

После пуша в `main` workflow **Deploy Cloudflare Worker** сам:
1. прогонит типы и тесты;
2. создаст базу `lating-db`, если её нет;
3. применит миграции;
4. задеплоит воркер и пропишет адрес в переменную `API_BASE_URL`.

Приложение будет доступно по адресу вида `https://lating-tracker.<аккаунт>.workers.dev`.

### 2.2.1. Вариант Б: деплой через Cloudflare Builds (Connected Build)

Если подключаете репозиторий в дашборде Cloudflare (Workers & Pages → Create → Connect to Git),
укажите:

| Параметр | Значение |
|---|---|
| Build command | `npm ci` |
| Deploy command | `node scripts/deploy-cloudflare.mjs` |
| Root directory | `/` (корень репозитория) |

⚠️ **Корень репозитория должен содержать проект** — `wrangler.jsonc`, `worker/`, `web/`.
Если в ветке, которую собирает Cloudflare, только README (как в `main` до мержа PR), сборка
падает с ошибкой `Could not detect a directory containing static files`. Решение — вмержить PR
или указать в настройках сборки нужную ветку.

База D1 создаётся и привязывается **один раз вручную** (автоматически её создаёт только
GitHub Actions):

```bash
npx wrangler login
npx wrangler d1 create lating-db          # вернёт database_id
# вставить database_id в wrangler.jsonc → d1_databases[0].database_id
npx wrangler d1 migrations apply lating-db --remote
```

Команда `node scripts/deploy-cloudflare.mjs` делает всё сама: находит или создаёт базу
`lating-db`, подставляет её `database_id`, применяет миграции и деплоит воркер.
Переменные `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` в Cloudflare Builds уже есть.

Если запускаете `npx wrangler deploy` напрямую — базу нужно создать вручную (см. выше).
Приложение при первом запросе создаёт таблицы само, даже если миграции не запускались
(страховка в `worker/src/index.ts`), поэтому забыть про этот шаг не страшно.

### 2.2.2. Текущие значения этого проекта

В `wrangler.jsonc` уже прописаны реальные значения аккаунта, поэтому деплой не требует
никакой ручной настройки:

| Параметр | Значение |
|---|---|
| База D1 | `lating-db` |
| `database_id` | `8d234402-472f-48c7-b447-3fbb643c7cc9` |
| Имя переменной (binding) | `lating_bd` |
| Воркер | `lating-tracker` |

Воркер сам определяет базу среди биндингов (`lating_bd`, `DB` — любое имя), поэтому
настроек в панели менять не нужно. Скрипт `scripts/patch-d1.mjs` перед деплоем только
проверяет, что база существует, и не перезаписывает корректный `database_id`.

Если базу пересоздадите — новый `database_id` можно вставить в `wrangler.jsonc` или дать
скрипту подставить его автоматически (он найдёт базу по имени `lating-db`).

### 2.2.3. Если биндинг добавлен вручную в панели Cloudflare

Панель → Workers & Pages → ваш воркер → Settings → Bindings → Add → D1 database:

| Поле | Значение |
|---|---|
| Variable name | **`lating_bd`** (или `DB` — приложение найдёт базу само при любом имени) |
| D1 database | `lating-db` |

Также поддерживается вариант, когда база привязана под другим именем (например `lating_bd`) —
воркер определяет D1 среди биндингов автоматически. Но с `DB` конфигурация совпадает с
`wrangler.jsonc`, поэтому меньше шансов запутаться при следующих деплоях.

### 2.3. Локальный запуск

```bash
npm install
npm run db:migrate:local     # создать таблицы локальной БД
npm run dev                  # http://localhost:8787
```

### 2.4. Настройки школы

Правятся в `wrangler.jsonc` → `vars`:

| Переменная | Назначение | Пример |
|---|---|---|
| `SCHOOL_NAME` | название на экране и в отчётах | `Школа №12` |
| `SCHOOL_TZ` | часовой пояс для даты/времени | `Asia/Aqtobe` |
| `DEDUPE_MINUTES` | окно защиты от дублей, мин (0 — одна отметка в день) | `10` |
| `ADMIN_PIN` | PIN для выгрузки и отмены отметок (пусто — без пароля) | `2468` |

---

## 3. Сборка Android-приложения

Workflow **Build Android APK** запускается автоматически при изменениях в `web/`/`android/` или вручную (Actions → Build Android APK → Run workflow).

В результате:
* **GitHub Release** с файлом `lating-tracker-1.0.<номер>.apk` — постоянная ссылка вида
  `https://github.com/Aleksandr-pro/Lating-tracker/releases/latest`;
* артефакт сборки `lating-tracker-apk` (хранится 90 дней).

Установка на телефон: скачать APK → «Разрешить установку из этого источника» → установить.

### Подпись release-ключа (рекомендуется)

Без секретов APK подписывается debug-ключом — устанавливается и работает, но при обновлении потребуется удалить старую версию. Чтобы обновления ставились поверх:

```bash
keytool -genkeypair -v -keystore release.keystore -alias lating \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -storepass ВАШ_ПАРОЛЬ -keypass ВАШ_ПАРОЛЬ \
  -dname "CN=Lating Tracker, OU=School, O=School, L=Aktobe, C=KZ"
base64 -w0 release.keystore > release.keystore.b64
```

Добавьте секреты: `KEYSTORE_BASE64` (содержимое `release.keystore.b64`), `KEYSTORE_PASSWORD`, `KEY_ALIAS` (`lating`), `KEY_PASSWORD`.

> ⚠️ Сохраните keystore и пароли — без них нельзя выпустить обновление, которое установится поверх.

### Адрес сервера в APK

При сборке адрес API берётся из переменной `API_BASE_URL` и записывается в `web/config.js`.
Если переменная не задана, подставляется адрес из `FALLBACK_API_BASE` в `scripts/set-api-base.mjs`
(сейчас — боевой воркер `https://lating-tracker.unicodeqwirty2006.workers.dev`), поэтому APK
никогда не остаётся с запросами на `https://localhost`.

Проверить, какой адрес зашит в приложении: шестерёнка → «О приложении» → строка «Сервер».

---

## 4. API

| Метод | Путь | Описание |
|---|---|---|
| `GET` | `/api/config` | название школы, дата/время сервера |
| `GET` | `/api/students?q=ива` | поиск учеников по ФИО (без класса) |
| `GET` | `/api/students/:id` | карточка ученика и его история |
| `PUT` | `/api/students/:id` | изменить класс/ФИО (PIN) |
| `POST` | `/api/checkins` | отметка: `{ "name": "Иванов Иван", "class": "8А" }` |
| `DELETE` | `/api/checkins/:id` | отменить отметку (PIN) |
| `GET` | `/api/report?date=2026-12-10` | отчёт за день |
| `GET` | `/api/report?month=2026-12` | отчёт за месяц |
| `GET` | `/api/report?from=…&to=…&class=8А` | отчёт за период |
| `GET` | `/api/report?date=…&format=csv` | выгрузка CSV |
| `GET` | `/api/dates` | дни, в которые были опоздания |

Ответ `POST /api/checkins` для нового ученика без класса — `422` с кодом `CLASS_REQUIRED`.

Пример:

```bash
curl -X POST https://lating-tracker.<аккаунт>.workers.dev/api/checkins \
  -H 'content-type: application/json' \
  -d '{"name":"Иванов Иван","class":"8А"}'
```

---

## 5. Тесты

```bash
npm test                              # логика: ФИО, время, отчёты, CSV
npx tsc --noEmit -p worker/tsconfig.json
```

---

## 6. Ограничения бесплатного тарифа Cloudflare

* Worker: 100 000 запросов/сутки — с запасом на несколько школ.
* D1: 5 ГБ хранилища, 5 млн чтений и 100 000 записей в сутки.

Для одной школы этого более чем достаточно.
