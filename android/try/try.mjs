import { execFileSync } from 'node:child_process'; import fs from 'node:fs';
const [OLD, NEW] = process.argv.slice(2), PKG = 'com.mynote.app', sleep = ms => new Promise(r => setTimeout(r, ms)); fs.mkdirSync('/tmp/shots', { recursive:true });
const adb = (...a) => { try { return execFileSync('adb', a, { encoding:'utf8', timeout:90e3, maxBuffer:5e7 }).trim(); } catch (e) { return 'ERR ' + (e.stdout || '') + (e.stderr || e.message); } }, sh = c => adb('shell', c);
const pid = () => sh('pidof ' + PKG).split(' ')[0]; let bad = 0; const ok = (must, l, v, x = '') => { console.log(v ? 'OK  ' : must ? 'FAIL' : 'old:', l, x); if (!v && must) bad++; };
async function pages() { const p = pid(); if (!p || p.startsWith('ERR')) return []; adb('forward', 'tcp:9222', 'localabstract:webview_devtools_remote_' + p); try { return (await (await fetch('http://127.0.0.1:9222/json')).json()).filter(t => t.type === 'page'); } catch { return []; } }
async function conn(t) { const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((a, b) => { ws.onopen = a; ws.onerror = b; }); let n = 0; const w = new Map(); ws.onmessage = m => { const d = JSON.parse(m.data); if (w.has(d.id)) { w.get(d.id)(d.result); w.delete(d.id); } };
  const send = (method, params = {}) => Promise.race([new Promise(r => { w.set(++n, r); ws.send(JSON.stringify({ id:n, method, params })); }), sleep(8000)]); return { id:t.id, send, close:() => ws.close(), js:async expression => { const r = await send('Runtime.evaluate', { expression, returnByValue:true, awaitPromise:true }); return r && r.result ? r.result.value : undefined; } }; }
async function ready(ms = 40e3, not = []) { const t = Date.now(); while (Date.now() - t < ms) { for (const g of await pages()) if (!not.includes(g.id)) { try { const c = await conn(g); if (await c.js('!!(window.__boot && __boot.done)')) return c; c.close(); } catch {} } await sleep(700); } return null; }
const shot = n => { fs.writeFileSync(`/tmp/shots/${n}.png`, execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer:5e7 })); }, open = () => sh(`am start -W -n ${PKG}/.MainActivity`), crashes = () => (sh('logcat -d -b crash').match(/FATAL EXCEPTION|NullPointer[^\n]*/g) || []);
async function run(name, must) {
  console.log('=====', name); sh('logcat -b crash -c'); open(); let c = await ready(); ok(true, 'opens', !!c); if (!c) { shot(name + '-stuck'); return; }
  console.log(await c.js(`JSON.stringify([location.href, MyNoteAndroid.appVersion(), window.__kept = localStorage.getItem('try.kept'), devicePixelRatio, innerWidth, innerHeight, navigator.userAgent, typeof RTCPeerConnection])`));
  await c.js(`localStorage.setItem('try.kept', '${name}')`); await sleep(1500); shot(name + '-shelf');
  ok(true, 'light and dark bars, no error', await c.js('(MyNoteAndroid.setBars(true), MyNoteAndroid.setBars(false), true)'));
  ok(true, 'update check answers', /latest|found/.test(await c.js('new Promise(r => { window.mynoteAppUpdate = (s, l) => r(s + " " + l); MyNoteAndroid.checkUpdate(); setTimeout(() => r("none"), 12000); })') || ''));
  await sleep(1500); if (/found/.test(sh('dumpsys window | grep -i mCurrentFocus')) ) {} shot(name + '-update'); sh('input keyevent BACK'); await sleep(800); if (!pid()) open();
  c = await ready(); await c.js(`document.querySelector('.nb-open').click()`); await sleep(2500);
  const r = JSON.parse(await c.js(`(() => { const r = document.querySelector('#stage').getBoundingClientRect(), k = devicePixelRatio; return JSON.stringify([r.left * k, r.top * k, r.width * k, r.height * k]); })()`)), px = f => Math.round(r[0] + r[2] * f), py = f => Math.round(r[1] + r[3] * f), off = +(sh('dumpsys window | grep -m1 -o "statusBars.*frame=\\[0,0\\]\\[[0-9]*,[0-9]*"').match(/,(\d+)$/) || [0, 0])[1];
  for (const [a, b] of [[.3, .35], [.4, .5], [.5, .4]]) sh(`input touchscreen swipe ${px(.4)} ${py(a) + off} ${px(.6)} ${py(b) + off} 350`); await sleep(1500); shot(name + '-drawn');
  const undoable = await c.js(`(() => { const b = document.querySelector('#undoBtn'); return b && !b.disabled; })()`); ok(true, 'finger draws', undoable);
  // the save screen of Android
  await c.js(`(async () => { MyNoteAndroid.saveBegin('thu.pdf'); MyNoteAndroid.saveChunk(btoa('hello')); MyNoteAndroid.saveEnd('s1', 'application/pdf'); window.__s = new Promise(r => { const o = window.__mynoteSaved; window.__mynoteSaved = (...a) => { r(JSON.stringify(a)); o(...a); }; }); return true; })()`); await sleep(3000); shot(name + '-save'); sh('input keyevent BACK'); await sleep(700); if (/documentsui/.test(sh('dumpsys activity activities | grep -m1 topResumedActivity'))) sh('input keyevent BACK');
  ok(true, 'save cancelled comes back', /canceled/.test(await Promise.race([c.js('window.__s'), sleep(6000)]) || ''));
  // second window, closed while an answer is still on its way
  const first = c.id; let died = 0; for (let i = 0; i < 4; i++) { const p = pid(); await c.js(`MyNoteAndroid.openWindow(JSON.stringify({ v:1 }))`); const d = await ready(25e3, [first]); if (!d) { console.log('no second window'); break; } if (!i) shot(name + '-two'); await d.js(`(() => { MyNoteAndroid.checkUpdate(); MyNoteAndroid.getToken('z', 'nobody@example.com', false); return 1; })()`); sh('input keyevent BACK'); await sleep(3500); if (pid() !== p) died++; if (pid() !== p) { open(); c = await ready(); } }
  ok(must, 'closing a window while it waits for an answer does not close the app', !died, `${died} of 4 ` + crashes().slice(0, 2)); open(); c = await ready();
  // the page's process dies
  const p0 = pid(); await Promise.race([c.send('Page.crash'), sleep(2500)]); const c2 = await ready(25e3, [c.id]); ok(must, 'page process lost: the app stays and the page is back', pid() === p0 && !!c2, `app ${p0} -> ${pid() || 'closed'}`); await sleep(1000); shot(name + '-after');
  if (!pid() || !c2) { open(); await ready(); }
  // killed in the background and opened again; then without a network
  sh('input keyevent HOME'); await sleep(1500); sh('am kill ' + PKG); await sleep(1500); console.log('killed', !pid()); open(); ok(true, 'comes back after Android closed it in the background', !!(await ready())); await sleep(7000);
  sh('am force-stop ' + PKG); sh('svc wifi disable'); sh('svc data disable'); await sleep(2500); open(); ok(true, 'opens without a network', !!(await ready())); shot(name + '-offline'); sh('svc wifi enable'); sh('svc data enable'); await sleep(5000); sh('am force-stop ' + PKG);
}
console.log(adb('install', OLD)); await run('old', false); console.log(adb('install', '-r', NEW)); await run('new', true); console.log(bad ? 'FAILED ' + bad : 'ALL OK'); process.exit(bad ? 1 : 0);
