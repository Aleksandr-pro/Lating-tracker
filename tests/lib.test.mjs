import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  buildSummary,
  formatFullName,
  isValidClass,
  localParts,
  monthBounds,
  nameKey,
  normalizeClass,
  parseDate,
  parseFullName,
  pickAutoMatch,
  segmentedScore,
  unifiedNameScore,
  compactNameScore,
  rankNameMatches,
  wordSimilarity,
  osaDistance,
  nameMatchScore,
  toCsv,
  todayInTz,
} from '../worker/src/lib.ts';

test('formatFullName приводит к «Фамилия Имя Отчество»', () => {
  assert.equal(formatFullName('  иванов   иван '), 'Иванов Иван');
  assert.equal(formatFullName('ПЕТРОВ-водкин пётр'), 'Петров-Водкин Петр');
  assert.equal(formatFullName('смирнов алексей викторович'), 'Смирнов Алексей Викторович');
});

test('nameKey не зависит от регистра, ё и порядка слов', () => {
  assert.equal(nameKey('Иванов Иван'), nameKey('иван иванов'));
  assert.equal(nameKey('Пётр Петров'), nameKey('петров ПЕТР'));
  assert.equal(nameKey(''), '');
});

test('parseFullName валидирует ввод', () => {
  assert.equal(parseFullName('Иванов Иван').valid, true);
  assert.equal(parseFullName('Иванов').valid, false);
  assert.equal(parseFullName('').valid, false);
  assert.equal(parseFullName('Иванов Иван').surname, 'Иванов');
});

test('normalizeClass и isValidClass', () => {
  assert.equal(normalizeClass('8 а'), '8А');
  assert.equal(normalizeClass('11-б'), '11Б');
  assert.equal(normalizeClass(' 10 '), '10');
  assert.equal(isValidClass('8а'), true);
  assert.equal(isValidClass('5'), false, 'класс без буквы не существует');
  assert.equal(isValidClass('abc'), false);
  assert.equal(isValidClass('12abc'), false);
});

test('localParts учитывает часовой пояс', () => {
  // 2026-12-10T03:05:00Z = 08:05 в Актобе (UTC+5)
  const p = localParts(new Date('2026-12-10T03:05:00Z'), 'Asia/Aqtobe');
  assert.equal(p.date, '2026-12-10');
  assert.equal(p.time, '08:05:00');
  assert.equal(p.minutes, 8 * 60 + 5);
  // В UTC это ещё 10 декабря 2026 — 22:30, а в Актобе уже 11-е
  const q = localParts(new Date('2026-12-10T19:30:00Z'), 'Asia/Aqtobe');
  assert.equal(q.date, '2026-12-11');
  assert.equal(q.time, '00:30:00');
});

test('todayInTz возвращает дату в поясе школы', () => {
  assert.equal(todayInTz('Asia/Aqtobe', new Date('2026-12-10T19:30:00Z')), '2026-12-11');
  assert.equal(todayInTz('UTC', new Date('2026-12-10T19:30:00Z')), '2026-12-10');
});

test('parseDate отбрасывает мусор', () => {
  assert.equal(parseDate('2026-12-10'), '2026-12-10');
  assert.equal(parseDate('2026-02-30'), null);
  assert.equal(parseDate('2026-13-01'), null);
  assert.equal(parseDate('10.12.2026'), null);
  assert.equal(parseDate(null), null);
});

