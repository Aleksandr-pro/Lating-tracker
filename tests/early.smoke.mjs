/**
 * Дымовой тест раннего распознавания: «оси» → Осипов Александр, без пробела.
 * Запуск: node tests/early.smoke.mjs [baseUrl]
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const root = path.resolve('.');

async function req(p, init) {
  const res = await fetch(new URL(p, BASE).href, init);
  return { status: res.status, json: await res.json().catch(() => null) };
}

// Ученик создаётся до загрузки интерфейса — словарь подтянется сразу при старте
const cfg = (await req('/api/config')).json;
const cls = cfg.shiftClasses[cfg.shiftClasses.length - 1];
const ALPHA = 'абвгдежзиклмнопрстуф';
const rand = (n) => Array.from({ length: n }, () => ALPHA[Math.floor(Math.random() * ALPHA.length)]).join('');
// Начало фамилии должно быть уникальным в школе: иначе честное раннее распознавание не сработает
const known0 = (await req('/api/students/known')).json?.students || [];
let surname = '';
for (let i = 0; i < 20; i++) {
  const probe = `Щ${rand(4)}`;
  const same = known0.filter((s) => s.name.toLowerCase().startsWith(probe.slice(0, 3).toLowerCase()));
  if (!same.length) {
    surname = probe;
    break;
  }
}
if (!surname) surname = `Щ${rand(6)}`;
const name = `${surname} Тимур`;
const made = await req('/api/checkins', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name, class: cls }),
});
const dom = new JSDOM(await readFile(path.join(root, 'web/index.html'), 'utf8'), {
  url: 'https://example.test/',
  runScripts: 'outside-only',
  pretendToBeVisual: true,
});
const { window } = dom;
window.fetch = (i, init) => fetch(new URL(i, BASE).href, init);
window.navigator.vibrate = () => true;
window.HTMLElement.prototype.scrollIntoView = () => {};
window.confirm = () => true;

const errors = [];
window.addEventListener('error', (e) => errors.push(e.message));
for (const file of ['web/config.js', 'web/app.js']) {
  window.eval(await readFile(path.join(root, file), 'utf8'));
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (sel) => window.document.querySelector(sel);
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`✓ ${name}`);
  else {
    failed++;
    console.error(`✗ ${name} ${extra}`);
  }
}

await wait(1200); // конфиг + словарь учеников
check('ученик создан', made.json?.isNew === true, JSON.stringify(made.json).slice(0, 100));

// Ждём, пока словарь учеников догрузится (иначе раннее распознавание проверять бессмысленно)
const probeInput = $('#name-input');
let dictReady = false;
for (let i = 0; i < 20; i++) {
  probeInput.value = surname.slice(0, 3).toLowerCase();
  probeInput.dispatchEvent(new window.Event('input', { bubbles: true }));
  await wait(200);
  if ($('#auto-pick').hidden === false) {
    dictReady = true;
    break;
  }
}
check('словарь учеников загружен', dictReady, String($('#auto-pick').hidden));

const input = $('#name-input');
// 1. Первые три буквы фамилии — ученик уже понятен, пробел не нужен
input.value = surname.slice(0, 3).toLowerCase();
input.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(300);
let card = $('#auto-pick');
check('карточка распознавания появилась с 3 букв', card && card.hidden === false, String(card?.hidden));
check('распознан нужный ученик', card?.textContent.includes(name), card?.textContent);
check('класс подставлен', card?.textContent.includes(cls), card?.textContent);

// 2. Кнопка «Отметить» на карточке — сразу отправляет
$('#auto-pick-go').click();
await wait(900);
check('отметка отправлена с карточки', $('#result-card').hidden === false, $('#result-card').textContent);

// 3. Две буквы — карточка уже есть (ввод сразу распознаётся)
input.value = surname.slice(0, 2).toLowerCase();
input.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(200);
check('с двух букв карточка есть', $('#auto-pick').hidden === false);
check('список подсказок убран — одна карточка', !$('#suggestions'));

// 4. Чужая буква — карточки нет (не угадываем наугад)
input.value = 'цщ';
input.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(300);
check('незнакомое начало — без ложного распознавания', $('#auto-pick').hidden === true, $('#auto-pick').textContent);

// 5. Одна буква не распознаётся автоматически
input.value = 'з';
input.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(150);
check('одна буква — без автовыбора', $('#auto-pick').hidden === true);

// 6. Ввод БЕЗ пробела: «фамилия + первые буквы имени» — ученик понятен без пробела
const flatSurname = surname.toLowerCase();
input.value = flatSurname + 'ти'; // Слитно: фамилия + начало имени
input.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(300);
let flatCard = $('#auto-pick');
check('без пробела распознан ученик', flatCard.hidden === false, String(flatCard.hidden));
check('без пробела — верный ученик', flatCard.textContent.includes(name), flatCard.textContent);

// 7. Уникальная фамилия распознаётся, даже если дальше набрано с ошибкой
input.value = flatSurname + 'яя';
input.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(300);
const wrongCard = $('#auto-pick');
check('фамилия узнаётся и с мусором после неё', wrongCard.hidden === false && wrongCard.textContent.includes(name), wrongCard.textContent);

// 7.5 Порядок не важен: «Тимур + фамилия» тоже находит ученика
input.value = 'тимур ' + flatSurname.slice(0, 4);
input.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(300);
check('порядок не важен (имя, потом фамилия)', $('#auto-pick').hidden === false && $('#auto-pick').textContent.includes(name), $('#auto-pick').textContent);

// 7.6 Слитно, без пробела: имя + фамилия
input.value = 'тимур' + flatSurname.slice(0, 4);
input.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(300);
check('слитно «имя+фамилия» распознано', $('#auto-pick').hidden === false && $('#auto-pick').textContent.includes(name), $('#auto-pick').textContent);

// 8. Скорость: карточка появляется сразу, без задержки на сеть
input.value = flatSurname.slice(0, 3);
const t0 = Date.now();
input.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(250);
const elapsed = Date.now() - t0;
check('карточка появляется мгновенно (<250 мс)', $('#auto-pick').hidden === false, String(elapsed));

input.value = '';
input.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(100);

check('нет ошибок в консоли', errors.length === 0, errors.join(' | '));

if (failed) {
  console.error(`❌ Провалено проверок: ${failed}`);
  process.exit(1);
}
console.log('✅ early pick ok');
process.exit(0);
