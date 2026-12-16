import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

const html = await readFile('web/index.html', 'utf8');
const config = await readFile('web/config.js', 'utf8');
const app = await readFile('web/app.js', 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 10));

async function setup(platform, status) {
  const dom = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only' });
  const w = dom.window;
  // Deliberately never resolve network requests: kiosk exit must not depend on the server.
  w.fetch = () => new Promise(() => {});
  w.navigator.vibrate = () => true;
  w.HTMLElement.prototype.scrollIntoView = () => {};
  let exits = 0, enables = 0;
  const kiosk = {
    status: async () => ({ ...status }),
    exit: async () => { exits++; status.locked = false; status.paused = true; },
    enable: async () => { enables++; status.locked = true; status.paused = false; },
  };
  w.Capacitor = { isNativePlatform: () => platform !== 'web', getPlatform: () => platform, Plugins: { Kiosk: kiosk } };
  w.eval(config); w.LATING_API_BASE = 'https://example.test'; w.eval(app);
  return { dom, w, status, counts: () => ({ exits, enables }) };
}

test('Android: доступ к выходу и включению киоска при зависшей сети', async () => {
  const { dom, w, counts } = await setup('android', { owner: true, locked: true, paused: false });
  try {
    const $ = s => w.document.querySelector(s);
    $('#open-settings').click();
    await tick();
    assert.equal($('#settings-sheet').hidden, false);
    assert.equal($('#kiosk-settings').hidden, false);
    assert.equal($('#kiosk-exit').hidden, false);
    assert.equal($('#kiosk-enable').hidden, true);
    $('#kiosk-exit').click();
    await tick();
    assert.deepEqual(counts(), { exits: 1, enables: 0 });
    assert.equal($('#kiosk-exit').hidden, true);
    assert.equal($('#kiosk-enable').hidden, false);
    $('#kiosk-enable').click();
    await tick();
    assert.deepEqual(counts(), { exits: 1, enables: 1 });
    assert.equal($('#kiosk-exit').hidden, false);
  } finally { dom.window.close(); }
});

test('Android без владельца устройства не предлагает включить киоск', async () => {
  const { dom, w } = await setup('android', { owner: false, locked: false, paused: false });
  try {
    w.document.querySelector('#open-settings').click();
    await tick();
    assert.match(w.document.querySelector('#kiosk-status').textContent, /не настроен/);
    assert.equal(w.document.querySelector('#kiosk-enable').hidden, true);
    assert.equal(w.document.querySelector('#kiosk-exit').hidden, true);
  } finally { dom.window.close(); }
});

test('веб-версия не показывает управление киоском', async () => {
  const { dom, w } = await setup('web', { owner: true, locked: true });
  try {
    w.document.querySelector('#open-settings').click();
    await tick();
    assert.equal(w.document.querySelector('#kiosk-settings').hidden, true);
    w.dispatchEvent(new w.Event('offline'));
    assert.equal(w.document.querySelector('#tablet-connection').hidden, true);
  } finally { dom.window.close(); }
});

test('Android показывает обновление и вызывает установку; без Android баннер скрыт', async () => {
  const android = await setup('android', { owner: true, locked: true });
  try {
    let installs = 0;
    android.w.Capacitor.Plugins.TabletUpdate = {
      check: async () => ({ available: true, version: '1.0.100', installing: false }),
      install: async () => { installs++; return { started: true }; },
    };
    android.w.document.dispatchEvent(new android.w.Event('visibilitychange'));
    // JSDOM documents are hidden by default; explicitly mark it visible.
    Object.defineProperty(android.w.document, 'hidden', { value: false, configurable: true });
    android.w.document.dispatchEvent(new android.w.Event('visibilitychange'));
    await tick();
    assert.equal(android.w.document.querySelector('#tablet-update').hidden, false);
    assert.match(android.w.document.querySelector('#tablet-update-text').textContent, /1\.0\.100/);
    android.w.document.querySelector('#tablet-update-install').click();
    await tick();
    assert.equal(installs, 1);
    assert.equal(android.w.document.querySelector('#tablet-update-install').disabled, true);
  } finally { android.dom.window.close(); }
});