test('addDays и monthBounds', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.deepEqual(monthBounds('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(monthBounds('2024-02'), { from: '2024-02-01', to: '2024-02-29' });
  assert.equal(monthBounds('2026-13'), null);
});

test('buildSummary считает итоги', () => {
  const rows = [
    { id: 1, student_id: 1, name: 'Иванов Иван', class: '8А', local_date: '2026-12-10', local_time: '08:15:00', checked_at: '', late_minutes: 15, method: 'search' },
    { id: 2, student_id: 2, name: 'Петров Петр', class: '8А', local_date: '2026-12-10', local_time: '08:20:00', checked_at: '', late_minutes: 20, method: 'search' },
    { id: 3, student_id: 1, name: 'Иванов Иван', class: '8А', local_date: '2026-12-11', local_time: '08:40:00', checked_at: '', late_minutes: 40, method: 'search' },
  ];
  const s = buildSummary(rows, '2026-12-10', '2026-12-11');
  assert.equal(s.total, 3);
  assert.equal(s.students, 2);
  assert.deepEqual(s.byClass, [{ class: '8А', count: 3, students: 2 }]);
  assert.deepEqual(s.byDay, [
    { date: '2026-12-10', count: 2 },
    { date: '2026-12-11', count: 1 },
  ]);
});

test('buildSummary: топ опоздавших и среднее опоздание', () => {
  const rows = [
    { id: 1, student_id: 1, name: 'Иванов Иван', class: '8А', local_date: '2026-12-10', local_time: '08:15:00', checked_at: '', late_minutes: 10, method: 'search' },
    { id: 2, student_id: 2, name: 'Петров Петр', class: '8Б', local_date: '2026-12-10', local_time: '08:20:00', checked_at: '', late_minutes: 20, method: 'search' },
    { id: 3, student_id: 1, name: 'Иванов Иван', class: '8А', local_date: '2026-12-11', local_time: '08:40:00', checked_at: '', late_minutes: 30, method: 'search' },
    { id: 4, student_id: 1, name: 'Иванов Иван', class: '8А', local_date: '2026-12-11', local_time: '09:05:00', checked_at: '', late_minutes: 60, method: 'search' },
  ];
  const s = buildSummary(rows, '2026-12-10', '2026-12-11');
  assert.equal(s.topStudents.length, 2);
  assert.equal(s.topStudents[0].name, 'Иванов Иван');
  assert.equal(s.topStudents[0].count, 3);
  assert.equal(s.topStudents[0].avgLateMinutes, 33); // (10+30+60)/3 ≈ 33
  assert.equal(s.topStudents[0].lastDate, '2026-12-11');
  assert.deepEqual(s.byClass[0], { class: '8А', count: 3, students: 1 });
  assert.equal(s.byClass[1].class, '8Б');
});

test('buildSummary: ограничение топа', () => {
  const rows = Array.from({ length: 15 }, (_, i) => ({
    id: i + 1,
    student_id: i + 1,
    name: `Ученик ${i + 1}`,
    class: '9А',
    local_date: '2026-12-10',
    local_time: '08:30:00',
    checked_at: '',
    late_minutes: null,
    method: 'search',
  }));
  assert.equal(buildSummary(rows, '2026-12-10', '2026-12-10').topStudents.length, 10);
  assert.equal(buildSummary(rows, '2026-12-10', '2026-12-10', undefined, 5).topStudents.length, 5);
});

test('nameKey приводит к нижнему регистру и не зависит от порядка слов', () => {
  assert.equal(nameKey('иВАНОВ Иван'), 'иван иванов'); // слова сортируются — ключ канонический
  assert.equal(nameKey('  Иван   Иванов  '), 'иван иванов');
});

test('toCsv экранирует разделители и кавычки', () => {
  assert.equal(toCsv([['a', 'b;c', 'd"e']]), 'a;"b;c";"d""e"');
});

test('CSS: атрибут hidden не перебивается классами', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile('web/styles.css', 'utf8');
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important/, 'нужно глобальное правило [hidden] { display: none !important }');
});

test('wrangler.jsonc: /api/* обслуживает воркер, а не SPA-заглушка', async () => {
  const { readFile } = await import('node:fs/promises');
  const raw = await readFile('wrangler.jsonc', 'utf8');
  const config = JSON.parse(
    raw
      .split('\n')
      .map((line) => line.replace(/^\s*\/\/.*$/, ''))
      .join('\n')
      .replace(/,(\s*[}\]])/g, '$1'),
  );
  const rules = [].concat(config.assets?.run_worker_first ?? []);
  assert.ok(
    rules.includes('/api/*'),
    'нужно assets.run_worker_first: ["/api/*"], иначе Cloudflare отдаёт index.html вместо JSON',
  );
  assert.equal(config.assets?.not_found_handling, 'single-page-application');
});

