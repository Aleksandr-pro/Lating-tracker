/**
 * Интеграционные тесты API против локального воркера (wrangler dev --local).
 * Запуск: node tests/api.integration.mjs [baseUrl]
 */
const BASE = process.argv[2] || 'http://127.0.0.1:8787';

let failed = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`✓ ${name}`);
  else {
    failed++;
    console.error(`✗ ${name} ${extra}`);
  }
}

async function req(path, options) {
  const res = await fetch(BASE + path, options);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* не JSON (CSV) */
  }
  return { status: res.status, json, text, headers: res.headers };
}

const post = (path, body) =>
  req(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const LETTERS = 'абвгдежзиклмнопрстуф';
const rnd = (n) => Array.from({ length: n }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join('');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const surname = cap(`Тест${rnd(4)}`);
const firstName = cap(`Учен${rnd(3)}`);

// 1. health / config
const health = await req('/api/health');
check('health 200', health.status === 200 && health.json.ok === true);
const cfg = await req('/api/config');
check('config отдаёт дату в часовом поясе школы', /^\d{4}-\d{2}-\d{2}$/.test(cfg.json.today), cfg.json.today);
check('config отдаёт название школы', Boolean(cfg.json.schoolName));

// 2. валидация
const badName = await post('/api/checkins', { name: 'Иванов' });
check('одно слово отклоняется (400)', badName.status === 400);
const noClass = await post('/api/checkins', { name: `${surname} ${firstName}` });
check('новый ученик без класса — 422 CLASS_REQUIRED', noClass.status === 422 && noClass.json.code === 'CLASS_REQUIRED');
const badClass = await post('/api/checkins', { name: `${surname} ${firstName}`, class: 'abc' });
check('некорректный класс — 422', badClass.status === 422);

// 3. новая отметка
const created = await post('/api/checkins', { name: `${surname} ${firstName}`, class: '8 а' });
check('новый ученик отмечен (200)', created.status === 200 && created.json.ok === true, created.text);
check('класс нормализован в «8А»', created.json.student?.class === '8А', created.json.student?.class);
check('флаг isNew', created.json.isNew === true);
check('время в формате HH:MM:SS', /^\d{2}:\d{2}:\d{2}$/.test(created.json.checkin?.time || ''));
check('ответ содержит отчёт за сегодня', Array.isArray(created.json.report?.rows));

// 4. дубль
const dup = await post('/api/checkins', { name: `${firstName} ${surname}`.toLowerCase() });
check('повтор распознан как уже отмеченный', dup.json.alreadyMarked === true && dup.json.isNew === false);
check('повтор не добавляет строку', dup.json.report.rows.filter((r) => r.name === `${surname} ${firstName}`).length === 1);

// 5. поиск без класса
const search = await req(`/api/students?q=${encodeURIComponent(surname.slice(0, 6))}`);
check('поиск находит ученика', (search.json.students || []).some((s) => s.name === `${surname} ${firstName}`));
check('поиск помечает отмеченных сегодня', (search.json.students || []).some((s) => s.seenToday === true));
const short = await req('/api/students?q=и');
check('короткий запрос не ищет', (short.json.students || []).length === 0);

// 6. отчёты
const today = await req('/api/report');
check('отчёт за сегодня 200', today.status === 200 && today.json.rows.length > 0);
check('сводка содержит классы', Array.isArray(today.json.summary.byClass));
const month = await req(`/api/report?month=${cfg.json.today.slice(0, 7)}`);
check('отчёт за месяц 200', month.status === 200 && month.json.rows.length >= today.json.rows.length);
const byClass = await req(`/api/report?date=${cfg.json.today}&class=8А`);
check('фильтр по классу работает', byClass.json.rows.every((r) => r.class === '8А'));
const badDate = await req('/api/report?date=2026-02-30');
check('некорректная дата игнорируется (сегодня)', badDate.json.date === cfg.json.today);

// 7. CSV
const csv = await req(`/api/report?date=${cfg.json.today}&format=csv`);
check('CSV содержит заголовок и разделитель ;', csv.text.replace(/^\uFEFF/, '').startsWith('№;') && csv.text.includes('Фамилия и имя'));
check('CSV содержит нашего ученика', csv.text.includes(`${surname} ${firstName}`));
check('CSV: content-type text/csv', (csv.headers.get('content-type') || '').includes('text/csv'));

// 8. дни
const dates = await req('/api/dates');
check('список дней содержит сегодня', (dates.json.dates || []).some((d) => d.date === cfg.json.today));

// 9. карточка ученика и правка класса
const id = created.json.student.id;
const card = await req(`/api/students/${id}`);
check('карточка ученика 200', card.status === 200 && card.json.student.id === id);
check('история ученика содержит отметку', card.json.checkins.length >= 1);
const upd = await req(`/api/students/${id}`, {
  method: 'PUT',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ class: '9Б' }),
});
check('класс обновляется', upd.status === 200);
const card2 = await req(`/api/students/${id}`);
check('новый класс сохранён', card2.json.student.class === '9Б');

// 10. отмена отметки
const checkinId = created.json.checkin.id;
const del = await req(`/api/checkins/${checkinId}`, { method: 'DELETE' });
check('отмена отметки 200', del.status === 200);
const afterDel = await req(`/api/report?date=${cfg.json.today}`);
check('отменённая отметка не попадает в отчёт', !afterDel.json.rows.some((r) => r.id === checkinId));

// 11. 404 и CORS
const nf = await req('/api/nope');
check('неизвестный маршрут — 404', nf.status === 404);
const cors = await req('/api/health');
check('CORS-заголовок присутствует', cors.headers.get('access-control-allow-origin') === '*');

console.log(failed ? `\n❌ Провалено проверок: ${failed}` : '\n✅ Все интеграционные проверки пройдены');
process.exit(failed ? 1 : 0);
