/**
 * Дымовой тест «Т9»: поиск и отметка с опечаткой в ФИО.
 * Запуск: node tests/fuzzy.smoke.mjs [baseUrl]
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

async function req(path, init) {
  const res = await fetch(new URL(path, BASE).href, init);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text };
}
const post = (path, body) => req(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const cfg = (await req('/api/config')).json;
const cls = cfg.shiftClasses[cfg.shiftClasses.length - 1];
// Уникальная, но «человеческая» фамилия: только буквы, иначе сервер не примет ФИО
const ALPHA = 'абвгдежзиклмнопрстуф';
const rnd = Array.from({ length: 4 }, () => ALPHA[Math.floor(Math.random() * ALPHA.length)]).join('');
const surname = `Петров${rnd}`; // «Петровабвг» — одна словоформа, опечатка внутри неё
const name = `${surname} Иван`;

// 1. Новый ученик отмечается как обычно
const created = await post('/api/checkins', { name, class: cls });
check('ученик создан', created.status === 200 && created.json.isNew === true, created.text);
check('опечатка не сработала на нового', created.json.autoMatched === false);

// 2. Опечатка в фамилии распознаётся при отметке
const typo = surname.slice(0, 3) + 'ь' + surname.slice(4); // ПетьровX вместо ПетровX — одна буква-опечатка
const byTypo = await post('/api/checkins', { name: `${typo} Иван`, class: cls });
check('опечатка распознана (autoMatched)', byTypo.status === 200 && byTypo.json.autoMatched === true, byTypo.text);
check('распознан верный ученик', byTypo.json.student?.name === name, byTypo.json.student?.name);

// 3. Поиск находит ученика по опечатке
const search = await req(`/api/students?q=${encodeURIComponent(typo)}`);
const found = (search.json.students || []).some((s) => s.name === name);
check('поиск находит по опечатке', found, JSON.stringify(search.json.students?.map((s) => s.name)));

// 4. Словарь для мгновенных подсказок на телефоне
const known = await req('/api/students/known');
check('/api/students/known отдаёт список', Array.isArray(known.json.students) && known.json.students.length > 0);
check('в словаре есть нужный ученик', (known.json.students || []).some((s) => s.name === name));

// 5. Чужая фамилия не подменяется
const other = await post('/api/checkins', { name: `Кузнецов${rnd} Олег`, class: cls });
check('незнакомое ФИО не подменяется', other.json.autoMatched === false && other.json.isNew === true, other.text);

if (failed) {
  console.error(`❌ Провалено проверок: ${failed}`);
  process.exit(1);
}
console.log('✅ fuzzy ok');
