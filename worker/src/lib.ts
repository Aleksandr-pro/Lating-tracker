/**
 * Общая логика приложения: работа с ФИО, временем и отчётностью.
 * Здесь нет зависимостей от Cloudflare — чистый TypeScript, чтобы код
 * можно было прогонять в тестах вне воркера.
 */

export interface Env {
  /** Основной биндинг базы (wrangler.jsonc). Может отсутствовать, если база привязана иначе. */
  DB?: D1Database;
  /** Разрешённая база — заполняется в fetch() и используется обработчиками. */
  db: D1Database;
  ASSETS: Fetcher;
  SCHOOL_NAME?: string;
  SCHOOL_TZ?: string;
  DEDUPE_MINUTES?: string;
  ADMIN_PIN?: string;
  /** Ключ подписи токенов сессий (зашит в wrangler.jsonc vars) */
  AUTH_SECRET?: string;
  /** Сколько всего можно создать аккаунтов директора/завучей (по умолчанию 8) */
  MAX_ACCOUNTS?: string;
}

export type SqlValue = string | number | null;

/** Минимальный интерфейс D1, чтобы тестировать логику с заглушкой. */
export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
  exec(query: string): Promise<D1ExecResult>;
}

export interface D1PreparedStatement {
  bind(...values: SqlValue[]): D1PreparedStatement;
  first<T = unknown>(colName?: string): Promise<T | null>;
  run<T = unknown>(): Promise<D1Result<T>>;
  all<T = unknown>(): Promise<D1Result<T>>;
}

export interface D1Result<T = unknown> {
  results?: T[];
  success: boolean;
  meta?: Record<string, unknown>;
  error?: string;
}

export interface D1ExecResult {
  count: number;
  duration: number;
}

export interface Fetcher {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

// ---------------------------------------------------------------------------
// ФИО
// ---------------------------------------------------------------------------

const WORDS_RE = /[a-zа-яёA-ZА-ЯЁ]+(?:-[a-zа-яёA-ZА-ЯЁ]+)?/g;

/**
 * Приводит введённое ФИО к каноническому виду: «Фамилия Имя Отчество».
 * Убирает лишние пробелы, приводит к «Титульному» виду, сохраняет дефисы.
 */
export function formatFullName(input: string): string {
  return (input || '')
    .replace(/ё/g, 'е')
    .replace(/Ё/g, 'Е')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((word) =>
      word
        .split('-')
        .map((part) => (part ? part[0].toUpperCase() + part.slice(1).toLowerCase() : part))
        .join('-'),
    )
    .join(' ');
}

/**
 * Ключ для поиска и защиты от дублей: без регистра, ё -> е, без порядка
 * слов (сортировка), чтобы «Иванов Иван» и «иван иванов» были одним учеником.
 */
export function nameKey(input: string): string {
  const words = (input || '')
    .replace(/ё/g, 'е')
    .replace(/Ё/g, 'Е')
    .toLowerCase()
    .match(WORDS_RE);
  if (!words) return '';
  return words.sort().join(' ');
}

/** Нормализация названия класса: «8 а» -> «8А», «11-Б» -> «11Б». */
export function normalizeClass(input: string): string {
  const raw = (input || '').toUpperCase().replace(/\s+/g, '').replace(/[-_.]/g, '');
  const m = raw.match(/^(\d{1,2})?([А-ЯЁA-Z]*)$/);
  if (!m) return raw;
  return `${m[1] ?? ''}${m[2] ?? ''}`;
}

export function isValidClass(input: string): boolean {
  const c = normalizeClass(input);
  return /^\d{1,2}[А-ЯЁA-Z]?$/.test(c);
}

/** Разбор ввода: поддерживает «Фамилия Имя», «Имя Фамилия» и необязательный отчество. */
export function parseFullName(input: string): {
  fullName: string;
  key: string;
  surname: string;
  first: string;
  valid: boolean;
} {
  const fullName = formatFullName(input);
  const parts = fullName.split(' ').filter(Boolean);
  return {
    fullName,
    key: nameKey(fullName),
    surname: parts[0] ?? '',
    first: parts[1] ?? '',
    valid: parts.length >= 2 && parts.every((p) => /^[А-ЯЁA-Z][а-яёa-z-]+$/i.test(p)),
  };
}

// ---------------------------------------------------------------------------
// Время
// ---------------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, '0');

/** Разбивает момент времени на локальные дату и время в заданном часовом поясе. */
export function localParts(date: Date, timeZone: string): {
  date: string;
  time: string;
  weekday: number;
  minutes: number;
} {
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat('ru-RU', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      weekday: 'short',
    });
  } catch {
    fmt = new Intl.DateTimeFormat('ru-RU', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      weekday: 'short',
    });
  }
  const map = new Map<string, string>();
  for (const p of fmt.formatToParts(date)) map.set(p.type, p.value);
  const hour = map.get('hour') === '24' ? '00' : (map.get('hour') ?? '00');
  const dateStr = `${map.get('year')}-${map.get('month')}-${map.get('day')}`;
  const timeStr = `${hour}:${map.get('minute')}:${map.get('second')}`;
  return {
    date: dateStr,
    time: timeStr,
    weekday: new Date(`${dateStr}T00:00:00Z`).getUTCDay(),
    minutes: Number(hour) * 60 + Number(map.get('minute')),
  };
}

