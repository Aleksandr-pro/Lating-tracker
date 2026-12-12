import {
  type CheckinReportRow,
  type D1Database,
  type Env,
  type ReportSummary,
  type StudentRow,
  addDays,
  buildSummary,
  formatDateLongRu,
  formatDateRu,
  classesForShift,
  groupByParallel,
  isValidClass,
  shiftByHour,
  shiftOfClass,
  localParts,
  monthBounds,
  nameKey,
  normalizeClass,
  nameMatchScore,
  unifiedNameScore,
  compactNameScore,
  pickAutoMatch,
  parseDate,
  parseFullName,
  toCsvFile,
  todayInTz,
  weekdayRu,
} from './lib';
import {
  type Account,
  accountByToken,
  countAccounts,
  createSession,
  deleteSession,
  findAccountByLogin,
  hashPassword,
  isValidLogin,
  isValidPassword,
  normalizeLogin,
  toAccount,
  tokenFromRequest,
  touchLogin,
  writeAudit,
} from './auth';

// Отдельные запросы: D1 exec разбивает ввод построчно, поэтому используем batch.
const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS students (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, name_key TEXT UNIQUE, class TEXT NOT NULL, created_at TEXT NOT NULL, last_seen_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_students_name_key ON students (name_key)`,
  `CREATE TABLE IF NOT EXISTS checkins (id INTEGER PRIMARY KEY AUTOINCREMENT, student_id INTEGER NOT NULL REFERENCES students (id) ON DELETE CASCADE, checked_at TEXT NOT NULL, local_date TEXT NOT NULL, local_time TEXT NOT NULL, late_minutes INTEGER, day_key TEXT NOT NULL, method TEXT NOT NULL DEFAULT 'search', device_id TEXT, created_at TEXT NOT NULL, voided INTEGER NOT NULL DEFAULT 0)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_checkins_unique ON checkins (student_id, day_key)`,
  `CREATE INDEX IF NOT EXISTS idx_checkins_date ON checkins (local_date, local_time)`,
  `CREATE INDEX IF NOT EXISTS idx_checkins_student ON checkins (student_id)`,
  `CREATE INDEX IF NOT EXISTS idx_checkins_date_student ON checkins (local_date, student_id)`,
  `CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), school_name TEXT, lesson_start TEXT, late_after_min INTEGER, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS accounts (id INTEGER PRIMARY KEY AUTOINCREMENT, login TEXT NOT NULL UNIQUE, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'staff', password_hash TEXT NOT NULL, created_at TEXT NOT NULL, last_login_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, account_id INTEGER NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, account_id INTEGER, account_name TEXT, action TEXT NOT NULL, target TEXT, details TEXT, created_at TEXT NOT NULL)`,
];

let schemaReady = false;

/**
 * Страховка: если миграции не применялись (например, деплой через Cloudflare
 * Builds), таблицы создаются при первом обращении к API.
 */
/**
 * Колонки, добавленные миграциями 0002/0003. Если база создана раньше и
 * миграции не применялись, добавляем их на лету — иначе API упадёт на запросе.
 */
const ENSURE_COLUMNS: Array<{ table: string; column: string; ddl: string }> = [
  { table: 'checkins', column: 'late_minutes', ddl: 'ALTER TABLE checkins ADD COLUMN late_minutes INTEGER' },
  { table: 'checkins', column: 'voided', ddl: 'ALTER TABLE checkins ADD COLUMN voided INTEGER NOT NULL DEFAULT 0' },
  { table: 'checkins', column: 'void_reason', ddl: 'ALTER TABLE checkins ADD COLUMN void_reason TEXT' },
  { table: 'settings', column: 'allow_edits', ddl: 'ALTER TABLE settings ADD COLUMN allow_edits INTEGER NOT NULL DEFAULT 1' },
  { table: 'checkins', column: 'edited_at', ddl: 'ALTER TABLE checkins ADD COLUMN edited_at TEXT' },
  { table: 'checkins', column: 'edited_by', ddl: 'ALTER TABLE checkins ADD COLUMN edited_by TEXT' },
];

async function ensureColumns(db: D1Database): Promise<void> {
  for (const item of ENSURE_COLUMNS) {
    try {
      const info = await db.prepare(`PRAGMA table_info(${item.table})`).all<{ name: string }>();
      const columns = (info.results ?? []).map((row) => row.name);
      if (columns.length && !columns.includes(item.column)) {
        await db.prepare(item.ddl).run();
        console.log(`Схема: добавлена колонка ${item.table}.${item.column}`);
      }
    } catch (err) {
      console.error(
        `Не удалось проверить колонку ${item.table}.${item.column}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
}

async function ensureSchema(db: D1Database): Promise<void> {
  if (schemaReady) return;
  try {
    await db.batch(SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));
    await ensureColumns(db);
    schemaReady = true;
  } catch (err) {
    console.error('Не удалось подготовить схему:', err instanceof Error ? err.message : err);
  }
}

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });
}

function badRequest(message: string, status = 400): Response {
  return json({ ok: false, error: message }, status);
}

/**
 * D1-база может быть привязана под любым именем: DB (wrangler.jsonc),
 * lating_bd (панель Cloudflare) и т.п. Берём первый биндинг, похожий на D1.
 */
function resolveDb(env: Env & Record<string, unknown>): D1Database | undefined {
  const direct = (env as Record<string, unknown>).DB as D1Database | undefined;
  if (direct && typeof direct.prepare === 'function') return direct;
  const candidates: D1Database[] = [];
  for (const value of Object.values(env)) {
    const binding = value as D1Database | undefined;
    if (binding && typeof binding === 'object' && typeof binding.prepare === 'function') candidates.push(binding);
  }
  return candidates[0];
}

