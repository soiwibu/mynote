/* MyNote for Mac: windows that load the same web app as the Android app, so new features show up on both by themselves.
   This file is the counterpart of android/app/src/main/java/com/mynote/app/MainActivity.java. */
const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, net, safeStorage, session, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const config = require('./config.json');
const { createAuth } = require('./auth');
const updater = require('./updater');

// (a developer can point an unpacked copy at a local web server; the packed app always uses the real address)
const HOME = (!app.isPackaged && process.env.MYNOTE_HOME) || 'https://soiwibu.github.io/mynote/';
const HOME_URL = new URL(HOME);
const LIGHT = '#F5F2EB', DARK = '#131210';
const OFFLINE = 'data:text/html;charset=utf-8,' + encodeURIComponent(
  '<body style="font-family:-apple-system,sans-serif;background:#ECEEF2;color:#1A1D23;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center">'
  + '<div style="position:fixed;top:0;left:0;right:0;height:env(titlebar-area-height,0px);-webkit-app-region:drag"></div>'
  + '<div><h2>Chưa có mạng</h2><p>Lần đầu mở MyNote cần có Internet. Sau đó app vẫn mở được khi không có mạng.</p>'
  + '<p><a href="' + HOME + '" style="display:inline-block;background:#2B54D9;color:#fff;padding:12px 22px;border-radius:12px;text-decoration:none;font-weight:bold">Thử lại</a></p></div>');

const isOurs = url => { try { const u = new URL(url); return u.origin === HOME_URL.origin && u.pathname.startsWith(HOME_URL.pathname); } catch { return false; } };

const sameOrigin = o => { try { return new URL(o).origin === HOME_URL.origin; } catch { return false; } }; // (o can be empty or "null")

let quitting = false, dark = false, computerName = '';
const saves = new Map(); // window id -> the file the page is sending in pieces

const auth = createAuth({
  clientId: config.googleClientId,
  file: path.join(app.getPath('userData'), 'google.bin'),
  safeStorage,
  openExternal: url => shell.openExternal(url),
  fetch: (url, opts) => net.fetch(url, opts),
});

/* ---------- windows ---------- */
function createWindow(payload) {
  const from = BrowserWindow.getFocusedWindow(), b = from && !from.isFullScreen() ? from.getBounds() : null;
  const win = new BrowserWindow({
    width: b ? b.width : 1280, height: b ? b.height : 860, ...(b ? { x: b.x + 28, y: b.y + 28 } : {}),
    minWidth: 380, minHeight: 480, title: 'MyNote', backgroundColor: dark ? DARK : LIGHT,
    // no title bar: the page reaches the top edge, with only the three round buttons over it. The overlay option tells the page how
    // tall the old bar was (CSS env(titlebar-area-height), nothing in full screen); the page leaves that much room, see --tb in web/index.html
    titleBarStyle: 'hidden', titleBarOverlay: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false },
  });
  const wc = win.webContents, id = win.id;

  const outside = url => { if (/^(https?|mailto):/i.test(url)) shell.openExternal(url).catch(() => {}); };
  wc.setWindowOpenHandler(({ url }) => { if (!isOurs(url)) outside(url); return { action: 'deny' }; });
  wc.on('will-navigate', e => { if (!isOurs(e.url)) { e.preventDefault(); outside(e.url); } });
  wc.on('will-redirect', e => { if (e.isMainFrame && !isOurs(e.url)) e.preventDefault(); });
  wc.on('did-fail-load', (_e, code, _d, _url, mainFrame) => { if (mainFrame && code !== -3) win.loadURL(OFFLINE); }); // (-3: replaced by another load)
  let crashed = 0;
  wc.on('render-process-gone', async () => {
    if (win.isDestroyed()) return;
    const again = Date.now() - crashed < 60e3; crashed = Date.now();
    if (again) await dialog.showMessageBox(win, { type: 'warning', message: 'MyNote vừa bị lỗi hai lần liền', detail: 'Những nét đã lưu vẫn còn. Bấm Mở lại để thử tiếp.', buttons: ['Mở lại'] });
    if (!win.isDestroyed()) win.reload();
  });

  // like Android's "app went to the background": save, then back up to Drive if a notebook is due
  win.on('blur', () => flush(win));
  let closing = false;
  win.on('close', e => {
    if (closing) return;
    e.preventDefault(); closing = true;
    Promise.race([flush(win), new Promise(r => setTimeout(r, 2000))]).then(() => { if (!win.isDestroyed()) win.destroy(); if (quitting && !BrowserWindow.getAllWindows().length) app.quit(); });
  });
  win.on('closed', () => dropSave(id));

  win.loadURL(HOME + (payload ? '#win=' + encodeURIComponent(payload) : ''));
  return win;
}

