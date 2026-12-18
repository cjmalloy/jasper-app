import * as crypto from 'crypto';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  MenuItemConstructorOptions,
  nativeImage,
  Notification,
  screen,
  session,
  shell,
  systemPreferences,
  Tray
} from 'electron';
import contextMenu from 'electron-context-menu';
import log from 'electron-log';
import pkg from 'electron-updater';
const { autoUpdater } = pkg;
import * as fs from 'fs';
import { EventEmitter } from 'events';
import { execFile } from 'child_process';
import { spawn as ptySpawn } from '@lydell/node-pty';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { dirname } from 'path';
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Only one instance may run docker compose; exit before 'before-quit' can run `docker compose down`
const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) app.exit(0);

if (process.platform !== 'win32') {
  process.env.PATH = process.env.PATH + ':/usr/local/bin';
}

contextMenu({
  showSaveImageAs: true,
  showInspectElement: true,
});

const serverConfig = path.join(__dirname, 'docker-compose.yaml');
const settingsPath = path.join(app.getPath('userData'), 'settings.json');
type ImageTags = {
  server: string[];
  client: string[];
  database: string[];
  ssh: string[];
};

const defaultDatabaseVersion = '19';

/**
 * Major version of a Postgres image tag, like 18 for '18', '18.1' or '18-alpine'.
 * Tags without one (like 'latest') return null.
 */
function postgresMajor(version: unknown): number | null {
  const match = /^(\d+)(?:[.-]|$)/.exec(String(version ?? '').trim());
  return match ? Number(match[1]) : null;
}

/**
 * Each major version gets its own folder, <dataDir>/<major>. Postgres 18+ images keep data in
 * /var/lib/postgresql/<major>/docker and exit if they can see another major version's data.
 * Older images keep data in /var/lib/postgresql/data, without a version number.
 */
function databaseVolume() {
  const major = postgresMajor(data.databaseVersion) ?? Number(defaultDatabaseVersion);
  if (!data.dataDir) return { dir: '', mount: '' };
  const directoryVersion = major < 10
    ? /^(\d+\.\d+)(?:[.-]|$)/.exec(String(data.databaseVersion).trim())?.[1] ?? String(major)
    : String(major);
  const dir = path.join(data.dataDir, directoryVersion);
  if (major < 18) return { dir, mount: '/var/lib/postgresql/data' };
  return { dir, mount: `/var/lib/postgresql/${major}` };
}

/**
 * The data folder depends on the major version, so tags without one (like 'latest')
 * are pinned to a number. 18 is used if it has data, since 'latest' was 18 before 19 was
 * released, and 19 couldn't start next to 18's data.
 */
function pinDatabaseVersion() {
  if (postgresMajor(data.databaseVersion) !== null) return;
  const pinned = data.dataDir && fs.existsSync(path.join(data.dataDir, '18')) ? '18' : defaultDatabaseVersion;
  console.log(`Pinning Postgres version '${data.databaseVersion}' to ${pinned}`);
  data.databaseVersion = pinned;
  writeData();
}

let data: any = {};
// Matches the jasper-ui default
const defaultAllowedSchemes = 'http:, https:, ftp:, tel:, mailto:, magnet:';

try {
  data = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
} catch(e) {
  data = {
    // Detected from the OS once the app is ready
    locale: '',
    autoUpdate: true,
    serverVersion: 'v1.5',
    pullServer: true,
    serverProfiles: 'prod,jwt,storage,scripts,proxy,file-cache',
    serverDefaultRole: 'ROLE_ANONYMOUS',
    serverRam: '1g',
    clientVersion: 'v1.5',
    pullClient: true,
    clientPort: '8082',
    clientTitle: 'Jasper',
    allowedSchemes: defaultAllowedSchemes,
    databaseVersion: defaultDatabaseVersion,
    pullDatabase: true,
    dataDir: path.join(app.getPath('userData'), 'data'),
    storageDir: path.join(app.getPath('userData'), 'storage'),
    sshVersion: 'v1.3',
    pullSsh: true,
    sshPort: '8022',
    cfToken: '',
    ngrokUrl: '',
    ngrokToken: '',
    showLogsOnStart: false,
    logServices: ['web'],
  };
}

// Chromium formats built-in controls (such as date inputs) in the app locale, which must be set before ready.
// A language change applies after restart. Until a language is chosen, the OS locale is used.
if (data.locale) app.commandLine.appendSwitch('lang', supportedLocale(data.locale) === 'ja' ? 'ja' : 'en-US');

// Main process translations, keyed by the English text. Renderer translations are in i18n.js
const translations: Record<string, Record<string, string>> = {
  ja: {
    'Show Window': 'ウィンドウを表示',
    'Show Logs': 'ログを表示',
    'Show Backups': 'バックアップを表示',
    'Settings': '設定',
    'Check for Updates': '更新を確認',
    'Quit': '終了',
    'Shutting down...': 'シャットダウン中...',
    'Force Quit': '強制終了',
    'Update to v': 'アップデート v',
    'Docker Compose Missing': 'Docker Compose が見つかりません',
    'This application requires Docker Compose to be installed.': 'このアプリケーションには Docker Compose のインストールが必要です。',
    'Download it at': 'ダウンロード:',
    'Docker Not Running': 'Docker が起動していません',
    'This application requires Docker to be running.': 'このアプリケーションには Docker の起動が必要です。',
    'Start Docker and try again.': 'Docker を起動してから、もう一度お試しください。',
    'Jasper Update Available': 'Jasper のアップデートがあります',
    'Downloading latest Jasper update...': '最新の Jasper アップデートをダウンロードしています...',
    'File saved': 'ファイルを保存しました',
    'Click to open': 'クリックして開く',
    'Unable to open file': 'ファイルを開けません',
    'Unsupported Postgres Version': 'サポートされていない Postgres バージョン',
    'Postgres keeps the data for each major version in its own folder, so the version must start with a number, like 19, 18.1 or 18-alpine.':
      'Postgres はメジャーバージョンごとに別のフォルダーにデータを保存するため、バージョンは 19、18.1、18-alpine のように数字で始まる必要があります。',
    'Unsupported version:': 'サポートされていないバージョン:',
    'Edit': '編集',
    'Undo': '元に戻す',
    'Redo': 'やり直す',
    'Cut': '切り取り',
    'Copy': 'コピー',
    'Paste': '貼り付け',
    'Paste and Match Style': 'ペーストしてスタイルを合わせる',
    'Delete': '削除',
    'Select All': 'すべてを選択',
    'View': '表示',
    'Reload': '再読み込み',
    'Force Reload': '強制再読み込み',
    'Toggle Developer Tools': '開発者ツールの切り替え',
    'Actual Size': '実際のサイズ',
    'Zoom In': '拡大',
    'Zoom Out': '縮小',
    'Toggle Full Screen': 'フルスクリーンの切り替え',
    'Window': 'ウィンドウ',
    'Minimize': '最小化',
    'Zoom': 'ズーム',
    'Bring All to Front': 'すべてを手前に移動',
    'Close': '閉じる',
    'About Jasper': 'Jasper について',
    'Services': 'サービス',
    'Hide Jasper': 'Jasper を非表示',
    'Hide Others': 'ほかを非表示',
    'Show All': 'すべてを表示',
  },
};