function envInt(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function tz(env: Env): string {
  return env.SCHOOL_TZ || 'Asia/Aqtobe';
}

function nowIso(): string {
  return new Date().toISOString();
}

/** PIN проекта по умолчанию — зашит в сборку, менять в панели не нужно. */
const DEFAULT_ADMIN_PIN = '2525';

function adminPin(env: Env): string {
  return (env.ADMIN_PIN || '').trim() || DEFAULT_ADMIN_PIN;
}

/** Проверка PIN: заголовок x-admin-pin или параметр ?pin= (для CSV). */
function isAdmin(env: Env, request: Request): boolean {
  const pin = adminPin(env);
  const header = (request.headers.get('x-admin-pin') || '').trim();
  let queryPin = '';
  try {
    queryPin = (new URL(request.url).searchParams.get('pin') || '').trim();
  } catch {
    queryPin = '';
  }
  return header === pin || queryPin === pin;
}

/**
 * Разрешены ли отмена отметок и правки: сначала настройка школы
 * (переключатель в приложении), затем — PIN.
 */
async function canEdit(env: Env, request: Request): Promise<boolean> {
  const settings = await getSettings(env.db);
  const allowed =
    settings?.allow_edits === null || settings?.allow_edits === undefined ? true : Boolean(settings.allow_edits);
  if (!allowed) return false;
  return isAdmin(env, request);
}

/**
 * Ответ на попытку правки без PIN: код PIN_REQUIRED читает интерфейс,
 * чтобы показать окно ввода PIN вместо простой ошибки.
 */
async function editsDisabled(env: Env): Promise<boolean> {
  const settings = await getSettings(env.db);
  return settings?.allow_edits === null || settings?.allow_edits === undefined ? false : !settings.allow_edits;
}

function pinRequired(label = 'Для изменения данных введите PIN') {
  return json({ ok: false, code: 'PIN_REQUIRED', error: label }, 401);
}

interface SettingsRow {
  school_name: string | null;
  lesson_start: string | null;
  late_after_min: number | null;
  allow_edits: number | null;
}

async function getSettings(db: D1Database): Promise<SettingsRow | null> {
  try {
    return await db
      .prepare('SELECT school_name, lesson_start, late_after_min, allow_edits FROM settings WHERE id = 1')
      .first<SettingsRow>();
  } catch {
    return null; // таблицы может не быть до миграции — не ломаем приложение
  }
}

// ---------------------------------------------------------------------------
// Маршруты
// ---------------------------------------------------------------------------

async function handleConfig(env: Env): Promise<Response> {
  const settings = await getSettings(env.db);
  const now = new Date();
  const local = localParts(now, tz(env));
  // Смена переключается сама: до 12:00 — первая, после — вторая
  const shift = shiftByHour(Number(local.time.slice(0, 2)));
  return json({
    ok: true,
    schoolName: settings?.school_name || env.SCHOOL_NAME || 'Школа',
    timeZone: tz(env),
    today: local.date,
    serverTime: now.toISOString(),
    localTime: local.time,
    shift,
    shiftClasses: classesForShift(shift),
    shiftParallels: groupByParallel(classesForShift(shift)),
    lessonStart: settings?.lesson_start ?? null,
    lateAfterMin: settings?.late_after_min ?? null,
    // PIN требуется для правок; сам код в приложение не передаётся
    adminPinRequired: true,
    editsAllowed: settings?.allow_edits === null || settings?.allow_edits === undefined ? true : Boolean(settings.allow_edits),
  });
}

interface StudentHit {
  id: number;
  name: string;
  class: string;
  lastSeenAt: string | null;
  seenToday: boolean;
}

type StudentHitRaw = Omit<StudentHit, 'seenToday'> & { seenToday: number };

async function searchStudents(env: Env, query: string, limit = 12): Promise<StudentHit[]> {
  const date = todayInTz(tz(env));
  const exact = await searchStudentsExact(env, query, date, limit);
  // «Т9»: если точное совпадение ничего не дало (или дало мало), ищем с опечатками
  if (exact.length >= limit) return exact;
  const fuzzy = await searchStudentsFuzzy(env, query, date, exact, limit);
  return fuzzy;
}

/**
 * Мгновенный поиск по первым буквам (в том числе без пробела): «оси» → «Осипов Александр»,
 * «петровв» → «Петров Виктор». Работает по индексу — не зависит от числа учеников.
 */
async function searchStudentsPrefix(env: Env, query: string, limit = 12): Promise<StudentHit[]> {
  const date = todayInTz(tz(env));
  const flat = query.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я]/g, '');
  const first = nameKey(query).split(' ').filter(Boolean)[0] || '';
  const words = nameKey(query).split(' ').filter(Boolean).slice(0, 3);
  if (!flat && !words.length) return [];
  const where: string[] = [];
  const binds: (string | number)[] = [date];
  if (first) {
    where.push('s.name_key LIKE ?');
    binds.push(`${first}%`);
  }
  if (flat && flat !== first) {
    where.push("replace(replace(lower(s.name), 'ё', 'е'), ' ', '') LIKE ?");
    binds.push(`${flat}%`);
  }
  for (const w of words.slice(1)) {
    where.push('s.name_key LIKE ?');
    binds.push(`%${w}%`);
  }
  binds.push(limit);
  const res = await env.db
    .prepare(
      `SELECT s.id, s.name, s.class, s.last_seen_at AS lastSeenAt,
              EXISTS(
                SELECT 1 FROM checkins c
                 WHERE c.student_id = s.id AND c.local_date = ? AND c.voided = 0
              ) AS seenToday
         FROM students s
        WHERE ${where.join(' OR ')}
        ORDER BY s.last_seen_at DESC NULLS LAST, s.name
        LIMIT ?`,
    )
    .bind(...binds)
    .all<StudentHitRaw>();
  return (res.results ?? []).map((r) => ({ ...r, seenToday: Boolean(r.seenToday) }));
}

/** Кандидаты для нечёткого поиска: все ученики (в школе их сотни — это дешево) + отметка за сегодня. */
async function searchStudentsFuzzy(
  env: Env,
  query: string,
  date: string,
  already: StudentHit[],
  limit: number,
): Promise<StudentHit[]> {
  if (formatLike(query).length < 2) return already;
  const stmt = env.db.prepare(
    `SELECT s.id, s.name, s.class, s.last_seen_at AS lastSeenAt,
            EXISTS(
              SELECT 1 FROM checkins c
               WHERE c.student_id = s.id AND c.local_date = ? AND c.voided = 0
            ) AS seenToday
       FROM students s
      ORDER BY s.last_seen_at DESC NULLS LAST, s.name
      LIMIT 4000`,
  ).bind(date);
  const res = await stmt.all<StudentHitRaw>();
  const all = (res.results ?? []).map((r) => ({ ...r, seenToday: Boolean(r.seenToday) }));
  const seen = new Set(already.map((s) => s.id));
  const ranked = all
    .filter((s) => !seen.has(s.id))
    .map((s) => ({ s, m: nameMatchScore(query, s.name), u: unifiedNameScore(query, s.name) }))
    // «петрови» без пробела тоже находит «Петров Иван»
    .filter((r) => (r.m.score >= 0.62 && r.m.matchedWords > 0) || r.u >= 0.86)
    .sort((a, b) => Math.max(b.m.score, b.u) - Math.max(a.m.score, a.u));
  const out = [...already];
  for (const r of ranked) {
    if (out.length >= limit) break;
    out.push(r.s);
  }
  return out;
}