/* runs code in the page, only while it is MyNote's own page */
function js(win, code) {
  if (!win || win.isDestroyed() || !isOurs(win.webContents.getURL())) return Promise.resolve();
  return win.webContents.executeJavaScript(code, true).catch(() => {});
}
const call = (win, fn, ...args) => js(win, `window.${fn} && window.${fn}(${args.map(a => JSON.stringify(a)).join(',')})`);
const flush = win => js(win, 'window.__mynoteFlush && window.__mynoteFlush()');

/* ---------- bridge (see preload.js) ---------- */
function dropSave(id) { const s = saves.get(id); if (!s) return; saves.delete(id); if (s.fd != null) try { fs.closeSync(s.fd); } catch {} try { fs.rmSync(path.dirname(s.file), { recursive: true, force: true }); } catch {} }
function finishWriting(id) { const s = saves.get(id); if (!s) return null; fs.closeSync(s.fd); s.fd = null; saves.delete(id); return s; }
const safeName = n => (n.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/^\.+/, '').trim().slice(0, 180)) || 'MyNote.pdf';
function freeName(dir, name) { const p = path.parse(name); let f = path.join(dir, name); for (let i = 2; fs.existsSync(f); i++) f = path.join(dir, `${p.name} ${i}${p.ext}`); return f; }

function answerAuth(win, id, job) {
  job.then(r => call(win, '__mynoteAuth', id, true, r.token, r.email), e => call(win, '__mynoteAuth', id, false, e.code || 'auth_failed', e.message || ''))
    .then(() => { if (!win.isDestroyed() && !win.isFocused() && auth.returned) { auth.returned = false; app.focus({ steal: true }); win.focus(); } });
  return true;
}

const bridge = {
  deviceName() {
    if (computerName) return computerName;
    try { return computerName = execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], { timeout: 2000 }).toString().trim(); } catch { return computerName = os.hostname().replace(/\.local$/, ''); }
  },
  appVersion: () => JSON.stringify({ code: config.build, name: config.name }),
  checkUpdate(win) { checkUpdate(win, true).then(r => call(win, 'mynoteAppUpdate', r.state, r.latest || 0)); return true; },
  setBars(_win, on) { dark = on; for (const w of BrowserWindow.getAllWindows()) w.setBackgroundColor(dark ? DARK : LIGHT); return true; },
  openWindow(_win, payload) { if (payload.length > 8000) return false; createWindow(payload); return true; },
  addAccount: (win, id) => answerAuth(win, id, auth.signIn(null)),
  getToken: (win, id, email, interactive) => answerAuth(win, id, auth.getToken(email, interactive)),
  forgetAccount(_win, email) { auth.forget(email); return true; },
  saveBegin(win, name) {
    dropSave(win.id);
    const file = path.join(fs.mkdtempSync(path.join(app.getPath('temp'), 'mynote-')), 'export.tmp');
    saves.set(win.id, { file, fd: fs.openSync(file, 'w', 0o600), name: safeName(name) });
    return true;
  },
  saveChunk(win, b64) { fs.writeSync(saves.get(win.id).fd, Buffer.from(b64, 'base64')); return true; },
  saveEnd(win, id) {
    const s = finishWriting(win.id); if (!s) return false;
    saveAs(win, s).then(r => call(win, '__mynoteSaved', id, r === 'ok', r));
    return true;
  },
  shareEnd(win, _mime, text) { const s = finishWriting(win.id); if (!s) return false; shareToClaude(win, s, text); return true; },
};
ipcMain.on('mynote', (e, name, ...args) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const ok = win && e.senderFrame && e.senderFrame === e.sender.mainFrame && isOurs(e.senderFrame.url) && Object.hasOwn(bridge, name);
  let out = false;
  try { if (ok) out = bridge[name](win, ...args); } catch (x) { console.error(name, x); }
  e.returnValue = out; // (Electron answers the page the moment this is set, so it is set once)
});

async function saveAs(win, s) {
  try {
    const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), s.name) });
    if (r.canceled || !r.filePath) return 'canceled';
    fs.copyFileSync(s.file, r.filePath);
    return 'ok';
  } catch (e) { return 'error ' + e.message; }
  finally { fs.rmSync(path.dirname(s.file), { recursive: true, force: true }); }
}

