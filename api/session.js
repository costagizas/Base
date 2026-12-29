/* Log-in sessions. Firebase (Google) checks the password or the Google account in the browser and hands the page a signed
   token. This function checks that token, and that the email is allowed in, then sets our own cookie, which keeps the
   person logged in on that browser. Settings, all in Vercel's environment variables:
     FIREBASE_PROJECT_ID, FIREBASE_API_KEY   from the Firebase project's settings (both are public by design)
     SESSION_SECRET                          any long random text, 32+ characters; changing it logs everybody out
     ALLOWED_EMAILS                          who may enter, separated by commas; * opens sign-ups to everyone
   GET  says whether accounts are switched on and who is logged in.
   POST {idToken, refreshToken} logs in, POST {out: true} logs out. */
const crypto = require('crypto');
const KEYS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const NAME = 'zm_session', SAVE = 'zm_sync', DAYS = 60, DAY = 86400;
let jwks = { at: 0, keys: [] };

/* Settings are typed by hand, so forgive quotes, commas and spaces around a value, and capitals, dashes or spaces in a name */
const tidy = k => k.toUpperCase().replace(/[^A-Z]+/g, '_').replace(/^_+|_+$/g, '');
const setting = name => {
  const e = process.env, k = e[name] ? name : Object.keys(e).find(x => tidy(x) === name && e[x]);
  return k ? e[k].trim().replace(/^["'`\s]+|["'`,;\s]+$/g, '') : '';
};
const env = () => {
  const c = { project: setting('FIREBASE_PROJECT_ID'), key: setting('FIREBASE_API_KEY'), secret: setting('SESSION_SECRET'), allowed: setting('ALLOWED_EMAILS').toLowerCase().split(/[\s,;]+/).filter(Boolean) };
  /* what still has to be fixed in Vercel: names only, never values */
  c.need = [!c.project && 'FIREBASE_PROJECT_ID missing', !c.key && 'FIREBASE_API_KEY missing', !c.secret ? 'SESSION_SECRET missing' : c.secret.length < 32 && 'SESSION_SECRET too short', !c.allowed.length && 'ALLOWED_EMAILS missing'].filter(Boolean);
  c.on = !!(c.project && c.key && c.secret.length >= 32);
  return c;
};
const mayEnter = (c, email) => c.allowed.includes('*') || c.allowed.includes(String(email || '').toLowerCase());

const mac = (text, secret) => crypto.createHmac('sha256', secret).update(text).digest();
function seal(data, secret) {
  const body = Buffer.from(JSON.stringify(data)).toString('base64url');
  return body + '.' + mac(body, secret).toString('base64url');
}
function open(value, secret) {
  const [body, sig, more] = String(value || '').split('.');
  if (!body || !sig || more !== undefined) return null;
  const a = Buffer.from(sig, 'base64url'), b = mac(body, secret);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const d = JSON.parse(Buffer.from(body, 'base64url'));
    return d.exp > Date.now() / 1000 ? d : null;
  } catch (e) { return null; }
}
/* Firebase's refresh token lets api/sync.js reach this person's saved things as them. It is locked with our secret, in a cookie no script can read. */
function lock(text, secret) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', mac('sync key', secret), iv);
  return Buffer.concat([iv, c.update(text, 'utf8'), c.final(), c.getAuthTag()]).toString('base64url');
}
function unlock(value, secret) {
  try {
    const b = Buffer.from(String(value || ''), 'base64url'), d = crypto.createDecipheriv('aes-256-gcm', mac('sync key', secret), b.subarray(0, 12));
    d.setAuthTag(b.subarray(-16));
    return JSON.parse(d.update(b.subarray(12, -16), undefined, 'utf8') + d.final('utf8'));
  } catch (e) { return null; }
}
const cookie = (value, age, name = NAME) => `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
const readCookie = (req, name = NAME) => { const m = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(req.headers.cookie || ''); return m && m[1]; };

/* Google's public keys change every few days, so an unknown key id fetches them again, at most once a minute */
async function googleKey(kid) {
  const find = () => jwks.keys.find(k => k.kid === kid);
  if ((!find() && Date.now() - jwks.at > 60e3) || Date.now() - jwks.at > 6 * 3600e3) {
    const r = await fetch(KEYS, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('Google keys ' + r.status);
    jwks = { at: Date.now(), keys: (await r.json()).keys || [] };
  }
  return find();
}

/* The checks Firebase lists for its ID tokens. Returns the token's contents, or null if anything is off. */
async function checkToken(token, project) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  let head, d;
  try { [head, d] = parts.slice(0, 2).map(p => JSON.parse(Buffer.from(p, 'base64url'))); } catch (e) { return null; }
  if (!head || !d || head.alg !== 'RS256' || !head.kid) return null;
  const jwk = await googleKey(head.kid);
  if (!jwk) return null;
  const good = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2], 'base64url'));
  const now = Date.now() / 1000;
  return good && d.aud === project && d.iss === 'https://securetoken.google.com/' + project && d.exp > now && d.iat < now + 300 && d.sub ? d : null;
}

/* only our own pages may log somebody in or out, or change what is saved */
function ours(req) {
  try { return new URL(req.headers.origin).host === req.headers.host; } catch (e) { return false; }
}

async function readBody(req, max = 2e4) {
  let b;
  try { b = req.body; } catch (e) { return {}; }
  if (b === undefined) { b = ''; for await (const c of req) { b += c; if (b.length > max) return {}; } }
  if (typeof b === 'object' && b) return b;
  try { return JSON.parse(b) || {}; } catch (e) { return {}; }
}

module.exports = async (req, res) => {
  const c = env();
  const send = (status, body) => {
    res.statusCode = status;
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
  };
  if (req.method === 'GET') {
    if (!c.on) return send(200, { on: false, user: null, need: c.need });
    const s = open(readCookie(req), c.secret);
    return send(200, { on: true, user: s && mayEnter(c, s.email) ? { email: s.email, name: s.name } : null, firebase: { projectId: c.project, apiKey: c.key, authDomain: c.project + '.firebaseapp.com' } });
  }
  if (req.method !== 'POST') return send(405, { ok: false, why: 'method' });
  if (!ours(req)) return send(403, { ok: false, why: 'origin' });
  const body = await readBody(req);
  if (body.out) { res.setHeader('Set-Cookie', [cookie('', 0), cookie('', 0, SAVE)]); return send(200, { ok: true }); }
  if (!c.on) return send(200, { ok: false, why: 'off' });
  let d;
  try { d = await checkToken(body.idToken, c.project); } catch (e) { console.error('session', e.message); return send(502, { ok: false, why: 'busy' }); }
  if (!d || !d.email) return send(401, { ok: false, why: 'token' });
  if (!mayEnter(c, d.email)) return send(403, { ok: false, why: 'closed' });
  /* without this, anyone could type somebody else's address and be let in */
  if (!d.email_verified) return send(403, { ok: false, why: 'unverified' });
  const now = Math.floor(Date.now() / 1000);
  const save = typeof body.refreshToken === 'string' && body.refreshToken ? lock(JSON.stringify({ uid: d.sub, rt: body.refreshToken }), c.secret) : '';
  if (save.length > 3900) console.error('session: refresh token too long for a cookie', save.length);
  const fits = save && save.length <= 3900;
  res.setHeader('Set-Cookie', [cookie(fits ? save : '', fits ? DAYS * DAY : 0, SAVE), cookie(seal({ uid: d.sub, email: d.email, name: String(d.name || '').slice(0, 60), iat: now, exp: now + DAYS * DAY }, c.secret), DAYS * DAY)]);
  return send(200, { ok: true });
};
/* for api/sync.js */
module.exports.who = req => {
  const c = env(), s = c.on ? open(readCookie(req), c.secret) : null;
  if (!s || !mayEnter(c, s.email)) return null;
  const k = unlock(readCookie(req, SAVE), c.secret);
  return { uid: s.uid, rt: k && k.uid === s.uid ? k.rt : null, project: c.project, key: c.key };
};
module.exports.ours = ours;
module.exports.readBody = readBody;
