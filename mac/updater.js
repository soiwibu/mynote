/* Checks GitHub for a newer MyNote Mac app. The notes and tools never need this (they come with the web version);
   only this shell does. The app downloads the new version itself, checks it, swaps itself and reopens. */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const API = 'https://api.github.com/repos/soiwibu/mynote/releases?per_page=100&page=';
/* security: an update is only ever downloaded from MyNote's own GitHub releases, over HTTPS */
const RELEASES = 'https://github.com/soiwibu/mynote/releases/download/';
const BUNDLE_ID = 'com.mynote.mac';

const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, (e, out, errOut) => e ? rej(new Error(String(errOut || e.message).trim())) : res(String(out).trim())));

/* the newest "mac-v<number>" release that has a .zip with a checksum (Android releases are "app-v…" and are skipped) */
function newest(releases) {
  let best = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    const m = /^mac-v(\d+)$/.exec(r.tag_name || ''); if (!m || r.draft || r.prerelease) continue;
    const z = (r.assets || []).find(a => /^MyNote-Mac-[\w-]+\.zip$/.test(a.name || ''));
    if (!z || !String(z.browser_download_url).startsWith(RELEASES) || !/^sha256:[0-9a-f]{64}$/.test(z.digest || '')) continue;
    const code = Number(m[1]);
    if (!best || code > best.code) best = { code, url: z.browser_download_url, sha256: z.digest.slice(7), size: z.size };
  }
  return best;
}

async function findUpdate(fetch, mine) {
  for (let page = 1; page <= 5; page++) { // newest first; Android releases share the list
    const r = await fetch(API + page, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const list = await r.json(), n = newest(list);
    if (n) return n.code > mine ? n : null;
    if (!Array.isArray(list) || list.length < 100) return null;
  }
  return null;
}

async function download(fetch, upd, dir, onProgress) {
  const r = await fetch(upd.url); if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);
  const file = path.join(dir, 'MyNote.zip'), hash = crypto.createHash('sha256'), out = fs.openSync(file, 'w');
  let got = 0;
  try { for await (const chunk of r.body) { fs.writeSync(out, chunk); hash.update(chunk); got += chunk.length; if (upd.size) onProgress(Math.min(1, got / upd.size)); } }
  finally { fs.closeSync(out); }
  if (hash.digest('hex') !== upd.sha256) throw new Error('checksum');
  return file;
}

/* unpacks the zip, checks it is an intact MyNote, and puts it where the running app is; the old one comes back if that fails */
async function install(zip, dir, appPath) {
  const un = path.join(dir, 'new'); fs.mkdirSync(un);
  await run('/usr/bin/ditto', ['-x', '-k', zip, un]);
  const fresh = path.join(un, 'MyNote.app');
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', fresh]);
  const id = await run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', path.join(fresh, 'Contents', 'Info.plist')]);
  if (id !== BUNDLE_ID) throw new Error('bundle id');
  const old = path.join(dir, 'old.app');
  await run('/bin/mv', [appPath, old]);
  try { await run('/bin/mv', [fresh, appPath]); }
  catch (e) { await run('/bin/rm', ['-rf', appPath]).catch(() => {}); await run('/bin/mv', [old, appPath]); throw e; }
}

module.exports = { newest, findUpdate, download, install };