/* "Gửi cho Claude tóm tắt": a Mac app can't drop a file into Claude's chat by itself the way Android's share menu does, so
   the PDF goes to Downloads and is shown in Finder, the request is on the clipboard, and Claude opens beside it. */
async function shareToClaude(win, s, text) {
  try {
    const out = freeName(app.getPath('downloads'), s.name);
    fs.copyFileSync(s.file, out);
    if (text) clipboard.writeText(text);
    const r = await dialog.showMessageBox(win, {
      message: 'Đã gói xong “' + path.basename(out) + '”',
      detail: 'Tệp nằm trong mục Tải về. Bấm Mở Claude, kéo tệp vào ô chat, rồi nhấn ⌘V để dán lời nhờ đã chép sẵn.',
      buttons: ['Mở Claude', 'Để sau'], defaultId: 0, cancelId: 1,
    });
    if (r.response !== 0) return;
    shell.showItemInFolder(out);
    const local = ['/Applications/Claude.app', path.join(app.getPath('home'), 'Applications/Claude.app')].find(p => fs.existsSync(p));
    if (!local || await shell.openPath(local)) await shell.openExternal('https://claude.ai/new');
  } catch (e) { dialog.showErrorBox('Không gửi được tệp', e.message); }
  finally { fs.rmSync(path.dirname(s.file), { recursive: true, force: true }); }
}

/* ---------- updates ---------- */
let updating = false, lastCheck = 0, snoozed = 0;
const appPath = () => path.resolve(app.getPath('exe'), '../../..');

/* on its own: at launch and when MyNote comes back to the front, at most every 10 minutes. byHand: the "Kiểm tra cập nhật" button */
async function checkUpdate(win, byHand) {
  if (updating) return { state: 'busy' };
  if (!app.isPackaged) return { state: 'latest' };
  if (!byHand && Date.now() - lastCheck < 10 * 60e3) return { state: 'latest' };
  lastCheck = Date.now();
  let upd;
  try { upd = await updater.findUpdate(net.fetch, config.build); } catch { return { state: 'error' }; }
  if (!upd) return { state: 'latest' };
  if (byHand || upd.code !== snoozed) offerUpdate(win, upd);
  return { state: 'found', latest: upd.code };
}

async function offerUpdate(win, upd) {
  if (updating) return; updating = true;
  const parent = win && !win.isDestroyed() ? win : BrowserWindow.getAllWindows()[0];
  const box = o => parent && !parent.isDestroyed() ? dialog.showMessageBox(parent, o) : dialog.showMessageBox(o);
  const progress = p => { for (const w of BrowserWindow.getAllWindows()) w.setProgressBar(p); };
  let dir;
  try {
    const r = await box({
      message: 'Có bản MyNote mới cho Mac (số ' + upd.code + ')', detail: 'Bấm Cập nhật, MyNote tự tải rồi tự mở lại. Ghi chú vẫn còn nguyên.',
      buttons: ['Cập nhật', 'Để sau'], defaultId: 0, cancelId: 1,
    });
    if (r.response !== 0) { snoozed = upd.code; return; }
    dir = fs.mkdtempSync(path.join(app.getPath('temp'), 'mynote-update-'));
    const zip = await updater.download(net.fetch, upd, dir, progress);
    progress(2); // (no known end: unpacking and checking)
    await Promise.all(BrowserWindow.getAllWindows().map(flush));
    await updater.install(zip, dir, appPath());
    app.relaunch(); app.quit();
  } catch (e) {
    console.error('update', e);
    const r = await box({
      type: 'warning', message: 'Chưa tự cập nhật được', detail: 'Bản đang dùng vẫn chạy bình thường. Ông có thể thử lại sau, hoặc mở trang tải để lấy bản mới.\n\n(' + e.message + ')',
      buttons: ['Đóng', 'Mở trang tải'], defaultId: 0, cancelId: 0,
    });
    if (r.response === 1) shell.openExternal('https://github.com/soiwibu/mynote/releases/tag/mac-v' + upd.code);
  } finally { progress(-1); updating = false; /* (if putting the old app back failed too, the folder holds the only copy) */ if (dir && fs.existsSync(appPath())) fs.rm(dir, { recursive: true, force: true }, () => {}); }
}

