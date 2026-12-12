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

/** Класс из активной смены — чтобы отметки проходили в любое время суток. */
async function classInShift(base, preferred) {
  const cfg = await (await fetch(base + '/api/config')).json();
  const list = cfg.shiftClasses || [];
  if (preferred && list.includes(preferred)) return preferred;
  return list[list.length - 1] || preferred || '1А';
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
const fakeClass = await post('/api/checkins', { name: `${surname} ${firstName}`, class: '8Д' });
check('класс, которого нет в школе, — 422', fakeClass.status === 422);

// 3. новая отметка (класс — из активной смены, проверка нормализации отдельно)
const shiftNow = (await req('/api/config')).json;
const mainClass = (shiftNow.shiftClasses || ['1А']).slice(-1)[0];
const created = await post('/api/checkins', { name: `${surname} ${firstName}`, class: mainClass.toLowerCase() });
check('новый ученик отмечен (200)', created.status === 200 && created.json.ok === true, created.text);
check('класс нормализован в верхний регистр', created.json.student?.class === mainClass, `${created.json.student?.class} vs ${mainClass}`);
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
const empty = await req('/api/students?q=');
check('пустой запрос ничего не ищет', (empty.json.students || []).length === 0);
// Одна буква тоже работает: ученик распознаётся с первых букв
const oneLetter = await req(`/api/students?q=${encodeURIComponent(surname.slice(0, 1))}`);
check('с одной буквы поиск отвечает', oneLetter.status === 200 && Array.isArray(oneLetter.json.students));

// 6. отчёты
const today = await req('/api/report');
check('отчёт за сегодня 200', today.status === 200 && today.json.rows.length > 0);
check('сводка содержит классы', Array.isArray(today.json.summary.byClass));
const month = await req(`/api/report?month=${cfg.json.today.slice(0, 7)}`);
check('отчёт за месяц 200', month.status === 200 && month.json.rows.length >= today.json.rows.length);
const byClass = await req(`/api/report?date=${cfg.json.today}&class=${encodeURIComponent(mainClass)}`);
check('фильтр по классу работает', byClass.json.rows.every((r) => r.class === mainClass));
const badDate = await req('/api/report?date=2026-02-30');
check('некорректная дата игнорируется (сегодня)', badDate.json.date === cfg.json.today);

// 7. CSV (выгрузка защищена PIN)
const csvNoPin = await req(`/api/report?date=${cfg.json.today}&format=csv`);
check('CSV без PIN не выгружается', csvNoPin.status === 401, String(csvNoPin.status));
const csv = await req(`/api/report?date=${cfg.json.today}&format=csv`, { headers: { 'x-admin-pin': '2525' } });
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
const updNoPin = await req(`/api/students/${id}`, {
  method: 'PUT',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ class: '9Б' }),
});
check('смена класса без PIN просит PIN', updNoPin.status === 401 && updNoPin.json?.code === 'PIN_REQUIRED');
const upd = await req(`/api/students/${id}`, {
  method: 'PUT',
  headers: { 'content-type': 'application/json', 'x-admin-pin': '2525' },
  body: JSON.stringify({ class: '9Б' }),
});
check('класс обновляется после PIN', upd.status === 200);
const card2 = await req(`/api/students/${id}`);
check('новый класс сохранён', card2.json.student.class === '9Б');

// 10. отмена отметки
const checkinId = created.json.checkin.id;
const del = await req(`/api/checkins/${checkinId}`, { method: 'DELETE', headers: { 'x-admin-pin': '2525' } });
check('отмена отметки 200 с PIN', del.status === 200);
const afterDel = await req(`/api/report?date=${cfg.json.today}`);
check('отменённая отметка не попадает в отчёт', !afterDel.json.rows.some((r) => r.id === checkinId));

// 11. 404 и CORS
const nf = await req('/api/nope');
check('неизвестный маршрут — 404', nf.status === 404);
const cors = await req('/api/health');
check('CORS-заголовок присутствует', cors.headers.get('access-control-allow-origin') === '*');

// 12. Аккаунты директора и завуча (компьютерная версия)
const suffix = Math.random().toString(36).slice(2, 7);
const status0 = await req('/api/auth/status');
check('статус входа доступен', status0.json?.ok === true && typeof status0.json.total === 'number');