function supportedLocale(locale: unknown) {
  return String(locale ?? '').toLowerCase().startsWith('ja') ? 'ja' : 'en';
}

function t(text: string) {
  return translations[supportedLocale(data.locale)]?.[text] ?? text;
}

function contextMenuTemplate(): MenuItemConstructorOptions[] {
  return [
    {label: t('Show Window'), click: () => createMainWindow(false)},
    {label: t('Show Logs'), click: () => createLogsWindow()},
    {label: t('Show Backups'), click: () => shell.openPath(path.join(data.storageDir, 'default/backups'))},
    {label: t('Settings'), click: () => createSettingsWindow()},
    {label: t('Check for Updates'), click: () => checkUpdates()},
    {label: t('Quit'), click: () => shutdown()}
  ];
}

function writeData() {
  fs.writeFileSync(settingsPath, JSON.stringify(data, null, 2));
}

function getEntry() {
  return `http://localhost:${data.clientPort}`;
}

function getServerHealthCheck() {
  return getEntry() + '/api/v1/user/whoami';
}

/**
 * Send the server key from the Jasper window only. Anything else, like a browser tab, is anonymous.
 * The filter omits the port so the hook still applies if the client port changes.
 */
function registerKeyHook() {
  const urls = ['http://localhost/*', 'http://127.0.0.1/*', 'ws://localhost/*', 'ws://127.0.0.1/*'];
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls }, (details, callback) => {
    if (new URL(details.url).port !== String(data.clientPort)) return callback({});
    const requestHeaders = Object.fromEntries(Object.entries(details.requestHeaders)
      .filter(([name]) => name.toLowerCase() !== 'x-jasper-key'));
    if (key && win && !win.isDestroyed() && details.webContentsId === win.webContents.id) {
      requestHeaders['X-Jasper-Key'] = key;
    }
    callback({ requestHeaders });
  });
}

function notify(command: string) {
  return dc(command).once('close', () => {
    if (settings && !settings.isDestroyed()) {
      settings.webContents.send('finished', command);
    }
  });
}

const maxLogBuffer = 512 * 1024;
let logBuffer = '';
const logSubscribers = new WeakSet();
const logUnsubscribeHooked = new WeakSet();
const livePtys = new Set<{ resize: (cols: number, rows: number) => void }>();
type PtySize = { cols: number, rows: number };
let ptySize: PtySize = { cols: 120, rows: 30 };
let winPtySize: PtySize | null = null;
let logsPtySize: PtySize | null = null;
function logsVisible() {
  // Closing the logs window only hides it, so it must be visible to own the pty size
  return !!logs && !logs.isDestroyed() && logs.isVisible();
}
/**
 * Every visible terminal shares one pty, so use the smallest size. Output wider than a
 * terminal would wrap, and progress redraws (which move the cursor up by line count)
 * would then scroll instead of rewriting in place.
 */
function updatePtySize() {
  const sizes = [
    ...logsVisible() && logsPtySize ? [logsPtySize] : [],
    ...isLoadingPage() && win.isVisible() && winPtySize ? [winPtySize] : [],
  ];
  if (!sizes.length) return;
  resizePtys({
    cols: Math.min(...sizes.map(s => s.cols)),
    rows: Math.min(...sizes.map(s => s.rows)),
  });
}
function resizePtys(size: PtySize | null) {
  if (!size?.cols || !size?.rows) return;
  if (size.cols === ptySize.cols && size.rows === ptySize.rows) return;
  ptySize = { cols: size.cols, rows: size.rows };
  for (const pty of livePtys) {
    try {
      pty.resize(ptySize.cols, ptySize.rows);
    } catch (err) {
      console.log('Failed to resize pty: ' + err);
    }
  }
}
function sendLogs(data: string) {
  process.stdout.write(data);
  logBuffer = (logBuffer + data).slice(-maxLogBuffer);
  // Only send live logs to subscribers; the buffer is replayed on subscribe
  if (win && !win.isDestroyed() && logSubscribers.has(win.webContents)) {
    win.webContents.send('stream-logs', data);
  }
  if (logs && !logs.isDestroyed() && logSubscribers.has(logs.webContents)) {
    logs.webContents.send('stream-logs', data);
  }
}

/**
 * All compose processes share one terminal. Progress output is redrawn by moving the
 * cursor up, so output from another process (like the attached `up` log stream) must
 * not be written in between frames. The newest running process owns the terminal and
 * the others are buffered until it exits. Ownership only changes at line boundaries.
 */
