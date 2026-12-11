/**
 * Lating Tracker — кабинет директора (.exe).
 *
 * Окно приложения открывает файлы из папки web/ (тот же интерфейс, что и на сервере),
 * поэтому стили и адрес сервера всегда совпадают с деплоем.
 */
const { app, BrowserWindow, shell, Menu, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const WEB_DIR = path.join(__dirname, 'web');
const START_PAGE = path.join(WEB_DIR, 'desktop.html');
const ICON = path.join(__dirname, 'build', 'icon.ico');

let mainWindow = null;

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

  mainWindow.loadFile(START_PAGE).catch((err) => {
    dialog.showErrorBox('Не удалось открыть интерфейс', String(err));
    app.quit();
  });

  // Ссылки на сайт открываются в браузере, а не внутри окна
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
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
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
