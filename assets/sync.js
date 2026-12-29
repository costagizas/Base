/* Saves a person's own stuff to their account, so it is the same on every device they log in on. The browser's storage stays the
   working copy (base_* keys); this file compares it with the account's copy (api/sync.js) and merges the two, one entry at a time.
   For each entry we remember a short hash of what both sides last agreed on. An entry that still matches it here was not touched
   here, so the account's version wins; otherwise the one from here wins. That way a phone and a computer can both change things. */
(() => {
const LS = localStorage, ST = 'base_sync', AT = 'base_syncat';
const raw = k => LS.getItem('base_' + k);
const parse = (s, d) => s == null ? d : JSON.parse(s);
const put = (k, v) => LS.setItem('base_' + k, JSON.stringify(v));
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
function hash(v) {
  const s = JSON.stringify(v); let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/* ---- what gets saved ---- */
/* these belong to the device: the symbol on screen, the hidden menu and the stock last opened */
const HERE = new Set(['sel', 'sideH', 'rs', 'bds']);
const FK = ['wl', 'chat', 'ideas'];
/* The feed is mostly sample posts made on each device, so only the person's own part is saved: posts, replies, likes, reposts, bookmarks */
const kept = p => !!(p && (p.mine || p.bm || p.liked || p.rted || (p.rep || []).some(r => r.mine || r.liked)));
const byId = (L, f) => Object.fromEntries((Array.isArray(L) ? L : []).map(x => [x.id, f ? f(x) : x]));
const whole = k => ({ read: () => ({ ...parse(raw(k), {}) }), write: m => put(k, m) });
const DOCS = {
  prefs: {
    read() { const p = { ...parse(raw('prefs'), {}) }; for (const k of HERE) delete p[k]; if (!p.wl) delete p.wl; /* not filled in yet */ return p; },
    write(m) { const p = parse(raw('prefs'), {}), o = { ...m }; for (const k of HERE) if (has(p, k)) o[k] = p[k]; put('prefs', o); },
    /* a coin list the page works out again on every device */
    quiet: new Set(['xc'])
  },
  profile: whole('profile'),
  alerts: { list: 1, read: () => byId(parse(raw('alerts'), [])), write: m => put('alerts', Object.values(m).sort((a, b) => a.id - b.id)) },
  pxdraw: whole('pxdraw'),
  rxdraw: whole('rxdraw'),
  feed: {
    list: 1,
    read() {
      const F = parse(raw('feed'), {}), L = FK.flatMap(k => (F[k] || []).filter(kept).map(p => ({ k, p }))).sort((a, b) => b.p.ts - a.p.ts);
      let n = 0; return Object.fromEntries(L.filter(x => x.p.mine || ++n <= 300).map(x => [x.p.id, x]));
    },
    write(m) {
      const F = parse(raw('feed'), {}) || {}, out = { v: F.v || 0 };
      for (const k of FK) {
        out[k] = (F[k] || []).filter(p => !has(m, p.id) && !p.mine).map(p => kept(p) ? { ...p, bm: false, liked: false, rted: false, rep: (p.rep || []).filter(r => !r.mine).map(r => ({ ...r, liked: false })) } : p);
        out[k].push(...Object.values(m).filter(x => x.k === k).map(x => x.p));
        out[k].sort((a, b) => b.ts - a.ts);
      }
      put('feed', out);
    },
    /* like counts and trade results move by themselves on each device, so they don't count as a change */
    sig: ({ k, p }) => { const { likes, rp, rt, vw, status, shot, repFull, rep, bm, liked, rted, ...o } = p; return { k, o, f: [!!bm, !!liked, !!rted], r: (rep || []).filter(r => r.mine || r.liked).map(r => [r.u, r.text, !!r.liked]) }; }
  },
  chats: {
    list: 1, live: 1, /* the page reads these fresh each time, so no refresh is needed */
    read: () => byId(parse(raw('orchats'), []), ({ id, t, title, n, s }) => ({ id, t, title, n, s })),
    /* chats from another device are listed right away; the conversation itself is fetched when it is opened */
    write(m) {
      const L = byId(parse(raw('orchats'), []));
      put('orchats', Object.values(m).map(x => L[x.id] && L[x.id].t === x.t ? L[x.id] : x).sort((a, b) => b.t - a.t));
    }
  }
};
const sigOf = (d, v) => hash(d.sig ? d.sig(v) : v);
const hashes = (d, m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, sigOf(d, v)]));

/* base: the hashes both sides agreed on, or null when this browser has never been matched with the account.
   first: the site's starting values, so a new device's untouched settings never replace the ones the person picked. */
function merge(d, here, there, base, first) {
  const out = {}, B = base || (first ? hashes(d, first) : {});
  for (const k of new Set([...Object.keys(there), ...Object.keys(here)])) {
    const l = has(here, k) ? sigOf(d, here[k]) : undefined, r = has(there, k) ? sigOf(d, there[k]) : undefined, b = has(B, k) ? B[k] : undefined;
    let useHere;
    if (l === r) useHere = false;
    else if (base) useHere = l !== b;
    else useHere = r === undefined || (l !== undefined && l !== b && r === b);
    const from = useHere ? here : there;
    if (has(from, k)) out[k] = from[k];
  }
  return out;
}
const same = (d, a, b, skip) => { const x = hashes(d, a), y = hashes(d, b); return [...new Set([...Object.keys(x), ...Object.keys(y)])].every(k => x[k] === y[k] || (skip && skip.has(k))); };

/* ---- talking to the server ---- */
async function call(body, last) {
  const s = body && JSON.stringify(body);
  const r = await fetch('/api/sync', body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: s, keepalive: !!last && s.length < 60000 } : { cache: 'no-store' });
  return r.json();
}
async function blob(id) { const j = await (await fetch('/api/sync?blob=' + encodeURIComponent(id), { cache: 'no-store' })).json(); return j.ok ? j.v : null; }
const note = () => { try { return parse(LS.getItem(ST), null) || {}; } catch (e) { return {}; } };
const keep = s => LS.setItem(ST, JSON.stringify(s));

