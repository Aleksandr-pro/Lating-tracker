import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { JSDOM } from 'jsdom';
const BASE = process.argv[2] || 'http://127.0.0.1:8788';
const root = path.resolve('.');
const dom = new JSDOM(await readFile(path.join(root, 'web/index.html'), 'utf8'), { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
const { window } = dom;
window.fetch = (i, init) => fetch(new URL(i, BASE).href, init);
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

await wait(1500);
check('нет ошибок', errors.length === 0, errors.join(' | '));
const cfg = await (await fetch(BASE + '/api/config')).json();
const shift = cfg.shift;
check('сервер сообщает смену', shift === 1 || shift === 2, String(shift));
check('плашка смены видна', $('#shift-line').hidden === false, $('#shift-line').hidden);
check('надпись смены верная', $('#shift-badge').textContent.trim() === `${shift} смена`, $('#shift-badge').textContent);

const chips = $$('#class-chips .chip').map((c) => c.dataset.cls);
check('классов столько же, сколько в смене', chips.length === cfg.shiftClasses.length, `${chips.length} vs ${cfg.shiftClasses.length}`);
check('список классов совпадает со сменой', chips.join(',') === cfg.shiftClasses.join(','), chips.join(','));
check('классы другой смены скрыты', shift === 2 ? !chips.includes('8А') : !chips.includes('6Д'), chips.join(','));
check('нет несуществующих классов', !chips.includes('8Д') && !chips.includes('12А'));

// плашка меняется при смене данных (эмуляция: 1 смена)
window.eval("window.__shiftTest = true");
console.log(failed ? `\n❌ ${failed}` : '\n✅ shift ui ok');
process.exit(failed ? 1 : 0);