type LogStream = { id: number, buf: string, esc: string, done: boolean };
const logStreams: LogStream[] = [];
let logStreamId = 0;
let lastWriter: LogStream | null = null;
let midLine = false;
const ansiEscapes = /\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07/g;
const partialEscape = /\x1b(?:\[[0-9;?]*|\][^\x07]*)?$/;
function emitLogs(stream: LogStream, chunk: string) {
  stream.buf = stream.buf.slice(chunk.length);
  lastWriter = stream;
  // Escape sequences may be split across chunks, so carry the incomplete tail over
  const plain = (stream.esc + chunk).replace(ansiEscapes, '');
  stream.esc = plain.match(partialEscape)?.[0] ?? '';
  const visible = plain.slice(0, plain.length - stream.esc.length);
  if (visible) midLine = !visible.endsWith('\n');
  sendLogs(chunk);
}
function pumpLogs() {
  while (true) {
    for (let i = logStreams.length - 1; i >= 0; i--) {
      if (logStreams[i].done && !logStreams[i].buf) logStreams.splice(i, 1);
    }
    if ((midLine || lastWriter?.esc) && lastWriter) {
      // Let the previous writer finish its line or escape sequence first
      const buf = lastWriter.buf;
      if (buf) {
        const i = buf.indexOf('\n');
        emitLogs(lastWriter, i < 0 ? buf : buf.slice(0, i + 1));
        continue;
      }
      if (!lastWriter.done) return;
      // Cancel the unfinished escape (CAN) and end the line before switching streams
      sendLogs((lastWriter.esc ? '\x18' : '') + (midLine ? '\r\n' : ''));
      midLine = false;
      lastWriter.esc = '';
    }
    const owner = logStreams[logStreams.length - 1];
    if (!owner?.buf) return;
    emitLogs(owner, owner.buf);
  }
}
function writeLogs(stream: LogStream, data: string) {
  // Late output after exit is reinserted in creation order, behind any newer stream
  if (!logStreams.includes(stream)) {
    const i = logStreams.findIndex(s => s.id > stream.id);
    logStreams.splice(i < 0 ? logStreams.length : i, 0, stream);
  }
  stream.buf = (stream.buf + data).slice(-maxLogBuffer);
  pumpLogs();
}

function dc(...command: string[]) {
  // Spawn in a pseudo-TTY so docker compose emits ANSI colors and rewrites
  const emitter = new EventEmitter() as EventEmitter & { kill: () => void, output: string };
  emitter.kill = () => {};
  // Recent output, so callers can check why a command failed
  emitter.output = '';
  const stream: LogStream = { id: logStreamId++, buf: '', esc: '', done: false };
  try {
    const pty = ptySpawn('docker', [
      'compose',
      '-f', serverConfig,
      ...data.cfToken || command[0] === 'down' ? ['--profile', 'cf'] : [],
      ...data.ngrokToken || command[0] === 'down' ? ['--profile', 'ngrok'] : [],
      ...command,
    ], {
      name: 'xterm-color',
      cols: ptySize.cols,
      rows: ptySize.rows,
      env: getEnv(),
    });
    livePtys.add(pty);
    emitter.kill = () => {
      try {
        pty.kill();
      } catch (err) {
        console.log('Failed to kill pty: ' + err);
      }
    };
    logStreams.push(stream);
    pty.onData(data => {
      emitter.output = (emitter.output + data).slice(-8192);
      writeLogs(stream, data);
    });
    pty.onExit(({ exitCode, signal }) => {
      livePtys.delete(pty);
      stream.done = true;
      pumpLogs();
      emitter.emit('exit', exitCode, signal ?? null);
      emitter.emit('close', exitCode, signal ?? null);
    });
  } catch (err) {
    // Emit asynchronously so callers can attach 'error' listeners first
    setImmediate(() => emitter.emit('error', err));
  }
  return emitter;
}

function getServices() {
  return [
    'web', 'db', 'client', 'ssh',
    ...data.cfToken ? ['cf', 'proxy'] : [],
    ...data.ngrokToken ? ['ngrok'] : [],
  ];
}

function sendLogServices(to?: Electron.WebContents) {
  const value = {
    services: getServices(),
    enabled: Array.isArray(data.logServices) ? data.logServices : ['web'],
  };
  if (to) return to.send('log-services', value);
  if (logs && !logs.isDestroyed()) logs.webContents.send('log-services', value);
  if (isLoadingPage()) win.webContents.send('log-services', value);
}

let key = '';
let keyReady: Promise<void> = Promise.resolve();
function generateKey() {
  return crypto.generateKeySync('hmac', {length: 1024}).export().toString('base64');
}

function getEnv(): { [key: string]: string } {
  // Keep the key stable unless all services are restarting, so services
  // restarted individually still share the same key
  if (!key) key = generateKey();
  return {
    ...process.env as { [key: string]: string },
    // Disable the interactive "v View in Docker Desktop ..." menu
    COMPOSE_MENU: 'false',
    JASPER_LOCALE: data.locale ?? '',
    JASPER_SERVER_PROFILES: data.serverProfiles ?? '',
    JASPER_SERVER_DEFAULT_ROLE: data.serverDefaultRole || 'ROLE_ANONYMOUS',
    JASPER_PREFETCH: ['ROLE_VIEWER', 'ROLE_ANONYMOUS'].includes(data.serverDefaultRole || 'ROLE_ANONYMOUS') ? 'true' : 'false',
    JASPER_SERVER_VERSION: data.serverVersion ?? '',
    JASPER_SERVER_PULL: data.pullServer ? 'always' : 'missing',
    JASPER_SERVER_HEAP: data.serverRam ?? '',
    JASPER_SERVER_KEY: key,
    JASPER_CLIENT_VERSION: data.clientVersion ?? '',
    JASPER_CLIENT_PULL: data.pullClient ? 'always' : 'missing',
    JASPER_CLIENT_PORT: data.clientPort ?? '',
    JASPER_CLIENT_TITLE: data.clientTitle ?? '',
    JASPER_ALLOWED_SCHEMES: JSON.stringify(allowedSchemes()),
    JASPER_DATABASE_VERSION: data.databaseVersion ?? '',
    JASPER_DATABASE_PULL: data.pullDatabase ? 'always' : 'missing',
    JASPER_DATABASE_PASSWORD: data.dbPassword ?? '',
    JASPER_DATABASE_DIR: databaseVolume().dir,
    JASPER_DATABASE_MOUNT: databaseVolume().mount,
    JASPER_STORAGE_DIR: data.storageDir ?? '',
    JASPER_SSH_VERSION: data.sshVersion ?? '',
    JASPER_SSH_PULL: data.pullSsh ? 'always' : 'missing',
    JASPER_SSH_PORT: data.sshPort ?? '',
    CLOUDFLARE_TOKEN: data.cfToken ?? '',
    NGROK_URL: data.ngrokUrl ?? '',
    NGROK_TOKEN: data.ngrokToken ?? '',
  };
}