export function todayInTz(timeZone: string, now: Date = new Date()): string {
  return localParts(now, timeZone).date;
}

/** Проверка и канонизация даты YYYY-MM-DD. Возвращает null, если дата некорректна. */
export function parseDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const probe = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(probe.getTime())) return null;
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() + 1 !== mo || probe.getUTCDate() !== d) return null;
  return iso;
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function monthBounds(month: string): { from: string; to: string } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month || '');
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  const from = `${m[1]}-${m[2]}-01`;
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return { from, to: `${m[1]}-${m[2]}-${pad(last)}` };
}

export const WEEKDAYS_RU = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
export const MONTHS_RU = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
];

export function formatDateRu(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

export function formatDateLongRu(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return `${d.getUTCDate()} ${MONTHS_RU[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function weekdayRu(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return WEEKDAYS_RU[d.getUTCDay()];
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

function csvCell(value: string | number | null | undefined): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",;\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return rows.map((r) => r.map(csvCell).join(';')).join('\r\n');
}

/** Excel-friendly CSV: BOM + разделитель ';' (русская локаль Excel). */
export function toCsvFile(rows: (string | number | null | undefined)[][]): string {
  return '\uFEFF' + toCsv(rows) + '\r\n';
}

// ---------------------------------------------------------------------------
// Отчётность
// ---------------------------------------------------------------------------

export interface StudentRow {
  id: number;
  name: string;
  class: string;
  created_at: string;
  last_seen_at: string | null;
}

export interface CheckinReportRow {
  id: number;
  student_id: number;
  name: string;
  class: string;
  local_date: string;
  local_time: string;
  checked_at: string;
  late_minutes: number | null;
  method: string;
}

export interface ClassStat {
  class: string;
  count: number;
  /** Сколько разных учеников класса опоздало */
  students: number;
}

export interface TopStudent {
  studentId: number;
  name: string;
  class: string;
  count: number;
  /** Среднее время опоздания в минутах (если задано начало уроков) */
  avgLateMinutes: number | null;
  lastDate: string;
}

export interface ReportSummary {
  date?: string;
  from: string;
  to: string;
  total: number;
  students: number;
  byClass: ClassStat[];
  byDay: { date: string; count: number }[];
  /** Топ опоздавших за период (по умолчанию 10) */
  topStudents: TopStudent[];
}

export function buildSummary(
  rows: CheckinReportRow[],
  from: string,
  to: string,
  date?: string,
  topLimit = 10,
): ReportSummary {
  const byClassMap = new Map<string, { count: number; students: Set<number> }>();
  const byDayMap = new Map<string, number>();
  const byStudentMap = new Map<
    number,
    { name: string; class: string; count: number; lateSum: number; lateCount: number; lastDate: string }
  >();

  for (const r of rows) {
    const cls = byClassMap.get(r.class) ?? { count: 0, students: new Set<number>() };
    cls.count += 1;
    cls.students.add(r.student_id);
    byClassMap.set(r.class, cls);

    byDayMap.set(r.local_date, (byDayMap.get(r.local_date) ?? 0) + 1);

    const st = byStudentMap.get(r.student_id) ?? {
      name: r.name,
      class: r.class,
      count: 0,
      lateSum: 0,
      lateCount: 0,
      lastDate: r.local_date,
    };
    st.count += 1;
    if (typeof r.late_minutes === 'number') {
      st.lateSum += r.late_minutes;
      st.lateCount += 1;
    }
    if (r.local_date > st.lastDate) st.lastDate = r.local_date;
    st.name = r.name;
    st.class = r.class;
    byStudentMap.set(r.student_id, st);
  }

  const topStudents: TopStudent[] = [...byStudentMap.entries()]
    .map(([studentId, st]) => ({
      studentId,
      name: st.name,
      class: st.class,
      count: st.count,
      avgLateMinutes: st.lateCount ? Math.round(st.lateSum / st.lateCount) : null,
      lastDate: st.lastDate,
    }))
    .sort(
      (a, b) =>
        b.count - a.count ||
        a.class.localeCompare(b.class, 'ru', { numeric: true }) ||
        a.name.localeCompare(b.name, 'ru'),
    )
    .slice(0, topLimit);

  return {
    ...(date ? { date } : {}),
    from,
    to,
    total: rows.length,
    students: byStudentMap.size,
    byClass: [...byClassMap.entries()]
      .map(([cls, stat]) => ({ class: cls, count: stat.count, students: stat.students.size }))
      .sort(
        (a, b) =>
          b.count - a.count || a.class.localeCompare(b.class, 'ru', { numeric: true }),
      ),
    byDay: [...byDayMap.entries()].map(([d, count]) => ({ date: d, count })).sort((a, b) => a.date.localeCompare(b.date)),
    topStudents,
  };
}
