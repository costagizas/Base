/* What a person saves (watchlist, settings, profile, alerts, posts, drawings, Oracle chats), kept in Firestore under their own
   account, so it is the same on every device. We reach it as that person, with their Firebase log-in, so Firestore's own rules
   decide what may be read: only what is under their own id. No admin key exists here. The rules are in the README.
   GET               {ok, uid, docs: {name: {v, rev}}}
   GET ?blob=id      {ok, v}: one picture or one conversation
   POST {key, v, rev}   saves a list if it is still at that rev (null: doesn't exist yet); otherwise why: 'clash'
   POST {blob, v}       saves a picture or conversation, or removes it when v is null
   When it can't: why = login | again (log in again) | setup (Firestore not switched on) | big | clash | busy */
const session = require('./session.js');
const KEYS = new Set(['prefs', 'profile', 'alerts', 'pxdraw', 'rxdraw', 'feed', 'chats']), BLOB = /^[cp]_[\w-]{1,60}$/, MAX = 9e5; /* Firestore's limit is 1 MiB */
const tokens = new Map();
const no = (why, status = 200) => Object.assign(new Error(why), { why, status });

async function idToken(w) {
  const t = tokens.get(w.rt);
  if (t && t.till > Date.now()) return t.id;
  const r = await fetch('https://securetoken.googleapis.com/v1/token?key=' + encodeURIComponent(w.key), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: w.rt }), signal: AbortSignal.timeout(8000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = String(j.error && j.error.message);
    if (/TOKEN_EXPIRED|USER_DISABLED|USER_NOT_FOUND|INVALID_REFRESH_TOKEN/.test(m)) throw no('again');
    console.error('sync token', r.status, m); throw no('busy');
  }
  if (j.user_id !== w.uid) throw no('again');
  if (tokens.size > 500) tokens.clear();
  tokens.set(w.rt, { id: j.id_token, till: Date.now() + (Math.min(+j.expires_in || 0, 3600) - 300) * 1000 });
  return j.id_token;
}

async function store(w, path, opt = {}) {
  const root = `projects/${w.project}/databases/(default)/documents`, name = `${root}/users/${w.uid}/${path}`, fields = { v: { stringValue: opt.v } };
  /* a save that must not overwrite somebody's newer one goes through commit, which checks the version */
  const guarded = opt.rev !== undefined, body = guarded ? { writes: [{ update: { name, fields }, currentDocument: opt.rev ? { updateTime: opt.rev } : { exists: false } }] } : opt.v === undefined ? undefined : { fields };
  const r = await fetch('https://firestore.googleapis.com/v1/' + (guarded ? root + ':commit' : name), { method: guarded ? 'POST' : opt.method || 'GET', headers: { Authorization: 'Bearer ' + await idToken(w), 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000) });
  const j = await r.json().catch(() => ({}));
  if (r.ok) return j;
  const e = j.error || {}, m = String(e.message);
  if (r.status === 404 && !/database .*does not exist/i.test(m)) return null;
  if (guarded && (r.status === 409 || e.status === 'FAILED_PRECONDITION' || e.status === 'ALREADY_EXISTS')) throw no('clash');
  console.error('sync store', r.status, e.status, m.slice(0, 200));
  throw no(r.status === 403 || r.status === 404 ? 'setup' : 'busy');
}

module.exports = async (req, res) => {
  const send = (status, body) => {
    res.statusCode = status;
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
  };
  try {
    const w = session.who(req);
    if (!w) throw no('login', 401);
    if (req.method === 'POST' && !session.ours(req)) throw no('origin', 403);
    if (req.method !== 'GET' && req.method !== 'POST') throw no('method', 405);
    if (!w.rt) throw no('again');
    if (req.method === 'GET') {
      const id = new URL(req.url, 'http://x').searchParams.get('blob');
      if (id !== null) {
        if (!BLOB.test(id)) throw no('bad', 400);
        const d = await store(w, 'blobs/' + id);
        return send(200, { ok: true, v: d ? d.fields.v.stringValue : null });
      }
      const L = (await store(w, 'data?pageSize=50')) || {}, docs = {};
      for (const d of L.documents || []) { const k = d.name.split('/').pop(); if (KEYS.has(k)) docs[k] = { v: d.fields.v.stringValue, rev: d.updateTime }; }
      return send(200, { ok: true, uid: w.uid, docs });
    }
    const b = await session.readBody(req, 4e6);
    if (b.blob !== undefined ? !BLOB.test(b.blob) || (b.v !== null && typeof b.v !== 'string') : !KEYS.has(b.key) || typeof b.v !== 'string') throw no('bad', 400);
    if (b.v && Buffer.byteLength(b.v) > MAX) throw no('big');
    if (b.blob !== undefined) {
      await store(w, 'blobs/' + b.blob, b.v === null ? { method: 'DELETE' } : { method: 'PATCH', v: b.v });
      return send(200, { ok: true });
    }
    const rev = typeof b.rev === 'string' ? b.rev : null;
    const d = await store(w, 'data/' + b.key, { v: b.v, rev });
    if (!d) throw no('clash'); /* it was removed meanwhile */
    return send(200, { ok: true, rev: d.writeResults[0].updateTime });
  } catch (e) {
    if (!e.why) console.error('sync', e.message);
    return send(e.status || 200, { ok: false, why: e.why || 'busy' });
  }
};
