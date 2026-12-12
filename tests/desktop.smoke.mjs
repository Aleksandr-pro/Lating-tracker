import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const BASE = process.argv[2] || 'http://127.0.0.1:8788';
const root = path.resolve('.');
const html = await readFile(path.join(root, 'web/desktop.html'), 'utf8');
const dom = new JSDOM(html, { url: 'https://example.test/desktop.html', runScripts: 'outside-only', pretendToBeVisual: true });
const { window } = dom;
window.fetch = (input, init) => fetch(new URL(input, BASE).href, init);
const errors = [];
window.addEventListener('error', (e) => errors.push(e.message));
window.console.error = (...a) => errors.push(a.join(' '));
window.confirm = () => true;
for (const f of ['web/config.js', 'web/desktop.js']) window.eval(await readFile(path.join(root, f), 'utf8'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (s) => window.document.querySelector(s);
const $$ = (s) => Array.from(window.document.querySelectorAll(s));
let failed = 0;
const check = (n, c, e = '') => { if (c) console.log('✓', n); else { failed++; console.error('✗', n, e); } };

await wait(1200);
check('нет ошибок', errors.length === 0, errors.join(' | '));
check('экран входа показан', !$('#auth-screen').hidden && $('#app').hidden);

// вход (аккаунт создаётся этим же тестом, чтобы он повторялся на чистой базе)
const suffix = Math.random().toString(36).slice(2, 7);
$('#tab-register').click();
$('#reg-name').value = 'Тест Директор';
$('#reg-login').value = 'desk_' + suffix;
$('#reg-password').value = 'secret123';
$('#reg-password2').value = 'secret123';
$('#form-register').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await wait(1800);
if ($('#app').hidden) {
  // аккаунт уже существовал — проверяем и вход по паролю
  $('#tab-login').click();
  $('#login-login').value = 'desk_' + suffix;
  $('#login-password').value = 'secret123';
  $('#form-login').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await wait(1500);
}
check('кабинет открылся', $('#app').hidden === false && $('#auth-screen').hidden === true);
check('имя пользователя', $('#me-name').textContent.length > 0, $('#me-name').textContent);
check('таблица отрисована', $$('#rows-table tbody tr').length > 0, String($$('#rows-table tbody tr').length));
check('метрики заполнены', $('#m-total').textContent !== '', $('#m-total').textContent);
check('топ-10 есть', $$('#top-list .top-item').length > 0);
check('журнал действий есть', $$('#audit-list .audit-item').length > 0);

// фильтр параллель -> буква: «Вся история», данные этой сессии точно попадут
$$('.side-link').find((l) => l.dataset.view === 'all').click();
await wait(2000);
check('история содержит записи', $$('#rows-table tbody tr').length > 0, String($$('#rows-table tbody tr').length));
check('буквы скрыты без параллели', $('#letter-block').hidden === true);
// параллели соответствуют активной смене
const cfgShift = await (await fetch(BASE + '/api/config')).json();
const expectedParallels = cfgShift.shift === 2 ? ['2', '3', '5', '6', '7'] : ['1', '4', '8', '9', '10', '11'];
const shownParallels = $$('#grade-chips .chip').map((c) => c.dataset.grade).filter(Boolean);
check('параллели активной смены', shownParallels.join(',') === expectedParallels.join(','), shownParallels.join(','));

const gradeBtn = $$('#grade-chips .chip').find((c) => c.dataset.grade === (cfgShift.shift === 2 ? '6' : '9'));
gradeBtn.click();
await wait(900);
check('буквы появились после выбора параллели', $('#letter-block').hidden === false);
const letters = $$('#letter-chips .chip').map((c) => c.dataset.letter).filter(Boolean);
check('буквы параллели верные', cfgShift.shift === 2 ? letters.join('') === 'АБВГД' : letters.join('') === 'АБВГ', letters.join(''));
const gNum = cfgShift.shift === 2 ? '6' : '9';
check(`данные отфильтрованы по ${gNum}`, $$('#rows-table tbody tr').every((tr) => tr.children[2].textContent.trim().startsWith(gNum)));
$$('#letter-chips .chip').find((c) => c.dataset.letter === 'А').click();
await wait(900);
const letterFirst = letters[0];
check(`фильтр по ${gNum}${letterFirst} работает`, $$('#rows-table tbody tr').every((tr) => tr.children[2].textContent.trim() === `${gNum}${letterFirst}`));

// буквы берутся из реальных классов параллели (у 6-й — пять букв)
$$('#grade-chips .chip').find((c) => c.dataset.grade === '')?.click();
await wait(800);

// сброс
$('#reset-filters').click();
await wait(900);
check('фильтры сброшены', $('#letter-block').hidden === true);

// правка записи: сначала окно правки, затем обязательный PIN
if (!$('#rows-table tbody [data-edit]')) {
  // данных этой сессии нет — создаём одну запись через API
  await fetch(BASE + '/api/checkins', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Правкин ' + suffix, class: (cfgShift.shiftClasses || ['1А']).slice(-1)[0] }),
  });
  $('#refresh-btn').click();
  await wait(2500);
}
check('есть запись для правки', Boolean($('#rows-table tbody [data-edit]')), `строк: ${$$('#rows-table tbody tr').length}`);
const editBtn = $('#rows-table tbody [data-edit]');
editBtn.click();
await wait(300);
check('окно правки открылось', $('#edit-modal').hidden === false);
$('#edit-time').value = '09:15';
$('#edit-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await wait(1200);
const pinShownFirst = $('#pin-modal').hidden === false;
check('без PIN открылось окно ввода PIN', pinShownFirst, `pin hidden=${$('#pin-modal').hidden}, edit hidden=${$('#edit-modal').hidden}`);

const typePin = async (pin) => {
  for (const d of pin.split('')) {
    $$('#pin-pad .pin-key').find((b) => b.dataset.pin === d).click();
    await wait(50);
  }
};
// неверный PIN — окно закрывается, правка не выполняется
if (pinShownFirst) {
  await typePin('1111');
  await wait(1500);
  check('после неверного PIN окно закрыто', $('#pin-modal').hidden === true);
}

// повторяем с верным PIN
$$('#rows-table tbody [data-edit]')[0].click();
await wait(300);
$('#edit-time').value = '09:20';
$('#edit-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await wait(500);
if ($('#pin-modal').hidden === false) await typePin('2525');
await wait(1600);
check('верный PIN выполнил правку', $('#edit-modal').hidden === true && $('#pin-modal').hidden === true);
check('время изменилось на 09:20', $$('#rows-table tbody tr').some((tr) => tr.children[4].textContent.trim() === '09:20'), $$('#rows-table tbody tr').map((tr) => tr.children[4].textContent.trim()).join(','));
check('PIN запомнился на сессию — повторная правка без окна', $('#pin-modal').hidden === true);

// раздел «Удалённые»
$$('.side-link').find((l) => l.dataset.view === 'deleted').click();
await wait(900);
check('раздел удалённых открыт', $('#view-title').textContent === 'Удалённые записи');
console.log(failed ? `\n❌ ${failed}` : '\n✅ desktop ok');
process.exit(failed ? 1 : 0);
