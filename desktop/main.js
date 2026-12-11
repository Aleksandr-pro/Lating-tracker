/**
 * Lating Tracker — кабинет директора (.exe).
 *
 * Окно приложения открывает файлы из папки web/ (тот же интерфейс, что и на сервере),
 * поэтому стили и адрес сервера всегда совпадают с деплоем.
 */
const { app, BrowserWindow, shell, Menu, dialog, protocol, net } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const WEB_DIR = path.join(__dirname, 'web');
const ICON = path.join(__dirname, 'build', 'icon.ico');

let mainWindow = null;

// Свой протокол вместо file://: у страницы появляется настоящий origin,
// поэтому работают localStorage (запоминание входа) и запросы к серверу.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

function registerAppProtocol() {
  protocol.handle('app', (request) => {
    const url = new URL(request.url);
    const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'desktop.html';
    const target = path.normalize(path.join(WEB_DIR, relative));
    // Выход за пределы папки web/ запрещён
    if (!target.startsWith(WEB_DIR)) {
      return new Response('Не найдено', { status: 404 });
    }
    return net.fetch(pathToFileURL(target).toString());
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#eef2f9',
    icon: fs.existsSync(ICON) ? ICON : undefined,
    title: 'Lating Tracker — кабинет директора',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  mainWindow.loadURL('app://lating/desktop.html').catch((err) => {
    dialog.showErrorBox('Не удалось открыть интерфейс', String(err));
    app.quit();
  });

  // Ссылки на сайт открываются в браузере, а не внутри окна
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('app://')) {
      event.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const template = [
  {
    label: 'Файл',
    submenu: [{ role: 'quit', label: 'Выход' }],
  },
  {
    label: 'Вид',
    submenu: [
      { role: 'reload', label: 'Обновить' },
      { role: 'togglefullscreen', label: 'Во весь экран' },
      { type: 'separator' },
      { role: 'resetZoom', label: 'Обычный масштаб' },
      { role: 'zoomIn', label: 'Крупнее' },
      { role: 'zoomOut', label: 'Мельче' },
      { type: 'separator' },
      { role: 'toggleDevTools', label: 'Инструменты разработчика' },
    ],
  },
];

if (process.platform === 'win32') {
  // Меню в стиле приложения Windows
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
} else {
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.setAppUserModelId('ru.lating.tracker');

app.whenReady().then(() => {
  registerAppProtocol();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
