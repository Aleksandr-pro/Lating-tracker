/**
 * Дымовой тест интерфейса: загружает web/index.html в jsdom, подменяет fetch
 * на живой локальный воркер и проверяет ключевые сценарии.
 * Запуск: node tests/ui.smoke.mjs [baseUrl]
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const root = path.resolve('.');

const html = await readFile(path.join(root, 'web/index.html'), 'utf8');
const dom = new JSDOM(html, {
  url: 'https://example.test/',
  runScripts: 'outside-only',
  pretendToBeVisual: true,
});
const { window } = dom;

// Минимальные заглушки браузерных API, которых нет в jsdom
window.fetch = (input, init) => fetch(new URL(input, BASE).href, init);
window.navigator.vibrate = () => true;
window.HTMLElement.prototype.scrollIntoView = () => {};
window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));

const errors = [];
window.addEventListener('error', (e) => errors.push(e.message));
window.console.error = (...a) => errors.push(a.join(' '));

for (const file of ['web/config.js', 'web/app.js']) {
  const code = await readFile(path.join(root, file), 'utf8');
  window.eval(code);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Класс для сценариев берём из активной смены — иначе после 12:00 сервер ответит WRONG_SHIFT
let liveClasses = [];
try {
  const liveCfg = await (await fetch(new URL('/api/config', BASE).href)).json();
  liveClasses = Array.isArray(liveCfg.shiftClasses) ? liveCfg.shiftClasses : [];
} catch {}
const CLASS_FOR_TEST = liveClasses[liveClasses.length - 1] || '10Б';
const $ = (sel) => window.document.querySelector(sel);
const $$ = (sel) => Array.from(window.document.querySelectorAll(sel));

let failed = 0;
function check(name, cond, extra = '') {
  if (cond) {
    console.log(`✓ ${name}`);
  } else {
    failed++;
    console.error(`✗ ${name} ${extra}`);
  }
}

await wait(1200);

check('нет ошибок в консоли', errors.length === 0, errors.join(' | '));
check('название школы отрисовано', $('#school-name').textContent.length > 0, $('#school-name').textContent);
check('таблица или пустое состояние показаны', Boolean($('#today-table')) && Boolean($('#today-empty')));
const rowsNow = $('#today-table tbody').children.length;
check('таблица не скрыта при наличии данных', rowsNow === 0 || !$('#today-table').hidden);
const firstRow = $('#today-table tbody').querySelector('tr');
check('строка содержит 4 ячейки: №, ФИО, класс, время', !firstRow || firstRow.children.length === 4);

// --- Сценарий: новый ученик (уникальное ФИО, чтобы тест был повторяемым) ---
const LETTERS = 'абвгдежзиклмнопрстуф';
const rnd = (n) => Array.from({ length: n }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join('');
const NEW_NAME = `Пробник${rnd(4)} Проб${rnd(3)}`.replace(/^(\S)/, (m) => m.toUpperCase());
const nameInput = $('#name-input');
nameInput.value = NEW_NAME;
nameInput.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(600);
check('поле «Класс» видно сразу, без ввода', $('#class-input') !== null && !$('#class-input').closest('[hidden]'));
check('поле класса не скрыто', window.getComputedStyle($('#class-input')).display !== 'none');
check('подсказка просит указать класс для нового', $('#name-hint').textContent.includes('Первый раз'));
check('кнопка отправки активна', $('#submit-btn').disabled === false);

$('#class-input').value = CLASS_FOR_TEST;
$('#class-input').dispatchEvent(new window.Event('input', { bubbles: true }));
$('#submit-btn').click();
await wait(900);

check('результат отметки показан', $('#result-card').hidden === false, $('#result-card').className);
check('новый ученик попал в таблицу', $('#today-table tbody').textContent.includes(NEW_NAME), NEW_NAME);
const addedRow = $('#today-table tbody').querySelector('tr');
check('в добавленной строке 4 ячейки', addedRow && addedRow.children.length === 4);
check('баннер «Ученик добавлен»', $('#result-card').textContent.includes('Ученик добавлен'), $('#result-card').textContent);

// --- Сценарий: повторная отметка уже известного ученика ---
nameInput.value = NEW_NAME.toLowerCase();
nameInput.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(700);
const suggestions = $$('.suggestion');
check('появилась подсказка для известного ученика', suggestions.length > 0);
check('класс по-прежнему доступен для правки', window.getComputedStyle($('#class-input')).display !== 'none');
check('подсказка содержит класс', suggestions[0] && suggestions[0].textContent.includes(CLASS_FOR_TEST), suggestions[0]?.textContent);

if (suggestions[0]) {
  suggestions[0].click();
  await wait(150);
  check('класс подставлен без ввода', $('#selected-chip').textContent.includes(CLASS_FOR_TEST));
  check('класс подставлен в поле', $('#class-input').value === CLASS_FOR_TEST);
  $('#submit-btn').click();
  await wait(900);
  check('повторная отметка распознана', $('#result-card').textContent.includes('Уже отмечен'), $('#result-card').textContent);
}

// --- Сценарий: история ---
$$('.tab[data-view]').find((t) => t.dataset.view === 'history').click();
await wait(900);
check('экран истории открыт', $('#view-history').hidden === false);
check('история содержит записи сегодня', $('#history-table tbody').children.length > 0);
check('кнопки экспорта видны', Boolean($('#btn-download') && $('#btn-share') && $('#btn-mail')));

// --- Переключение на месяц ---
$$('.seg[data-period]').find((b) => b.dataset.period === 'month').click();
await wait(900);
check('отчёт за месяц отрисован', $('#history-stats').textContent.length > 0);

// --- Шторки: одновременно открыта только одна, закрытые скрыты ---
const sheetDisplay = (el) => window.getComputedStyle(el).display;
check('все шторки изначально скрыты', $$('.sheet').every((el) => sheetDisplay(el) === 'none'));

window.document.querySelector('#open-settings').click();
await wait(120);
const settingsSheet = $('#settings-sheet');
const studentSheet = $('#student-sheet');
check('«О приложении» открылась', sheetDisplay(settingsSheet) !== 'none');
check('шторка ученика при этом скрыта', sheetDisplay(studentSheet) === 'none');

$('#refresh-btn').click();
await wait(300);
$('#today-table tbody tr')?.click();
await wait(700);
check('шторка ученика открылась', sheetDisplay(studentSheet) !== 'none');
check('«О приложении» автоматически закрылась', sheetDisplay(settingsSheet) === 'none');

// закрытие по Escape
window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
await wait(120);
check('Escape закрывает шторку', sheetDisplay(studentSheet) === 'none');

// --- Вкладки: виден только активный экран ---
check('активный экран (история) виден', window.getComputedStyle($('#view-history')).display !== 'none');
check('неактивный экран (отметка) скрыт', window.getComputedStyle($('#view-mark')).display === 'none');

// --- Проверка разметки для планшетов: наличие обёрток под сетку ---
const markSide = window.document.querySelector('.view-mark .mark-side');
const historySide = window.document.querySelector('.view-history .history-side');
check('есть обёртка левой колонки отметки', Boolean(markSide));
check('есть обёртка колонок истории', Boolean(historySide));
check('отчёт вынесен из левой колонки истории', Boolean(window.document.querySelector('.view-history .history-report-card')));

// --- Для APK адрес сервера обязателен: проверяем, что скрипт сборки его ставит ---
const { execFileSync } = await import('node:child_process');
const { readFile: readCfg } = await import('node:fs/promises');
try {
  execFileSync('node', ['scripts/set-api-base.mjs', ''], { stdio: 'pipe' });
  const cfg = await readCfg('web/config.js', 'utf8');
  check('сборка APK проставляет адрес сервера (не localhost)', /LATING_API_BASE = "https:\/\//.test(cfg), cfg);
  check('адрес указывает на рабочий домен', cfg.includes('workers.dev'), cfg);
} finally {
  execFileSync('node', ['scripts/set-api-base.mjs', 'none'], { stdio: 'pipe' });
}

// --- Классы по сменам: показываются только классы активной смены ---
const cfgNow = await (await fetch(BASE + '/api/config')).json();
const chipClasses = $$('#class-chips .chip').map((c) => c.dataset.cls);
check('плашка смены видна', $('#shift-line').hidden === false);
check('смена подписана верно', $('#shift-badge').textContent.trim() === `${cfgNow.shift} смена`, $('#shift-badge').textContent);
check('показаны классы активной смены', chipClasses.join(',') === (cfgNow.shiftClasses || []).join(','), chipClasses.join(','));
check('классов другой смены нет', cfgNow.shift === 2 ? !chipClasses.includes('8А') : !chipClasses.includes('6Д'));
check('несуществующих классов нет', !chipClasses.includes('8Д') && !chipClasses.includes('12А'));

// отметка в класс активной смены проходит успешно
const clsNow = chipClasses[chipClasses.length - 1];
nameInput.value = `Голиков ${rnd(3)}`;
nameInput.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(500);
$('#class-input').value = clsNow;
$('#class-input').dispatchEvent(new window.Event('input', { bubbles: true }));
$('#submit-btn').click();
await wait(900);
check(`ученик из ${clsNow} отмечен`, $('#result-card').textContent.includes(clsNow), $('#result-card').textContent);

// класс из другой смены подсвечивается как неверный
const otherShift = cfgNow.shift === 2 ? '8А' : '6Д';
$('#class-input').value = otherShift;
$('#class-input').dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(300);
check('класс другой смены помечен ошибкой', $('#class-input').classList.contains('is-invalid'));
check('подсказка о смене показана', $('#class-hint').hidden === false, $('#class-hint').textContent);
$('#class-input').value = '';
$('#class-input').dispatchEvent(new window.Event('input', { bubbles: true }));

// --- Настройки школы: форма и переключатель правок ---
window.document.querySelector('#open-settings').click();
await wait(900);
check('в настройках есть поле названия школы', Boolean($('#set-school-name')));
check('в настройках есть начало уроков', Boolean($('#set-lesson-start')));
check('в настройках есть порог опоздания', Boolean($('#set-late-after')));
check('в настройках есть переключатель правок', Boolean($('#set-edits-allowed')));
check('название школы подставлено из сервера', $('#set-school-name').value.length > 0, $('#set-school-name').value);

// выключаем правки и проверяем, что кнопки правок пропали
const editsToggle = $('#set-edits-allowed');
editsToggle.checked = false;
editsToggle.dispatchEvent(new window.Event('change', { bubbles: true }));
$('#save-settings').click();
await wait(900);
// сохранение настроек защищено PIN — вводим его на цифровой панели
if (!$('#pin-sheet').hidden) {
  for (const d of '2525') {
    const key = $$('#pin-pad .pin-key').find((b) => b.dataset.pin === d);
    key.click();
    await wait(60);
  }
  await wait(1200);
}
check('после выключения правок body.edits-disabled', window.document.body.classList.contains('edits-disabled'));
$('#refresh-btn').click();
await wait(700);
$('#today-table tbody tr')?.click();
await wait(700);
const editBtn = window.document.querySelector('.sheet .student-edit');
check('кнопка правки скрыта при выключенных правках', !editBtn || window.getComputedStyle(editBtn).display === 'none');
window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
await wait(120);

// возвращаем правки обратно
window.document.querySelector('#open-settings').click();
await wait(900);
$('#set-edits-allowed').checked = true;
$('#set-edits-allowed').dispatchEvent(new window.Event('change', { bubbles: true }));
$('#save-settings').click();
await wait(900);
if (!$('#pin-sheet').hidden) {
  for (const d of '2525') {
    $$('#pin-pad .pin-key').find((b) => b.dataset.pin === d).click();
    await wait(60);
  }
  await wait(1200);
}
check('после включения правок класс снят', !window.document.body.classList.contains('edits-disabled'));
window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
await wait(150);

// --- История: топ-10 опоздавших и сводка по классам ---
$$('.tab[data-view]').find((t) => t.dataset.view === 'history').click();
await wait(900);
$$('.seg[data-period]').find((b) => b.dataset.period === 'month').click();
await wait(1200);
check('блок «Топ-10 опоздавших» есть', Boolean($('#top-list')));
check('сводка по классам есть', Boolean($('#class-stats')));
check('сводка по классам заполнена', $('#class-stats').children.length > 0, String($('#class-stats').children.length));
const topItems = $$('#top-list .top-item');
check('в топе не больше 10 позиций', topItems.length <= 10, String(topItems.length));

// --- Поиск без учёта регистра и порядка слов ---
$$('.tab[data-view]').find((t) => t.dataset.view === 'mark').click();
await wait(400);
nameInput.value = 'голиков';
nameInput.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(800);
check('подсказки находятся при вводе строчными', $$('#suggestions .suggestion').length > 0 || $('#class-input').value.length > 0);

// --- «Т9»: подсказки находят ученика по опечатке в фамилии ---
const typoName = NEW_NAME.slice(0, 3) + 'ь' + NEW_NAME.slice(4); // одна буква на месте другой
nameInput.value = typoName;
nameInput.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(900);
const typoSuggestions = $$('#suggestions .suggestion');
check('по опечатке в фамилии подсказка есть', typoSuggestions.length > 0, typoName);
check('подсказка — нужный ученик', typoSuggestions.some((el) => el.textContent.includes(NEW_NAME)), typoSuggestions.map((e) => e.textContent).join(' | '));
check('пометка «исправлена опечатка»', typoSuggestions.some((el) => el.querySelector('.suggestion-fix')), typoName);
nameInput.value = '';
nameInput.dispatchEvent(new window.Event('input', { bubbles: true }));
await wait(200);

// --- В интерфейсе нет настройки сервера ---
check('нет поля адреса сервера', !window.document.querySelector('#api-base'));
check('нет поля PIN в интерфейсе', !window.document.querySelector('#admin-pin'));

console.log(failed ? `\n❌ Провалено проверок: ${failed}` : '\n✅ Все проверки интерфейса пройдены');
process.exit(failed ? 1 : 0);