/* opened straight from the .dmg or Downloads: offer to move into Applications, where updates can replace it */
function offerMove() {
  if (!app.isPackaged || process.platform !== 'darwin' || app.isInApplicationsFolder()) return false;
  const pick = dialog.showMessageBoxSync({
    message: 'Chuyển MyNote vào thư mục Ứng dụng?', detail: 'Để MyNote tự cập nhật được và dễ tìm trong Launchpad.',
    buttons: ['Chuyển và mở lại', 'Để sau'], defaultId: 0, cancelId: 1,
  });
  if (pick !== 0) return false;
  try { return app.moveToApplicationsFolder({ conflictHandler: () => true }); }
  catch (e) { dialog.showErrorBox('Chưa chuyển được', 'Ông kéo biểu tượng MyNote vào thư mục Applications giùm tui nha.'); return false; }
}

/* ---------- menu ---------- */
/* Undo / redo in the menu do what ⌘Z does in the page: strokes when drawing, text when typing */
const key = shift => js(BrowserWindow.getFocusedWindow(), `(() => { const a = document.activeElement;
  if (a && (a.isContentEditable || /^(INPUT|TEXTAREA)$/.test(a.tagName))) document.execCommand('${shift ? 'redo' : 'undo'}');
  else document.dispatchEvent(new KeyboardEvent('keydown', { key:'z', metaKey:true, shiftKey:${shift}, bubbles:true, cancelable:true })); })()`);
function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'MyNote', submenu: [
      { label: 'Giới thiệu MyNote', role: 'about' },
      { label: 'Kiểm tra cập nhật…', click: async () => {
        const r = await checkUpdate(BrowserWindow.getFocusedWindow(), true);
        if (r.state === 'latest') dialog.showMessageBox({ message: 'MyNote đang là bản mới nhất.' });
        else if (r.state === 'error') dialog.showMessageBox({ message: 'Chưa hỏi được máy chủ.', detail: 'Kiểm tra mạng rồi thử lại nha.' });
      } },
      { type: 'separator' }, { label: 'Ẩn MyNote', role: 'hide' }, { label: 'Ẩn app khác', role: 'hideOthers' }, { label: 'Hiện tất cả', role: 'unhide' },
      { type: 'separator' }, { label: 'Thoát MyNote', role: 'quit' },
    ] },
    { label: 'Tệp', submenu: [
      { label: 'Cửa sổ mới', accelerator: 'Cmd+N', click: () => createWindow() },
      { label: 'Đóng cửa sổ', role: 'close' },
    ] },
    { label: 'Sửa', submenu: [
      { label: 'Hoàn tác', accelerator: 'Cmd+Z', click: () => key(false) },
      { label: 'Làm lại', accelerator: 'Shift+Cmd+Z', click: () => key(true) },
      { type: 'separator' }, { label: 'Cắt', role: 'cut' }, { label: 'Sao chép', role: 'copy' }, { label: 'Dán', role: 'paste' }, { label: 'Chọn tất cả', role: 'selectAll' },
    ] },
    { label: 'Xem', submenu: [ { label: 'Tải lại', role: 'reload' }, { label: 'Toàn màn hình', role: 'togglefullscreen' } ] },
    { label: 'Cửa sổ', role: 'windowMenu' },
  ]));
}

/* ---------- start ---------- */
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('open-url', (e, url) => { e.preventDefault(); auth.returned = auth.handleRedirect(url); });
  app.on('second-instance', () => { const w = BrowserWindow.getAllWindows()[0]; if (w) { if (w.isMinimized()) w.restore(); w.focus(); } else if (app.isReady()) createWindow(); });
  app.on('web-contents-created', (_e, wc) => wc.on('will-attach-webview', e => e.preventDefault()));
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => { if (quitting || process.platform !== 'darwin') app.quit(); }); // like other Mac apps, MyNote stays in the Dock
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
  app.on('browser-window-focus', (_e, win) => { if (app.isReady()) checkUpdate(win, false); });
  app.whenReady().then(() => {
    if (offerMove()) return;
    const allowed = new Set(['persistent-storage', 'clipboard-sanitized-write', 'fullscreen']);
    session.defaultSession.setPermissionRequestHandler((wc, perm, done) => done(allowed.has(perm) && isOurs(wc.getURL())));
    session.defaultSession.setPermissionCheckHandler((_wc, perm, origin) => allowed.has(perm) && sameOrigin(origin));
    session.defaultSession.setSpellCheckerEnabled(false); // no dictionary downloads
    buildMenu();
    createWindow();
  });
}