/**
 * Containers run detached and logs are followed separately, so the log stream
 * can end (like when the app quits to install an update) without stopping them.
 */
let logsFollower: ReturnType<typeof dc> | null = null;
function followLogs() {
  logsFollower?.kill();
  const follower = dc('logs', '-f');
  logsFollower = follower;
  follower.once('close', () => {
    if (logsFollower === follower) logsFollower = null;
  });
}

/**
 * Read the key from the running server container, so it never has to be saved to disk.
 * Only users who can already run docker can read it.
 */
function runningKey(): Promise<string> {
  const prefix = 'JASPER_OVERRIDE_SECURITY_BASE64_SECRET=';
  return new Promise(resolve => {
    execFile('docker', ['compose', '-f', serverConfig, 'ps', '-q', 'web'], { env: getEnv() }, (err, stdout) => {
      const id = stdout?.trim();
      if (err || !id) return resolve('');
      execFile('docker', ['inspect', '--format', '{{json .Config.Env}}', id], (err, stdout) => {
        if (err) return resolve('');
        try {
          const env: unknown = JSON.parse(stdout);
          const found = Array.isArray(env) && env.find(e => typeof e === 'string' && e.startsWith(prefix));
          resolve(found ? found.slice(prefix.length) : '');
        } catch {
          resolve('');
        }
      });
    });
  });
}

const maxUpAttempts = 2;
const brokenContainerError = /RWLayer of container/;
function startServer() {
  key = generateKey();
  // v1.3.0 and v1.3.1 saved the key itself; never keep it on disk
  const resume = !!data.resumeServices || !!data.resumeKey;
  if (resume) {
    delete data.resumeServices;
    delete data.resumeKey;
    writeData();
  }
  logsFollower?.kill();
  logsFollower = null;
  if (data.showLogsOnStart) {
    createLogsWindow();
  }
  // Reuse the key from before an update so unchanged services are not recreated
  keyReady = resume ? runningKey().then(running => { if (running) key = running; }) : Promise.resolve();
  const ready = keyReady;
  const run = (attempt = 1): Promise<void> => ready.then(() => new Promise<void>(resolve => {
    if (shuttingDown) return resolve();
    // Compose only recreates services whose config or image changed
    const up = dc('up', '-d');
    up
      .once('error', err => {
        resolve();
        dialog.showErrorBox(t('Docker Compose Missing'),
          t('This application requires Docker Compose to be installed.') + '\n' +
          t('Download it at') + ' https://www.docker.com/products/docker-desktop/\n\n' +
          err);
        app.quit();
      })
      .once('exit', (code, signal) => {
        // After Docker Desktop wakes from sleep, existing containers can lose their
        // writable layer ("RWLayer of container ... is unexpectedly nil") and can't be
        // started again. Remove them with `down` so `up` creates fresh ones.
        if (code !== 0 && !shuttingDown && attempt < maxUpAttempts && brokenContainerError.test(up.output)) {
          console.log(`docker compose up failed on a broken container, recreating (${attempt}/${maxUpAttempts - 1})`);
          return new Promise<void>(done => dc('down').once('error', () => done()).once('close', () => done()))
            .then(() => run(attempt + 1))
            .then(resolve);
        }
        resolve();
        if (code === 0) {
          if (!shuttingDown) followLogs();
        } else if (code === 1) {
          dialog.showErrorBox(t('Docker Not Running'),
            t('This application requires Docker to be running.') + '\n' +
            t('Start Docker and try again.') + '\n');
        } else if (code !== null) {
          console.log(`docker process exited with code ${code}`);
        } else if (signal !== null) {
          console.log(`docker process terminated by signal ${signal}`);
        }
      });
  }));
  // Queue so `down` on shutdown can't run while containers are still being started
  composeQueue = composeQueue.then(() => run());
}

let shuttingDown = false;
let installingUpdate = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  // Invalidate pending loading screens and stop waiting for the loading screen size
  loadingGen++;
  loadingSized();
  // Leave the containers running across an update; the next launch picks them back up
  if (installingUpdate) {
    data.resumeServices = true;
    // Reopen the same page after the update, or the one pending behind a loading screen
    const current = win && !win.isDestroyed() ? win.webContents.getURL() : '';
    const page = isEntryUrl(current) ? current : resumeUrl;
    if (page) data.resumeUrl = page;
  }
  writeData();
  setMenu(() => [
    { label: t('Shutting down...') },
    { label: t('Force Quit'), click: () => forceQuit() },
  ]);
  // Wait for any running compose command so it can't start containers after down
  composeQueue.then(() => {
    if (installingUpdate) {
      logsFollower?.kill();
      return forceQuit();
    }
    dc('down')
      .once('error', forceQuit)
      .once('close', forceQuit);
  });
  if (win) win.destroy();
  if (logs) logs.destroy();
  if (settings) settings.destroy();

}

let forceQuitting = false;
function forceQuit() {
  forceQuitting = true;
  app.quit();
}

function checkUpdates() {
  _imageTags = null;
  console.log('Jasper App Version: ', app.getVersion());
  console.log(`Auto Update ${data.autoUpdate ? 'on' : 'off'}.`);
  autoUpdater.logger = log;
  autoUpdater.autoDownload = data.autoUpdate;
  return autoUpdater.checkForUpdatesAndNotify({
    title: t('Jasper Update Available'),
    body: t('Downloading latest Jasper update...')
  }).then(res => {
    if (!res) return;
    if (res.updateInfo.version <= app.getVersion()) return;
    setMenu(() => [
      ...contextMenuTemplate(),
      {
        label: '🌟 ' + t('Update to v') + res.updateInfo.version,
        click: () => {
          if (process.platform === 'darwin') {
            // Auto update will not work on mac until we get signing keys
            shell.openExternal('https://github.com/cjmalloy/jasper-app/releases/latest');
          } else {
            autoUpdater.downloadUpdate()
              .then(() => {
                installingUpdate = true;
                autoUpdater.quitAndInstall();
              });
          }
        }
      },
    ]);
    return res.downloadPromise;
  });
}