async function searchStudentsExact(env: Env, query: string, date: string, limit: number): Promise<StudentHit[]> {
  // Каждое слово ищем отдельно: «иванов иван», «ИВАН иванов», «ива» — всё сработает.
  const words = nameKey(query)
    .split(' ')
    .map((w) => w.replace(/[%_]/g, ''))
    .filter(Boolean)
    .slice(0, 4);
  if (!words.length) return [];

  const where = words.map(() => 's.name_key LIKE ?').join(' AND ');
  const binds: (string | number)[] = [date, ...words.map((w) => `%${w}%`), limit];
  const stmt = env.db.prepare(
    `SELECT s.id, s.name, s.class, s.last_seen_at AS lastSeenAt,
            EXISTS(
              SELECT 1 FROM checkins c
               WHERE c.student_id = s.id AND c.local_date = ? AND c.voided = 0
            ) AS seenToday
       FROM students s
      WHERE ${where}
      ORDER BY s.last_seen_at DESC NULLS LAST, s.name
      LIMIT ?`,
  ).bind(...binds);
  const res = await stmt.all<StudentHitRaw>();
  return (res.results ?? []).map((r) => ({ ...r, seenToday: Boolean(r.seenToday) }));
}

/** Ищет однозначное «исправление опечатки» в ФИО по всей базе учеников. */
async function findAutoMatch(env: Env, query: string): Promise<StudentRow | null> {
  if (formatLike(query).length < 5) return null;
  const res = await env.db
    .prepare('SELECT id, name, class, created_at, last_seen_at FROM students ORDER BY last_seen_at DESC NULLS LAST LIMIT 4000')
    .all<StudentRow>();
  const candidates = res.results ?? [];
  if (!candidates.length) return null;
  const { best } = pickAutoMatch(query, candidates);
  if (best) return best.item;
  // Слитный ввод без пробела: «петрови» → «Петров Иван»
  const compact = candidates
    .map((s) => ({ s, sc: unifiedNameScore(query, s.name) }))
    .sort((a, b) => b.sc - a.sc);
  const first = compact[0];
  const second = compact[1];
  const typed = query.replace(/[^a-zа-я]/gi, '').length;
  if (
    first &&
    typed >= 5 &&
    first.sc >= 0.9 &&
    compactNameScore(query, first.s.name) >= 0.9 &&
    (!second || first.sc - second.sc >= 0.04)
  ) {
    return first.s;
  }
  return null;
}

function formatLike(query: string): string {
  return (query || '').replace(/[%_]/g, '').trim();
}

interface CheckinResponseRow {
  id: number;
  studentId: number;
  name: string;
  class: string;
  date: string;
  time: string;
  checkedAt: string;
  lateMinutes: number | null;
}

async function reportRows(
  env: Env,
  from: string,
  to: string,
  opts: { class?: string; studentId?: number; includeVoided?: boolean } = {},
): Promise<CheckinReportRow[]> {
  const where: string[] = ['c.local_date BETWEEN ? AND ?', opts.includeVoided ? '1 = 1' : 'c.voided = 0'];
  const binds: (string | number)[] = [from, to];
  if (opts.class) {
    where.push('s.class = ?');
    binds.push(opts.class);
  }
  if (opts.studentId) {
    where.push('s.id = ?');
    binds.push(opts.studentId);
  }
  const res = await env.db.prepare(
    `SELECT c.id, c.student_id, s.name, s.class, c.local_date, c.local_time,
            c.checked_at, c.late_minutes, c.method
       FROM checkins c
       JOIN students s ON s.id = c.student_id
      WHERE ${where.join(' AND ')}
      ORDER BY c.local_date, c.local_time`,
  )
    .bind(...binds)
    .all<CheckinReportRow>();
  return res.results ?? [];
}

function toResponseRows(rows: CheckinReportRow[]): CheckinResponseRow[] {
  return rows.map((r) => ({
    id: r.id,
    studentId: r.student_id,
    name: r.name,
    class: r.class,
    date: r.local_date,
    time: r.local_time,
    checkedAt: r.checked_at,
    lateMinutes: r.late_minutes,
  }));
}

async function handleReport(env: Env, request: Request, url: URL): Promise<Response> {
  const tzName = tz(env);
  const today = todayInTz(tzName);
  const date = parseDate(url.searchParams.get('date'));
  const month = url.searchParams.get('month');
  const fromParam = parseDate(url.searchParams.get('from'));
  const toParam = parseDate(url.searchParams.get('to'));

  let from: string;
  let to: string;
  let label: string;
  let selectedDate: string | undefined;

  if (date) {
    from = date;
    to = date;
    selectedDate = date;
    label = `${formatDateRu(date)}, ${weekdayRu(date)}`;
  } else if (month && monthBounds(month)) {
    ({ from, to } = monthBounds(month)!);
    label = formatDateLongRu(from).replace(/ \d{4}$/, ` — ${formatDateLongRu(to)}`);
  } else if (fromParam) {
    from = fromParam;
    to = toParam ?? today;
    label = `${formatDateRu(from)} — ${formatDateRu(to)}`;
  } else {
    from = today;
    to = today;
    selectedDate = today;
    label = `Сегодня, ${formatDateRu(today)}, ${weekdayRu(today)}`;
  }
  if (to < from) [from, to] = [to, from];

  const classFilter = url.searchParams.get('class') || undefined;
  const rows = await reportRows(env, from, to, { class: classFilter ? normalizeClass(classFilter) : undefined });
  const summary: ReportSummary = buildSummary(rows, from, to, selectedDate);

  const format = url.searchParams.get('format');
  if (format === 'csv') {
    const settings = await getSettings(env.db);
    const allowed =
      settings?.allow_edits === null || settings?.allow_edits === undefined ? true : Boolean(settings.allow_edits);
    if (!allowed) return badRequest('Правки отключены в настройках школы', 403);
    if (!isAdmin(env, request)) return pinRequired('Для выгрузки введите PIN');
    return csvResponse(rows, label, env);
  }

  return json({ ok: true, date: selectedDate ?? null, from, to, label, rows: toResponseRows(rows), summary });
}

function csvResponse(rows: CheckinReportRow[], label: string, env: Env): Response {
  const school = (env.SCHOOL_NAME || 'Школа').replace(/[\\/:*?"<>|]/g, '');
  const header = ['№', 'Дата', 'День', 'Фамилия и имя', 'Класс', 'Время', 'Опоздание, мин'];
  const body = rows.map((r, i) => [
    i + 1,
    formatDateRu(r.local_date),
    weekdayRu(r.local_date),
    r.name,
    r.class,
    r.local_time.slice(0, 5),
    r.late_minutes ?? '',
  ]);
  const csv = toCsvFile([header, ...body]);
  const stamp = rows.length ? rows[0].local_date : todayInTz(tz(env));
  const filename = `${school} - опоздания - ${label.replace(/\s+/g, ' ')}.csv`;
  return new Response(csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="report-${stamp}.csv"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'cache-control': 'no-store',
    },
  });
}

