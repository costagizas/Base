/* The front door: whoever opens the site without being logged in goes to /login/ first. Runs on Vercel, for the page itself only;
   /api and /assets stay open, because the scheduled workflows and the log-in page need them.
   api/session.js decides who is logged in. If accounts are switched off, or it can't answer, the site opens as before, so a
   fault there never locks everybody out. */
export const config = { matcher: ['/', '/index.html'] };

export default async function middleware(request) {
  const go = new Response(null, { headers: { 'x-middleware-next': '1' } });
  try {
    const r = await fetch(new URL('/api/session', request.url), { headers: { cookie: request.headers.get('cookie') || '' }, cache: 'no-store', signal: AbortSignal.timeout(5000) });
    const s = await r.json();
    if (!s.on || s.user) return go;
    return new Response(null, { status: 307, headers: { Location: new URL('/login/', request.url).href, 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('front door', e.message);
    return go;
  }
}