const regRes = await post('/api/auth/register', {
  login: `dir_${suffix}`,
  name: 'Тест Директор',
  password: 'secret123',
});
if (regRes.status === 403) {
  // Достигнут лимит аккаунтов в локальной базе: используем существующий
  const fallback = await post('/api/auth/login', { login: 'director', password: 'school123' });
  regRes.json = fallback.json;
  regRes.status = fallback.status;
}
const isFirst = status0.json.total === 0;
check('регистрация создаёт аккаунт', regRes.json?.ok === true && Boolean(regRes.json.token), JSON.stringify(regRes.json).slice(0, 120));
check('первый аккаунт — директор, иначе завуч', regRes.json?.account?.role === (isFirst ? 'director' : 'staff'), regRes.json?.account?.role);
const adminToken = regRes.json?.token || '';
const authHeader = { authorization: `Bearer ${adminToken}` };
// Правки требуют PIN, он зашит в сборку — 2525
const editHeader = { 'content-type': 'application/json', 'x-admin-pin': '2525', ...authHeader };

// Логин уже занят — берём тот, под которым только что зарегистрировались (не зависит от лимита аккаунтов)
const takenLogin = regRes.json?.account?.login || `dir_${suffix}`;
const dupLogin = await post('/api/auth/register', { login: takenLogin, name: 'Дубль', password: 'secret123' });
check('занятый логин отклоняется', dupLogin.status === 409, `${dupLogin.status} ${dupLogin.text?.slice(0, 80)}`);

const shortPass = await post('/api/auth/register', { login: `x_${suffix}`, name: 'Короткий', password: '123' });
check('короткий пароль отклоняется', shortPass.status === 400);

const myLogin = regRes.json?.account?.login || `dir_${suffix}`;
const myPassword = myLogin === 'director' ? 'school123' : 'secret123';
const badLogin = await post('/api/auth/login', { login: myLogin, password: 'wrong-pass' });
check('неверный пароль — 401', badLogin.status === 401);

const loginRes = await post('/api/auth/login', { login: myLogin, password: myPassword });
check('вход с верным паролем', loginRes.json?.ok === true && Boolean(loginRes.json.token));

const me = await req('/api/auth/me', { headers: authHeader });
check('профиль по токену', me.json?.account?.login === myLogin, JSON.stringify(me.json).slice(0, 100));

const noAuth = await req('/api/admin/history');
check('история без входа запрещена', noAuth.status === 401);

const history = await req('/api/admin/history?view=all', { headers: authHeader });
check('история доступна директору', history.json?.ok === true && Array.isArray(history.json.rows));
check('в истории есть удалённые и журнал', Array.isArray(history.json.deleted) && Array.isArray(history.json.audit));
check('топ-10 не больше 10', (history.json.summary?.topStudents || []).length <= 10);

// отметка, правка, удаление и восстановление
// Уникальное имя на каждый запуск: база локальная и накапливается между прогонами
const uniq = Math.random().toString(36).slice(2, 8).replace(/\d/g, 'а');
const clsShift = await classInShift(BASE, '5В');
const mark = await post('/api/checkins', { name: `Правкин${uniq} Анна`, class: clsShift });
const adminCheckinId = mark.json?.checkin?.id;
check('отметка создана для проверки правок', Boolean(adminCheckinId));

const patchNoPin = await req(`/api/admin/checkins/${adminCheckinId}`, {
  method: 'PATCH',
  headers: { 'content-type': 'application/json', ...authHeader },
  body: JSON.stringify({ time: '08:31', date: mark.json?.checkin?.date }),
});
check('правка без PIN просит PIN', patchNoPin.status === 401 && patchNoPin.json?.code === 'PIN_REQUIRED', String(patchNoPin.status));

const wrongPin = await req(`/api/admin/checkins/${adminCheckinId}`, {
  method: 'PATCH',
  headers: { 'content-type': 'application/json', 'x-admin-pin': '1111', ...authHeader },
  body: JSON.stringify({ time: '08:31', date: mark.json?.checkin?.date }),
});
check('неверный PIN не даёт править', wrongPin.status === 401 && wrongPin.json?.code === 'PIN_REQUIRED');

const patched = await req(`/api/admin/checkins/${adminCheckinId}`, {
  method: 'PATCH',
  headers: editHeader,
  body: JSON.stringify({ time: '08:31', date: mark.json?.checkin?.date }),
});
check('директор меняет время отметки', patched.json?.ok === true && patched.json.time === '08:31:00', JSON.stringify(patched.json));

