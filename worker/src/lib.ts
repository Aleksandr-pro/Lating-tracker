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

// ---------------------------------------------------------------------------
// Смены и классы школы
// ---------------------------------------------------------------------------

/**
 * Классы по сменам:
 *  1 смена — 1а–г, 4а–г, 8а–г, 9а–г, 10а–в, 11а–в
 *  2 смена — 2а–в, 3а–в, 5а–г, 6а–д, 7а–г
 * Первая смена длится до 12:00, после 12:00 показываются классы второй смены.
 */
export const SHIFT_ONE_CLASSES = [
  '1А', '1Б', '1В', '1Г',
  '4А', '4Б', '4В', '4Г',
  '8А', '8Б', '8В', '8Г',
  '9А', '9Б', '9В', '9Г',
  '10А', '10Б', '10В',
  '11А', '11Б', '11В',
];

export const SHIFT_TWO_CLASSES = [
  '2А', '2Б', '2В',
  '3А', '3Б', '3В',
  '5А', '5Б', '5В', '5Г',
  '6А', '6Б', '6В', '6Г', '6Д',
  '7А', '7Б', '7В', '7Г',
];

/** Час, когда первая смена сменяется второй. */
export const SHIFT_SWITCH_HOUR = 12;

export type ShiftNumber = 1 | 2;

export const ALL_CLASSES = [...new Set([...SHIFT_ONE_CLASSES, ...SHIFT_TWO_CLASSES])];

export function shiftOfClass(input: string): ShiftNumber | 0 {
  const cls = normalizeClass(input);
  if (SHIFT_ONE_CLASSES.includes(cls)) return 1;
  if (SHIFT_TWO_CLASSES.includes(cls)) return 2;
  return 0;
}

export function classesForShift(shift: ShiftNumber): string[] {
  return shift === 1 ? [...SHIFT_ONE_CLASSES] : [...SHIFT_TWO_CLASSES];
}

/** Смена по местному времени: до 12:00 — первая. */
export function shiftByHour(hour: number): ShiftNumber {
  return Number(hour) < SHIFT_SWITCH_HOUR ? 1 : 2;
}

/** Группировка классов по параллелям: [{ num: 1, classes: ['1А', …] }] */
export function groupByParallel(classes: string[]): { num: number; classes: string[] }[] {
  const map = new Map<number, string[]>();
  for (const cls of classes) {
    const num = Number(String(cls).replace(/\D/g, ''));
    if (!Number.isFinite(num) || num <= 0) continue;
    const list = map.get(num) ?? [];
    list.push(normalizeClass(cls));
    map.set(num, list);
  }
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([num, list]) => ({
      num,
      classes: list.sort((a, b) => a.localeCompare(b, 'ru')),
    }));
}


/** Класс существует в школе: формат И наличие в списке смен. */
export function isValidClass(input: string): boolean {
  const c = normalizeClass(input);
  if (!/^\d{1,2}[А-ЯЁA-Z]$/.test(c)) return false;
  return ALL_CLASSES.includes(c);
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
// «Т9» для ФИО: поиск и распознавание опечаток
// ---------------------------------------------------------------------------

/** Расстояние Дамерау—Левенштейна (с перестановкой соседних букв).
 *  «пеьров» ↔ «петров» = 1, «иван» ↔ «иван» = 0. */
export function osaDistance(a: string, b: string): number {
  const s = (a || '').toLowerCase();
  const t = (b || '').toLowerCase();
  const n = s.length;
  const m = t.length;
  if (!n) return m;
  if (!m) return n;
  const d: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 0; i <= n; i++) d[i][0] = i;
  for (let j = 0; j <= m; j++) d[0][j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
        v = Math.min(v, d[i - 2][j - 2] + 1);
      }
      d[i][j] = v;
    }
  }
  return d[n][m];
}

/** Слова ФИО в нижнем регистре, без ё. */
function nameWords(input: string): string[] {
  const m = (input || '').toLowerCase().replace(/ё/g, 'е').match(/[a-zа-я]+(?:-[a-zа-я]+)?/g);
  return m ? m : [];
}

/** Сколько первых букв совпадает. */
export function commonPrefixLength(a: string, b: string): number {
  const x = (a || '').toLowerCase().replace(/ё/g, 'е');
  const y = (b || '').toLowerCase().replace(/ё/g, 'е');
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  return i;
}