function createWindow(config: any) {
  const size = screen.getPrimaryDisplay().workAreaSize;
  if (!config.bounds) config.bounds = {
    width: size.width * 0.8,
    height: size.height * 0.8,
  };
  const handle = new BrowserWindow({
    ...config.bounds,
    icon: path.join(__dirname, 'app.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      spellcheck: true,
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: ['--jasper-management-pages=' + JSON.stringify(managementPages)],
    }
  });
  if (config.maximized) {
    handle.maximize();
  }
  handle.once('ready-to-show', () => {
    handle.show();
  });
  handle.on('resize', () => {
    if (handle.isDestroyed()) return;
    if (config.maximized) return;
    config.bounds = {
      ...config.bounds,
      ...handle.getBounds(),
    };
  });
  handle.on('move', () => {
    if (handle.isDestroyed()) return;
    if (config.maximized) return;
    config.bounds = {
      ...config.bounds,
      ...handle.getPosition(),
    };
  });
  handle.on('maximize', () => {
    if (handle.isDestroyed()) return;
    config.maximized = true;
  });
  handle.on('unmaximize', () => {
    if (handle.isDestroyed()) return;
    config.maximized = false;
  });
  handle.on('close', event => {
    if (!forceQuitting) {
      event.preventDefault()
      if (handle.isDestroyed()) return;
      handle.hide();
    }
  });
  return handle;
}

function isEntryUrl(url: string) {
  try {
    // Check the protocol too: blob: URLs report the origin of the page that created them
    const u = new URL(url);
    const entry = new URL(getEntry());
    return u.protocol === entry.protocol && u.origin === entry.origin;
  } catch {
    return false;
  }
}

const managementPages = ['loading.html', 'logs.html', 'settings.html'].map(page => pathToFileURL(path.join(__dirname, page)).href);
const loadingPage = managementPages[0];