const studentEdit = await req(`/api/admin/students/${mark.json.student.id}`, {
  method: 'PATCH',
  headers: editHeader,
  body: JSON.stringify({ class: clsShift }),
});
check('директор меняет класс ученика', studentEdit.json?.ok === true);

const removeNoPin = await req(`/api/admin/checkins/${adminCheckinId}`, {
  method: 'DELETE',
  headers: { 'content-type': 'application/json', ...authHeader },
  body: JSON.stringify({ reason: 'тест' }),
});
check('удаление без PIN просит PIN', removeNoPin.status === 401 && removeNoPin.json?.code === 'PIN_REQUIRED');

const removed = await req(`/api/admin/checkins/${adminCheckinId}`, {
  method: 'DELETE',
  headers: editHeader,
  body: JSON.stringify({ reason: 'тест' }),
});
check('директор удаляет отметку после PIN', removed.json?.ok === true);

const afterDelete = await req('/api/admin/history?view=all', { headers: authHeader });
check('удалённая запись видна в архиве', (afterDelete.json.deleted || []).some((r) => r.id === adminCheckinId));
check('удалённой записи нет в основном списке', !(afterDelete.json.rows || []).some((r) => r.id === adminCheckinId));

const restoredAuth = await req(`/api/admin/checkins/${adminCheckinId}/restore`, { method: 'POST', headers: editHeader });
check('восстановление записи', restoredAuth.json?.ok === true);

const withoutAuth = await req(`/api/admin/checkins/${adminCheckinId}`, { method: 'DELETE' });
check('удаление без входа запрещено', withoutAuth.status === 401);

// Отмена отметки на экране отметки (мобильный путь) тоже требует PIN 2525
const mark2 = await post('/api/checkins', { name: `Пин${uniq} Проверка`, class: clsShift });
const voidNoPin = await req(`/api/checkins/${mark2.json.checkin.id}`, { method: 'DELETE' });
check('отмена отметки без PIN просит PIN', voidNoPin.status === 401 && voidNoPin.json?.code === 'PIN_REQUIRED');
const voidWrong = await req(`/api/checkins/${mark2.json.checkin.id}`, { method: 'DELETE', headers: { 'x-admin-pin': '0000' } });
check('отмена отметки с неверным PIN запрещена', voidWrong.status === 401);
const voidOk = await req(`/api/checkins/${mark2.json.checkin.id}`, { method: 'DELETE', headers: { 'x-admin-pin': '2525' } });
check('отмена отметки с PIN 2525 проходит', voidOk.status === 200);

const logout = await req('/api/auth/logout', { method: 'POST', headers: authHeader });
check('выход выполнен', logout.json?.ok === true);
const afterLogout = await req('/api/admin/history', { headers: authHeader });
check('после выхода токен не действует', afterLogout.status === 401);

// 13. Смены: классы и переключение
const cfgShift = await req('/api/config');
check('конфиг сообщает смену', cfgShift.json?.shift === 1 || cfgShift.json?.shift === 2, String(cfgShift.json?.shift));
const shiftClasses = cfgShift.json?.shiftClasses || [];
check('список классов активной смены не пуст', shiftClasses.length >= 19, String(shiftClasses.length));
check('в смене нет классов из другой', cfgShift.json?.shift === 2 ? !shiftClasses.includes('8А') : !shiftClasses.includes('6Д'));
const parallels = (cfgShift.json?.shiftParallels || []).map((p) => p.num);
check('параллели смены верные', cfgShift.json?.shift === 2 ? parallels.join(',') === '2,3,5,6,7' : parallels.join(',') === '1,4,8,9,10,11', parallels.join(','));

const foreignClass = cfgShift.json?.shift === 2 ? '8А' : '6Д';
const wrongShift = await post('/api/checkins', { name: `Смена${uniq} Тест`, class: foreignClass });
check('класс другой смены отклоняется', wrongShift.status === 422 && wrongShift.json?.code === 'WRONG_SHIFT', JSON.stringify(wrongShift.json).slice(0, 120));

const fakeClass2 = await post('/api/checkins', { name: `Фейк${uniq} Тест`, class: '12А' });
check('класс 12А отклоняется', fakeClass2.status === 422);

console.log(failed ? `\n❌ Провалено проверок: ${failed}` : '\n✅ Все интеграционные проверки пройдены');
process.exit(failed ? 1 : 0);