/* Pictures and long conversations are saved one by one, next to the list that names them, and only when they changed */
async function sendBlobs(S) {
  S.sent = S.sent || {};
  const list = [];
  for (const c of parse(raw('orchats'), [])) if (c.h) list.push(['c_' + c.id, String(c.t), c.h]);
  const pics = parse(raw('feedimg'), {}), F = parse(raw('feed'), {}) || {};
  for (const p of FK.flatMap(k => F[k] || [])) if (p.mine && p.img && pics[p.id]) list.push(['p_' + p.id, '1', pics[p.id]]);
  for (const [id, tag, v] of list) {
    if (S.sent[id] === tag) continue;
    const j = await call({ blob: id, v });
    if (j.ok || j.why === 'big') S.sent[id] = tag; else throw Object.assign(new Error('blob'), { why: j.why });
  }
}
async function dropBlobs(S, name, before, after) {
  const pre = name === 'chats' ? 'c_' : name === 'feed' ? 'p_' : '';
  if (!pre) return;
  for (const k of Object.keys(before || {})) if (!has(after, k) && (pre === 'c_' || k[0] === 'u' || S.sent[pre + k])) { await call({ blob: pre + k, v: null }); delete S.sent[pre + k]; }
}

const Z = {
  stop: false,      /* true once newer data was put in storage: the old page must not write over it before it reloads */
  state: '',        /* ok | again (log in again) | setup | busy | off */
  first: {}, onstate: null,
  kept, touch, sync, blob, logout,
  /* is this conversation safely in the account? */
  safe: c => ((note().sent || {})['c_' + c.id]) === String(c.t)
};
window.ZSync = Z;
const say = s => { Z.state = s; if (Z.onstate) Z.onstate(s); };

