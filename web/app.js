/* global Capacitor */
(() => {
  'use strict';

  // ---------------------------------------------------------------------
  // Конфигурация и состояние
  // ---------------------------------------------------------------------

  const STORE_KEY = 'lating.settings.v1';
  const CACHE_KEY = 'lating.cache.v1';
  const VERSION = window.LATING_APP_VERSION || '1.0.0';
  const DEFAULT_API_BASE = window.LATING_API_BASE || '';

  const isNative = typeof Capacitor !== 'undefined' && Capacitor.isNativePlatform && Capacitor.isNativePlatform();
  const nativePlatform = isNative ? Capacitor.getPlatform() : 'web';

  /** Доступ к нативному плагину Capacitor (без сборщика). */
  function plugin(name) {
    if (typeof Capacitor === 'undefined') throw new Error('Плагин доступен только в приложении');
    if (Capacitor.Plugins && Capacitor.Plugins[name]) return Capacitor.Plugins[name];
    return Capacitor.registerPlugin(name);
  }

  // PIN не сохраняем на диск: живёт в памяти, пока приложение открыто
  let sessionPin = '';

  const stored = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
  // Сервер — часть приложения: адрес задаётся при сборке (web/config.js) или совпадает
  // с адресом самой страницы. В интерфейсе он не настраивается.
  const settings = Object.assign({ deviceId: randomId() }, stored);
  delete settings.apiBase;
  delete settings.adminPin;
  saveSettings();

  const state = {
    config: null,
    view: 'mark',
    query: '',
    knownStudents: [], // словарь учеников для мгновенных подсказок («Т9»)
    autoPick: null, // ученик, распознанный по первым буквам
    selected: null, // { name, class }
    report: null,
    history: { period: 'day', date: todayIso(), month: todayIso().slice(0, 7), from: '', to: '', klass: '' },
    dates: [],
    busy: false,
    online: navigator.onLine,
    syncStatus: 'syncing',
    pending: JSON.parse(localStorage.getItem('lating.pending.v1') || '[]'),
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function randomId() {
    return 'd-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  }

  function saveSettings() {
    localStorage.setItem(STORE_KEY, JSON.stringify(settings));
  }

  function apiUrl(path) {
    // В установленном приложении интерфейс живёт на https://localhost,
    // поэтому относительные запросы без адреса сервера уходят в никуда.
    if (DEFAULT_API_BASE) return DEFAULT_API_BASE + path;
    return isNative ? '' : path;
  }

  async function api(path, options = {}) {
    const url = apiUrl(path);
    if (!url) {
      const err = new Error('Сервер не указан в сборке приложения');
      err.status = 0;
      throw err;
    }
    const send = async (pin) => {
      const headers = { ...(options.headers || {}) };
      if (options.body && !headers['content-type']) headers['content-type'] = 'application/json';
      if (pin) headers['x-admin-pin'] = pin;
      const res = await fetch(url, { ...options, headers });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      return { res, data };
    };

    let { res, data } = await send(sessionPin);

    // Сервер просит PIN — показываем окно и повторяем действие после ввода
    if (!res.ok && res.status === 401 && data && data.code === 'PIN_REQUIRED') {
      if (sessionPin) sessionPin = ''; // PIN не подошёл — спрашиваем заново
      const pin = await askPin(data.error);
      if (!pin) {
        const err = new Error('Отменено: нужен PIN');
        err.status = 401;
        err.cancelled = true;
        throw err;
      }
      sessionPin = pin;
      ({ res, data } = await send(pin));
      if (!res.ok && res.status === 401 && data && data.code === 'PIN_REQUIRED') {
        sessionPin = '';
        const err = new Error('Неверный PIN');
        err.status = 401;
        err.data = data;
        throw err;
      }
    }

    if (!res.ok) {
      const err = new Error((data && data.error) || `Ошибка ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // ---------------------------------------------------------------------
  // Окно ввода PIN
  // ---------------------------------------------------------------------

  let pinResolver = null;
  let pinValue = '';

  function askPin(hint) {
    return new Promise((resolve) => {
      pinResolver = resolve;
      pinValue = '';
      $('#pin-hint').textContent = hint || 'PIN нужен для изменения и отмены отметок.';
      $('#pin-error').hidden = true;
      $('#pin-dots').classList.remove('is-error', 'is-shake');
      renderPinDots();
      openSheet('pin-sheet');
    });
  }

  function renderPinDots() {
    const dots = $$('#pin-dots span');
    dots.forEach((dot, i) => dot.classList.toggle('is-filled', i < pinValue.length));
  }

  function closePin(result) {
    const resolve = pinResolver;
    pinResolver = null;
    pinValue = '';
    closeSheets();
    if (resolve) resolve(result);
  }

  function pinError(message) {
    const box = $('#pin-dots');
    box.classList.add('is-error', 'is-shake');
    setTimeout(() => box.classList.remove('is-shake'), 330);
    const err = $('#pin-error');
    err.textContent = message;
    err.hidden = false;
    pinValue = '';
    renderPinDots();
    if (navigator.vibrate) navigator.vibrate(120);
  }

  function pinPress(key) {
    if (key === 'clear') {
      pinValue = '';
      renderPinDots();
      return;
    }
    if (key === 'back') {
      pinValue = pinValue.slice(0, -1);
      renderPinDots();
      return;
    }
    if (!/^\d$/.test(key) || pinValue.length >= 4) return;
    pinValue += key;
    $('#pin-error').hidden = true;
    $('#pin-dots').classList.remove('is-error');
    renderPinDots();
    if (pinValue.length === 4) {
      // Отдаём введённое значение: проверку делает сервер
      const value = pinValue;
      const resolve = pinResolver;
      pinResolver = null;
      pinValue = '';
      if (navigator.vibrate) navigator.vibrate(30);
      closeSheets();
      if (resolve) resolve(value);
    }
  }

  // ---------------------------------------------------------------------
  // Утилиты
  // ---------------------------------------------------------------------

  function todayIso() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  const WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
  const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  const MONTHS_NOM = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];

  function parseIso(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function fmtDateShort(iso) {
    const [y, m, d] = iso.split('-');
    return `${d}.${m}.${y}`;
  }

  function fmtDateLong(iso) {
    const d = parseIso(iso);
    return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  }

  function fmtWeekday(iso) {
    return WEEKDAYS[parseIso(iso).getDay()];
  }

  function plural(n, one, few, many) {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
  }

  function initials(name) {
    return name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0])
      .join('');
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  const iconCheck = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M20 6L9 17l-5-5"/></svg>';
  const iconClock = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';

  /** Открытие шторки: одновременно закрываем остальные. */
  function openSheet(id) {
    $$('.sheet').forEach((el) => (el.hidden = el.id !== id));
    const sheet = $('#' + id);
    if (!sheet) return;
    sheet.hidden = false;
    const scrollable = $('.sheet-content', sheet);
    if (scrollable) scrollable.scrollTop = 0;
  }

  function closeSheets() {
    $$('.sheet').forEach((el) => (el.hidden = true));
  }

  /** Закрытие окна PIN пользователем — действие отменяется. */
  document.addEventListener('click', (e) => {
    if (!pinResolver) return;
    if (e.target.closest('#pin-sheet [data-close]')) closePin('');
  });

  let toastTimer = null;
  function toast(text, kind = '') {
    const el = $('#toast');
    el.textContent = text;
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), 2800);
  }

  function updateHeaderOffset() {
    if (nativePlatform !== 'android') return;
    const height = $('.topbar').getBoundingClientRect().height;
    if (height > 0) document.documentElement.style.setProperty('--header-offset', `${Math.ceil(height)}px`);
  }

  function setSync(status) {
    state.syncStatus = status;
    const el = $('#sync-status');
    el.className = 'clock-status ' + status;
    el.title = { online: 'Связь с сервером есть', offline: 'Нет связи с сервером', syncing: 'Проверка связи…' }[status] || '';
    if (nativePlatform !== 'android') return;
    const label = $('#tablet-connection');
    label.hidden = false;
    const count = state.pending.length;
    const text = { online: 'Подключено', offline: 'Нет связи с сервером', syncing: 'Проверка связи…' }[status] || 'Проверка связи…';
    label.textContent = text + (count ? ` · Ожидают отправки: ${count}` : '');
    label.className = 'tablet-connection ' + (status === 'online' && !count ? 'is-online' : 'is-waiting');
    updateHeaderOffset();
  }

  function cacheSet(key, value) {
    try {
      const cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
      cache[key] = { value, at: Date.now() };
      localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
    } catch {
      /* переполнение кэша — не критично */
    }
  }

  function cacheGet(key, maxAgeMs = 12 * 3600 * 1000) {
    try {
      const cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
      const hit = cache[key];
      if (hit && Date.now() - hit.at < maxAgeMs) return hit.value;
    } catch {
      /* ignore */
    }
    return null;
  }

  // ---------------------------------------------------------------------
  // Работа с API
  // ---------------------------------------------------------------------

  async function loadConfig() {
    try {
      const cfg = await api('/api/config');
      state.config = cfg;
      cacheSet('config', cfg);
      setSync('online');
    } catch (err) {
      const cached = cacheGet('config', 7 * 24 * 3600 * 1000);
      if (cached) state.config = cached;
      setSync('offline');
      if (!cached) console.warn('Конфигурация недоступна', err);
    }
    renderHeader();
    renderClassChips();
    applyEditsPolicy();
    loadKnownStudents();
  }

  /** Словарь для локального «Т9»: подсказки с опечатками появляются без задержки. */
  async function loadKnownStudents() {
    try {
      const data = await api('/api/students/known');
      if (Array.isArray(data.students)) state.knownStudents = data.students;
    } catch {
      /* офлайн — работаем без словаря */
    }
  }

  async function loadToday() {
    const date = (state.config && state.config.today) || todayIso();
    try {
      const data = await api(`/api/report?date=${date}`);
      applyReport(data);
      cacheSet('today:' + date, data);
      setSync('online');
    } catch (err) {
      const cached = cacheGet('today:' + date);
      if (cached) applyReport(cached);
      setSync('offline');
    }
  }

  function applyReport(data) {
    state.report = data;
    renderToday();
    if (state.view === 'history' && state.history.period === 'day' && state.history.date === data.date) {
      renderHistory(data);
    }
  }

  async function loadHistory() {
    const h = state.history;
    const params = new URLSearchParams();
    if (h.period === 'day') params.set('date', h.date);
    else if (h.period === 'month') params.set('month', h.month);
    else {
      params.set('from', h.from || h.date);
      params.set('to', h.to || h.date);
    }
    if (h.klass) params.set('class', h.klass);
    try {
      const data = await api('/api/report?' + params.toString());
      cacheSet('report:' + params.toString(), data);
      renderHistory(data);
      setSync('online');
    } catch (err) {
      const cached = cacheGet('report:' + params.toString(), 7 * 24 * 3600 * 1000);
      if (cached) renderHistory(cached);
      else renderHistory({ rows: [], summary: { total: 0, students: 0, byClass: [], byDay: [] }, label: '', from: '', to: '' });
      setSync('offline');
      toast('Нет связи с сервером', 'error');
    }
  }

  async function loadDates() {
    try {
      const data = await api('/api/dates');
      state.dates = data.dates || [];
      cacheSet('dates', state.dates, 7 * 24 * 3600 * 1000);
    } catch {
      state.dates = cacheGet('dates', 7 * 24 * 3600 * 1000) || [];
    }
    renderDateList();
  }

  // ---------------------------------------------------------------------
  // «Т9»: сравнение ФИО с опечатками (то же, что на сервере, но без сети)
  // ---------------------------------------------------------------------

  function osaDistance(a, b) {
    const s = String(a || '').toLowerCase().replace(/ё/g, 'е');
    const t = String(b || '').toLowerCase().replace(/ё/g, 'е');
    const n = s.length;
    const m = t.length;
    if (!n) return m;
    if (!m) return n;
    const d = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = 0; i <= n; i++) d[i][0] = i;
    for (let j = 0; j <= m; j++) d[0][j] = j;
    for (let i = 1; i <= n; i++) {
      for (let j = 1; j <= m; j++) {
        const cost = s[i - 1] === t[j - 1] ? 0 : 1;
        let v = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
        if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) v = Math.min(v, d[i - 2][j - 2] + 1);
        d[i][j] = v;
      }
    }
    return d[n][m];
  }

  function wordSimilarity(a, b) {
    const x = String(a || '').toLowerCase().replace(/ё/g, 'е');
    const y = String(b || '').toLowerCase().replace(/ё/g, 'е');
    if (!x || !y) return 0;
    if (x === y) return 1;
    if (y.length - x.length === 1 && (y.endsWith('а') || y.endsWith('я')) && y.slice(0, -1) === x) return 0.72;
    if (x.length - y.length === 1 && (x.endsWith('а') || x.endsWith('я')) && x.slice(0, -1) === y) return 0.72;
    if (x.length >= 2 && y.startsWith(x)) return 0.92 + 0.08 * (x.length / y.length);
    if (y.length >= 2 && x.startsWith(y)) return 0.92 + 0.08 * (y.length / x.length);
    const sim = 1 - osaDistance(x, y) / Math.max(x.length, y.length);
    return sim > 0 ? sim : 0;
  }

  function nameWords(input) {
    const m = String(input || '').toLowerCase().replace(/ё/g, 'е').match(/[a-zа-я]+(?:-[a-zа-я]+)?/g);
    return m || [];
  }

  /** Насколько введённое похоже на ФИО ученика: 0…1 (с учётом опечаток и перестановок букв). */
  function nameScore(query, candidate) {
    const q = nameWords(query);
    const c = nameWords(candidate);
    if (!q.length || !c.length) return 0;
    let best = 0;
    const used = new Array(c.length).fill(false);
    const walk = (i, sum) => {
      if (i === q.length) {
        if (sum > best) best = sum;
        return;
      }
      walk(i + 1, sum);
      for (let j = 0; j < c.length; j++) {
        if (used[j]) continue;
        const v = wordSimilarity(q[i], c[j]);
        if (v < 0.5) continue;
        used[j] = true;
        walk(i + 1, sum + v);
        used[j] = false;
      }
    };
    walk(0, 0);
    return best / q.length;
  }

  /** «Слитная» похожесть: «петрови» без пробела так же указывает на «Петров Иван». */
  function compactScore(query, candidate) {
    const q = String(query || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я]/g, '');
    const c = String(candidate || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я]/g, '');
    if (!q || !c) return 0;
    if (c.startsWith(q)) return 0.85 + 0.15 * (q.length / c.length);
    const dist = osaDistance(q, c.slice(0, q.length + 1));
    const sim = 1 - dist / Math.max(1, Math.min(q.length, c.length + 1));
    return sim > 0 ? sim : 0;
  }

  /**
   * Сравнение без пробелов «по кусочкам»: ввод посимвольно покрывает слова ФИО.
   * «петрови» → «Петров Иван» = 1.0, «Петров Виктор» = 0.86.
   */
  function segmentedScore(query, candidate) {
    const t = String(query || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я]/g, '');
    const words = nameWords(candidate);
    if (!t || !words.length || t.length < 3) return 0;
    let best = 0;
    const seqs = [words, [...words].reverse()];
    const starts = [0, 1];
    for (const seq of seqs) {
      for (const start of starts) {
        for (const skip of [false, true]) {
          let pos = 0;
          let skipped = !skip;
          for (let wi = start; wi < seq.length && pos < t.length; wi++) {
            const w = seq[wi];
            let k = 0;
            while (k < w.length && pos + k < t.length && w[k] === t[pos + k]) k++;
            if (k === 0) {
              // Разрешаем пропустить одно слово ФИО (ввели только имя) — но со штрафом
              if (!skipped) {
                skipped = true;
                continue;
              }
              break;
            }
            pos += k;
            if (k < w.length) break; // слово не дописано — конец сравнения
          }
          const value = skipped ? pos * 0.92 : pos;
          if (value > best) best = value;
        }
      }
    }
    return best / t.length;
  }

  /**
   * Неполное касание без пробела: ввод совпал с концом одного слова ФИО
   * и началом следующего. «петрови» → «Петров Иван» = 0.83 (в пределах двух-трёх букв).
   */
  function contiguousScore(query, candidate) {
    const t = String(query || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я]/g, '');
    const words = nameWords(candidate);
    if (!t || t.length < 4 || words.length < 2) return 0;
    let best = 0;
    for (const seq of [words, [...words].reverse()]) {
      for (let i = 0; i + 1 < seq.length; i++) {
        const a = seq[i];
        const b = seq[i + 1];
        // Начало ввода — начало слова ФИО, конец ввода — начало следующего слова
        for (let len = 2; len <= a.length; len++) {
          const head = a.slice(0, len);
          if (!t.startsWith(head)) break;
          const tail = t.slice(len);
          if (tail.length < 2) continue;
          if (!b.startsWith(tail)) continue;
          const value = 0.92 * ((len + tail.length) / t.length);
          if (value > best) best = value;
        }
      }
    }
    return best;
  }

  /** Единая оценка: слова, слитный ввод и покрытие без пробела — берём лучшее. */
  function unifiedScore(query, candidate) {
    return Math.max(
      nameScore(query, candidate),
      compactScore(query, candidate),
      segmentedScore(query, candidate),
      // касание пары слов без пробела: «петровив», «ивпетров» — неполное покрытие
      contiguousScore(query, candidate),
    );
  }

  /** Сколько первых букв совпадает. */
  function commonPrefix(a, b) {
    const x = String(a || '').toLowerCase().replace(/ё/g, 'е');
    const y = String(b || '').toLowerCase().replace(/ё/g, 'е');
    let i = 0;
    while (i < x.length && i < y.length && x[i] === y[i]) i++;
    return i;
  }

  /** ФИО совпадает точно (регистр, ё и порядок слов не важны). */
  function nameEquals(a, b) {
    const norm = (v) => nameWords(v).sort().join(' ');
    return norm(a) !== '' && norm(a) === norm(b);
  }

  /**
   * ЕДИНЫЙ определитель ученика: одна карточка, один результат, сразу при наборе.
   * Порядок не важен — «петров ив», «ив петров», «петровив» ведут к одному ученику.
   * Сравнение по трём осям (слова / слитно / по кусочкам) — берём лучшее.
   */
  /**
   * Похоже ли набранное на этого ученика: ввод — начало его слова (фамилии или имени),
   * либо слитно «ивпетров» = «Ив…» + «Петров», либо «петровив» = «Петров» + «Ив…».
   */
  function isCandidateName(flat, firstPart, words) {
    if (words.some((w) => w.startsWith(firstPart) || w.startsWith(flat))) return true;
    if (words.some((w) => commonPrefix(w, flat) >= 3)) return true;
    for (const seq of [words, [...words].reverse()]) {
      for (let i = 0; i + 1 < seq.length; i++) {
        const a = seq[i];
        const b = seq[i + 1];
        for (let len = 2; len <= Math.min(a.length, flat.length - 1); len++) {
          if (!flat.startsWith(a.slice(0, len))) continue;
          const tail = flat.slice(len);
          if (tail.length >= 2 && b.startsWith(tail)) return true;
        }
      }
    }
    return false;
  }

  function matchStudent(q) {
    const pool = state.knownStudents || [];
    const typed = String(q || '').trim();
    const flat = typed.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я]/g, '');
    if (!pool.length || flat.length < 2) return null;
    const parts = nameWords(typed);
    if (!parts.length) return null;
    let best = null;
    for (const s of pool) {
      const words = nameWords(s.name);
      // Кандидат: набранное (первое) слово — начало слова ФИО, либо первые три буквы
      // совпадают со словом ФИО (слитный ввод «ивпетров», «петровив»).
      if (!isCandidateName(flat, parts[0], words)) continue;
      const sc = unifiedScore(typed, s.name);
      // Чем больше слов ФИО покрыто, тем выше
      if (!best || sc > best.sc) best = { s, sc };
    }
    if (!best) return null;
    // Порог уверенности: одна-две буквы ещё не повод утверждать
    const startsHigh = best.sc >= 0.9;
    const wordPrefix = best.sc >= 0.8 && parts[0].length >= 4;
    if (!startsHigh && !wordPrefix) return null;
    return best.s;
  }

  /** Одна карточка-ответ: «это он» + кнопка «Отметить». */
  function renderAutoPick() {
    const box = $('#auto-pick');
    if (!box) return;
    const pick = state.autoPick;
    if (!pick || state.selected) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    const typed = String($('#name-input').value || '').trim();
    const exact = nameEquals(pick.name, typed);
    const guessed = !exact;
    box.hidden = false;
    box.innerHTML = `
      <div class="auto-pick-main">
        <div class="avatar">${esc(initials(pick.name))}</div>
        <div class="auto-pick-text">
          <div class="auto-pick-name">${esc(pick.name)}</div>
          <div class="auto-pick-meta">${esc(pick.class)} класс · ${pick.seenToday ? 'уже отмечен сегодня' : guessed ? 'распознан с первых букв' : 'это он'}</div>
        </div>
      </div>
      <button class="btn btn-primary auto-pick-btn" id="auto-pick-go">Отметить</button>`;
    const go = box.querySelector('#auto-pick-go');
    if (go) {
      go.addEventListener('click', (e) => {
        e.preventDefault();
        selectStudent(pick.name, pick.class);
        submitCheckin();
      });
    }
  }

  // Диагностика для тестов: посмотреть, как система оценила ввод
  try {
    window.__lating = {
      matchStudent,
      unifiedScore,
      segmentedScore,
      nameWords,
      contiguousScore,
      nameScore,
      compactScore,
      known: () => state.knownStudents,
    };
  } catch {}

  async function searchStudents(q) {
    if (!q || q.trim().length < 1) return [];
    try {
      const data = await api('/api/students?q=' + encodeURIComponent(q.trim()));
      return data.students || [];
    } catch {
      return [];
    }
  }

  async function submitCheckin() {
    const nameInput = $('#name-input').value.trim();
    if (!nameInput && !state.selected) {
      toast('Введите фамилию и имя', 'error');
      return;
    }
    const who = state.selected || state.autoPick;
    const payload = {
      name: who ? who.name : nameInput,
      class: who ? who.class : $('#class-input').value.trim(),
      deviceId: settings.deviceId,
    };
    if (state.busy) return;
    setBusy(true);
    try {
      const data = await api('/api/checkins', { method: 'POST', body: JSON.stringify(payload) });
      if (data && data.autoMatched) {
        toast(`Распознано: ${data.student.name} — ${data.student.class}`);
      }
      handleCheckinSuccess(data);
      loadKnownStudents();
      await loadToday();
      await loadDates();
    } catch (err) {
      if (err.status === 422) {
        // Новый ученик: нужен класс
        markClassMissing();
        toast('Укажите класс для нового ученика', 'error');
      } else if (!state.online || err.message === 'Failed to fetch' || err.name === 'TypeError') {
        queuePending(payload);
      } else {
        toast(err.message || 'Не удалось отметить', 'error');
      }
    } finally {
      setBusy(false);
    }
  }

  function queuePending(payload) {
    state.pending.push({ ...payload, at: new Date().toISOString() });
    localStorage.setItem('lating.pending.v1', JSON.stringify(state.pending));
    showResult('info', 'Сохранено на телефоне', 'Нет связи с сервером. Отметка отправится автоматически, когда появится интернет.');
    resetForm();
    setSync('offline');
  }

  // Отправляем только один раз за раз. Очередь может пополняться во время запроса.
  let pendingFlush = null;
  async function flushPending() {
    if (pendingFlush) return pendingFlush;
    if (!state.pending.length) return;
    pendingFlush = (async () => {
      for (const item of [...state.pending]) {
        try {
          await api('/api/checkins', { method: 'POST', body: JSON.stringify(item) });
          state.pending = state.pending.filter((entry) => entry !== item);
          localStorage.setItem('lating.pending.v1', JSON.stringify(state.pending));
          setSync('online');
        } catch (err) {
          // Даже при ошибке проверки (422) отметка не должна исчезнуть из очереди.
          if (!err.status || err.status >= 500) { setSync('offline'); break; }
          setSync('online');
        }
      }
      if (!state.pending.length) await loadToday();
    })();
    try { await pendingFlush; } finally { pendingFlush = null; }
  }

  let checkingTabletConnection = false;
  async function checkTabletConnection() {
    if (nativePlatform !== 'android' || checkingTabletConnection) return;
    checkingTabletConnection = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      await api('/api/health', { signal: controller.signal });
      setSync('online');
      await flushPending();
    } catch { setSync('offline'); }
    finally { clearTimeout(timeout); checkingTabletConnection = false; }
  }

  function handleCheckinSuccess(data) {
    const time = data.checkin ? data.checkin.time.slice(0, 5) : '—';
    const who = `${esc(data.student.name)} · ${esc(data.student.class)}`;
    if (data.alreadyMarked) {
      showResult('info', 'Уже отмечен сегодня', `${who}<br>Первый раз отмечен в <span class="result-time">${time}</span>`);
      toast('Уже отмечен сегодня');
    } else {
      const late = data.checkin && data.checkin.lateMinutes;
      const extra = late && late > 0 ? ` Опоздание — ${late} ${plural(late, 'минута', 'минуты', 'минут')}.` : '';
      showResult('success', data.isNew ? 'Ученик добавлен' : 'Отмечено', `${who}<br>Время — <span class="result-time">${time}</span>.${extra}`);
      toast(`${data.student.name}: ${time}`);
      if (navigator.vibrate) navigator.vibrate(25);
    }
    if (data.report) {
      state.report = data.report;
      renderToday();
    }
    resetForm();
  }

  function showResult(kind, title, html) {
    const card = $('#result-card');
    card.className = 'result ' + kind;
    card.innerHTML = `
      <div class="result-icon">${kind === 'success' ? iconCheck : iconClock}</div>
      <div>
        <div class="result-title">${esc(title)}</div>
        <div class="result-text">${html}</div>
      </div>`;
    card.hidden = false;
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function setBusy(busy) {
    state.busy = busy;
    const btn = $('#submit-btn');
    btn.disabled = busy || !canSubmit();
    $('#submit-label').textContent = busy ? 'Отмечаем…' : 'Отметить приход';
  }

  function canSubmit() {
    return Boolean(state.selected || state.autoPick || $('#name-input').value.trim());
  }

  // ---------------------------------------------------------------------
  // Отрисовка
  // ---------------------------------------------------------------------

  function renderHeader() {
    const cfg = state.config;
    $('#school-name').textContent = (cfg && cfg.schoolName) || 'Учёт опоздавших';
    const date = (cfg && cfg.today) || todayIso();
    $('#today-label').textContent = `${fmtDateLong(date)}, ${fmtWeekday(date)}`;
    document.title = (cfg && cfg.schoolName) || 'Учёт опоздавших';
  }

  function renderClock() {
    const now = new Date();
    $('#clock').textContent = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const status = state.online ? 'Время определится автоматически' : 'Офлайн — время телефона, отправится позже';
    $('#time-hint').textContent = status;
  }

  function renderToday() {
    const report = state.report;
    const rows = (report && report.rows) || [];
    const tbody = $('#today-table tbody');
    tbody.innerHTML = rows
      .map(
        (r, i) => `
      <tr data-student="${r.studentId}">
        <td class="num">${i + 1}</td>
        <td class="nm"><div class="name-cell"><div class="avatar">${esc(initials(r.name))}</div><span>${esc(r.name)}</span></div></td>
        <td class="cls">${esc(r.class)}</td>
        <td class="time">${esc(r.time.slice(0, 5))}</td>
      </tr>`,
      )
      .join('');
    $('#today-empty').hidden = rows.length > 0;
    $('#today-table').hidden = rows.length === 0;

    const s = (report && report.summary) || { total: 0, students: 0, byClass: [] };
    $('#today-stats').innerHTML = s.total
      ? `<div class="stat"><b>${s.total}</b> ${plural(s.total, 'опоздание', 'опоздания', 'опозданий')}</div>
         <div class="stat"><b>${s.students}</b> ${plural(s.students, 'ученик', 'ученика', 'учеников')}</div>
         ${s.byClass
           .slice(0, 4)
           .map((c) => `<div class="stat">${esc(c.class)}<b>${c.count}</b></div>`)
           .join('')}`
      : '';
  }

  function renderHistory(data) {
    state._lastHistory = data;
    const rows = data.rows || [];
    const s = data.summary || { total: 0, students: 0, byClass: [], byDay: [] };
    $('#history-title').textContent = data.label || 'Отчёт';
    $('#history-count').textContent = s.total;
    $('#history-table').hidden = rows.length === 0;
    $('#history-empty').hidden = rows.length > 0;

    const tbody = $('#history-table tbody');
    const multiDay = state.history.period !== 'day';
    tbody.innerHTML = rows
      .map(
        (r, i) => `
      <tr data-student="${r.studentId}">
        <td class="num">${i + 1}</td>
        <td class="nm">
          <div class="name-cell"><div class="avatar">${esc(initials(r.name))}</div>
            <div><div>${esc(r.name)}</div>${
              multiDay ? `<div class="row-sub">${fmtDateShort(r.date)}, ${fmtWeekday(r.date)}</div>` : ''
            }</div>
          </div>
        </td>
        <td class="cls">${esc(r.class)}</td>
        <td class="time">${esc(r.time.slice(0, 5))}</td>
      </tr>`,
      )
      .join('');

    const stats = [`<div class="stat"><b>${s.total}</b> ${plural(s.total, 'опоздание', 'опоздания', 'опозданий')}</div>`];
    if (multiDay) {
      stats.push(`<div class="stat"><b>${s.students}</b> ${plural(s.students, 'ученик', 'ученика', 'учеников')}</div>`);
      if (s.byDay && s.byDay.length) stats.push(`<div class="stat">дней<b>${s.byDay.length}</b></div>`);
    }
    for (const c of (s.byClass || []).slice(0, 5)) {
      stats.push(`<div class="stat">${esc(c.class)}<b>${c.count}</b></div>`);
    }
    $('#history-stats').innerHTML = stats.join('');
    addClassFilters(s.byClass || []);
    renderTopStudents(s.topStudents || []);
    renderClassStats(s.byClass || [], s.total || 0);
  }

  /** Топ-10 опоздавших за выбранный период. */
  function renderTopStudents(top) {
    const list = $('#top-list');
    list.innerHTML = top
      .map(
        (t, i) => `
      <li class="top-item">
        <span class="top-rank ${i < 3 ? 'is-top' : ''}">${i + 1}</span>
        <button class="top-main" data-student="${t.studentId}" title="Открыть карточку">
          <span class="top-name">${esc(t.name)}</span>
          <span class="top-meta">${esc(t.class)}${t.avgLateMinutes !== null ? ` · в среднем +${t.avgLateMinutes} мин` : ''}</span>
        </button>
        <span class="top-count">${t.count}</span>
      </li>`,
      )
      .join('');
    list.hidden = top.length === 0;
    $('#top-empty').hidden = top.length > 0;
  }

  /** Сводка по классам: количество отметок и сколько разных учеников. */
  function renderClassStats(byClass, total) {
    const box = $('#class-stats');
    if (!byClass.length) {
      box.innerHTML = '<p class="hint">Нет данных за период</p>';
      return;
    }
    const max = byClass.reduce((m, c) => Math.max(m, c.count), 1);
    box.innerHTML = byClass
      .map((c) => {
        const share = total ? Math.round((c.count / total) * 100) : 0;
        return `
        <button class="class-stat" data-class-filter="${esc(c.class)}">
          <span class="class-stat-head">
            <b>${esc(c.class)}</b>
            <span>${c.count} ${plural(c.count, 'опоздание', 'опоздания', 'опозданий')} · ${c.students} ${plural(c.students, 'ученик', 'ученика', 'учеников')}</span>
          </span>
          <span class="class-stat-bar"><i style="width:${Math.round((c.count / max) * 100)}%"></i></span>
          <span class="class-stat-share">${share}%</span>
        </button>`;
      })
      .join('');
  }

  function addClassFilters(byClass) {
    const box = $('#class-filter');
    const current = state.history.klass;
    box.innerHTML =
      `<button class="seg ${current ? '' : 'is-active'}" data-class="">Все классы</button>` +
      byClass.map((c) => `<button class="seg ${current === c.class ? 'is-active' : ''}" data-class="${esc(c.class)}">${esc(c.class)}</button>`).join('');
  }

  function renderDateList() {
    const box = $('#date-list');
    if (!state.dates.length) {
      box.innerHTML = '<p class="hint">Пока нет дней с опозданиями</p>';
      return;
    }
    box.innerHTML = state.dates
      .slice(0, 60)
      .map(
        (d) => `
      <button class="date-item" data-date="${esc(d.date)}">
        <div>
          <div class="d">${fmtDateShort(d.date)}</div>
          <div class="w">${fmtWeekday(d.date)}</div>
        </div>
        <div class="c">${d.count}</div>
      </button>`,
      )
      .join('');
  }

  /** Подсказка под формой: класс обязателен только для нового ученика. */
  function setClassHint(isNewStudent) {
    $('#name-hint').textContent = isNewStudent
      ? 'Первый раз отмечается — укажите класс один раз, дальше система будет подставлять его сама.'
      : 'Класс нужен только при первой отметке — дальше система подставит его сама.';
  }

  function markClassMissing() {
    const input = $('#class-input');
    input.classList.add('is-invalid');
    input.focus();
  }

  function clearClassInvalid() {
    $('#class-input').classList.remove('is-invalid');
  }

  function selectStudent(name, cls) {
    state.selected = { name, class: cls || '' };
    state.autoPick = null;
    renderAutoPick();
    $('#name-input').value = name;
    clearClassInvalid();
    setClassHint(false);
    const chip = $('#selected-chip');
    chip.hidden = false;
    chip.innerHTML = `
      <div class="avatar">${esc(initials(name))}</div>
      <div class="selected-main">
        <div class="selected-name">${esc(name)}</div>
        <div class="selected-meta">${cls ? esc(cls) + ' класс · класс определён автоматически' : 'Класс определится автоматически'}</div>
      </div>
      <button class="selected-clear" id="deselect" aria-label="Сбросить">×</button>`;
    $('#submit-btn').disabled = false;
    $('#class-input').value = cls || '';
  }

  function resetForm() {
    state.selected = null;
    state.autoPick = null;
    renderAutoPick();
    $('#name-input').value = '';
    $('#class-input').value = '';
    $('#selected-chip').hidden = true;
    setClassHint(false);
    clearClassInvalid();
    $('#submit-btn').disabled = true;
    $('#clear-name').hidden = true;
    $('#name-input').focus();
  }

  function setView(view) {
    state.view = view;
    $$('.tab[data-view]').forEach((t) => {
      const active = t.dataset.view === view;
      t.classList.toggle('is-active', active);
      t.setAttribute('aria-selected', String(active));
    });
    $('#view-mark').hidden = view !== 'mark';
    $('#view-history').hidden = view !== 'history';
    if (view === 'history') {
      if (state.history.period === 'day' && state.history.date === state.report?.date && state.report) {
        renderHistory(state.report);
      } else {
        loadHistory();
      }
      loadDates();
    } else {
      loadToday();
    }
  }

  // ---------------------------------------------------------------------
  // Экспорт отчёта
  // ---------------------------------------------------------------------

  const WEEKDAYS_FULL = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

  function reportRowsToMatrix(data) {
    const multiDay = state.history.period !== 'day';
    const head = multiDay
      ? ['№', 'Дата', 'День', 'Фамилия и имя', 'Класс', 'Время']
      : ['№', 'Фамилия и имя', 'Класс', 'Время'];
    const rows = (data.rows || []).map((r, i) => {
      const time = r.time.slice(0, 5);
      return multiDay
        ? [i + 1, fmtDateShort(r.date), WEEKDAYS_FULL[parseIso(r.date).getDay()], r.name, r.class, time]
        : [i + 1, r.name, r.class, time];
    });
    return { head, rows };
  }

  function csvEscape(v) {
    const s = String(v ?? '');
    return /["\n\r;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function buildCsv(data) {
    const { head, rows } = reportRowsToMatrix(data);
    const school = (state.config && state.config.schoolName) || 'Школа';
    const lines = [
      [`${school} — опоздания`],
      [data.label || ''],
      [`Всего: ${rows.length}`],
      [],
      head,
      ...rows,
    ];
    return '\uFEFF' + lines.map((r) => r.map(csvEscape).join(';')).join('\r\n') + '\r\n';
  }

  function reportFileName(data, ext) {
    const school = ((state.config && state.config.schoolName) || 'Школа').replace(/[\\/:*?"<>|]/g, '').trim();
    const scope =
      state.history.period === 'day'
        ? fmtDateShort(data.date || state.history.date).replace(/\./g, '-')
        : state.history.period === 'month'
          ? state.history.month
          : `${state.history.from}_${state.history.to}`;
    return `${school} - опоздания - ${scope}.${ext}`;
  }

  /** Подтверждение PIN перед действием (выгрузка и отправка отчёта). */
  async function askPinFor(hint) {
    if (sessionPin) return true;
    const pin = await askPin(hint);
    if (!pin) return false;
    sessionPin = pin;
    return true;
  }

  async function downloadCsv() {
    const data = state._lastHistory;
    if (!data || !(data.rows || []).length) {
      toast('Нет данных для выгрузки', 'error');
      return;
    }
    if (!(await askPinFor('Для выгрузки отчёта введите PIN'))) return;
    const csv = buildCsv(data);
    const filename = reportFileName(data, 'csv');
    try {
      if (isNative) {
        const Filesystem = plugin('Filesystem');
        const Share = plugin('Share');
        const saved = await Filesystem.writeFile({
          path: `Download/${filename}`,
          data: csv,
          directory: 'EXTERNAL_STORAGE',
          encoding: 'utf8',
        });
        toast('Файл сохранён в Загрузки');
        if (Share && (await Share.canShare()).value) {
          await Share.share({ title: filename, url: saved.uri });
        }
        return;
      }
      if (navigator.canShare && typeof File !== 'undefined') {
        const file = new File([csv], filename, { type: 'text/csv;charset=utf-8' });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: filename });
          return;
        }
      }
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast('Отчёт скачан');
    } catch (err) {
      if (err && /cancel/i.test(err.message || '')) return;
      console.error(err);
      toast('Не удалось сохранить файл', 'error');
    }
  }

  async function shareCsv() {
    const data = state._lastHistory;
    if (!data || !(data.rows || []).length) {
      toast('Нет данных для отправки', 'error');
      return;
    }
    if (!(await askPinFor('Для отправки отчёта введите PIN'))) return;
    const csv = buildCsv(data);
    const filename = reportFileName(data, 'csv');
    const text = buildTextReport(data);
    try {
      if (isNative) {
        const Filesystem = plugin('Filesystem');
        const Share = plugin('Share');
        const saved = await Filesystem.writeFile({
          path: `Download/${filename}`,
          data: csv,
          directory: 'EXTERNAL_STORAGE',
          encoding: 'utf8',
        });
        await Share.share({ title: filename, text, url: saved.uri, dialogTitle: 'Поделиться отчётом' });
        return;
      }
      if (navigator.canShare && typeof File !== 'undefined') {
        const file = new File([csv], filename, { type: 'text/csv;charset=utf-8' });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], text, title: filename });
          return;
        }
      }
      if (navigator.share) {
        await navigator.share({ title: filename, text });
        return;
      }
      // WhatsApp Web — запасной вариант
      const wa = 'https://wa.me/?text=' + encodeURIComponent(text);
      window.open(wa, '_blank');
    } catch (err) {
      if (err && /cancel/i.test(err.message || '')) return;
      toast('Не удалось поделиться', 'error');
    }
  }

  function buildTextReport(data) {
    const { head, rows } = reportRowsToMatrix(data);
    const school = (state.config && state.config.schoolName) || 'Школа';
    const lines = [`*${school}* — опоздания`, data.label || '', `Всего: ${rows.length}`, ''];
    rows.forEach((r) => {
      const tail = r.slice(1).join(', ');
      lines.push(`${r[0]}. ${tail}`);
    });
    return lines.join('\n');
  }

  async function mailCsv() {
    const data = state._lastHistory;
    if (!data || !(data.rows || []).length) {
      toast('Нет данных для отправки', 'error');
      return;
    }
    if (!(await askPinFor('Для отправки отчёта на почту введите PIN'))) return;
    const school = (state.config && state.config.schoolName) || 'Школа';
    const subject = `${school} — опоздания — ${data.label || ''}`;
    const body = buildTextReport(data) + '\n\nCSV-файл приложите из загрузок (кнопка «Скачать CSV»).';
    window.location.href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }

  // ---------------------------------------------------------------------
  // Карточка ученика
  // ---------------------------------------------------------------------

  async function openStudent(id) {
    const content = $('#student-content');
    content.innerHTML = '<p class="hint">Загрузка…</p>';
    openSheet('student-sheet');
    try {
      const data = await api('/api/students/' + id);
      renderStudent(data);
    } catch {
      content.innerHTML = '<p class="hint error">Не удалось загрузить данные ученика</p>';
    }
  }

  function renderStudent(data) {
    const s = data.student;
    const rows = data.checkins || [];
    $('#student-title').textContent = 'Ученик';
    const content = $('#student-content');
    content.innerHTML = `
      <div class="student-head">
        <div class="avatar">${esc(initials(s.name))}</div>
        <div>
          <h3>${esc(s.name)}</h3>
          <div class="meta">${esc(s.class)} класс · всего опозданий: ${rows.length}</div>
        </div>
      </div>
      <div class="student-edit">
        <input type="text" id="edit-class" value="${esc(s.class)}" placeholder="Класс" aria-label="Класс">
        <button class="btn btn-ghost" id="save-class">Сохранить</button>
      </div>
      <p class="hint" id="edits-off-hint" hidden>Правки отключены в настройках школы — отметки и классы менять нельзя.</p>
      <div class="timeline">
        ${rows.length ? '' : '<p class="hint">Опозданий нет</p>'}
        ${rows
          .map(
            (r) => `
          <div class="tl-item">
            <div class="tl-dot"></div>
            <div class="tl-date">${fmtDateShort(r.date)}, ${fmtWeekday(r.date)}</div>
            <div class="tl-time">${esc(r.time.slice(0, 5))}</div>
            <button class="tl-del" data-checkin="${r.id ?? ''}" title="Отменить отметку">×</button>
          </div>`,
          )
          .join('')}
      </div>`;

    const editsAllowed = !state.config || state.config.editsAllowed !== false;
    if (!editsAllowed) {
      $('.student-edit', content)?.setAttribute('hidden', '');
      $('#edits-off-hint').hidden = false;
    }

    $('#save-class').addEventListener('click', async () => {
      try {
        await api('/api/students/' + s.id, { method: 'PUT', body: JSON.stringify({ class: $('#edit-class').value }) });
        toast('Класс обновлён');
        await openStudent(s.id);
        await loadToday();
      } catch (err) {
        if (err.cancelled) return;
        toast(err.message, 'error');
      }
    });

    $$('.tl-del', content).forEach((btn) => {
      btn.addEventListener('click', async () => {
        const checkinId = btn.dataset.checkin;
        if (!checkinId) {
          toast('Отмена требует PIN', 'error');
          return;
        }
        if (!confirm('Отменить эту отметку? Потребуется PIN.')) return;
        try {
          await api('/api/checkins/' + checkinId, { method: 'DELETE' });
          toast('Отметка отменена');
          await openStudent(s.id);
          await loadToday();
        } catch (err) {
          if (err.cancelled) return;
          toast(err.message, 'error');
        }
      });
    });
  }

  // ---------------------------------------------------------------------
  // События
  // ---------------------------------------------------------------------

  let searchTimer = null;

  function bindEvents() {
    // поиск
    const nameInput = $('#name-input');
    nameInput.addEventListener('input', () => {
      const q = nameInput.value;
      $('#clear-name').hidden = !q;
      if (state.selected) {
        state.selected = null;
        $('#selected-chip').hidden = true;
      }
      clearClassInvalid();
      clearTimeout(searchTimer);
      // ОДИН результат, сразу, из словаря на телефоне — без задержек и без сети
      state.autoPick = q.trim() ? matchStudent(q) : null;
      renderAutoPick();
      const matched = Boolean(state.autoPick);
      setClassHint(!matched);
      $('#class-input').classList.toggle('is-recommended', !matched && nameWords(q).length >= 2);
      // Сеть — только как подстраховка, если словарь ещё не докачался
      if (!matched && q.trim().length >= 3 && !(state.knownStudents || []).length) {
        searchTimer = setTimeout(async () => {
          const items = await searchStudents(q);
          if (nameInput.value !== q || state.selected) return;
          if (items.length) {
            const pick = matchStudent(q) || items[0];
            state.autoPick = pick;
            renderAutoPick();
            setClassHint(false);
          }
          updateSubmitState();
        }, 120);
      }
      updateSubmitState();
    });

    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (state.autoPick) {
          const pick = state.autoPick;
          selectStudent(pick.name, pick.class);
          submitCheckin();
          return;
        }
        submitCheckin();
      }
    });

    $('#clear-name').addEventListener('click', () => {
      resetForm();
      updateSubmitState();
    });

    $('#selected-chip').addEventListener('click', (e) => {
      if (e.target.id === 'deselect') {
        resetForm();
        updateSubmitState();
      }
    });

    $('#class-input').addEventListener('input', () => {
      clearClassInvalid();
      syncClassChips();
      validateShiftClass();
      updateSubmitState();
    });
    $('#class-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitCheckin();
      }
    });

    $('#class-chips').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      const value = chip.dataset.cls;
      // повторный тап по выбранному классу очищает поле
      const next = $('#class-input').value === value ? '' : value;
      $('#class-input').value = next;
      clearClassInvalid();
      syncClassChips();
      updateSubmitState();
    });

    $('#submit-btn').addEventListener('click', submitCheckin);
    $('#refresh-btn').addEventListener('click', async () => {
      await loadConfig();
      await loadToday();
      toast('Обновлено');
    });

    // табы
    $$('.tab[data-view]').forEach((t) => t.addEventListener('click', () => setView(t.dataset.view)));

    // таблица сегодня — карточка ученика
    $('#today-table').addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-student]');
      if (tr) openStudent(tr.dataset.student);
    });
    $('#history-table').addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-student]');
      if (tr) openStudent(tr.dataset.student);
    });

    // история: период
    $$('.seg[data-period]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.history.period = btn.dataset.period;
        $$('.seg[data-period]').forEach((b) => b.classList.toggle('is-active', b === btn));
        $('#history-date').hidden = btn.dataset.period !== 'day';
        $('#history-month').hidden = btn.dataset.period !== 'month';
        $('#history-range').hidden = btn.dataset.period !== 'range';
        if (btn.dataset.period === 'range' && !state.history.from) {
          state.history.from = state.history.date;
          state.history.to = todayIso();
          $('#range-from').value = state.history.from;
          $('#range-to').value = state.history.to;
        }
        loadHistory();
      });
    });

    $('#history-date').addEventListener('change', (e) => {
      state.history.date = e.target.value || todayIso();
      loadHistory();
    });
    $('#history-month').addEventListener('change', (e) => {
      state.history.month = e.target.value || todayIso().slice(0, 7);
      loadHistory();
    });
    $('#range-from').addEventListener('change', (e) => {
      state.history.from = e.target.value;
      loadHistory();
    });
    $('#range-to').addEventListener('change', (e) => {
      state.history.to = e.target.value;
      loadHistory();
    });

    $('#class-filter').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg[data-class]');
      if (!btn) return;
      state.history.klass = btn.dataset.class;
      $$('.seg[data-class]').forEach((b) => b.classList.toggle('is-active', b === btn));
      loadHistory();
    });

    $('#top-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-student]');
      if (btn) openStudent(btn.dataset.student);
    });

    $('#class-stats').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-class-filter]');
      if (!btn) return;
      state.history.klass = btn.dataset.classFilter;
      loadHistory();
    });

    $('#date-list').addEventListener('click', (e) => {
      const btn = e.target.closest('.date-item');
      if (!btn) return;
      state.history.period = 'day';
      state.history.date = btn.dataset.date;
      $$('.seg[data-period]').forEach((b) => b.classList.toggle('is-active', b.dataset.period === 'day'));
      $('#history-date').hidden = false;
      $('#history-month').hidden = true;
      $('#history-range').hidden = true;
      $('#history-date').value = btn.dataset.date;
      loadHistory();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    $('#btn-download').addEventListener('click', downloadCsv);
    $('#btn-share').addEventListener('click', shareCsv);
    $('#btn-mail').addEventListener('click', mailCsv);

    // окно PIN: кнопки и физическая клавиатура
    $('#pin-pad').addEventListener('click', (e) => {
      const btn = e.target.closest('.pin-key');
      if (btn) pinPress(btn.dataset.pin);
    });
    document.addEventListener('keydown', (e) => {
      if ($('#pin-sheet').hidden || !pinResolver) return;
      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        pinPress(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        pinPress('back');
      } else if (e.key === 'Escape') {
        closePin('');
      }
    });

    // настройки
    $('#open-settings').addEventListener('click', openSettings);
    if (nativePlatform === 'android') {
      $('#tablet-update-install').addEventListener('click', async () => {
        if (state.pending.length) {
          alert('Сначала дождитесь отправки всех отметок на сервер.');
          return;
        }
        const button = $('#tablet-update-install');
        button.disabled = true;
        try {
          const result = await plugin('TabletUpdate').install();
          if (result.permissionRequired) {
            $('#tablet-update-text').textContent = 'Разрешите установку, вернитесь и нажмите «Установить» снова';
            button.disabled = false;
          } else {
            $('#tablet-update-text').textContent = 'Обновление устанавливается…';
            setTimeout(checkTabletUpdate, 10000);
          }
        } catch (e) {
          if (e.message !== 'Отменено') alert(e.message || 'Не удалось установить обновление');
          button.disabled = false;
        }
      });
      document.addEventListener('visibilitychange', () => { if (!document.hidden) void checkTabletUpdate(); });
      window.addEventListener('resize', updateHeaderOffset);
      if (typeof ResizeObserver !== 'undefined') new ResizeObserver(updateHeaderOffset).observe($('.topbar'));
      setInterval(checkTabletConnection, 30000);
      setSync('syncing');
      setInterval(checkTabletUpdate, 6 * 60 * 60 * 1000);
      void checkTabletUpdate();
    }

    if (nativePlatform === 'android') {
      $('#kiosk-enable').addEventListener('click', async () => {
        try { await plugin('Kiosk').enable(); await updateKioskStatus(); }
        catch (e) { alert(e.message || 'Не удалось включить киоск'); }
      });
      $('#kiosk-exit').addEventListener('click', async () => {
        try { await plugin('Kiosk').exit(); await updateKioskStatus(); }
        catch (e) { if (e.message !== 'Отменено') alert(e.message || 'Не удалось выйти из киоска'); }
      });
    }

    $$('[data-close]').forEach((el) => el.addEventListener('click', closeSheets));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeSheets();
    });

    $('#save-settings').addEventListener('click', async () => {
      const btn = $('#save-settings');
      btn.disabled = true;
      try {
        const payload = {
          schoolName: $('#set-school-name').value.trim(),
          lessonStart: $('#set-lesson-start').value || null,
          lateAfterMin: $('#set-late-after').value === '' ? null : Number($('#set-late-after').value),
          editsAllowed: $('#set-edits-allowed').checked,
        };
        const saved = await api('/api/settings', { method: 'PUT', body: JSON.stringify(payload) });
        state.config = { ...(state.config || {}), ...saved, schoolName: saved.schoolName, editsAllowed: saved.editsAllowed };
        renderHeader();
        applyEditsPolicy();
        closeSheets();
        toast('Настройки сохранены');
        await loadToday();
      } catch (err) {
        if (!err.cancelled) toast(err.message || 'Не удалось сохранить', 'error');
      } finally {
        btn.disabled = false;
      }
    });

    // сеть / онлайн-статус
    window.addEventListener('online', async () => {
      state.online = true;
      setSync('syncing');
      await flushPending();
      await loadConfig();
      await loadToday();
      if (state.view === 'history') await loadHistory();
    });
    window.addEventListener('offline', () => {
      state.online = false;
      setSync('offline');
    });

    document.addEventListener('visibilitychange', async () => {
      if (document.visibilityState === 'visible') {
        await flushPending();
        if (state.view === 'mark') await loadToday();
      }
    });
  }

  function updateSubmitState() {
    $('#submit-btn').disabled = state.busy || !canSubmit();
  }

  /** Включает/выключает элементы правок согласно настройке школы. */
  function applyEditsPolicy() {
    const allowed = !state.config || state.config.editsAllowed !== false;
    document.body.classList.toggle('edits-disabled', !allowed);
    const hint = $('#edits-off-hint');
    if (hint) hint.hidden = allowed;
  }

  let updateCheckInProgress = false;
  async function checkTabletUpdate() {
    if (nativePlatform !== 'android' || updateCheckInProgress) return;
    updateCheckInProgress = true;
    try {
      const result = await plugin('TabletUpdate').check();
      const banner = $('#tablet-update');
      banner.hidden = !result.available;
      if (result.available) {
        $('#tablet-update-text').textContent = result.result || ('Доступно обновление ' + result.version);
        $('#tablet-update-install').disabled = !!result.installing;
        if (result.installing) setTimeout(checkTabletUpdate, 10000);
      }
    } catch { /* Нет сети или сервис временно недоступен — попробуем позже. */ }
    finally { updateCheckInProgress = false; }
  }

  async function updateKioskStatus() {
    if (nativePlatform !== 'android') return;
    const section = $('#kiosk-settings');
    section.hidden = false;
    try {
      const status = await plugin('Kiosk').status();
      $('#kiosk-status').textContent = !status.owner
        ? 'Киоск не настроен: требуется назначить приложение владельцем устройства. См. инструкцию для администратора.'
        : status.locked ? 'Киоск включён. Выход защищён PIN-кодом.'
        : 'Киоск приостановлен или не запустился. Нажмите «Включить киоск».';
      $('#kiosk-enable').hidden = !status.owner || status.locked;
      $('#kiosk-exit').hidden = !status.owner || !status.locked;
    } catch {
      $('#kiosk-status').textContent = 'Режим киоска недоступен в этой сборке.';
      $('#kiosk-enable').hidden = true;
      $('#kiosk-exit').hidden = true;
    }
  }

  async function openSettings() {
    const cfg = state.config || {};
    // Киоск должен быть доступен для выхода даже при недоступном сервере.
    $('#set-school-name').value = cfg.schoolName || '';
    $('#set-lesson-start').value = cfg.lessonStart || '';
    $('#set-late-after').value = cfg.lateAfterMin ?? '';
    $('#set-edits-allowed').checked = cfg.editsAllowed !== false;
    const url = DEFAULT_API_BASE || (isNative ? 'не задан в сборке' : location.origin);
    $('#about-block').innerHTML = `
      <dl>
        <dt>Версия</dt><dd>${VERSION}</dd>
        <dt>Платформа</dt><dd>${esc(nativePlatform)}</dd>
        <dt>Сервер</dt><dd>${esc(url)}</dd>
        <dt>Часовой пояс</dt><dd>${esc(cfg.timeZone || '—')}</dd>
        <dt>Не отправлено</dt><dd>${state.pending.length}</dd>
      </dl>`;
    openSheet('settings-sheet');
    // Обновление статуса киоска не ждёт сеть; настройки школы догружаются отдельно.
    void updateKioskStatus();
    try {
      const st = await api('/api/settings');
      // Не перезаписываем поля, если пользователь уже редактирует настройки.
      if ($('#settings-sheet').hidden || $('#settings-sheet').contains(document.activeElement)) return;
      $('#set-school-name').value = st.schoolName || '';
      $('#set-lesson-start').value = st.lessonStart || '';
      $('#set-late-after').value = st.lateAfterMin ?? '';
      $('#set-edits-allowed').checked = st.editsAllowed !== false;
      if (state.config) state.config.editsAllowed = st.editsAllowed;
    } catch { /* остаются локальные значения */ }
  }

  /**
   * Список классов школы: 1–10 — А, Б, В, Г; 11 — только А, Б, В.
   * Сгруппирован по параллелям, чтобы на телефоне и планшете было удобно выбирать.
   */
  // Смены: первая — до 12:00, вторая — после. Список классов приходит с сервера
  const SHIFT_FALLBACK = {
    1: [
      ['1', ['А', 'Б', 'В', 'Г']],
      ['4', ['А', 'Б', 'В', 'Г']],
      ['8', ['А', 'Б', 'В', 'Г']],
      ['9', ['А', 'Б', 'В', 'Г']],
      ['10', ['А', 'Б', 'В']],
      ['11', ['А', 'Б', 'В']],
    ],
    2: [
      ['2', ['А', 'Б', 'В']],
      ['3', ['А', 'Б', 'В']],
      ['5', ['А', 'Б', 'В', 'Г']],
      ['6', ['А', 'Б', 'В', 'Г', 'Д']],
      ['7', ['А', 'Б', 'В', 'Г']],
    ],
  };

  let renderedShift = 0;

  function currentShift() {
    return state.config && state.config.shift ? Number(state.config.shift) : null;
  }

  /** Классы активной смены, сгруппированные по параллелям. */
  function shiftParallels() {
    const fromServer = state.config && state.config.shiftParallels;
    if (Array.isArray(fromServer) && fromServer.length) return fromServer;
    return SHIFT_FALLBACK[currentShift() === 2 ? 2 : 1].map(([num, letters]) => ({
      num: Number(num),
      classes: letters.map((l) => `${num}${l}`),
    }));
  }

  function renderClassChips() {
    const box = $('#class-chips');
    const rows = shiftParallels();
    box.innerHTML =
      '<span class="chips-label">Быстрый выбор класса:</span>' +
      rows
        .map(
          (row) =>
            `<div class="chip-row"><span class="chip-row-num">${row.num}</span>${row.classes
              .map((c) => `<button type="button" class="chip" data-cls="${c}">${c}</button>`)
              .join('')}</div>`,
        )
        .join('');
    renderShiftLine();
    syncClassChips();
  }

  /** Плашка «1 смена / 2 смена» с пояснением. */
  function renderShiftLine() {
    const shift = currentShift();
    const line = $('#shift-line');
    if (!line) return;
    if (!shift) {
      line.hidden = true;
      return;
    }
    line.hidden = false;
    const badge = $('#shift-badge');
    badge.textContent = shift === 1 ? '1 смена' : '2 смена';
    badge.className = 'shift-badge shift-' + shift;
    $('#shift-note').textContent =
      shift === 1
        ? 'до 12:00 — классы первой смены, затем вторая'
        : 'после 12:00 — классы второй смены';
    renderedShift = shift;
  }

  /** Класс входит в активную смену? */
  function classInShift(cls) {
    const value = String(cls || '').toUpperCase().replace(/\s|[-_.]/g, '');
    return shiftParallels().some((row) => row.classes.includes(value));
  }

  /** Проверка смены при вводе класса: подсвечиваем поле и подсказываем. */
  function validateShiftClass() {
    const value = ($('#class-input').value || '').toUpperCase().replace(/\s|[-_.]/g, '');
    if (!value) return true;
    const ok = classInShift(value);
    $('#class-input').classList.toggle('is-invalid', !ok);
    const hint = $('#class-hint');
    if (hint) {
      hint.hidden = ok;
      if (!ok) hint.textContent = currentShift() === 2 ? 'Сейчас вторая смена — этот класс из первой' : 'Сейчас первая смена — этот класс из второй';
    }
    return ok;
  }

  /** Подсветка чипа, совпадающего с введённым классом. */
  function syncClassChips() {
    const value = ($('#class-input').value || '').toUpperCase().replace(/\s|[-_.]/g, '');
    $$('#class-chips .chip').forEach((chip) => chip.classList.toggle('is-active', chip.dataset.cls === value));
  }

  // ---------------------------------------------------------------------
  // Запуск
  // ---------------------------------------------------------------------

  async function init(force = false) {
    const requested = new URLSearchParams(location.search).get('view');
    setView(requested === 'history' ? 'history' : 'mark');
    if (force) state.config = null;
    await loadConfig();
    const today = (state.config && state.config.today) || todayIso();
    state.history.date = today;
    state.history.month = today.slice(0, 7);
    $('#history-date').value = today;
    $('#history-month').value = today.slice(0, 7);
    await loadToday();
    await flushPending();
    renderClock();
    updateSubmitState();
    $('#version-label').textContent = 'v' + VERSION;
    if (!isNative && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  renderClassChips();
  bindEvents();
  init();

  setInterval(renderClock, 1000 * 15);
  renderClock();
})();