test('неотправленные отметки блокируют установку обновления', async () => {
  const htmlWithQueue = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only' });
  const w = htmlWithQueue.window;
  let installs = 0, warning = '';
  w.localStorage.setItem('lating.pending.v1', JSON.stringify([{name:'Тест'}]));
  w.fetch = () => new Promise(() => {});
  w.alert = text => { warning = text; };
  w.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: { TabletUpdate: {
    check: async () => ({ available: true, version: '1.0.100' }),
    install: async () => { installs++; },
  } } };
  try {
    w.eval(config); w.LATING_API_BASE = 'https://example.test'; w.eval(app);
    await tick();
    w.document.querySelector('#tablet-update-install').click();
    await tick();
    assert.equal(installs, 0);
    assert.match(warning, /отправки всех отметок/);
  } finally { w.close(); }
});

test('Android показывает связь и число сохранённых отметок', async () => {
  const dom = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only' });
  const w = dom.window;
  w.localStorage.setItem('lating.pending.v1', JSON.stringify([{ name: 'Один' }, { name: 'Два' }]));
  w.fetch = () => new Promise(() => {});
  w.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} };
  try {
    w.eval(config); w.LATING_API_BASE = 'https://example.test'; w.eval(app);
    const label = w.document.querySelector('#tablet-connection');
    assert.equal(label.hidden, false);
    assert.ok(label.closest('.topbar'), 'статус находится в верхней шапке');
    assert.equal(w.document.querySelectorAll('#tablet-connection').length, 1);
    assert.match(label.textContent, /Ожидают отправки: 2/);
    w.dispatchEvent(new w.Event('offline'));
    assert.match(label.textContent, /Нет связи с сервером/);
    assert.match(label.textContent, /Ожидают отправки: 2/);
    assert.match(label.className, /is-waiting/);
  } finally { w.close(); }
});

test('непринятые сервером отметки остаются в очереди и видны на планшете', async () => {
  const dom = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only' });
  const w = dom.window;
  w.localStorage.setItem('lating.pending.v1', JSON.stringify([{ name: 'Тест Тест', class: '8А' }]));
  w.fetch = () => new Promise(() => {});
  w.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} };
  try {
    w.eval(config); w.LATING_API_BASE = 'https://example.test'; w.eval(app);
    let attempts = 0;
    w.fetch = async (url) => {
      if (String(url).includes('/api/checkins')) {
        attempts++;
        return { ok: false, status: 422, text: async () => JSON.stringify({ error: 'Неверная смена' }) };
      }
      // Other requests remain pending so they cannot obscure the assertion.
      return new Promise(() => {});
    };
    w.dispatchEvent(new w.Event('online'));
    await tick(); await tick();
    assert.equal(attempts, 1);
    assert.equal(JSON.parse(w.localStorage.getItem('lating.pending.v1')).length, 1);
    assert.match(w.document.querySelector('#tablet-connection').textContent, /Ожидают отправки: 1/);
    assert.match(w.document.querySelector('#tablet-connection').className, /is-waiting/);
  } finally { w.close(); }
});

test('если Android просит разрешение установки, кнопка доступна для повторной попытки', async () => {
  const { dom, w } = await setup('android', { owner: false, locked: false });
  try {
    w.Capacitor.Plugins.TabletUpdate = {
      check: async () => ({ available: true, version: '1.0.100', installing: false }),
      install: async () => ({ permissionRequired: true }),
    };
    Object.defineProperty(w.document, 'hidden', { value: false, configurable: true });
    w.document.dispatchEvent(new w.Event('visibilitychange'));
    await tick();
    const button = w.document.querySelector('#tablet-update-install');
    button.click();
    await tick();
    assert.equal(button.disabled, false);
    assert.match(w.document.querySelector('#tablet-update-text').textContent, /Разрешите установку/);
  } finally { dom.window.close(); }
});
