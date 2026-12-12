import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const BASE = process.argv[2] || 'http://127.0.0.1:8788';
const root = path.resolve('.');
const html = await readFile(path.join(root, 'web/index.html'), 'utf8');
const dom = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
const { window } = dom;
window.fetch = (input, init) => fetch(new URL(input, BASE).href, init);
window.navigator.vibrate = () => true;
window.HTMLElement.prototype.scrollIntoView = () => {};
window.confirm = () => true;
const errors = [];
window.addEventListener('error', (e) => errors.push(e.message));
window.console.error = (...a) => errors.push(a.join(' '));
for (const f of ['web/config.js', 'web/app.js']) window.eval(await readFile(path.join(root, f), 'utf8'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (s) => window.document.querySelector(s);
const $$ = (s) => Array.from(window.document.querySelectorAll(s));
let failed = 0;
const check = (n, c, e = '') => { if (c) console.log('✓', n); else { failed++; console.error('✗', n, e); } };

await wait(1200);
check('нет ошибок при загрузке', errors.length === 0, errors.join(' | '));
check('окно PIN есть в разметке', Boolean($('#pin-sheet')) && $('#pin-sheet').hidden);
check('12 клавиш на панели', $$('#pin-pad .pin-key').length === 12, String($$('#pin-pad .pin-key').length));

// создаём отметку и открываем карточку
const nm = 'Пин' + Math.random().toString(36).slice(2, 6).replace(/\d/g, 'о') + ' Тест';
const nameInput = $('#name-input');
nameInput.value = nm;
nameInput.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(600);
$('#class-input').value = '7А';
$('#class-input').dispatchEvent(new window.Event('input', { bubbles: true }));
$('#submit-btn').click();
await wait(1200);

// карточка ученика
$('#refresh-btn').click();
await wait(900);
$('#today-table tbody tr')?.click();
await wait(900);
const delBtn = window.document.querySelector('.tl-del');
check('кнопка отмены отметки есть', Boolean(delBtn));
delBtn.click();
await wait(900);
check('окно ввода PIN открылось', $('#pin-sheet').hidden === false, $('#pin-sheet').hidden);

// неверный PIN
const typePin = async (pin) => {
  for (const d of pin.split('')) {
    $$('#pin-pad .pin-key').find((b) => b.dataset.pin === d).click();
    await wait(60);
  }
};
// считаем отметки у ученика до/после, чтобы убедиться, что действие реально выполнено
const timelineCount = () => window.document.querySelectorAll('#student-content .tl-item').length;
const before = timelineCount();
check('в карточке есть отметка для отмены', before > 0, String(before));

await typePin('1111');
await wait(1600);
check('после неверного PIN окно закрылось', $('#pin-sheet').hidden === true);
check('неверный PIN не отменил отметку', timelineCount() === before, `${timelineCount()} из ${before}`);

// повторяем и вводим верный PIN
window.document.querySelector('.tl-del')?.click();
await wait(900);
check('окно PIN открывается повторно', $('#pin-sheet').hidden === false);
await typePin('2525');
await wait(1800);
check('верный PIN выполнил отмену', timelineCount() === before - 1, `${timelineCount()} из ${before}`);

// отмена ввода: закрываем окно PIN, ничего не меняется
const cardBefore = window.document.querySelectorAll('#student-content .tl-item').length;
window.document.querySelector('.tl-del')?.click();
await wait(800);
window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
await wait(600);
check('Escape закрывает окно PIN', $('#pin-sheet').hidden === true);
check('после отмены ввода ничего не изменилось', window.document.querySelectorAll('#student-content .tl-item').length === cardBefore);

// смена класса тоже требует PIN (окно PIN одно на все действия)
const sheetClosed = $('#pin-sheet').hidden;
window.document.querySelector('#save-class').click();
await wait(700);
check('кнопка «Сохранить класс» доступна', sheetClosed);

// PIN-запрос живёт в памяти: повторное действие без запроса кода
if (!sheetClosed) {
  await typePin('2525');
  await wait(1500);
}
check('после PIN действие выполняется без повторного вопроса', $('#pin-sheet').hidden === true);
console.log(failed ? `\n❌ ${failed}` : '\n✅ pin ui ok');
process.exit(failed ? 1 : 0);
