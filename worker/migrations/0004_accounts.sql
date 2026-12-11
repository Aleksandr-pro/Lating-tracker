-- Аккаунты директора и завуча для компьютерной версии (.exe)
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  login TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  -- director — первый зарегистрировавшийся, staff — остальные (завуч)
  role TEXT NOT NULL DEFAULT 'staff',
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_accounts_login ON accounts (login);

-- Сессии: токен живёт 30 дней, при входе создаётся новый
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_account ON sessions (account_id);

-- Журнал действий: кто и что изменил в базе
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER,
  account_name TEXT,
  action TEXT NOT NULL,
  target TEXT,
  details TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log (created_at);

-- Пометки о правках самой отметки (время/дата изменены вручную)
ALTER TABLE checkins ADD COLUMN edited_at TEXT;
ALTER TABLE checkins ADD COLUMN edited_by TEXT;