async function handleCheckin(env: Env, request: Request): Promise<Response> {
  let body: { name?: string; class?: string; deviceId?: string; lateMinutes?: number };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return badRequest('Некорректный JSON');
  }
  const parsed = parseFullName(body.name || '');
  if (!parsed.valid || parsed.key.length < 3) {
    return badRequest('Укажите фамилию и имя (например: Иванов Иван)');
  }
  const settings = await getSettings(env.db);
  const tzName = tz(env);
  const now = new Date();
  const local = localParts(now, tzName);
  const dedupe = envInt(env.DEDUPE_MINUTES, 0);
  const dayKey = dedupe > 0 ? `${local.date}#${Math.floor(local.minutes / dedupe)}` : local.date;

  let student = await env.db.prepare('SELECT id, name, class, created_at, last_seen_at FROM students WHERE name_key = ?')
    .bind(parsed.key)
    .first<StudentRow>();
  let isNew = false;
  let guessed = false;

  // «Т9»: похоже, ученик уже есть, но ФИО набрано с опечаткой («Пеьров» вместо «Петров»)
  if (!student) {
    const auto = await findAutoMatch(env, body.name || '');
    if (auto) {
      student = auto;
      guessed = true;
      if (body.class && isValidClass(normalizeClass(body.class)) && normalizeClass(body.class) !== student.class) {
        await env.db.prepare('UPDATE students SET class = ? WHERE id = ?').bind(normalizeClass(body.class), student.id).run();
        student = { ...student, class: normalizeClass(body.class) };
      }
    }
  }

  if (!student) {
    const cls = normalizeClass(body.class || '');
    if (!isValidClass(cls)) {
      return json({ ok: false, code: 'CLASS_REQUIRED', error: 'Новый ученик — укажите класс' }, 422);
    }
    // Отмечаться можно только за классы текущей смены
    const nowShift = shiftByHour(Number(local.time.slice(0, 2)));
    if (shiftOfClass(cls) !== nowShift) {
      return json(
        {
          ok: false,
          code: 'WRONG_SHIFT',
          error:
            nowShift === 1
              ? `Сейчас первая смена — класс ${cls} из второй смены. Отметьте класс первой смены.`
              : `Сейчас вторая смена — класс ${cls} из первой смены. Отметьте класс второй смены.`,
        },
        422,
      );
    }
    const created = nowIso();
    const ins = await env.db.prepare(
      'INSERT INTO students (name, name_key, class, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?) RETURNING id, name, class, created_at, last_seen_at',
    )
      .bind(parsed.fullName, parsed.key, cls, created, created)
      .first<StudentRow>();
    student = ins ?? { id: 0, name: parsed.fullName, class: cls, created_at: created, last_seen_at: created };
    isNew = true;
  } else if (body.class && isValidClass(normalizeClass(body.class))) {
    // Класс мог измениться (перевод в другой класс) — обновляем, но не требуем ввода.
    const cls = normalizeClass(body.class);
    if (cls !== student.class) {
      await env.db.prepare('UPDATE students SET class = ? WHERE id = ?').bind(cls, student.id).run();
      student = { ...student, class: cls };
    }
  }

  // Опоздание в минутах относительно начала уроков
  let lateMinutes: number | null = null;
  if (settings?.lesson_start) {
    const [lh, lm] = settings.lesson_start.split(':').map(Number);
    const startMin = lh * 60 + (lm || 0);
    const diff = local.minutes - startMin;
    const threshold = settings.late_after_min ?? 0;
    lateMinutes = diff > threshold ? diff : 0;
  }

  const existing = await env.db.prepare(
    'SELECT id, student_id, local_date, local_time, checked_at, late_minutes FROM checkins WHERE student_id = ? AND day_key = ?',
  )
    .bind(student.id, dayKey)
    .first<{
      id: number;
      student_id: number;
      local_date: string;
      local_time: string;
      checked_at: string;
      late_minutes: number | null;
    }>();

  let checkinRow = existing;
  let alreadyMarked = false;

  if (existing) {
    alreadyMarked = true;
  } else {
    const checkedAt = now.toISOString();
    try {
      checkinRow = await env.db.prepare(
        `INSERT INTO checkins (student_id, checked_at, local_date, local_time, late_minutes, day_key, method, device_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING id, student_id, local_date, local_time, checked_at, late_minutes`,
      )
        .bind(
          student.id,
          checkedAt,
          local.date,
          local.time,
          lateMinutes,
          dayKey,
          isNew ? 'new' : 'search',
          (body.deviceId || '').slice(0, 64) || null,
          checkedAt,
        )
        .first<typeof checkinRow>();
    } catch (err) {
      // Гонка двух одновременных отметок — берём существующую запись.
      const again = await env.db.prepare(
        'SELECT id, student_id, local_date, local_time, checked_at, late_minutes FROM checkins WHERE student_id = ? AND day_key = ?',
      )
        .bind(student.id, dayKey)
        .first<typeof checkinRow>();
      if (!again) throw err;
      checkinRow = again;
      alreadyMarked = true;
    }
  }

  await env.db.prepare('UPDATE students SET last_seen_at = ? WHERE id = ?').bind(nowIso(), student.id).run();

  const rows = await reportRows(env, local.date, local.date);
  return json({
    ok: true,
    isNew,
    alreadyMarked,
    autoMatched: guessed,
    student: { id: student.id, name: student.name, class: student.class },
    checkin: checkinRow
      ? {
          id: checkinRow.id,
          date: checkinRow.local_date,
          time: checkinRow.local_time,
          checkedAt: checkinRow.checked_at,
          lateMinutes: checkinRow.late_minutes,
        }
      : null,
    report: { date: local.date, rows: toResponseRows(rows), summary: buildSummary(rows, local.date, local.date, local.date) },
  });
}

/** Список дат, в которые были опоздания — для экрана «История». */
async function handleDates(env: Env): Promise<Response> {
  const res = await env.db.prepare(
    `SELECT local_date AS date, COUNT(*) AS count
       FROM checkins WHERE voided = 0
      GROUP BY local_date ORDER BY local_date DESC LIMIT 400`,
  ).all<{ date: string; count: number }>();
  return json({ ok: true, dates: res.results ?? [] });
}