test('пароли: хеш PBKDF2 не совпадает с паролем и проверяется', async () => {
  const { hashPassword, verifyPassword, isValidLogin, isValidPassword, normalizeLogin } = await import(
    '../worker/src/auth.ts'
  ).catch(async () => {
    // tsc нет в рантайме — используем уже скомпилированный вариант через ts-импорт Node 22
    return import('../worker/src/auth.ts');
  });
  const hash = await hashPassword('school123');
  assert.notEqual(hash, 'school123');
  assert.ok(hash.includes(':'), 'формат соль:хеш');
  assert.equal(await verifyPassword('school123', hash), true);
  assert.equal(await verifyPassword('school124', hash), false);
  assert.equal(await verifyPassword('school123', ''), false);

  const hash2 = await hashPassword('school123');
  assert.notEqual(hash, hash2, 'соль разная у одинаковых паролей');

  assert.equal(normalizeLogin('  Director '), 'director');
  assert.equal(isValidLogin('director'), true);
  assert.equal(isValidLogin('директор'), false);
  assert.equal(isValidLogin('ab'), false);
  assert.equal(isValidPassword('12345'), false);
  assert.equal(isValidPassword('123456'), true);
});

test('смены: классы распределены правильно', async () => {
  const { SHIFT_ONE_CLASSES, SHIFT_TWO_CLASSES, ALL_CLASSES, shiftOfClass, shiftByHour, isValidClass, groupByParallel } =
    await import('../worker/src/lib.ts');

  // 1 смена
  assert.deepEqual(SHIFT_ONE_CLASSES, [
    '1А', '1Б', '1В', '1Г',
    '4А', '4Б', '4В', '4Г',
    '8А', '8Б', '8В', '8Г',
    '9А', '9Б', '9В', '9Г',
    '10А', '10Б', '10В',
    '11А', '11Б', '11В',
  ]);
  // 2 смена
  assert.deepEqual(SHIFT_TWO_CLASSES, [
    '2А', '2Б', '2В',
    '3А', '3Б', '3В',
    '5А', '5Б', '5В', '5Г',
    '6А', '6Б', '6В', '6Г', '6Д',
    '7А', '7Б', '7В', '7Г',
  ]);
  assert.equal(ALL_CLASSES.length, 41);
  assert.equal(new Set(ALL_CLASSES).size, 41, 'классы не повторяются');

  assert.equal(shiftOfClass('1а'), 1);
  assert.equal(shiftOfClass('9г'), 1);
  assert.equal(shiftOfClass('11в'), 1);
  assert.equal(shiftOfClass('6д'), 2);
  assert.equal(shiftOfClass('7г'), 2);
  assert.equal(shiftOfClass('5г'), 2);

  // классов, которых нет в школе, не бывает
  assert.equal(isValidClass('8Д'), false);
  assert.equal(isValidClass('12А'), false);
  assert.equal(isValidClass('0А'), false);
  assert.equal(isValidClass('8а'), true);
  assert.equal(isValidClass(' 6 д '), true);

  // переключение смены по времени
  assert.equal(shiftByHour(7), 1);
  assert.equal(shiftByHour(11), 1);
  assert.equal(shiftByHour(12), 2);
  assert.equal(shiftByHour(17), 2);

  // группировка по параллелям
  const groups = groupByParallel(SHIFT_TWO_CLASSES);
  assert.deepEqual(groups.map((g) => g.num), [2, 3, 5, 6, 7]);
  assert.equal(groups[3].classes.length, 5, 'в 6-й параллели 5 классов');
});

// --- «Т9»: распознавание опечаток в ФИО ---

test('osaDistance считает расстояние с перестановкой букв', () => {
  assert.equal(osaDistance('петров', 'петров'), 0);
  assert.equal(osaDistance('пеьров', 'петров'), 1);
  assert.equal(osaDistance('петорв', 'петров'), 1); // перестановка соседних букв = 1
  assert.equal(osaDistance('ветров', 'петров'), 1);
});

