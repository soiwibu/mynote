const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createAuth } = require('../auth');

const ID = '123-abc.apps.googleusercontent.com', BACK = 'com.googleusercontent.apps.123-abc:/oauth2redirect';
const DRIVE = 'https://www.googleapis.com/auth/drive';
const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });

function setup({ scope = DRIVE + ' openid', email = 'a@x.com', refresh } = {}) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mynote-auth-')), 'google.bin');
  const log = { opened: [], posts: [] };
  const deps = {
    clientId: ID, file,
    safeStorage: { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s).map(b => b ^ 90), decryptString: b => Buffer.from(b).map(x => x ^ 90).toString() },
    openExternal: async u => { log.opened.push(new URL(u).searchParams); },
    fetch: async (url, o) => {
      if (url.includes('userinfo')) return reply(200, { email });
      const p = Object.fromEntries(new URLSearchParams(o.body)); log.posts.push(p);
      if (p.grant_type === 'refresh_token') return refresh ? refresh(p) : reply(200, { access_token: 'fresh' });
      return reply(200, { access_token: 'at', refresh_token: 'rt', scope });
    },
  };
  return { auth: createAuth(deps), deps, log, file };
}
const tick = () => new Promise(r => setImmediate(r));

test('signs in with PKCE, then gets new tokens silently, also after a restart', async () => {
  const { auth, deps, log, file } = setup();
  const p = auth.signIn(null); await tick();
  const q = log.opened[0];
  assert.equal(q.get('redirect_uri'), BACK);
  assert.equal(auth.handleRedirect(BACK + '?code=c1&state=wrong'), false);
  assert.equal(auth.handleRedirect('evil:/oauth2redirect?code=c1&state=' + q.get('state')), false);
  assert.equal(auth.handleRedirect(BACK + '?code=c1&state=' + q.get('state')), true);
  assert.deepEqual(await p, { token: 'at', email: 'a@x.com' });
  assert.equal(crypto.createHash('sha256').update(log.posts[0].code_verifier).digest('base64url'), q.get('code_challenge'));
  assert.ok(!fs.readFileSync(file).includes('rt'));
  assert.equal((await createAuth(deps).getToken('A@x.com', false)).token, 'fresh');
  assert.equal(auth.handleRedirect(BACK + '?code=c1&state=' + q.get('state')), false); // an answer works once
});

test('background refresh never opens the browser', async () => {
  const { auth, log } = setup();
  await assert.rejects(auth.getToken('a@x.com', false), { code: 'need_login' });
  assert.equal(log.opened.length, 0);
});

test('an expired sign-in is dropped; being offline is not a reason to drop it', async () => {
  let mode = 'offline';
  const { auth, log } = setup({ refresh: () => { if (mode === 'offline') throw new Error('net'); return reply(400, { error: 'invalid_grant' }); } });
  const p = auth.signIn(null); await tick(); auth.handleRedirect(BACK + '?code=c&state=' + log.opened[0].get('state')); await p;
  await assert.rejects(auth.getToken('a@x.com', false), { code: 'offline' });
  mode = 'gone';
  await assert.rejects(auth.getToken('a@x.com', false), { code: 'need_login' });
});

test('refusing, leaving Drive unticked, or picking another Gmail is reported', async () => {
  let s = setup(), p = s.auth.signIn(null); await tick();
  s.auth.handleRedirect(BACK + '?error=access_denied&state=' + s.log.opened[0].get('state'));
  await assert.rejects(p, { code: 'canceled' });
  s = setup({ scope: 'openid' }); p = s.auth.signIn(null); await tick();
  s.auth.handleRedirect(BACK + '?code=c&state=' + s.log.opened[0].get('state'));
  await assert.rejects(p, { code: 'no_drive_scope' });
  s = setup({ email: 'b@x.com' }); p = s.auth.getToken('a@x.com', true); await tick();
  s.auth.handleRedirect(BACK + '?code=c&state=' + s.log.opened[0].get('state'));
  await assert.rejects(p, { code: 'auth_failed' });
  assert.equal(fs.existsSync(s.file), false); // the wrong Gmail's sign-in is not kept
});

test('asking again replaces a sign-in tab that was closed', async () => {
  const { auth, log } = setup();
  const a = auth.signIn(null), gone = assert.rejects(a, { code: 'canceled' }); await tick();
  const b = auth.signIn(null); await tick(); await gone;
  auth.handleRedirect(BACK + '?code=c&state=' + log.opened[1].get('state'));
  assert.equal((await b).email, 'a@x.com');
});

test('when the Keychain refuses, saved sign-ins are never overwritten', async () => {
  const { deps, log, file } = setup();
  fs.writeFileSync(file, 'sealed');
  const auth = createAuth({ ...deps, safeStorage: { ...deps.safeStorage, decryptString: () => { throw new Error('denied'); } } });
  await assert.rejects(auth.getToken('a@x.com', false), { code: 'auth_failed' });
  assert.throws(() => auth.forget('a@x.com'));
  assert.equal(fs.readFileSync(file, 'utf8'), 'sealed');
  const p = auth.getToken('a@x.com', true); await tick(); auth.handleRedirect(BACK + '?code=c&state=' + log.opened[0].get('state'));
  assert.equal((await p).token, 'at');
  assert.equal(fs.readFileSync(file + '.old', 'utf8'), 'sealed');
});

test('removing a Gmail forgets it on this Mac without cancelling it at Google', async () => {
  const { auth, log } = setup();
  const p = auth.signIn(null); await tick(); auth.handleRedirect(BACK + '?code=c&state=' + log.opened[0].get('state')); await p;
  auth.forget('a@x.com');
  assert.equal(log.posts.length, 1);
  await assert.rejects(auth.getToken('a@x.com', false), { code: 'need_login' });
});