function stripUrl(url: string) {
  return url.split(/[?#]/)[0];
}

/**
 * Only the main frame of our own management windows, showing exactly one of our bundled pages, may use privileged IPC.
 */
function isTrustedManagementSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  const owned = [win, logs, settings].some(w => w && !w.isDestroyed() && event.sender === w.webContents);
  const frame = event.senderFrame;
  return owned && !!frame && frame === event.sender.mainFrame && managementPages.includes(stripUrl(frame.url));
}

// Schemes that would open local files or run code are never handed to the OS
const blockedSchemes = ['file:', 'javascript:', 'data:', 'blob:', 'about:', 'vbscript:'];

/**
 * Link schemes the UI turns into links and the OS may open, like mailto: or magnet:.
 * Also passed to the UI as JASPER_ALLOWED_SCHEMES so both use the same list.
 */
function allowedSchemes(): string[] {
  return String(data.allowedSchemes || defaultAllowedSchemes)
    .split(/[\s,]+/)
    .map(s => s.trim().toLowerCase())
    .filter(s => /^[a-z][a-z0-9+.-]*:$/.test(s) && !blockedSchemes.includes(s));
}

function openExternalLink(url: string) {
  try {
    if (allowedSchemes().includes(new URL(url).protocol)) shell.openExternal(url);
  } catch {}
}

function isLoadingUrl(url: string) {
  return stripUrl(url) === loadingPage;
}

/**
 * Allow only the Jasper UI itself, not embedded content or other pages.
 * Fullscreen is allowed everywhere so embedded videos keep working.
 */
function allowPermission(permission: string, url: string | undefined, isMainFrame: boolean) {
  if (permission === 'fullscreen') return true;
  if (permission === 'openExternal') return false;
  return isMainFrame && !!url && isEntryUrl(url);
}

function isLoadingPage() {
  return !!win && !win.isDestroyed() && isLoadingUrl(win.webContents.getURL());
}

/**
 * Once the UI has loaded, drop loading screen entries from the back/forward history
 * so Back skips them, while earlier UI pages stay reachable.
 */
function removeLoadingHistory() {
  if (!win || win.isDestroyed() || isLoadingPage()) return;
  const history = win.webContents.navigationHistory;
  const entries = history.getAllEntries();
  for (let i = entries.length - 1; i >= 0; i--) {
    if (i !== history.getActiveIndex() && isLoadingUrl(entries[i].url)) {
      history.removeEntryAtIndex(i);
    }
  }
  // Resuming the same page after an update would otherwise leave a duplicate entry
  const active = history.getActiveIndex();
  const all = history.getAllEntries();
  if (active > 0 && all[active - 1].url === all[active].url) {
    history.removeEntryAtIndex(active - 1);
  }
}

/**
 * Resolves once a freshly loaded loading screen has reported its terminal size,
 * so compose sizes its progress output for it instead of the previous page.
 */
let loadingSizedPromise: Promise<void> = Promise.resolve();
let loadingSized = () => {};

/**
 * Show the loading screen and start a new loading generation.
 * Only the most recent generation may replace the loading screen with the UI.
 */
function showLoadingScreen() {
  loadingGen++;
  if (win && !win.isDestroyed()) {
    if (!isLoadingPage()) {
      loadingSizedPromise = Promise.race([
        new Promise<void>(resolve => loadingSized = resolve),
        wait(2000),
      ]);
      win.loadFile(path.join(__dirname, 'loading.html'));
    }
    win.show();
  }
  return loadingGen;
}

/**
 * Run docker compose commands one at a time so concurrent progress output
 * does not interleave in the logs.
 */
let composeQueue: Promise<void> = Promise.resolve();
function queueDc(...command: string[]): Promise<void> {
  const run = () => new Promise<void>((resolve, reject) => {
    if (shuttingDown) return reject(new Error('Shutting down'));
    dc(...command)
      .once('error', reject)
      .once('close', () => resolve());
  });
  const result = composeQueue.then(() => loadingSizedPromise).then(run);
  composeQueue = result.catch(() => {});
  return result;
}

function createMainWindow(showLoading = false, gen = loadingGen) {
  if (showLoading && gen !== loadingGen) return Promise.resolve();
  if (!showLoading && win && !win.isDestroyed()) {
    win.show();
    return Promise.resolve();
  }
  if (!win || win.isDestroyed()) {
    win = createWindow(data);
    win.webContents.setWindowOpenHandler(({url}) => {
      // Open any links in a browser
      openExternalLink(url);
      return {action: 'deny'};
    });
    // Markdown links without target="_blank" navigate instead of opening a window.
    // Keep the window on the Jasper UI or loading screen; open other web links in a browser.
    win.webContents.on('will-navigate', (event, url) => {
      if (isEntryUrl(url) || isLoadingUrl(url)) return;
      event.preventDefault();
      openExternalLink(url);
    });
    // Redirects skip will-navigate, so keep main-frame redirects on the Jasper UI or loading screen too
    win.webContents.on('will-redirect', details => {
      if (!details.isMainFrame || isEntryUrl(details.url) || isLoadingUrl(details.url)) return;
      details.preventDefault();
    });
    // Nothing on the loading screen should navigate away; the UI is loaded from here when ready
    win.webContents.on('will-frame-navigate', event => {
      if (isLoadingPage()) event.preventDefault();
    });
    // The loading screen only shares the pty size while it is showing
    win.webContents.on('did-navigate', updatePtySize);
    win.on('show', updatePtySize);
    win.on('hide', updatePtySize);
  }
  if (showLoading && !isLoadingPage()) {
    win.loadFile(path.join(__dirname, 'loading.html'));
  }
  // Stop polling once a newer update or settings change takes over the loading screen
  const current = () => gen === loadingGen;
  return waitFor200(getEntry(), showLoading ? 5000 : pollInterval, undefined, current)
    .then(() => keyReady)
    .then(() => waitFor200(getServerHealthCheck(), pollInterval, { 'X-Jasper-Key': key }, current))
    .then(() => {
      if (!current()) return;
      const url = resumeUrl && isEntryUrl(resumeUrl) ? resumeUrl : getEntry();
      resumeUrl = '';
      if (win && !win.isDestroyed()) {
        // Prune history as soon as the UI commits, before the user can press Back
        const contents = win.webContents;
        const onNavigate = () => {
          contents.off('did-navigate', onNavigate);
          removeLoadingHistory();
        };
        contents.on('did-navigate', onNavigate);
        win.loadURL(url).catch(() => contents.off('did-navigate', onNavigate));
      }
    });
}

function createSettingsWindow() {
  if (!data.settings) data.settings = {
    bounds: {
      width: 540,
      height: 620,
    }
  };
  if (settings && !settings.isDestroyed()) {
    settings.show();
    data.appVersion = app.getVersion();
    settings.webContents.send('update-settings', data);
    getImageTags().then(data => {
      if (!settings.isDestroyed()) settings.webContents.send('image-tags', data);
    });
    return;
  }
  settings = createWindow(data.settings);
  settings.loadFile(path.join(__dirname, 'settings.html'));
  settings.once('ready-to-show', () => {
    data.appVersion = app.getVersion();
    settings.webContents.send('update-settings', data);
    getImageTags().then(data => {
      if (!settings.isDestroyed()) settings.webContents.send('image-tags', data);
    });
  });
}

function isVersionTag(tag: string) {
  return /^v\d/.test(tag);
}

let _imageTags: ImageTags | null = null;
async function getImageTags(): Promise<ImageTags> {
  if (_imageTags) return _imageTags;
  const versions: ImageTags = {
    server: [],
    client: [],
    database: ['11', '12', '13', '14', '15', '16', '17', '18', '19'],
    ssh: [],
  };
  return ghDockerTags('cjmalloy/jasper')
    .then(tags => versions.server = tags.filter(isVersionTag))
    .then(() => ghDockerTags('cjmalloy/jasper-ui'))
    .then(tags => versions.client = tags.filter(isVersionTag))
    .then(() => ghDockerTags('cjmalloy/jasper-ssh'))
    .then(tags => versions.ssh = tags.filter(isVersionTag))
    .then(() => _imageTags = versions);
}

function ghDockerTags(repo: string): Promise<string[]> {
  return getJson(`https://ghcr.io/token?scope=repository:${repo}:pull`)
    .catch(err => {
      console.log('Can\'t get fake login token: ' + repo);
      throw err
    })
    .then(({ body }) => dockerTags('https://ghcr.io', `/v2/${repo}/tags/list`, body.token));
}

function dockerTags(host: string, path: string, token: string, tags: string[] = [], page = 0): Promise<string[]> {
  return getJson(host + path, {'Authorization': 'Bearer ' + token})
    .catch(err => {
      console.log('Can\'t get tag list ' + path);
      throw err
    })
    .then(({ body, headers }) => {
      tags.push(...body.tags)
      const next = /<([^>]+)>; rel="next"/.exec(headers.get('link') ?? '');
      if (next?.length) {
        return dockerTags(host, next[1], token, tags, page++);
      } else {
        return tags;
      }
    });
}

async function getJson(url: string, headers?: Record<string, string>): Promise<{ body: any, headers: Headers }> {
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`Request failed with status code ${res.status}`);
  return { body: await res.json(), headers: res.headers };
}

function createLogsWindow() {
  if (logs && !logs.isDestroyed()) {
    logs.show();
    return;
  }
  if (!data.logs) data.logs = {};
  logs = createWindow((data.logs));
  logs.loadFile(path.join(__dirname, 'logs.html'));
  logs.webContents.on('did-finish-load', () => logs.webContents.send('locale', data.locale));
  logs.on('show', updatePtySize);
  logs.on('hide', updatePtySize);
  logs.on('closed', updatePtySize);
}

