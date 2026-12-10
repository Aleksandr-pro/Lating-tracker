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
  isValidClass,
  localParts,
  monthBounds,
  nameKey,
  normalizeClass,
  parseDate,
  parseFullName,
  toCsvFile,
  todayInTz,
  weekdayRu,
} from './lib';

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

/** Проверка PIN администратора, если он задан в настройках воркера. */
function isAdmin(env: Env, request: Request): boolean {
  const pin = (env.ADMIN_PIN || '').trim();
  if (!pin) return true; // PIN не задан — режим без пароля
  const header = request.headers.get('x-admin-pin') || '';
  const url = new URL(request.url);
  return header === pin || url.searchParams.get('pin') === pin;
}

/**
 * Разрешены ли отмена отметок и правки: сначала смотрим настройку школы
 * (включается в приложении), затем — задан ли PIN администратора.
 */
async function canEdit(env: Env, request: Request): Promise<boolean> {
  const settings = await getSettings(env.db);
  const allowed = settings?.allow_edits === null || settings?.allow_edits === undefined ? true : Boolean(settings.allow_edits);
  if (!allowed) return false;
  return isAdmin(env, request);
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
  return json({
    ok: true,
    schoolName: settings?.school_name || env.SCHOOL_NAME || 'Школа',
    timeZone: tz(env),
    today: local.date,
    serverTime: now.toISOString(),
    localTime: local.time,
    lessonStart: settings?.lesson_start ?? null,
    lateAfterMin: settings?.late_after_min ?? null,
    adminPinRequired: Boolean((env.ADMIN_PIN || '').trim()),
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
  opts: { class?: string; studentId?: number } = {},
): Promise<CheckinReportRow[]> {
  const where: string[] = ['c.local_date BETWEEN ? AND ?', 'c.voided = 0'];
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

async function handleReport(env: Env, url: URL): Promise<Response> {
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
    if (!(await canEdit(env, url as unknown as Request))) {
      return badRequest('Правки отключены в настройках школы', 403);
    }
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

  if (!student) {
    const cls = normalizeClass(body.class || '');
    if (!isValidClass(cls)) {
      return json({ ok: false, code: 'CLASS_REQUIRED', error: 'Новый ученик — укажите класс' }, 422);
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
  if (!isAdmin(env, request)) return badRequest('Требуется PIN администратора', 401);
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
  if (!(await canEdit(env, request))) return badRequest('Правки отключены в настройках школы', 403);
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
  if (!(await canEdit(env, request))) return badRequest('Правки отключены в настройках школы', 403);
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
    `SELECT local_date AS date, local_time AS time, checked_at AS checkedAt, late_minutes AS lateMinutes
       FROM checkins WHERE student_id = ? AND voided = 0
      ORDER BY checked_at DESC LIMIT 60`,
  )
    .bind(id)
    .all<{ date: string; time: string; checkedAt: string; lateMinutes: number | null }>();
  return json({ ok: true, student, checkins: res.results ?? [] });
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
              'access-control-allow-headers': 'content-type,x-admin-pin',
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
      if (q.trim().length < 2) return json({ ok: true, students: [] });
      return json({ ok: true, students: await searchStudents(env, q) });
    }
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

  if (path === '/api/report' && method === 'GET') return handleReport(env, url);
  if (path === '/api/dates' && method === 'GET') return handleDates(env);

  return badRequest('Не найдено', 404);
}

// Ре-экспорт для тестов
export { localParts, parseFullName, nameKey, normalizeClass, monthBounds, addDays };
