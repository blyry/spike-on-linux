const { app, BrowserWindow, dialog, Menu, session, shell } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startHost } = require('./host.cjs');
const { available, importedPlatform, importPlatform, version } = require('./import.cjs');
const { Projects, replaceFile } = require('./projects.cjs');
const { UsbHubs } = require('./usb.cjs');

app.setName('SPIKE Prime');

let window;
let host;

async function preparePlatform(userData) {
  const imported = importedPlatform(userData);
  if (await available(imported)) return imported;
  const argument = process.argv.find((value) => value.startsWith('--import-dmg='));
  if (argument) return importPlatform(userData, argument.slice('--import-dmg='.length));
  for (;;) {
    const choice = await dialog.showMessageBox({
      title: 'Set up SPIKE on Linux',
      message: 'Get LEGO Education SPIKE 3.6.1 for macOS',
      detail: 'Choose the original DMG or download it from LEGO (966 MB). The editor and lessons will be available offline after import.',
      buttons: ['Choose DMG…', 'Download from LEGO', 'Quit'],
      defaultId: 0,
      cancelId: 2,
    });
    if (choice.response === 2) return;
    let file;
    if (choice.response === 0) {
      const chosen = await dialog.showOpenDialog({
        title: 'Choose the LEGO SPIKE 3.6.1 installer',
        properties: ['openFile'],
        filters: [{ name: 'macOS disk images', extensions: ['dmg'] }],
      });
      if (chosen.canceled) continue;
      [file] = chosen.filePaths;
    }
    try {
      window.show();
      await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
        '<!doctype html><meta charset="utf-8"><title>Setting up SPIKE</title>'
        + '<body style="font:18px system-ui;margin:3rem"><h1>Setting up SPIKE</h1><p>Preparing the editor and lessons. This can take several minutes.</p>',
      ));
      return await importPlatform(userData, file, (stage, progress) => {
        if (window.isDestroyed()) return;
        window.setTitle(stage);
        window.setProgressBar(progress ?? 2);
      });
    } catch (error) {
      await dialog.showMessageBox({ type: 'error', title: 'SPIKE setup failed', message: error.message });
    } finally {
      if (!window.isDestroyed()) {
        window.setProgressBar(-1);
        window.hide();
      }
    }
  }
}

async function external({ url, link }) {
  const target = new URL(url || link);
  if (['http:', 'https:'].includes(target.protocol)) await shell.openExternal(target.href);
  return {};
}

function hostMethods(settingsFile, projects, hubs, initialSettings) {
  let settings = initialSettings;
  let settingsWrite = Promise.resolve();
  const empty = () => ({});
  const methods = new Map([
    ['/configuration/request', (_params, notify) => {
      notify('configuration', {
        configuration: {
          host: {
            currentLanguage: settings['ui.language']?.value || 'en-US',
            deviceModelDescription: os.arch(),
            deviceType: 'desktop',
            hasUSB: true,
            hasBluetooth: false,
            hasGrantedBluetooth: false,
            hostVersion: version,
            operatingSystemDescription: 'Linux',
            platform: 'macos',
            region: 'US',
            projectFolderPath: projects.folder,
            supportsReleaseChannels: false,
          },
          userSettings: settings,
        },
      });
      return {};
    }],
    ['/settings/save', async ({ settings: values }) => {
      settings = { ...settings, ...values };
      const snapshot = JSON.stringify(settings);
      settingsWrite = settingsWrite.catch(() => {}).then(() => replaceFile(settingsFile, snapshot));
      await settingsWrite;
      return {};
    }],
    ['/content/openlink', external],
    ['/projects/initialprojects', () => ({ projectIds: [] })],
    ['/projects/list', () => projects.list()],
    ['/projects/delete', (data) => projects.delete(data)],
    ['/projects/saveAs', (data) => projects.saveAs(data)],
    ['/projects/share', async (data) => {
      await projects.share(data);
      return {};
    }],
    ['/projects/showOpenDialog', () => projects.showOpenDialog()],
    ['/hub/connections', () => hubs.connections()],
    ['/hub/startscan', (data) => hubs.startscan(data)],
    ['/hub/stopscan', (data) => hubs.stopscan(data)],
    ['/hub/connect', (data) => hubs.connect(data)],
    ['/hub/disconnect', (data) => hubs.disconnect(data)],
    ['/hub/send', (data) => hubs.send(data)],
    ['/audio/checkrecordingpermission', () => ({ granted: false })],
  ]);
  const acknowledgements = [
    '/ping', '/navigation/request', '/content/cleantemp', '/content/deleteresources',
    '/content/writeresource', '/hub/updatingFirmware', '/hub/connections/validate',
    '/menu/enableInitialItems', '/menu/showProjectItems', '/menu/hideProjectItems',
    '/python/enablepythonkeyboard', '/python/disablepythonkeyboard',
  ];
  for (const route of acknowledgements) methods.set(route, empty);
  return methods;
}

function desktopMenu(projects) {
  const editorCommand = (item) => () => host.notify('menu', { item });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'File',
      submenu: [
        { label: 'New Project', accelerator: 'Ctrl+N', click: editorCommand('newProject') },
        { label: 'Open Project…', accelerator: 'Ctrl+O', click: () => {
          projects.showOpenDialog().catch((error) => dialog.showErrorBox('Could not open project', error.message));
        } },
        { label: 'Save As…', accelerator: 'Ctrl+Shift+S', click: editorCommand('saveAs') },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
  ]));
}

async function start() {
  const userData = app.getPath('userData');
  const editorSession = session.fromPartition('spike-editor');
  window = new BrowserWindow({
    title: 'SPIKE on Linux',
    width: 1360,
    height: 900,
    show: false,
    webPreferences: { session: editorSession, sandbox: true, contextIsolation: true },
  });
  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!host || !url.startsWith(host.origin + '/')) event.preventDefault();
  });
  const platform = await preparePlatform(userData);
  if (!platform) return app.quit();

  const folder = path.join(userData, 'projects');
  const settingsFile = path.join(userData, 'settings.json');
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  const settings = await fs.readFile(settingsFile, 'utf8').then(JSON.parse).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return {};
  });
  const notify = (event, value) => host?.notify(event, value);
  const projects = new Projects(folder, dialog, notify);
  const hubs = new UsbHubs(notify);
  const methods = hostMethods(settingsFile, projects, hubs, settings);
  host = await startHost({ platform, projects, dialog, methods });

  const allowed = [host.origin + '/', host.wsUrl];
  const filter = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] };
  editorSession.webRequest.onBeforeRequest(filter, ({ url }, callback) => {
    callback({ cancel: !allowed.some((prefix) => url.startsWith(prefix)) });
  });
  editorSession.webRequest.onBeforeSendHeaders(filter, ({ url, requestHeaders }, callback) => {
    callback({ requestHeaders: allowed.some((prefix) => url.startsWith(prefix))
      ? { ...requestHeaders, ...host.headers } : requestHeaders });
  });
  editorSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

  const query = new URLSearchParams({
    webUrl: host.origin,
    wsUrl: host.wsUrl,
    appId: 'spike',
    fullVersion: version,
    sentryEnabled: '0',
  });
  desktopMenu(projects);
  window.setMenu(Menu.getApplicationMenu());
  await window.loadURL(host.origin + '/prime/lobby/?' + query);
  window.show();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => window?.focus());
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => host?.close());
  app.whenReady().then(start).catch((error) => {
    console.error(error);
    dialog.showErrorBox('SPIKE on Linux', error.message);
    app.exit(1);
  });
}