function createTray() {
  let icon = nativeImage.createFromPath(path.join(__dirname, 'app.png'));
  if (process.platform === 'darwin') icon = icon.resize({width: 32});
  const tray = new Tray(icon);
  tray.setToolTip(data.clientTitle);
  return tray;
}

/**
 * Show the same items in the tray and in the window menu bar (Alt), for systems without a tray.
 * The template is rebuilt when the language changes.
 */
let menuTemplate: () => MenuItemConstructorOptions[] = contextMenuTemplate;
function setMenu(builder = menuTemplate) {
  menuTemplate = builder;
  const template = builder();
  tray?.setContextMenu(Menu.buildFromTemplate(template));
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Jasper', submenu: process.platform === 'darwin' ? macAppMenu(template) : template },
    ...roleMenus(),
  ]));
}

/**
 * On macOS the first menu is the app menu, so merge the Jasper items into it instead of adding a second Jasper menu.
 */
function macAppMenu(template: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return [
    { role: 'about', label: t('About Jasper') },
    { type: 'separator' },
    { role: 'services', label: t('Services') },
    { type: 'separator' },
    { role: 'hide', label: t('Hide Jasper') },
    { role: 'hideOthers', label: t('Hide Others') },
    { role: 'unhide', label: t('Show All') },
    { type: 'separator' },
    ...template.map(item => item.label === t('Quit') ? { ...item, accelerator: 'Command+Q' } : item),
  ];
}

/**
 * Same items as Electron's built-in editMenu, viewMenu and windowMenu roles, which are only in English.
 */
function roleMenus(): MenuItemConstructorOptions[] {
  const mac = process.platform === 'darwin';
  return [{
    label: t('Edit'),
    submenu: [
      { role: 'undo', label: t('Undo') },
      { role: 'redo', label: t('Redo') },
      { type: 'separator' },
      { role: 'cut', label: t('Cut') },
      { role: 'copy', label: t('Copy') },
      { role: 'paste', label: t('Paste') },
      ...(mac ? [{ role: 'pasteAndMatchStyle', label: t('Paste and Match Style') } as MenuItemConstructorOptions] : []),
      { role: 'delete', label: t('Delete') },
      ...(mac ? [] : [{ type: 'separator' } as MenuItemConstructorOptions]),
      { role: 'selectAll', label: t('Select All') },
    ],
  }, {
    label: t('View'),
    submenu: [
      { role: 'reload', label: t('Reload') },
      { role: 'forceReload', label: t('Force Reload') },
      { role: 'toggleDevTools', label: t('Toggle Developer Tools') },
      { type: 'separator' },
      { role: 'resetZoom', label: t('Actual Size') },
      { role: 'zoomIn', label: t('Zoom In') },
      { role: 'zoomOut', label: t('Zoom Out') },
      { type: 'separator' },
      { role: 'togglefullscreen', label: t('Toggle Full Screen') },
    ],
  }, {
    label: t('Window'),
    role: 'window',
    submenu: [
      { role: 'minimize', label: t('Minimize') },
      { role: 'zoom', label: t('Zoom') },
      ...(mac ? [
        { type: 'separator' },
        { role: 'front', label: t('Bring All to Front') },
      ] as MenuItemConstructorOptions[] : [
        { role: 'close', label: t('Close') },
      ] as MenuItemConstructorOptions[]),
    ],
  }];
}