/** Сохранение настроек школы: название, начало уроков, разрешение правок. */
async function handleUpdateSettings(env: Env, request: Request): Promise<Response> {
  if (!isAdmin(env, request)) return pinRequired();
  let body: { schoolName?: string; lessonStart?: string | null; lateAfterMin?: number | null; editsAllowed?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return badRequest('Некорректный JSON');
  }

  const current = await getSettings(env.db);
  const schoolName = (body.schoolName ?? current?.school_name ?? env.SCHOOL_NAME ?? '').toString().trim().slice(0, 80) || null;
  let lessonStart = body.lessonStart === undefined ? (current?.lesson_start ?? null) : body.lessonStart;
  if (lessonStart && !/^\d{1,2}:\d{2}$/.test(lessonStart)) return badRequest('Время начала уроков в формате ЧЧ:ММ');
  if (lessonStart) {
    const [h, m] = lessonStart.split(':').map(Number);
    if (h > 23 || m > 59) return badRequest('Некорректное время начала уроков');
    lessonStart = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
  const lateAfterMin =
    body.lateAfterMin === undefined
      ? (current?.late_after_min ?? null)
      : body.lateAfterMin === null
        ? null
        : Math.max(0, Math.min(180, Number(body.lateAfterMin) || 0));
  const editsAllowed =
    body.editsAllowed === undefined
      ? current?.allow_edits ?? 1
      : body.editsAllowed
        ? 1
        : 0;

  await env.db
    .prepare(
      `INSERT INTO settings (id, school_name, lesson_start, late_after_min, allow_edits, updated_at)
       VALUES (1, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         school_name = excluded.school_name,
         lesson_start = excluded.lesson_start,
         late_after_min = excluded.late_after_min,
         allow_edits = excluded.allow_edits,
         updated_at = excluded.updated_at`,
    )
    .bind(schoolName, lessonStart, lateAfterMin, editsAllowed, nowIso())
    .run();

  return json({ ok: true, schoolName, lessonStart, lateAfterMin, editsAllowed: Boolean(editsAllowed) });
}

async function handleVoid(env: Env, request: Request, id: number): Promise<Response> {
  if (!(await canEdit(env, request))) {
    return (await editsDisabled(env)) ? badRequest('Правки отключены в настройках школы', 403) : pinRequired('Для отмены отметки введите PIN');
  }
  let reason: string | null = null;
  try {
    const body = (await request.clone().json()) as { reason?: string };
    reason = (body?.reason || '').slice(0, 200) || null;
  } catch {
    /* тело не обязательно */
  }
  await env.db.prepare('UPDATE checkins SET voided = 1, void_reason = ? WHERE id = ?').bind(reason, id).run();
  return json({ ok: true });
}

async function handleUpdateStudent(env: Env, request: Request, id: number): Promise<Response> {
  if (!(await canEdit(env, request))) {
    return (await editsDisabled(env)) ? badRequest('Правки отключены в настройках школы', 403) : pinRequired();
  }
  const body = (await request.json().catch(() => ({}))) as { class?: string; name?: string };
  const updates: string[] = [];
  const binds: (string | number)[] = [];
  if (body.class) {
    if (!isValidClass(body.class)) return badRequest('Некорректный класс');
    updates.push('class = ?');
    binds.push(normalizeClass(body.class));
  }
  if (body.name) {
    const parsed = parseFullName(body.name);
    if (!parsed.valid) return badRequest('Некорректное ФИО');
    updates.push('name = ?', 'name_key = ?');
    binds.push(parsed.fullName, parsed.key);
  }
  if (!updates.length) return badRequest('Нет данных для обновления');
  binds.push(id);
  await env.db.prepare(`UPDATE students SET ${updates.join(', ')} WHERE id = ?`).bind(...binds).run();
  return json({ ok: true });
}

async function handleStudent(env: Env, id: number): Promise<Response> {
  const student = await env.db.prepare('SELECT id, name, class, created_at, last_seen_at FROM students WHERE id = ?')
    .bind(id)
    .first<StudentRow>();
  if (!student) return badRequest('Ученик не найден', 404);
  const res = await env.db.prepare(
    `SELECT id, local_date AS date, local_time AS time, checked_at AS checkedAt, late_minutes AS lateMinutes
       FROM checkins WHERE student_id = ? AND voided = 0
      ORDER BY checked_at DESC LIMIT 60`,
  )
    .bind(id)
    .all<{ id: number; date: string; time: string; checkedAt: string; lateMinutes: number | null }>();
  return json({ ok: true, student, checkins: res.results ?? [] });
}

// ---------------------------------------------------------------------------
// Аккаунты директора и завуча (компьютерная версия)
// ---------------------------------------------------------------------------

/** Лимит аккаунтов: обычно 8, в тестах можно увеличить (MAX_ACCOUNTS). */
function maxAccounts(env: Env): number {
  const n = Number(env.MAX_ACCOUNTS);
  return Number.isFinite(n) && n > 0 ? n : 8;
}

function bearer(request: Request): string {
  const token = tokenFromRequest(request);
  return /^[0-9a-f]{64}$/.test(token) ? token : '';
}

async function currentAccount(env: Env, request: Request): Promise<Account | null> {
  const token = bearer(request);
  if (!token) return null;
  return accountByToken(env.db, token);
}

/** Сколько аккаунтов уже есть и можно ли регистрироваться (limit — не больше 8). */
async function handleAuthStatus(env: Env): Promise<Response> {
  const total = await countAccounts(env.db);
  return json({ ok: true, total, registrationOpen: total < maxAccounts(env), firstUser: total === 0 });
}

/**
 * Регистрация: первые 8 аккаунтов. Первый зарегистрировавшийся становится
 * директором, остальные — завучами.
 */
async function handleRegister(env: Env, request: Request): Promise<Response> {
  let body: { login?: string; name?: string; password?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return badRequest('Некорректный JSON');
  }
  const login = normalizeLogin(body.login || '');
  const name = (body.name || '').trim().slice(0, 80);
  const password = body.password || '';

  if (!isValidLogin(login)) {
    return badRequest('Логин: 3–32 символа, латиница, цифры, точка, дефис или подчёркивание');
  }
  if (!name) return badRequest('Укажите имя — оно будет видно в журнале действий');
  if (!isValidPassword(password)) return badRequest('Пароль должен быть не короче 6 символов');

  const total = await countAccounts(env.db);
  if (total >= maxAccounts(env)) return badRequest('Регистрация закрыта: достигнут лимит аккаунтов', 403);

  if (await findAccountByLogin(env.db, login)) {
    return json({ ok: false, code: 'LOGIN_TAKEN', error: 'Такой логин уже занят' }, 409);
  }

  const passwordHash = await hashPassword(password);
  const created = nowIso();
  const role = total === 0 ? 'director' : 'staff';
  const row = await env.db
    .prepare(
      'INSERT INTO accounts (login, name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?) RETURNING *',
    )
    .bind(login, name, role, passwordHash, created)
    .first<{
      id: number;
      login: string;
      name: string;
      role: string;
      password_hash: string;
      created_at: string;
      last_login_at: string | null;
    }>();
  if (!row) return badRequest('Не удалось создать аккаунт', 500);

  const account = toAccount(row);
  const session = await createSession(env.db, account.id);
  await touchLogin(env.db, account.id);
  await writeAudit(env.db, account, 'register', login, { role });
  return json({ ok: true, account, token: session.token, expiresAt: session.expiresAt });
}

async function handleLogin(env: Env, request: Request): Promise<Response> {
  let body: { login?: string; password?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return badRequest('Некорректный JSON');
  }
  const login = normalizeLogin(body.login || '');
  const row = await findAccountByLogin(env.db, login);
  // Одинаковый текст ошибки: не подсказываем, существует ли логин
  if (!row || !(await verifyPasswordSafe(body.password || '', row.password_hash))) {
    return json({ ok: false, code: 'BAD_CREDENTIALS', error: 'Неверный логин или пароль' }, 401);
  }
  const account = toAccount(row);
  const session = await createSession(env.db, account.id);
  await touchLogin(env.db, account.id);
  await writeAudit(env.db, account, 'login', login);
  return json({ ok: true, account: { ...account, lastLoginAt: nowIso() }, token: session.token, expiresAt: session.expiresAt });
}

async function verifyPasswordSafe(password: string, stored: string): Promise<boolean> {
  try {
    const { verifyPassword } = await import('./auth');
    return await verifyPassword(password, stored);
  } catch {
    return false;
  }
}

async function handleLogout(env: Env, request: Request): Promise<Response> {
  const token = bearer(request);
  if (token) await deleteSession(env.db, token);
  return json({ ok: true });
}

async function handleMe(env: Env, request: Request): Promise<Response> {
  const account = await currentAccount(env, request);
  if (!account) return json({ ok: false, error: 'Требуется вход', code: 'UNAUTHORIZED' }, 401);
  return json({ ok: true, account });
}

/** История для директора: записи, сводка и журнал действий. Только для вошедших. */
async function handleAdminHistory(env: Env, request: Request, url: URL): Promise<Response> {
  const account = await currentAccount(env, request);
  if (!account) return json({ ok: false, error: 'Требуется вход', code: 'UNAUTHORIZED' }, 401);

  const tzName = tz(env);
  const today = todayInTz(tzName);
  const view = url.searchParams.get('view') || 'today';
  const month = url.searchParams.get('month');
  const grade = url.searchParams.get('grade');
  const letter = url.searchParams.get('letter');
  const search = (url.searchParams.get('q') || '').trim();

  let from = today;
  let to = today;
  let label = `Сегодня, ${formatDateRu(today)}, ${weekdayRu(today)}`;
  let selectedDate: string | undefined = today;

  if (view === 'all') {
    // Вся история с самого первого опоздания
    const first = await env.db
      .prepare('SELECT MIN(local_date) AS d FROM checkins WHERE voided = 0')
      .first<{ d: string | null }>();
    from = first?.d || today;
    to = today;
    selectedDate = undefined;
    label = `${formatDateRu(from)} — ${formatDateRu(to)}`;
  } else if (view === 'month') {
    const mb = month && monthBounds(month) ? monthBounds(month)! : monthBounds(today.slice(0, 7))!;
    from = mb.from;
    to = mb.to;
    selectedDate = undefined;
    label = formatDateLongRu(from).replace(/ \d{4}$/, ` — ${formatDateLongRu(to)}`);
  } else if (view === 'date') {
    const d = parseDate(url.searchParams.get('date')) || today;
    from = d;
    to = d;
    selectedDate = d;
    label = `${formatDateRu(d)}, ${weekdayRu(d)}`;
  }

  // Фильтр: сначала параллель (1…11), потом буква
  let classFilter: string | undefined;
  if (grade && /^\d{1,2}$/.test(grade) && letter && /^[А-ЯЁ]$/.test(letter.toUpperCase())) {
    classFilter = `${Number(grade)}${letter.toUpperCase()}`;
  } else if (grade && /^\d{1,2}$/.test(grade)) {
    classFilter = undefined;
  }

  const rows = await reportRows(env, from, to, { class: classFilter });
  // Фильтр только по параллели — отбираем классы 7А…7Г уже на месте
  const filtered =
    grade && !classFilter
      ? rows.filter((r) => r.class.replace(/[А-ЯЁ]/g, '') === String(Number(grade)))
      : rows;

  const q = nameKey(search);
  // Поиск директора тоже понимает опечатки: «пеьров» найдёт «Петров»
  const matchesSearch = (name: string) =>
    !q || nameKey(name).includes(q) || (search.length >= 3 && unifiedNameScore(search, name) >= 0.78);
  const searched = filtered.filter((r) => matchesSearch(r.name));
  const summary = buildSummary(searched, from, to, selectedDate);

  // Удалённые записи за период — директор может посмотреть и восстановить
  const voidedRows = await reportRows(env, from, to, { class: classFilter, includeVoided: true });
  const deleted = voidedRows
    .filter((r) => !searched.some((s2) => s2.id === r.id))
    .filter((r) => (grade && !classFilter ? r.class.replace(/[А-ЯЁ]/g, '') === String(Number(grade)) : true))
    .filter((r) => matchesSearch(r.name))
    .slice(0, 100);

  // Какие классы вообще есть в базе — чтобы фильтр показывал реальные буквы
  const classes = await env.db
    .prepare(
      `SELECT s.class AS class, COUNT(*) AS count
         FROM checkins c JOIN students s ON s.id = c.student_id
        WHERE c.voided = 0 AND c.local_date BETWEEN ? AND ?
        GROUP BY s.class`,
    )
    .bind(from, to)
    .all<{ class: string; count: number }>();

  const knownClasses = await env.db
    .prepare('SELECT DISTINCT class FROM students WHERE class IS NOT NULL AND class <> ""')
    .all<{ class: string }>();

  const audit = await env.db
    .prepare('SELECT id, account_name AS accountName, action, target, details, created_at AS createdAt FROM audit_log ORDER BY id DESC LIMIT 100')
    .all<{ id: number; accountName: string | null; action: string; target: string | null; details: string | null; createdAt: string }>();

  return json({
    ok: true,
    view,
    from,
    to,
    label,
    shift: shiftByHour(Number(new Date().toLocaleTimeString('en-GB', { timeZone: tzName, hour: '2-digit', hour12: false }).slice(0, 2))),
    class: classFilter ?? null,
    grade: grade ? Number(grade) : null,
    letter: letter ? letter.toUpperCase() : null,
    q: search,
    rows: toResponseRows(searched),
    deleted: toResponseRows(deleted),
    summary,
    classesWithData: (classes.results ?? []).map((c) => c.class),
    knownClasses: (knownClasses.results ?? []).map((c) => c.class),
    audit: audit.results ?? [],
  });
}

/** Правка отметки: дата, время и класс ученика. Только для вошедших. */
async function handleUpdateCheckin(env: Env, request: Request, id: number): Promise<Response> {
  const account = await currentAccount(env, request);
  if (!account) return json({ ok: false, error: 'Требуется вход', code: 'UNAUTHORIZED' }, 401);
  if (!isAdmin(env, request)) return pinRequired('Для изменения записи введите PIN');

  let body: { date?: string; time?: string; class?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return badRequest('Некорректный JSON');
  }

  const row = await env.db
    .prepare(
      `SELECT c.id, c.student_id, c.local_date, c.local_time, c.checked_at, c.voided, s.name, s.class
         FROM checkins c JOIN students s ON s.id = c.student_id WHERE c.id = ?`,
    )
    .bind(id)
    .first<{
      id: number;
      student_id: number;
      local_date: string;
      local_time: string;
      checked_at: string;
      voided: number;
      name: string;
      class: string;
    }>();
  if (!row) return badRequest('Отметка не найдена', 404);

  const date = body.date ? parseDate(body.date) : row.local_date;
  if (!date) return badRequest('Некорректная дата');

  let time = row.local_time;
  if (body.time) {
    const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(body.time.trim());
    if (!m) return badRequest('Время в формате ЧЧ:ММ');
    const h = Number(m[1]);
    const mi = Number(m[2]);
    if (h > 23 || mi > 59) return badRequest('Некорректное время');
    time = `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${m[3] || '00'}`;
  }

  const settings = await getSettings(env.db);
  let lateMinutes: number | null = null;
  if (settings?.lesson_start) {
    const [lh, lm] = settings.lesson_start.split(':').map(Number);
    const startMin = lh * 60 + (lm || 0);
    const [th, tm] = time.split(':').map(Number);
    const diff = th * 60 + tm - startMin;
    const threshold = settings.late_after_min ?? 0;
    lateMinutes = diff > threshold ? diff : 0;
  }

  // У ученика не может быть двух отметок на одну дату
  const duplicate = await env.db
    .prepare('SELECT id FROM checkins WHERE student_id = ? AND local_date = ? AND id <> ?')
    .bind(row.student_id, date, id)
    .first<{ id: number }>();
  if (duplicate) {
    return json({ ok: false, code: 'DUPLICATE', error: 'У ученика уже есть отметка на эту дату' }, 409);
  }

  // day_key пересчитываем по тем же правилам, что и при отметке: окно DEDUPE_MINUTES
  const dedupe = envInt(env.DEDUPE_MINUTES, 0);
  const [th, tm] = time.split(':').map(Number);
  const minutes = th * 60 + (tm || 0);
  const dayKey = dedupe > 0 ? `${date}#${Math.floor(minutes / dedupe)}` : date;
  // Дата и время правятся вместе с checked_at, чтобы сортировка оставалась верной
  const checkedAt = `${date}T${time}`;

  try {
    await env.db
      .prepare('UPDATE checkins SET local_date = ?, local_time = ?, day_key = ?, checked_at = ?, late_minutes = ?, edited_at = ?, edited_by = ? WHERE id = ?')
      .bind(date, time, dayKey, checkedAt, lateMinutes, nowIso(), account.name, id)
      .run();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/UNIQUE/i.test(message)) {
      return json({ ok: false, code: 'DUPLICATE', error: 'У ученика уже есть отметка на это время' }, 409);
    }
    throw err;
  }

  if (body.class) {
    const cls = normalizeClass(body.class);
    if (!isValidClass(cls)) return badRequest('Некорректный класс');
    await env.db.prepare('UPDATE students SET class = ? WHERE id = ?').bind(cls, row.student_id).run();
  }

  await writeAudit(env.db, account, 'checkin.update', `#${id}`, {
    name: row.name,
    from: { date: row.local_date, time: row.local_time, class: row.class },
    to: { date, time, class: body.class ? normalizeClass(body.class) : row.class },
  });
  return json({ ok: true, id, date, time, lateMinutes });
}

