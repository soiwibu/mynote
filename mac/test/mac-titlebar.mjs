// Runs on GitHub's Mac after mac-smoke.mjs (MyNote is in /Applications): the window without a title bar, moved with a real mouse.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, sleep } from './cdp.mjs';

const PORT = 9334, HOME = 'https://soiwibu.github.io/mynote/', WEB = path.resolve('../web');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), mouse = path.join(tmp, 'mouse');
execFileSync('swiftc', ['-O', 'test/mouse.swift', '-o', mouse], { stdio: 'inherit' });
const m = (...a) => execFileSync(mouse, a.map(String), { encoding: 'utf8' });
const bounds = () => JSON.parse(m('bounds'));
const bad = []; const check = (name, ok, info = '') => { console.log(ok ? 'ok  ' : 'FAIL', name, info); if (!ok) bad.push(name); };
// pictures go into the log, small, so they can be looked at from anywhere
function shot(name) {
  try {
    const f = path.join(tmp, name + '.png'), j = path.join(tmp, name + '.jpg');
    execFileSync('screencapture', ['-x', '-o', '-l' + bounds().id, f]); execFileSync('sips', ['-Z', '760', '-s', 'format', 'jpeg', '-s', 'formatOptions', '60', f, '--out', j], { stdio: 'ignore' });
    console.log(`IMG ${name} ${fs.readFileSync(j).toString('base64')}`);
  } catch (e) { console.log('no picture', name, e.message); }
}

const proc = spawn('/Applications/MyNote.app/Contents/MacOS/MyNote', [`--remote-debugging-port=${PORT}`], { stdio: 'ignore' });
try {
  const { send, js, ready, on } = await connect(PORT);
  // this branch's page instead of the published one
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
  on('Fetch.requestPaused', ({ requestId, request }) => {
    const p = new URL(request.url).pathname.replace('/mynote/', '') || 'index.html', f = path.join(WEB, p);
    if (!fs.existsSync(f)) return send('Fetch.continueRequest', { requestId });
    send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: types[path.extname(f)] || 'application/octet-stream' }], body: fs.readFileSync(f).toString('base64') });
  });
  await send('Network.enable'); await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Fetch.enable', { patterns: [{ urlPattern: HOME + '*' }] });
  const reload = async () => { await js('window.__boot = null'); await send('Page.reload', { ignoreCache: true }); await sleep(1500); await ready(); await sleep(1500); };
  const theme = async t => { await js(`(() => { const p = JSON.parse(localStorage.getItem('somuc.prefs') || '{}'); p.theme = '${t}'; localStorage.setItem('somuc.prefs', JSON.stringify(p)); })()`); await reload(); };
  const top = () => js(`({ tb: parseFloat(getComputedStyle(document.querySelector('.win-drag')).height), lib: document.querySelector('#libView').getBoundingClientRect().top, ed: parseFloat(getComputedStyle(document.querySelector('.ed-top')).paddingTop), h: innerHeight, w: innerWidth })`);
  execFileSync('osascript', ['-e', 'tell application "MyNote" to activate']);

  await theme('light');
  let t = await top(), b = bounds();
  check('page reaches the top edge', t.h === b.h, JSON.stringify({ ...t, window: b }));
  check('room for the round buttons', t.tb >= 22 && t.tb <= 40 && t.lib === t.tb && t.ed === 8 + t.tb);
  shot('light-shelf');
  await js(`document.querySelector('#shelf').style.paddingBottom = '2000px'; document.querySelector('#libView').scrollTop = 130`); await sleep(400);
  shot('light-scrolled');
  await js(`document.querySelector('#libView').scrollTop = 0; document.querySelector('.nb[data-nb] .nb-open').click()`); await sleep(1500);
  shot('light-notebook');

  // smaller first: on a small screen the window starts out as big as it can be, with nothing left to zoom
  m('drag', b.x + b.w - 2, b.y + b.h - 2, b.x + b.w - 202, b.y + b.h - 102); await sleep(1000);
  let small = bounds(), ts = await top(); check('resizing', small.w < b.w - 100 && ts.w === small.w && ts.h === small.h && ts.tb === t.tb, JSON.stringify([small, ts]));

  const grab = w => [w.x + w.w / 2, w.y + 10];
  const drag = (dx, dy, app = 'MyNote') => {
    const a = JSON.parse(m('bounds', app)), [x, y] = grab(a), steps = m('drag', x, y, x + dx, y + dy, app).trim(); execFileSync('sleep', ['0.7']);
    const c = JSON.parse(m('bounds', app)); console.log(`drag ${app} ${dx},${dy} from ${a.x},${a.y} size ${a.w}x${a.h}: moved ${c.x - a.x},${c.y - a.y}; steps ${steps}`); return [a, c];
  };
  // against the screen's edge: the same move with Apple's own TextEdit in the same place, for comparison only
  const corner = bounds(); drag(60, 45);
  try {
    execFileSync('osascript', ['-e', `tell application "TextEdit"\nactivate\nmake new document\nset bounds of front window to {${corner.x}, ${corner.y}, ${corner.x + corner.w}, ${corner.y + corner.h}}\nend tell`], { timeout: 30000 });
    await sleep(1500); drag(60, 45, 'TextEdit');
  } catch (e) { console.log('no comparison with TextEdit:', e.message); }
  try { execFileSync('osascript', ['-e', 'tell application "TextEdit" to quit saving no'], { timeout: 30000 }); } catch {}
  execFileSync('osascript', ['-e', 'tell application "MyNote" to activate']); await sleep(1000);
  // away from the edges it has to follow the mouse exactly
  drag(100, 0); const [from, to] = drag(60, 45);
  check('drag moves the window', from.x > 50 && Math.abs(to.x - from.x - 60) < 8 && Math.abs(to.y - from.y - 45) < 8, JSON.stringify([from, to]));
  m('double', ...grab(to)); await sleep(1500);
  let big = bounds(); check('double-click zooms', big.w * big.h > to.w * to.h && (await top()).tb === t.tb, JSON.stringify(big));
  m('double', ...grab(big)); await sleep(1500);
  let back = bounds(); check('double-click again goes back', back.w === to.w && back.h === to.h, JSON.stringify(back));

  m('fullscreen'); await sleep(3500);
  let f = await top(); check('full screen drops the room', f.tb === 0 && f.lib === 0 && f.ed === 8 && f.h > small.h, JSON.stringify(f)); shot('fullscreen');
  m('fullscreen'); await sleep(3500);
  let g = await top(); check('leaving full screen brings it back', g.tb === t.tb && g.h === bounds().h, JSON.stringify(g));

  await theme('dark'); shot('dark-shelf');
  await js(`document.querySelector('.nb[data-nb] .nb-open').click()`); await sleep(1500); shot('dark-notebook');
} finally { proc.kill(); }
if (bad.length) { console.error('Failed:', bad.join(', ')); process.exit(1); }
process.exit(0);