function wait(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

const pollInterval = 1000;
async function waitFor200(url: string, firstDelay = pollInterval, headers?: Record<string, string>, alive = () => true): Promise<null> {
  if (!alive()) return null;
  return fetch(url, { headers })
    .catch(() => ({status: 0}))
    .then(res => res.status === 200 || !alive() ? null : wait(firstDelay).then(() => waitFor200(url, pollInterval, headers, alive)));
}

function invalidDatabaseVersion(name: string, value: unknown) {
  if (name !== 'databaseVersion' || postgresMajor(value) !== null) return false;
  dialog.showErrorBox(t('Unsupported Postgres Version'),
    t('Postgres keeps the data for each major version in its own folder, so the version must start with a number, like 19, 18.1 or 18-alpine.') + '\n\n' +
    t('Unsupported version:') + ` ${value}`);
  return true;
}

function updateSettings(value: any) {
  if (value && invalidDatabaseVersion('databaseVersion', value.databaseVersion)) {
    value = { ...value, databaseVersion: data.databaseVersion };
  }
  data = {
    ...data,
    ...value,
  };
  data.locale = supportedLocale(data.locale);
  writeData();
  setMenu();
  if (logs && !logs.isDestroyed()) logs.webContents.send('locale', data.locale);
  sendLogServices();
  resumeUrl = '';
  // UI bundles have the same hashed names in every locale, so drop cached copies
  session.defaultSession.clearCache();
  const gen = showLoadingScreen();
  queueDc('down')
    .catch(err => console.log(`Failed to stop server: ${err}`))
    .then(() => {
      if (shuttingDown) return;
      startServer();
      createMainWindow(true, gen);
      if (gen === loadingGen) win.show();
    });
}

const versionServices: Record<string, () => string[]> = {
  serverVersion: () => ['web'],
  clientVersion: () => data.cfToken ? ['client', 'proxy'] : ['client'],
  databaseVersion: () => ['db'],
  sshVersion: () => ['ssh'],
};

function updateVersion(name: string, value: any) {
  if (!Object.prototype.hasOwnProperty.call(versionServices, name) || typeof value !== 'string') return;
  const finished = () => {
    if (settings && !settings.isDestroyed()) {
      settings.webContents.send('finished', name);
    }
  };
  if (invalidDatabaseVersion(name, value)) {
    finished();
    if (settings && !settings.isDestroyed()) settings.webContents.send('update-settings', data);
    return;
  }
  data[name] = value;
  writeData();
  const reloadUi = name !== 'sshVersion';
  let gen = loadingGen;
  if (reloadUi) {
    // Only the UI page is remembered, so back-to-back updates restore the first url
    if (win && !win.isDestroyed()) {
      const current = win.webContents.getURL();
      if (isEntryUrl(current)) resumeUrl = current;
    }
    gen = showLoadingScreen();
    if (settings && !settings.isDestroyed() && settings.isVisible()) settings.focus();
  }
  queueDc('up', '-d', '--no-deps', ...versionServices[name]())
    .then(() => {
      if (!reloadUi) return finished();
      createMainWindow(true, gen).then(finished, finished);
    }, err => {
      console.log(`Failed to update ${name}: ${err}`);
      finished();
    });
}

function patchSettings(name: string, value: any) {
  data[name] = value;
  writeData();
}

let loadingGen = 0;
let resumeUrl = '';
let tray: Tray;
let win: BrowserWindow;
let logs: BrowserWindow;
let settings: BrowserWindow;

app.on('second-instance', () => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

app.on('ready', () => {
  if (!singleInstance) return;
  // Only the languages offered in settings are supported
  data.locale = supportedLocale(data.locale || app.getLocale());
  data.allowedSchemes ||= defaultAllowedSchemes;
  pinDatabaseVersion();
  registerKeyHook();
  // Embedded third-party content must not get camera, microphone, geolocation, notifications, etc.
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) =>
    callback(allowPermission(permission, details.requestingUrl, details.isMainFrame)));
  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin, details) =>
    allowPermission(permission, details.requestingUrl || requestingOrigin, details.isMainFrame));
  // Workaround for CVE-2026-155242 (use after free in FileAPI): embedded iframes must not start downloads.
  // Only the main frame of the Jasper UI may download. A missing frame was destroyed, so block it too.
  session.defaultSession.on('will-download', (event, item, contents, frame) => {
    if (frame && frame === contents.mainFrame && isEntryUrl(contents.getURL())) return;
    event.preventDefault();
    log.warn('Blocked download from embedded content:', item.getURL().slice(0, 200));
  });
  ipcMain.on('fetch-settings', (event) => {
    if (!isTrustedManagementSender(event)) return;
    settings.webContents.send('update-settings', data);
  });
  ipcMain.on('settings-value', (event, value) => {
    if (!isTrustedManagementSender(event)) return;
    updateSettings(value);
  });
  ipcMain.on('update-version', (event, name, value) => {
    if (!isTrustedManagementSender(event)) return;
    updateVersion(name, value);
  });
  ipcMain.on('settings-patch', (event, patch) => {
    if (!isTrustedManagementSender(event)) return;
    patchSettings(patch.name, patch.value);
  });
  ipcMain.on('command', (event, value) => {
    if (!isTrustedManagementSender(event)) return;
    notify(value);
  });
  ipcMain.on('open-dir', (event, value) => {
    if (!isTrustedManagementSender(event)) return;
    shell.openPath(value);
  });
  ipcMain.handle('save-as', async (event, buffer: ArrayBuffer, defaultFilename: string) => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame || !isEntryUrl(event.senderFrame.url)) {
      throw new Error('File saving is only available from the Jasper window.');
    }
    if (!(buffer instanceof ArrayBuffer) || typeof defaultFilename !== 'string' ||
        !defaultFilename.trim() || defaultFilename.includes('\0')) {
      throw new Error('Expected an ArrayBuffer and a non-empty default filename.');
    }
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: path.basename(defaultFilename),
    });
    if (canceled || !filePath) return null;

    await fs.promises.writeFile(filePath, Buffer.from(buffer));
    try {
      const notification = new Notification({
        title: t('File saved'),
        body: `${path.basename(filePath)} — ${t('Click to open')}`,
      });
      notification.on('click', () => {
        shell.openPath(filePath)
          .then(error => {
            if (error) dialog.showErrorBox(t('Unable to open file'), error);
          })
          .catch(error => dialog.showErrorBox(t('Unable to open file'), String(error)));
      });
      notification.on('failed', (_event, error) => log.warn('Save notification failed:', error));
      notification.show();
    } catch (error) {
      log.warn('Save notification failed:', error);
    }
    return filePath;
  });
  ipcMain.on('fetch-logs', event => {
    if (!isTrustedManagementSender(event)) return;
    const wc = event.sender;
    logSubscribers.add(wc);
    if (!logUnsubscribeHooked.has(wc)) {
      logUnsubscribeHooked.add(wc);
      // Unsubscribe on reload; the new page must fetch again
      wc.on('did-start-loading', () => logSubscribers.delete(wc));
    }
    if (logs && !logs.isDestroyed() && wc === logs.webContents || isLoadingPage() && wc === win.webContents) {
      sendLogServices(wc);
    }
    if (logBuffer) wc.send('stream-logs', logBuffer);
  });
  ipcMain.on('set-log-services', (event, value) => {
    if (!isTrustedManagementSender(event)) return;
    if (!logs || logs.isDestroyed() || event.sender !== logs.webContents) return;
    if (!Array.isArray(value) || !value.every(s => typeof s === 'string')) return;
    const services = getServices();
    data.logServices = [...new Set(value)].filter(s => services.includes(s));
    writeData();
    if (isLoadingPage()) sendLogServices(win.webContents);
  });
  ipcMain.on('resize-pty', (event, size) => {
    if (!isTrustedManagementSender(event)) return;
    if (!size?.cols || !size?.rows) return;
    if (logs && !logs.isDestroyed() && event.sender === logs.webContents) {
      logsPtySize = size;
      updatePtySize();
    } else if (win && !win.isDestroyed() && event.sender === win.webContents) {
      winPtySize = size;
      updatePtySize();
      loadingSized();
    }
  });
  tray = createTray();
  setMenu(contextMenuTemplate);
  if (data.resumeUrl) {
    if (typeof data.resumeUrl === 'string') resumeUrl = data.resumeUrl;
    delete data.resumeUrl;
    writeData();
  }
  startServer();
  createMainWindow(true)
    .then(() => checkUpdates());
  if (process.platform === 'darwin') {
    systemPreferences.askForMediaAccess('camera');
    systemPreferences.askForMediaAccess('microphone');
  }
});

app.on('activate', () => {
  if (!singleInstance) return;
  createMainWindow();
});

app.on('before-quit', event => {
  if (!forceQuitting) {
    event.preventDefault();
    shutdown();
  }
});