/** Удаление отметки директором: запись уходит в архив (voided = 1), журнал фиксирует кто. */
async function handleAdminDeleteCheckin(env: Env, request: Request, id: number): Promise<Response> {
  const account = await currentAccount(env, request);
  if (!account) return json({ ok: false, error: 'Требуется вход', code: 'UNAUTHORIZED' }, 401);
  if (!isAdmin(env, request)) return pinRequired('Для удаления записи введите PIN');

  let reason: string | null = null;
  try {
    const body = (await request.clone().json()) as { reason?: string };
    reason = (body?.reason || '').slice(0, 200) || null;
  } catch {
    /* причина не обязательна */
  }

  const row = await env.db
    .prepare(
      `SELECT c.id, c.local_date, c.local_time, s.name, s.class
         FROM checkins c JOIN students s ON s.id = c.student_id WHERE c.id = ?`,
    )
    .bind(id)
    .first<{ id: number; local_date: string; local_time: string; name: string; class: string }>();
  if (!row) return badRequest('Отметка не найдена', 404);

  await env.db.prepare('UPDATE checkins SET voided = 1, void_reason = ? WHERE id = ?').bind(reason, id).run();
  await writeAudit(env.db, account, 'checkin.delete', `#${id}`, {
    name: row.name,
    class: row.class,
    date: row.local_date,
    time: row.local_time,
    reason,
  });
  return json({ ok: true });
}