/**
 * Похожесть одного слова: 1 — точно, ~0.83 — одна опечатка, ~0.75 — недопечатанное слово.
 * «пет» → «петров» = 0.775 (подсказка), «пеьров» → «петров» = 0.833.
 */
export function wordSimilarity(a: string, b: string): number {
  const x = (a || '').toLowerCase().replace(/ё/g, 'е');
  const y = (b || '').toLowerCase().replace(/ё/g, 'е');
  if (!x || !y) return 0;
  if (x === y) return 1;
  const common = commonPrefixLength(x, y);
  // Разница только в родовом окончании (Петров / Петрова). Опечатка в самом начале
  // (Претов) — уже другая фамилия, а не женская форма: тогда идём в общее сравнение.
  if (
    y.length - x.length === 1 &&
    (y.endsWith('а') || y.endsWith('я')) &&
    y.slice(0, -1) === x &&
    common >= Math.min(x.length, 3)
  )
    return 0.72;
  if (
    x.length - y.length === 1 &&
    (x.endsWith('а') || x.endsWith('я')) &&
    x.slice(0, -1) === y &&
    common >= Math.min(y.length, 3)
  )
    return 0.72;
  // Набрано начало слова (префикс). Начало совпало — это вероятный ученик,
  // но чем больше недопечатано, тем ниже уверенность.
  if (x.length >= 2 && y.startsWith(x)) return 0.92 + 0.08 * (x.length / y.length);
  if (y.length >= 2 && x.startsWith(y)) return 0.92 + 0.08 * (y.length / x.length);
  const max = Math.max(x.length, y.length);
  const dist = osaDistance(x, y);
  const sim = 1 - dist / max;
  return sim > 0 ? sim : 0;
}

/**
 * «Слитная» похожесть: сравнение без пробелов.
 * «петрови» и без пробела, и с пробелом («петров и»), и с опечаткой («пеьров иван»)
 * одинаково указывают на «Петров Иван».
 */
export function compactNameScore(query: string, candidate: string): number {
  const q = (query || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я]/g, '');
  const c = (candidate || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я]/g, '');
  if (!q || !c) return 0;
  if (c.startsWith(q)) {
    // Набрано начало ФИО целиком, без пробела: чем больше введено, тем выше уверенность
    return 0.85 + 0.15 * (q.length / c.length);
  }
  const dist = osaDistance(q, c.slice(0, q.length + 1));
  const sim = 1 - dist / Math.max(1, Math.min(q.length, c.length + 1));
  return sim > 0 ? sim : 0;
}

/**
 * Сравнение без пробелов «по кусочкам»: набранный текст посимвольно покрывает слова ФИО.
 * «петрови» → «Петров Иван» = 1.0 (Петров + начало «Иван»), а «Петров Виктор» = 0.86.
 * Так система понимает ученика, даже если пробел ещё не нажат.
 */
export function segmentedScore(query: string, candidate: string): number {
  const t = (query || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я]/g, '');
  const words = nameWords(candidate);
  if (!t || !words.length || t.length < 3) return 0;
  let best = 0;
  // Порядок слов может быть любой: «Петров Иван» и «Иван Петров»
  for (const seq of [words, [...words].reverse()]) {
    for (let start = 0; start < seq.length; start++) {
      let pos = 0;
      for (let wi = start; wi < seq.length && pos < t.length; wi++) {
        const w = seq[wi];
        let k = 0;
        while (k < w.length && pos + k < t.length && w[k] === t[pos + k]) k++;
        if (k === 0) break;
        pos += k;
        if (k < w.length) break; // слово не дописано — конец сравнения
      }
      if (pos > best) best = pos;
    }
  }
  return best / t.length;
}

/**
 * Единая оценка «насколько ввод похож на ученика»: слова, слитный ввод и покрытие
 * без пробела. Возвращает лучшее из трёх.
 */
export function unifiedNameScore(query: string, candidate: string): number {
  return Math.max(nameMatchScore(query, candidate).score, compactNameScore(query, candidate), segmentedScore(query, candidate));
}