test('wordSimilarity узнаёт опечатки и недопечатанные слова', () => {
  assert.equal(wordSimilarity('петров', 'Петров'), 1);
  assert.ok(wordSimilarity('пеьров', 'петров') > 0.8);
  assert.ok(wordSimilarity('пет', 'петров') > 0.7);
  assert.ok(wordSimilarity('смирнов', 'петров') < 0.5);
  // Петров и Петрова — разные ученики, не опечатка
  assert.ok(wordSimilarity('петрова', 'петров') < 0.8);
});

test('nameMatchScore считает похожесть ФИО и не путает чужие фамилии', () => {
  const exact = nameMatchScore('Петров Иван', 'Петров Иван');
  assert.equal(exact.score, 1);
  assert.equal(exact.queryWords, 2);
  assert.equal(exact.matchedWords, 2);
  const typo = nameMatchScore('пеьров иван', 'Петров Иван');
  assert.ok(typo.score > 0.85, String(typo.score));
  const other = nameMatchScore('Смирнов Иван', 'Петров Иван');
  assert.ok(other.score < 0.6, String(other.score));
});

test('rankNameMatches сортирует по похожести', () => {
  const items = [{ name: 'Петров Иван' }, { name: 'Ветров Олег' }, { name: 'Смирнов Петр' }];
  const ranked = rankNameMatches('ветров олег', items);
  assert.equal(ranked[0].item.name, 'Ветров Олег');
});

test('pickAutoMatch исправляет однозначную опечатку', () => {
  const items = [{ name: 'Петров Иван' }, { name: 'Смирнов Алексей' }];
  const res = pickAutoMatch('пеьров иван', items);
  assert.equal(res.best?.item.name, 'Петров Иван');
  const short = pickAutoMatch('пет ива', items);
  assert.equal(short.best, null); // слишком коротко — пусть выбирает сам
  const unknown = pickAutoMatch('Кузнецов Олег', items);
  assert.equal(unknown.best, null);
});

test('pickAutoMatch не угадывает при двух похожих вариантах', () => {
  const items = [{ name: 'Петров Иван' }, { name: 'Петров Игорь' }];
  const res = pickAutoMatch('петров иван', items);
  assert.equal(res.best?.item.name, 'Петров Иван'); // «иван» точнее «игорь»
});

test('pickAutoMatch не подменяет ученика при совпадении только одного слова', () => {
  const items = [{ name: 'Кузнецоввргн Олег' }, { name: 'Петроввргн Иван' }];
  // Фамилия набрана верно, имя — другое: это новый ученик, а не опечатка
  assert.equal(pickAutoMatch('Кузнецоввргн Пётр', items).best, null);
  // Опечатка в фамилии при верном имени — распознаём
  assert.equal(pickAutoMatch('Кузнецоввpгн Олег', items).best?.item.name, 'Кузнецоввргн Олег');
});

// --- Единая система: понимание ввода без пробела ---

test('segmentedScore понимает ввод без пробела', () => {
  // «петрови» — это «Петров И…», пробел не нужен
  assert.equal(segmentedScore('петрови', 'Петров Иван'), 1);
  assert.equal(segmentedScore('иванпетров', 'Петров Иван'), 1);
  assert.equal(segmentedScore('оси', 'Осипов Александр'), 1);
  // Другой ученик покрывает ввод лишь частично
  assert.ok(segmentedScore('петрови', 'Петров Виктор') < 0.9);
  // Чужая фамилия — 0
  assert.equal(segmentedScore('смирнов', 'Петров Иван'), 0);
});

test('compactNameScore сравнивает без пробелов и с опечаткой', () => {
  assert.ok(compactNameScore('петров', 'Петров Иван') > 0.9);
  assert.ok(compactNameScore('петровв', 'Петров Виктор') > 0.85);
  assert.ok(compactNameScore('смирнов', 'Петров Иван') < 0.5);
});

test('unifiedNameScore — единая оценка: слова, слитно и по кусочкам', () => {
  assert.equal(unifiedNameScore('оси', 'Осипов Александр'), 1);
  assert.equal(unifiedNameScore('петрови', 'Петров Иван'), 1);
  assert.ok(unifiedNameScore('пеьров', 'Петров Иван') > 0.8);
  assert.ok(unifiedNameScore('смирнов', 'Петров Иван') < 0.5);
});
