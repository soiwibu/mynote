/* Google sign-in for Drive on the Mac.
   Google blocks its sign-in page inside app windows, so the page opens in the Mac's own browser (OAuth for installed
   apps, with PKCE). The answer comes back through the app's private address (reversed client ID). Traffic goes only
   between this Mac and Google. The long-lived refresh token is encrypted with a key kept in the macOS Keychain. */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const SCOPES = [DRIVE_SCOPE, 'openid', 'email', 'profile'].join(' ');
const WAIT_MS = 10 * 60e3;

const err = (code, message) => Object.assign(new Error(message || code), { code });
const b64url = buf => buf.toString('base64url');

/* deps: clientId, file (where the encrypted tokens live), safeStorage, openExternal(url), fetch */
function createAuth({ clientId, file, safeStorage, openExternal, fetch }) {
  const redirect = clientId ? clientId.split('.').reverse().join('.') + ':/oauth2redirect' : '';
  let pending = null; // the one sign-in waiting for the browser
  let saved = null;

  function load() {
    if (saved) return saved;
    try { saved = JSON.parse(safeStorage.decryptString(fs.readFileSync(file))); } catch { saved = {}; }
    return saved;
  }
  function store() {
    if (!safeStorage.isEncryptionAvailable()) return; // never written unencrypted: the sign-in then lasts until MyNote quits
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, safeStorage.encryptString(JSON.stringify(saved)), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  async function post(url, params) {
    let r;
    try { r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() }); }
    catch { throw err('offline'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw err(j.error || 'http_' + r.status, j.error_description);
    return j;
  }

  async function emailOf(token) {
    let r;
    try { r = await fetch(USERINFO_URL, { headers: { Authorization: 'Bearer ' + token } }); } catch { throw err('offline'); }
    if (!r.ok) throw err('auth_failed', 'http_' + r.status);
    return String((await r.json()).email || '').toLowerCase();
  }

  /* the browser came back to the app with the answer; anything that isn't the answer we are waiting for is ignored */
  function handleRedirect(url) {
    if (!pending || !redirect || !url.startsWith(redirect + '?')) return false;
    const q = new URL(url).searchParams;
    const state = Buffer.from(q.get('state') || ''), want = Buffer.from(pending.state);
    if (state.length !== want.length || !crypto.timingSafeEqual(state, want)) return false;
    const p = pending; pending = null; clearTimeout(p.timer);
    if (q.get('error')) p.rej(err(q.get('error') === 'access_denied' ? 'canceled' : 'auth_failed', q.get('error')));
    else if (!q.get('code')) p.rej(err('auth_failed', 'no code'));
    else p.res(q.get('code'));
    return true;
  }

  /* opens Google in the browser and resolves with { token, email } */
  async function signIn(hint) {
    if (!clientId) throw err('no_client');
    // a sign-in tab the person closed never answers, so asking again replaces the old one
    if (pending) { clearTimeout(pending.timer); pending.rej(err('canceled')); pending = null; }
    const verifier = b64url(crypto.randomBytes(48)), state = b64url(crypto.randomBytes(24));
    const u = new URL(AUTH_URL);
    const params = {
      client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: SCOPES, state,
      code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256',
      prompt: hint ? 'consent' : 'select_account consent',
    };
    if (hint) params.login_hint = hint;
    for (const k in params) u.searchParams.set(k, params[k]);
    const code = await new Promise((res, rej) => {
      const me = pending = { state, res, rej, timer: setTimeout(() => { if (pending === me) pending = null; rej(err('canceled')); }, WAIT_MS) };
      Promise.resolve(openExternal(u.toString())).catch(() => { if (pending === me) pending = null; clearTimeout(me.timer); rej(err('auth_failed', 'browser')); });
    });
    const t = await post(TOKEN_URL, { client_id: clientId, code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirect });
    if (!String(t.scope || '').split(' ').includes(DRIVE_SCOPE)) throw err('no_drive_scope');
    const email = await emailOf(t.access_token);
    if (!email) throw err('auth_failed', 'no email');
    if (t.refresh_token) { load()[email] = t.refresh_token; store(); }
    if (hint && hint.toLowerCase() !== email) throw err('auth_failed', 'Ông vừa chọn ' + email + ', cần chọn ' + hint);
    return { token: t.access_token, email };
  }

  async function getToken(email, interactive) {
    email = String(email || '').toLowerCase();
    const rt = load()[email];
    if (rt) {
      try { return { token: (await post(TOKEN_URL, { client_id: clientId, refresh_token: rt, grant_type: 'refresh_token' })).access_token, email }; }
      catch (e) {
        if (e.code !== 'invalid_grant') throw e.code === 'offline' ? e : err('auth_failed', e.message);
        delete load()[email]; store(); // expired or withdrawn at Google: ask again
      }
    }
    if (!interactive) throw err('need_login', email);
    return signIn(email);
  }

  /* "remove this Gmail" also cancels MyNote's access at Google */
  async function forget(email) {
    email = String(email || '').toLowerCase();
    const rt = load()[email]; if (!rt) return;
    delete load()[email]; store();
    try { await post(REVOKE_URL, { token: rt }); } catch {}
  }

  return { signIn, getToken, forget, handleRedirect };
}

module.exports = { createAuth };
