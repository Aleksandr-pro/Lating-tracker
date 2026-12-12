/* global LATING_API_BASE, LATING_APP_VERSION */
/**
 * Кабинет директора (компьютерная версия).
 * Вход по логину и паролю, история за всё время, топ-10,
 * фильтр «параллель → буква», правка и удаление записей.
 */
(() => {
  'use strict';

  const API_BASE = window.LATING_API_BASE || '';
  const VERSION = window.LATING_APP_VERSION || '1.0.0';
  const TOKEN_KEY = 'lating.admin.token.v1';

  // Классы школы по сменам (как в мобильном приложении):
  //  1 смена — 1, 4, 8, 9, 10, 11;  2 смена — 2, 3, 5, 6, 7
  const SHIFT_ONE = {
    1: ['А', 'Б', 'В', 'Г'],
    4: ['А', 'Б', 'В', 'Г'],
    8: ['А', 'Б', 'В', 'Г'],
    9: ['А', 'Б', 'В', 'Г'],
    10: ['А', 'Б', 'В'],
    11: ['А', 'Б', 'В'],
  };
  const SHIFT_TWO = {
    2: ['А', 'Б', 'В'],
    3: ['А', 'Б', 'В'],
    5: ['А', 'Б', 'В', 'Г'],
    6: ['А', 'Б', 'В', 'Г', 'Д'],
    7: ['А', 'Б', 'В', 'Г'],
  };

  /** Параллели активной смены (по времени сервера). */
  function shiftMap() {
    return state.data && Number(state.data.shift) === 2 ? SHIFT_TWO : SHIFT_ONE;
  }

  /** Все известные классы: из базы + из справочника смен. */
  function knownClasses() {
    const fromDb = (state.data?.knownClasses || []).map((c) => String(c).toUpperCase());
    const fromShift = [];
    for (const [grade, letters] of Object.entries({ ...SHIFT_ONE, ...SHIFT_TWO })) {
      for (const letter of letters) fromShift.push(`${grade}${letter}`);
    }
    return [...new Set([...fromDb, ...fromShift])];
  }

  function lettersFor(grade) {
    if (!grade) return [];
    const inDb = knownClasses()
      .filter((c) => Number(String(c).replace(/\D/g, '')) === Number(grade))
      .map((c) => String(c).replace(/\d/g, ''));
    const letters = inDb.length ? inDb : shiftMap()[grade] || [];
    return [...new Set(letters)].sort((a, b) => a.localeCompare(b, 'ru'));
  }

  const state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    account: null,
    view: 'today',
    grade: null,
    letter: null,
    month: new Date().toISOString().slice(0, 7),
    q: '',
    data: null,
    editing: null,
    pin: '', // PIN живёт в памяти, на диск не пишется
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  // ---------------------------------------------------------------- утилиты

  function apiUrl(path) {
    if (API_BASE) return API_BASE + path;
    // В .exe интерфейс живёт на app://, поэтому без адреса сервера запрос невозможен
    const isHttp = location.protocol === 'http:' || location.protocol === 'https:';
    return isHttp ? path : '';
  }

  async function api(path, options = {}) {
    const url = apiUrl(path);
    if (!url) throw new Error('Адрес сервера не зашит в сборку');

    const send = async (pin) => {
      const headers = { ...(options.headers || {}) };
      if (state.token) headers.authorization = 'Bearer ' + state.token;
      if (pin) headers['x-admin-pin'] = pin;
      if (options.body && !headers['content-type']) headers['content-type'] = 'application/json';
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

    let { res, data } = await send(state.pin);

    // Сервер требует PIN — показываем окно и повторяем действие
    if (!res.ok && res.status === 401 && data && data.code === 'PIN_REQUIRED') {
      if (state.pin) state.pin = '';
      const pin = await askPin(data.error);
      if (!pin) {
        const err = new Error('Действие отменено: нужен PIN');
        err.cancelled = true;
        throw err;
      }
      state.pin = pin;
      ({ res, data } = await send(pin));
      if (!res.ok && res.status === 401 && data && data.code === 'PIN_REQUIRED') {
        state.pin = '';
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
      if (res.status === 401 && state.token && path !== '/api/auth/login') {
        logout(true);
      }
      throw err;
    }
    return data;
  }

  // ---------------------------------------------------------------- PIN

  let pinResolver = null;
  let pinValue = '';

  function askPin(hint) {
    return new Promise((resolve) => {
      pinResolver = resolve;
      pinValue = '';
      $('#pin-hint').textContent = hint || 'PIN нужен, чтобы изменять и удалять записи.';
      $('#pin-error').hidden = true;
      $('#pin-dots').classList.remove('is-error', 'is-shake');
      renderPinDots();
      $('#pin-modal').hidden = false;
    });
  }

  function renderPinDots() {
    $$('#pin-dots span').forEach((dot, i) => dot.classList.toggle('is-filled', i < pinValue.length));
  }

  function closePin(result) {
    const resolve = pinResolver;
    pinResolver = null;
    pinValue = '';
    $('#pin-modal').hidden = true;
    if (resolve) resolve(result);
  }

  function pinPress(key) {
    if (!pinResolver) return;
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
      const value = pinValue;
      const resolve = pinResolver;
      pinResolver = null;
      pinValue = '';
      $('#pin-modal').hidden = true;
      if (resolve) resolve(value);
    }
  }

  let toastTimer = 0;
  function toast(message, kind = '') {
    const el = $('#toast');
    el.textContent = message;
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 3200);
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  function initials(name) {
    return (name || '')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join('');
  }

  function fmtDate(iso) {
    const [y, m, d] = String(iso).slice(0, 10).split('-');
    return `${d}.${m}.${y}`;
  }

  function fmtTime(t) {
    return String(t || '').slice(0, 5);
  }

  function plural(n, one, few, many) {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
    return many;
  }

  // ---------------------------------------------------------------- вход

  function showAuth() {
    $('#auth-screen').hidden = false;
    $('#app').hidden = true;
  }

  function showApp() {
    $('#auth-screen').hidden = true;
    $('#app').hidden = false;
  }

  function setAuthError(id, message) {
    const el = $(id);
    el.textContent = message || '';
    el.hidden = !message;
  }

  async function loadAuthStatus() {
    try {
      const status = await api('/api/auth/status');
      $('#tab-register').hidden = !status.registrationOpen;
      $('#reg-hint').textContent = status.firstUser
        ? 'Вы первый — аккаунт директора создастся сразу.'
        : 'Новый аккаунт получит права завуча (просмотр и правки).';
      if (status.firstUser) selectAuthTab('register');
    } catch (err) {
      setAuthError('#login-error', 'Сервер недоступен: ' + err.message);
    }
  }

  function selectAuthTab(which) {
    const isLogin = which === 'login';
    $('#tab-login').classList.toggle('is-active', isLogin);
    $('#tab-register').classList.toggle('is-active', !isLogin);
    $('#form-login').hidden = !isLogin;
    $('#form-register').hidden = isLogin;
  }

  async function afterLogin(payload) {
    state.token = payload.token;
    state.account = payload.account;
    localStorage.setItem(TOKEN_KEY, state.token);
    renderAccount();
    showApp();
    await loadSchoolName();
    await refresh();
  }

  function renderAccount() {
    const a = state.account || {};
    $('#me-name').textContent = a.name || a.login || '—';
    $('#me-role').textContent = a.role === 'director' ? 'директор' : 'завуч';
    $('#me-avatar').textContent = initials(a.name || a.login);
  }

  async function loadSchoolName() {
    try {
      const cfg = await api('/api/config');
      if (cfg.schoolName) {
        $('#side-school').textContent = cfg.schoolName;
        $('#auth-school').textContent = cfg.schoolName;
        document.title = cfg.schoolName + ' — кабинет директора';
      }
    } catch {
      /* не критично */
    }
  }

  function logout(silent = false) {
    const token = state.token;
    state.token = '';
    state.pin = '';
    state.account = null;
    localStorage.removeItem(TOKEN_KEY);
    if (token) {
      fetch(apiUrl('/api/auth/logout'), { method: 'POST', headers: { authorization: 'Bearer ' + token } }).catch(() => {});
    }
    if (!silent) toast('Вы вышли из аккаунта');
    showAuth();
    loadAuthStatus();
  }

  async function restoreSession() {
    if (!state.token) {
      showAuth();
      await loadAuthStatus();
      return;
    }
    try {
      const me = await api('/api/auth/me');
      state.account = me.account;
      renderAccount();
      showApp();
      await loadSchoolName();
      await refresh();
    } catch {
      state.token = '';
      localStorage.removeItem(TOKEN_KEY);
      showAuth();
      await loadAuthStatus();
    }
  }

  // ---------------------------------------------------------------- фильтры

  function renderGradeChips() {
    const withData = new Set((state.data?.classesWithData || []).map((c) => Number(String(c).replace(/\D/g, ''))));
    const parallels = Object.keys(shiftMap()).map(Number);
    $('#grade-chips').innerHTML =
      `<button class="chip ${state.grade ? '' : 'is-active'}" data-grade="">Все</button>` +
      parallels
        .map((n) => {
          const cls = `chip ${state.grade === n ? 'is-active' : ''} ${withData.has(n) ? 'has-data' : ''}`;
          return `<button class="${cls}" data-grade="${n}">${n}</button>`;
        })
        .join('');
  }

  function renderLetterChips() {
    const block = $('#letter-block');
    if (!state.grade) {
      block.hidden = true;
      return;
    }
    block.hidden = false;
    const letters = lettersFor(state.grade);
    const withData = new Set(
      (state.data?.classesWithData || []).filter((c) => Number(String(c).replace(/\D/g, '')) === state.grade),
    );
    $('#letter-chips').innerHTML =
      `<button class="chip ${state.letter ? '' : 'is-active'}" data-letter="">Все</button>` +
      letters
        .map((letter) => {
          const has = withData.has(`${state.grade}${letter}`);
          return `<button class="chip ${state.letter === letter ? 'is-active' : ''} ${has ? 'has-data' : ''}" data-letter="${letter}">${letter}</button>`;
        })
        .join('');
  }

  function resetFilters() {
    state.grade = null;
    state.letter = null;
    state.q = '';
    $('#search-input').value = '';
    renderFilters();
  }

  function renderFilters() {
    renderGradeChips();
    renderLetterChips();
    const active = Boolean(state.grade || state.letter || state.q);
    $('#reset-filters').hidden = !active;
    $('#month-block').hidden = state.view !== 'month';
  }

  // ---------------------------------------------------------------- данные

  function query() {
    const params = new URLSearchParams();
    params.set('view', state.view === 'month' ? 'month' : state.view === 'today' ? 'today' : 'all');
    if (state.view === 'month') params.set('month', state.month);
    if (state.grade) params.set('grade', String(state.grade));
    if (state.letter) params.set('letter', state.letter);
    if (state.q) params.set('q', state.q);
    return params.toString();
  }

  async function refresh() {
    const btn = $('#refresh-btn');
    btn.disabled = true;
    try {
      state.data = await api('/api/admin/history?' + query());
      render();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  const VIEW_TITLES = {
    today: 'Сегодня',
    all: 'Вся история',
    month: 'По месяцам',
    deleted: 'Удалённые записи',
  };

  function render() {
    const d = state.data;
    if (!d) return;

    $('#view-title').textContent = VIEW_TITLES[state.view] || 'Опоздавшие';
    $('#table-title').textContent = state.view === 'deleted' ? 'Удалённые записи' : 'Опоздавшие';

    const gradeText = state.grade ? ` · ${state.grade}${state.letter || ''} класс` : '';
    $('#view-subtitle').textContent = d.label + gradeText + (state.q ? ` · поиск: ${state.q}` : '');

    const rows = state.view === 'deleted' ? d.deleted : d.rows;
    $('#row-count').textContent = String(rows.length);

    renderMetrics(d, rows);
    renderTable(rows);
    renderTop(d.summary.topStudents || []);
    renderAudit(d.audit || []);
    renderFilters();
  }

  function renderMetrics(d, rows) {
    $('#m-total').textContent = String(d.summary.total);
    $('#m-students').textContent = String(d.summary.students);
    $('#m-classes').textContent = String(d.summary.byClass.length);
    $('#m-deleted').textContent = String((d.deleted || []).length);

    const withLate = rows.filter((r) => typeof r.lateMinutes === 'number' && r.lateMinutes > 0);
    if (withLate.length) {
      const avg = Math.round(withLate.reduce((sum, r) => sum + r.lateMinutes, 0) / withLate.length);
      $('#m-avg').textContent = `+${avg} мин`;
    } else {
      const times = rows.map((r) => fmtTime(r.time)).filter(Boolean).sort();
      const middle = times.length ? times[Math.floor(times.length / 2)] : '';
      $('#m-avg').textContent = middle || '—';
    }
  }

  function renderTable(rows) {
    const tbody = $('#rows-table tbody');
    const isDeleted = state.view === 'deleted';
    tbody.innerHTML = rows
      .map(
        (r, i) => `
      <tr data-id="${r.id}">
        <td class="num">${i + 1}</td>
        <td>${esc(r.name)}</td>
        <td><span class="badge">${esc(r.class)}</span></td>
        <td>${fmtDate(r.date)}</td>
        <td class="time">${fmtTime(r.time)}</td>
        <td class="num">${typeof r.lateMinutes === 'number' && r.lateMinutes > 0 ? '+' + r.lateMinutes : '—'}</td>
        <td class="actions-col">
          <div class="row-actions">
            <button class="row-btn" data-edit="${r.id}" title="Изменить запись" aria-label="Изменить">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>
            </button>
            ${
              isDeleted
                ? `<button class="row-btn restore" data-restore="${r.id}">Вернуть</button>`
                : `<button class="row-btn danger" data-delete="${r.id}" title="Удалить запись" aria-label="Удалить">
                     <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>
                   </button>`
            }
          </div>
        </td>
      </tr>`,
      )
      .join('');

    $('#rows-table').hidden = rows.length === 0;
    $('#rows-empty').hidden = rows.length > 0;
    if (!rows.length) {
      $('#empty-title').textContent = isDeleted ? 'Удалённых записей нет' : 'За этот период опоздавших нет';
      $('#empty-hint').textContent = isDeleted
        ? 'Удалённые записи появятся здесь — их можно вернуть'
        : 'Измените фильтры или переключите период';
    }
  }

  function renderTop(items) {
    const list = $('#top-list');
    list.innerHTML = items
      .slice(0, 10)
      .map(
        (s, i) => `
      <li class="top-item">
        <span class="top-rank">${i + 1}</span>
        <span class="top-main">
          <span class="top-name">${esc(s.name)}</span>
          <span class="top-meta">${esc(s.class)} · последний ${fmtDate(s.lastDate)}${typeof s.avgLateMinutes === 'number' ? ` · в среднем +${s.avgLateMinutes} мин` : ''}</span>
        </span>
        <span class="top-count">${s.count}</span>
      </li>`,
      )
      .join('');
    $('#top-empty').hidden = items.length > 0;
  }

  const ACTION_LABELS = {
    register: 'Регистрация',
    login: 'Вход',
    'checkin.update': 'Изменена запись',
    'checkin.delete': 'Удалена запись',
    'checkin.restore': 'Восстановлена запись',
    'student.update': 'Изменены данные ученика',
  };

  function renderAudit(items) {
    const box = $('#audit-list');
    if (!items.length) {
      box.innerHTML = '<p class="hint">Пока пусто</p>';
      return;
    }
    box.innerHTML = items
      .slice(0, 40)
      .map((a) => {
        const when = new Date(a.createdAt);
        const time = when.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
        return `<div class="audit-item"><b>${esc(ACTION_LABELS[a.action] || a.action)}</b><small>${esc(a.accountName || '—')} · ${time}</small></div>`;
      })
      .join('');
  }

  // ---------------------------------------------------------------- правка

  function openEdit(id) {
    const rows = (state.view === 'deleted' ? state.data.deleted : state.data.rows) || [];
    const row = rows.find((r) => String(r.id) === String(id));
    if (!row) return;
    state.editing = row;

    $('#edit-name').value = row.name;
    const grade = Number(String(row.class).replace(/\D/g, '')) || 1;
    const letter = String(row.class).replace(/\d/g, '') || 'А';
    const parallels = Object.keys(shiftMap()).map(Number);
    // класс записи может быть из другой смены — добавляем его параллель
    if (!parallels.includes(grade)) parallels.push(grade);
    parallels.sort((a, b) => a - b);
    $('#edit-grade').innerHTML = parallels.map((n) => `<option value="${n}">${n}</option>`).join('');
    $('#edit-grade').value = String(grade);
    renderEditLetters(grade, letter);
    $('#edit-date').value = row.date;
    $('#edit-time').value = fmtTime(row.time);
    setAuthError('#edit-error', '');
    $('#edit-modal').hidden = false;
    $('#edit-name').focus();
  }

  function renderEditLetters(grade, selected) {
    const letters = lettersFor(grade);
    $('#edit-letter').innerHTML = letters.map((l) => `<option value="${l}">${l}</option>`).join('');
    $('#edit-letter').value = letters.includes(selected) ? selected : letters[0];
  }

  function closeEdit() {
    $('#edit-modal').hidden = true;
    state.editing = null;
  }

  async function saveEdit(event) {
    event.preventDefault();
    const row = state.editing;
    if (!row) return;
    const name = $('#edit-name').value.trim();
    const cls = `${$('#edit-grade').value}${$('#edit-letter').value}`;
    const date = $('#edit-date').value;
    const time = $('#edit-time').value;
    if (!name || !date || !time) {
      setAuthError('#edit-error', 'Заполните ФИО, дату и время');
      return;
    }
    const btn = $('#edit-save');
    btn.disabled = true;
    try {
      if (name !== row.name) {
        await api(`/api/admin/students/${row.studentId}`, { method: 'PATCH', body: JSON.stringify({ name }) });
      }
      await api(`/api/admin/checkins/${row.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ date, time, class: cls }),
      });
      closeEdit();
      toast('Запись обновлена', 'success');
      await refresh();
    } catch (err) {
      if (!err.cancelled) setAuthError('#edit-error', err.message);
    } finally {
      btn.disabled = false;
    }
  }

  async function deleteRow(id) {
    if (!confirm('Удалить эту запись? Она переместится в «Удалённые» — её можно вернуть.')) return;
    try {
      await api(`/api/admin/checkins/${id}`, { method: 'DELETE', body: JSON.stringify({ reason: 'удалено директором' }) });
      toast('Запись удалена', 'success');
      await refresh();
    } catch (err) {
      if (!err.cancelled) toast(err.message, 'error');
    }
  }

  async function restoreRow(id) {
    try {
      await api(`/api/admin/checkins/${id}/restore`, { method: 'POST' });
      toast('Запись восстановлена', 'success');
      await refresh();
    } catch (err) {
      if (!err.cancelled) toast(err.message, 'error');
    }
  }

  async function exportCsv() {
    const d = state.data;
    if (!d) return;
    const rows = state.view === 'deleted' ? d.deleted : d.rows;
    if (!rows.length) {
      toast('Нет данных для выгрузки', 'error');
      return;
    }
    try {
      const url = apiUrl('/api/report?' + new URLSearchParams({
        from: d.from,
        to: d.to,
        format: 'csv',
        ...(d.class ? { class: d.class } : {}),
        token: state.token,
      }).toString());
      const res = await fetch(url);
      if (!res.ok) throw new Error('Не удалось сформировать файл');
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `опоздания-${d.from}-${d.to}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      toast('Файл сохранён');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ---------------------------------------------------------------- события

  function bind() {
    $('#tab-login').addEventListener('click', () => selectAuthTab('login'));
    $('#tab-register').addEventListener('click', () => selectAuthTab('register'));

    $('#form-login').addEventListener('submit', async (e) => {
      e.preventDefault();
      setAuthError('#login-error', '');
      const btn = $('#login-submit');
      btn.disabled = true;
      try {
        const payload = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ login: $('#login-login').value, password: $('#login-password').value }),
        });
        await afterLogin(payload);
      } catch (err) {
        setAuthError('#login-error', err.message);
      } finally {
        btn.disabled = false;
      }
    });

    $('#form-register').addEventListener('submit', async (e) => {
      e.preventDefault();
      setAuthError('#reg-error', '');
      const password = $('#reg-password').value;
      if (password !== $('#reg-password2').value) {
        setAuthError('#reg-error', 'Пароли не совпадают');
        return;
      }
      const btn = $('#reg-submit');
      btn.disabled = true;
      try {
        const payload = await api('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({ name: $('#reg-name').value, login: $('#reg-login').value, password }),
        });
        await afterLogin(payload);
        toast(payload.account.role === 'director' ? 'Аккаунт директора создан' : 'Аккаунт создан', 'success');
      } catch (err) {
        setAuthError('#reg-error', err.message);
      } finally {
        btn.disabled = false;
      }
    });

    $('#logout-btn').addEventListener('click', () => logout());

    $$('.side-link').forEach((link) =>
      link.addEventListener('click', async () => {
        state.view = link.dataset.view;
        $$('.side-link').forEach((l) => l.classList.toggle('is-active', l === link));
        await refresh();
      }),
    );

    $('#grade-chips').addEventListener('click', async (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      const value = chip.dataset.grade;
      state.grade = value ? Number(value) : null;
      // Буква из другого класса больше не актуальна
      if (state.letter && !lettersFor(state.grade).includes(state.letter)) state.letter = null;
      renderFilters();
      await refresh();
    });

    $('#letter-chips').addEventListener('click', async (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      state.letter = chip.dataset.letter || null;
      renderFilters();
      await refresh();
    });

    let searchTimer = 0;
    $('#search-input').addEventListener('input', (e) => {
      state.q = e.target.value.trim();
      clearTimeout(searchTimer);
      searchTimer = setTimeout(refresh, 350);
    });

    $('#month-input').addEventListener('change', async (e) => {
      state.month = e.target.value || state.month;
      await refresh();
    });

    $('#reset-filters').addEventListener('click', async () => {
      resetFilters();
      await refresh();
    });

    $('#refresh-btn').addEventListener('click', refresh);
    $('#export-btn').addEventListener('click', exportCsv);

    $('#rows-table').addEventListener('click', (e) => {
      const edit = e.target.closest('[data-edit]');
      if (edit) return openEdit(edit.dataset.edit);
      const del = e.target.closest('[data-delete]');
      if (del) return deleteRow(del.dataset.delete);
      const restore = e.target.closest('[data-restore]');
      if (restore) return restoreRow(restore.dataset.restore);
    });

    $('#edit-form').addEventListener('submit', saveEdit);
    $('#edit-delete').addEventListener('click', async () => {
      const row = state.editing;
      if (!row) return;
      closeEdit();
      await deleteRow(row.id);
    });
    $('#edit-grade').addEventListener('change', (e) => {
      renderEditLetters(Number(e.target.value), $('#edit-letter').value);
    });
    $$('#edit-modal [data-close]').forEach((el) => el.addEventListener('click', closeEdit));

    // PIN: кнопки, физическая клавиатура и закрытие = отмена
    $('#pin-pad').addEventListener('click', (e) => {
      const btn = e.target.closest('.pin-key');
      if (btn) pinPress(btn.dataset.pin);
    });
    $$('#pin-modal [data-pin-close]').forEach((el) => el.addEventListener('click', () => closePin('')));
    document.addEventListener('keydown', (e) => {
      if (!$('#pin-modal').hidden && pinResolver) {
        if (/^\d$/.test(e.key)) {
          e.preventDefault();
          pinPress(e.key);
        } else if (e.key === 'Backspace') {
          e.preventDefault();
          pinPress('back');
        } else if (e.key === 'Escape') {
          closePin('');
        }
        return;
      }
      if (e.key === 'Escape' && !$('#edit-modal').hidden) closeEdit();
    });
  }

  // ---------------------------------------------------------------- запуск

  $('#auth-version').textContent = 'v' + VERSION;
  $('#month-input').value = state.month;
  bind();
  restoreSession();
})();