/** Восстановление удалённой отметки. */
async function handleAdminRestoreCheckin(env: Env, request: Request, id: number): Promise<Response> {
  const account = await currentAccount(env, request);
  if (!account) return json({ ok: false, error: 'Требуется вход', code: 'UNAUTHORIZED' }, 401);
  if (!isAdmin(env, request)) return pinRequired('Для восстановления записи введите PIN');
  await env.db.prepare('UPDATE checkins SET voided = 0, void_reason = NULL WHERE id = ?').bind(id).run();
  await writeAudit(env.db, account, 'checkin.restore', `#${id}`);
  return json({ ok: true });
}

/** Правка данных ученика (ФИО и класс) директором. */
async function handleAdminUpdateStudent(env: Env, request: Request, id: number): Promise<Response> {
  const account = await currentAccount(env, request);
  if (!account) return json({ ok: false, error: 'Требуется вход', code: 'UNAUTHORIZED' }, 401);
  if (!isAdmin(env, request)) return pinRequired('Для изменения данных ученика введите PIN');

  const body = (await request.json().catch(() => ({}))) as { name?: string; class?: string };
  const before = await env.db
    .prepare('SELECT id, name, class FROM students WHERE id = ?')
    .bind(id)
    .first<{ id: number; name: string; class: string }>();
  if (!before) return badRequest('Ученик не найден', 404);

  const updates: string[] = [];
  const binds: (string | number)[] = [];
  if (body.class) {
    const cls = normalizeClass(body.class);
    if (!isValidClass(cls)) return badRequest('Некорректный класс');
    updates.push('class = ?');
    binds.push(cls);
  }
  if (body.name) {
    const parsed = parseFullName(body.name);
    if (!parsed.valid) return badRequest('Некорректное ФИО');
    updates.push('name = ?', 'name_key = ?');
    binds.push(parsed.fullName, parsed.key);
  }
  if (!updates.length) return badRequest('Нет данных для обновления');

  binds.push(id);
  await env.db.prepare(`UPDATE students SET ${updates.join(', ')} WHERE id = ?`).bind(...binds).run();
  await writeAudit(env.db, account, 'student.update', `#${id}`, {
    from: { name: before.name, class: before.class },
    to: { name: body.name || before.name, class: body.class ? normalizeClass(body.class) : before.class },
  });
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Роутер
// ---------------------------------------------------------------------------

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (path.startsWith('/api/')) {
      try {
        const db = resolveDb(env as unknown as Env & Record<string, unknown>);
        if (!db) {
          return json(
            {
              ok: false,
              error: 'База данных не подключена',
              hint:
                'Привяжите D1-базу к воркеру с именем переменной DB (Settings → Bindings), ' +
                'или создайте её через wrangler.jsonc (см. README, раздел 2).',
            },
            503,
          );
        }
        await ensureSchema(db);
        if (request.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: {
              'access-control-allow-origin': '*',
              'access-control-allow-headers': 'content-type,x-admin-pin,authorization',
              'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
            },
          });
        }
        const response = await route(request, { ...env, db } as Env, url, path);
        response.headers.set('access-control-allow-origin', '*');
        return response;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error('API error:', message);
        return json({ ok: false, error: 'Внутренняя ошибка сервера', detail: message }, 500);
      }
    }

    // Всё остальное — статичный интерфейс (PWA), отданный из биндинга ASSETS.
    return env.ASSETS.fetch(request);
  },
};