/* Whoever logged in before accounts were saved has no key for it yet: get one from the log-in the browser still holds */
let renewed = false;
async function renew() {
  if (renewed) return false; renewed = true;
  try {
    const c = await (await fetch('/api/session', { cache: 'no-store' })).json();
    if (!c.user || !c.firebase) return false;
    const fb = await import('/assets/firebase-auth.js');
    const a = fb.initializeAuth(fb.initializeApp(c.firebase), { persistence: [fb.indexedDBLocalPersistence, fb.browserLocalPersistence] });
    await a.authStateReady();
    const u = a.currentUser;
    if (!u || String(u.email).toLowerCase() !== String(c.user.email).toLowerCase()) return false;
    const j = await (await fetch('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: await u.getIdToken(true), refreshToken: u.refreshToken }) })).json();
    return !!j.ok;
  } catch (e) { return false; }
}

const wipe = () => { for (const k of ['prefs', 'profile', 'alerts', 'pxdraw', 'rxdraw', 'feed', 'orchats', 'feedimg', 'lvpx']) LS.removeItem('base_' + k); LS.removeItem(ST); };

let busy = null, more = false;
/* One full round. mode 'page': returns {changed, swapped} and leaves showing it to the page. mode 'login': before the site opens,
   so only a browser that has nothing of its own yet, or was matched before, is filled in. */
function sync(mode) {
  if (busy) { more = true; return busy; }
  busy = round(mode || 'page').catch(e => { say(e.why || 'off'); return {}; }).finally(() => { busy = null; if (more && !Z.stop) { more = false; touch(); } });
  return busy;
}
async function round(mode) {
  if (Z.stop) return {};
  let res = { changed: false, swapped: false };
  for (let go = 0; go < 4; go++) {
    let j = await call();
    if (!j.ok && j.why === 'again' && mode === 'page' && await renew()) j = await call();
    if (!j.ok) { say(j.why || 'busy'); return res; }
    let S = note();
    if (S.uid && S.uid !== j.uid) { wipe(); S = {}; res.swapped = true; Z.stop = mode === 'page'; } /* somebody else's things were in this browser */
    S.uid = j.uid; S.base = S.base || {}; S.rev = S.rev || {};
    if (mode === 'login' && !S.base.prefs && raw('prefs') && Object.keys(parse(raw('prefs'), {})).length > 1) { return res; } /* the page knows the starting values */
    keep(S);
    await sendBlobs(S); keep(S);
    let clash = false;
    for (const [name, d] of Object.entries(DOCS)) {
      const rem = j.docs[name], there = rem ? JSON.parse(rem.v) : {}, base = S.base[name] || null, first = Z.first[name];
      let next = merge(d, d.read(), there, base, first), rev = rem && rem.rev;
      if (name === 'chats') next = Object.fromEntries(Object.entries(next).sort((a, b) => b[1].t - a[1].t).slice(0, 25));
      if (!same(d, next, there) || (!rem && Object.keys(next).length)) {
        const w = await call({ key: name, v: JSON.stringify(next), rev: rev || null });
        if (w.why === 'clash') { clash = true; continue; }
        if (!w.ok) { say(w.why); if (w.why === 'big') continue; return res; }
        rev = w.rev;
        await dropBlobs(S, name, base, next);
      }
      /* the page may have written since, so compare with what is there now */
      const now = d.read(), fin = merge(d, now, next, base, first), nh = hashes(d, next), lh = hashes(d, now);
      const show = !same(d, now, fin, d.quiet);
      const fill = show && (mode === 'login' || d.live || res.swapped || (Z.canApply && Z.canApply())), agreed = {};
      if (show && !d.live) res.changed = true;
      if (fill) {
        if (mode === 'page' && !d.live) Z.stop = true;
        d.write(fin); Object.assign(agreed, nh);
      } else for (const k of new Set([...Object.keys(nh), ...Object.keys(lh), ...Object.keys(base || {})])) {
        if (nh[k] === lh[k]) { if (nh[k] !== undefined) agreed[k] = nh[k]; }
        else if (base && base[k] !== undefined) agreed[k] = base[k];
      }
      /* never matched before and not shown yet: stay unmatched, so the next round still lets the account win */
      if (base || fill || !show) S.base[name] = agreed; else delete S.base[name];
      S.rev[name] = same(d, d.read(), next) ? rev || null : false;
      keep(S);
    }
    if (!clash) { say('ok'); return res; }
  }
  say('busy'); return res;
}

/* A change made on this page: send only the lists that changed. If another device was faster, a full round sorts it out. */
let timer = 0, lastAt = 0;
function touch() {
  if (Z.stop) return;
  if (busy) { more = true; return; }
  if (!Z.state || Z.state === 'again' || Z.state === 'setup') return;
  if (!timer) timer = setTimeout(() => quick(), Math.max(2000, 8000 - (Date.now() - lastAt)));
}
async function quick(last) {
  clearTimeout(timer); timer = 0;
  if (Z.stop || busy) return;
  lastAt = Date.now();
  if (Z.state !== 'ok') return last ? undefined : void sync('page').then(Z.after);
  const S = note(); if (!S.base) return;
  const todo = Object.entries(DOCS).map(([name, d]) => { const m = d.read(), h = hashes(d, m); return { name, d, m, h }; })
    .filter(x => JSON.stringify(sorted(x.h)) !== JSON.stringify(sorted(S.base[x.name] || {})));
  if (!todo.length) return;
  if (!last && todo.some(x => S.rev[x.name] === false || S.rev[x.name] === undefined)) return void sync('page').then(Z.after);
  const run = async () => {
    try {
      if (!last) await sendBlobs(S);
      const done = await Promise.all(todo.filter(x => S.rev[x.name] !== false && S.rev[x.name] !== undefined).map(async x => {
        const w = await call({ key: x.name, v: JSON.stringify(x.m), rev: S.rev[x.name] }, last);
        if (w.ok) { const old = S.base[x.name]; S.base[x.name] = x.h; S.rev[x.name] = w.rev; if (!last) await dropBlobs(S, x.name, old, x.h); }
        return w;
      }));
      if (last) await sendBlobs(S);
      keep(S);
      const bad = done.find(w => !w.ok);
      if (bad && bad.why === 'clash') return true;
      say(bad ? bad.why : 'ok');
    } catch (e) { say(e.why || 'off'); }
  };
  busy = run(); const clash = await busy; busy = null;
  if (clash) return void sync('page').then(Z.after);
  if (more) { more = false; touch(); }
}
const sorted = o => Object.keys(o).sort().map(k => [k, o[k]]);

/* Log out: once everything is safely in the account, take it off this browser, in case it is shared */
async function logout() {
  const r = await Promise.race([(async () => { while (busy) await busy; return sync('page'); })(), new Promise(f => setTimeout(f, 6000))]);
  if (!r || Z.state !== 'ok') return;
  let th = ''; try { th = parse(raw('prefs'), {}).th; } catch (e) {}
  Z.stop = true; wipe(); if (th) put('prefs', { th });
}

/* ---- the site itself ---- */
Z.start = ({ first, toast }) => {
  Z.first = first;
  let hands = false; const born = Date.now(), mark = () => { hands = true; };
  for (const e of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(e, mark, { passive: true, once: true });
  /* put the account's version on screen by itself only while the page has just opened and nobody has touched it */
  const recent = () => { try { return Date.now() - +(sessionStorage.getItem(AT) || 0) < 20000; } catch (e) { return true; } };
  let force = false;
  Z.canApply = () => force || (!hands && Date.now() - born < 12000 && !recent());
  const reload = () => { try { sessionStorage.setItem(AT, Date.now()); } catch (e) {} LS.setItem(AT, Date.now()); location.reload(); };
  let told = 0;
  Z.after = r => {
    if (Z.stop) return reload();
    if (r && r.changed && Date.now() - told > 60000) {
      told = Date.now();
      toast('<b>You made changes on another device</b><br>Click to show them here.', () => { force = true; sync('page').then(x => { force = false; Z.after(x); }); });
    }
  };
  /* another tab of this browser just loaded newer data */
  addEventListener('storage', e => { if (e.key === AT) { Z.stop = true; if (document.hidden) location.reload(); else toast('<b>Your account was updated in another tab</b><br>Click to refresh.', () => location.reload()); } });
  let seen = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (Z.state === 'ok') quick(true); return; }
    if (Date.now() - seen < 30000) return;
    /* back on a phone or tablet: show the newest straight away, unless they are in the middle of typing */
    seen = Date.now(); force = matchMedia('(pointer:coarse)').matches && !/^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName);
    sync('page').then(r => { force = false; Z.after(r); });
  });
  sync('page').then(Z.after);
};
})();
