// Runs on GitHub's Mac: installs MyNote from the .dmg, opens it, checks the page and the bridge, and tries an update swap.
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, sleep } from './cdp.mjs';

const { install } = createRequire(import.meta.url)('../updater.js');
const [dmg, zip] = process.argv.slice(2).map(p => path.resolve(p));
const APP = '/Applications/MyNote.app', PORT = 9333;
const sh = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8' });

async function tryApp(shot) {
  const proc = spawn(path.join(APP, 'Contents/MacOS/MyNote'), [`--remote-debugging-port=${PORT}`], { stdio: 'inherit' });
  try {
    const { send, js, ready, close } = await connect(PORT);
    await ready();
    const info = await js('({ url: location.href, platform: MyNoteAndroid.platform, app: MyNoteAndroid.appVersion(), device: window.MyNoteDeviceName, bars: MyNoteAndroid.setBars(false) })');
    console.log(info);
    assert.equal(info.url, 'https://soiwibu.github.io/mynote/');
    assert.equal(info.platform, 'mac');
    assert.equal(info.bars, true);
    assert.ok(JSON.parse(info.app).code > 0 && info.device);
    await sleep(1500);
    fs.writeFileSync(shot, Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
    close();
  } finally {
    const gone = new Promise(r => proc.once('exit', r));
    proc.kill(); await Promise.race([gone, sleep(5000)]); proc.kill('SIGKILL');
  }
}

fs.rmSync(APP, { recursive: true, force: true });
const mount = fs.mkdtempSync(path.join(os.tmpdir(), 'dmg-'));
sh('hdiutil', 'attach', dmg, '-nobrowse', '-readonly', '-mountpoint', mount);
console.log('in the dmg:', fs.readdirSync(mount).filter(f => !f.startsWith('.')));
sh('ditto', path.join(mount, 'MyNote.app'), APP);
sh('hdiutil', 'detach', mount);
sh('codesign', '--verify', '--deep', '--strict', APP);
console.log(sh('lipo', '-archs', path.join(APP, 'Contents/MacOS/MyNote')).trim());
const plist = JSON.parse(sh('plutil', '-convert', 'json', '-o', '-', path.join(APP, 'Contents/Info.plist')));
console.log(plist.CFBundleIdentifier, plist.CFBundleShortVersionString, JSON.stringify(plist.CFBundleURLTypes));
assert.match(plist.CFBundleURLTypes[0].CFBundleURLSchemes[0], /^com\.googleusercontent\.apps\./);
await tryApp('dist/smoke-1.png');

// the self-update: the same steps the app runs after its download
const before = fs.statSync(APP).ino, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
await install(zip, dir, APP);
assert.notEqual(fs.statSync(APP).ino, before);
await tryApp('dist/smoke-2.png');
await assert.rejects(install(dmg, fs.mkdtempSync(path.join(os.tmpdir(), 'bad-')), APP)); // a broken download must leave the app alone
sh('codesign', '--verify', '--deep', '--strict', APP);
console.log('OK');
