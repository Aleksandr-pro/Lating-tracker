-- Схема БД (Cloudflare D1 / SQLite)
-- Время хранится в UTC (ISO-8601), дата и местное время считаются на сервере
-- в часовом поясе школы (переменная SCHOOL_TZ).

CREATE TABLE IF NOT EXISTS students (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT,                -- нормализованное ФИО (Фамилия Имя Отчество)
  name_key    TEXT UNIQUE,         -- ключ поиска: нижний регистр, ё->е, без лишних пробелов
  class       TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  last_seen_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_students_name_key ON students (name_key);

CREATE TABLE IF NOT EXISTS checkins (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id        INTEGER NOT NULL REFERENCES students (id) ON DELETE CASCADE,
  checked_at        TEXT NOT NULL,   -- UTC ISO-8601, момент отметки (серверное время)
  local_date        TEXT NOT NULL,   -- YYYY-MM-DD в часовом поясе школы
  local_time        TEXT NOT NULL,   -- HH:MM:SS в часовом поясе школы
  late_minutes      INTEGER,         -- опоздание в минутах от начала уроков (если задано)
  day_key           TEXT NOT NULL,   -- служебное поле для защиты от дублей
  method            TEXT NOT NULL DEFAULT 'search', -- search | new
  device_id         TEXT,
  created_at        TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_checkins_unique ON checkins (student_id, day_key);
CREATE INDEX IF NOT EXISTS idx_checkins_date ON checkins (local_date, local_time);
CREATE INDEX IF NOT EXISTS idx_checkins_student ON checkins (student_id);

-- Настройки школы (одна строка id = 1)
CREATE TABLE IF NOT EXISTS settings (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  school_name    TEXT,
  lesson_start   TEXT,             -- HH:MM, начало первой смены/уроков
  late_after_min INTEGER,          -- считать опозданием после N минут от lesson_start
  updated_at     TEXT NOT NULL
);