async function route(request: Request, env: Env, url: URL, path: string): Promise<Response> {
  const method = request.method;

  if (path === '/api/health') {
    return json({ ok: true, service: 'lating-tracker', time: nowIso(), timeZone: tz(env) });
  }
  if (path === '/api/config' && method === 'GET') return handleConfig(env);

  if (path === '/api/students') {
    if (method === 'GET') {
      const q = url.searchParams.get('q') || '';
      if (q.trim().length < 1) return json({ ok: true, students: [] });
      // Сначала мгновенный поиск по первым буквам (индекс), затем «Т9» с опечатками
      const prefix = await searchStudentsPrefix(env, q);
      if (prefix.length >= 3) return json({ ok: true, students: prefix });
      return json({ ok: true, students: await searchStudents(env, q) });
    }
  }
  // Словарь для «Т9» на телефоне: все известные ученики, чтобы подсказки были мгновенными
  if (path === '/api/students/known' && method === 'GET') {
    const res = await env.db
      .prepare('SELECT id, name, class FROM students ORDER BY last_seen_at DESC NULLS LAST, name LIMIT 4000')
      .all<{ id: number; name: string; class: string }>();
    return json({ ok: true, students: res.results ?? [] });
  }
  const studentMatch = /^\/api\/students\/(\d+)$/.exec(path);
  if (studentMatch) {
    const id = Number(studentMatch[1]);
    if (method === 'GET') return handleStudent(env, id);
    if (method === 'PUT' || method === 'PATCH') return handleUpdateStudent(env, request, id);
  }

  if (path === '/api/checkins' && method === 'POST') return handleCheckin(env, request);

  const checkinMatch = /^\/api\/checkins\/(\d+)$/.exec(path);
  if (checkinMatch && method === 'DELETE') return handleVoid(env, request, Number(checkinMatch[1]));

  if (path === '/api/settings') {
    if (method === 'GET') {
      const settings = await getSettings(env.db);
      return json({
        ok: true,
        schoolName: settings?.school_name || env.SCHOOL_NAME || 'Школа',
        lessonStart: settings?.lesson_start ?? null,
        lateAfterMin: settings?.late_after_min ?? null,
        editsAllowed:
          settings?.allow_edits === null || settings?.allow_edits === undefined ? true : Boolean(settings.allow_edits),
      });
    }
    if (method === 'PUT') return handleUpdateSettings(env, request);
  }

  if (path === '/api/report' && method === 'GET') return handleReport(env, request, url);
  if (path === '/api/dates' && method === 'GET') return handleDates(env);

  // --- компьютерная версия: вход директора и завуча ---
  if (path === '/api/auth/status' && method === 'GET') return handleAuthStatus(env);
  if (path === '/api/auth/register' && method === 'POST') return handleRegister(env, request);
  if (path === '/api/auth/login' && method === 'POST') return handleLogin(env, request);
  if (path === '/api/auth/logout' && method === 'POST') return handleLogout(env, request);
  if (path === '/api/auth/me' && method === 'GET') return handleMe(env, request);
  if (path === '/api/admin/history' && method === 'GET') return handleAdminHistory(env, request, url);

  const adminCheckin = /^\/api\/admin\/checkins\/(\d+)$/.exec(path);
  if (adminCheckin) {
    const id = Number(adminCheckin[1]);
    if (method === 'PATCH') return handleUpdateCheckin(env, request, id);
    if (method === 'DELETE') return handleAdminDeleteCheckin(env, request, id);
  }
  const restoreCheckin = /^\/api\/admin\/checkins\/(\d+)\/restore$/.exec(path);
  if (restoreCheckin && method === 'POST') return handleAdminRestoreCheckin(env, request, Number(restoreCheckin[1]));

  const adminStudent = /^\/api\/admin\/students\/(\d+)$/.exec(path);
  if (adminStudent && (method === 'PUT' || method === 'PATCH')) return handleAdminUpdateStudent(env, request, Number(adminStudent[1]));

  return badRequest('Не найдено', 404);
}

// Ре-экспорт для тестов
export { localParts, parseFullName, nameKey, normalizeClass, monthBounds, addDays };