export interface NameMatch {
  /** Средняя похожесть слов запроса, 0…1 */
  score: number;
  /** Длина самого короткого слова запроса: короткие слова не годится принимать автоматически */
  shortestWord: number;
  /** Сколько слов запроса вообще нашлось */
  matchedWords: number;
  /** Число слов в запросе */
  queryWords: number;
  /** Худшее совпадение среди найденных слов: одно точное слово не должно маскировать опечатку в другом */
  minWord: number;
}

/**
 * Насколько запрос похож на ФИО: каждое слово запроса сопоставляется со словами
 * имени (порядок не важен, лишнее отчество не мешает).
 */
export function nameMatchScore(query: string, candidate: string): NameMatch {
  const q = nameWords(query);
  const c = nameWords(candidate);
  if (!q.length || !c.length) return { score: 0, shortestWord: 0, matchedWords: 0, queryWords: q.length, minWord: 0 };
  const sims: number[][] = q.map((qw) => c.map((cw) => wordSimilarity(qw, cw)));
  const used = new Array(c.length).fill(false);
  let best = 0;
  let matched = 0;
  let worst = 1;
  const walk = (i: number, sum: number, cnt: number, minWord: number) => {
    if (i === q.length) {
      if (sum > best) {
        best = sum;
        matched = cnt;
        worst = cnt ? minWord : 0;
      }
      return;
    }
    // слово запроса может не найтись вовсе
    walk(i + 1, sum, cnt, minWord);
    for (let j = 0; j < c.length; j++) {
      if (used[j]) continue;
      const v = sims[i][j];
      if (v < 0.5) continue;
      used[j] = true;
      walk(i + 1, sum + v, cnt + 1, cnt ? Math.min(minWord, v) : v);
      used[j] = false;
    }
  };
  walk(0, 0, 0, 1);
  const shortestWord = q.reduce((min, w) => Math.min(min, w.length), 99);
  return { score: best / q.length, shortestWord, matchedWords: matched, queryWords: q.length, minWord: worst };
}

export interface RankedMatch<T> {
  item: T;
  match: NameMatch;
}

/** Ранжирует список учеников по похожести на запрос (для подсказок и распознавания опечаток). */
export function rankNameMatches<T extends { name: string }>(
  query: string,
  items: T[],
  limit = 12,
): RankedMatch<T>[] {
  return items
    .map((item) => ({ item, match: nameMatchScore(query, item.name) }))
    .filter((r) => r.match.score >= 0.5 && r.match.matchedWords >= (r.match.queryWords > 1 ? r.match.queryWords : 1))
    .sort((a, b) => b.match.score - a.match.score)
    .slice(0, limit);
}

/** Порог, при котором опечатку можно исправить автоматически, без вопросов. */
export const AUTO_MATCH_SCORE = 0.82;
/** Слова короче не принимаем автоматически: «пет ива» — слишком мало букв. */
export const AUTO_MATCH_MIN_WORD = 4;
/** Насколько лучший вариант должен отрываться от второго, чтобы не было двусмысленности. */
export const AUTO_MATCH_GAP = 0.04;
/** Худшее слово тоже должно совпасть: «Кузнецов Пётр» ≠ «Кузнецоввргн Олег» */
export const AUTO_MATCH_MIN_WORD_SCORE = 0.8;

/**
 * Ищет однозначное исправление опечатки. Возвращает ученика, только если он
 * явно лучше всех остальных; иначе — список вариантов (нужно спросить ученика).
 */
export function pickAutoMatch<T extends { name: string }>(
  query: string,
  items: T[],
): { best: RankedMatch<T> | null; rivals: RankedMatch<T>[] } {
  const ranked = rankNameMatches(query, items, 6);
  if (!ranked.length) return { best: null, rivals: [] };
  const [first, second] = ranked;
  const strict =
    first.match.score >= AUTO_MATCH_SCORE &&
    first.match.minWord >= AUTO_MATCH_MIN_WORD_SCORE &&
    first.match.shortestWord >= AUTO_MATCH_MIN_WORD &&
    first.match.matchedWords === first.match.queryWords &&
    (!second || first.match.score - second.match.score >= AUTO_MATCH_GAP);
  return strict ? { best: first, rivals: ranked.slice(1) } : { best: null, rivals: ranked };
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
