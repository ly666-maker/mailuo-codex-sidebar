import { createServer } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { validId } from './catalog.mjs';

export const secret = () => randomBytes(32).toString('base64url');
const assets = new Map([['/', ['index.html','text/html']], ['/app.js',['app.js','text/javascript']],
  ['/style.css',['style.css','text/css']], ['/icon.svg',['icon.svg','image/svg+xml']]]);

async function body(req) {
  let raw = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 8192) throw new RangeError('内容太长。');
  }
  try { return JSON.parse(raw || '{}') || {}; } catch { throw new RangeError('请求格式不正确。'); }
}

export function makeServer({ workspace, admin, getThread, shutdown, navigate }) {
  const tickets = new Map();
  const sessions = new Map();
  const idleLimit = 12 * 3600000;
  let touched = Date.now();
  const server = createServer(async (req,res) => {
    res.setHeader('Content-Type','application/json; charset=utf-8');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; connect-src 'self'; img-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    function send(code, value) {
      res.statusCode = code;
      res.end(value === undefined ? undefined : JSON.stringify(value));
    }
    const host = '127.0.0.1:' + server.address()?.port;
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host))
      return send(403);
    try {
      const url = new URL(req.url, 'http://' + host);
      const asset = assets.get(url.pathname);
      if (asset && req.method === 'GET') {
        res.setHeader('Content-Type',asset[1]+'; charset=utf-8');
        return res.end(readFileSync(new URL('../web/'+asset[0],import.meta.url)));
      }
      const auth = req.headers.authorization;
      if (url.pathname === '/presence' && req.method === 'POST' && auth === 'Bearer ' + admin) {
        const { id } = await body(req);
        if (!validId(id)) return send(400);
        let visibleAt = 0;
        for (const session of sessions.values()) {
          if (session.id === id) visibleAt = Math.max(visibleAt,session.visibleAt || 0);
        }
        return send(200,{visibleAt});
      }
      if (url.pathname === '/ticket' && req.method === 'POST' && auth === 'Bearer ' + admin) {
        const id = getThread((await body(req)).id);
        if (!validId(id)) return send(403);
        touched = Date.now();
        for (const [k,v] of tickets) if (v.until < touched) tickets.delete(k);
        const ticket = secret();
        tickets.set(ticket,{id,until:touched+120000});
        return send(200, {url:'http://' + host + '/#ticket=' + ticket});
      }
      if (url.pathname === '/stop' && req.method === 'POST' && auth === 'Bearer ' + admin) {
        send(200,{ok:true});
        return shutdown();
      }
      if (url.pathname === '/session' && req.method === 'POST') {
        const { ticket } = await body(req);
        const item = tickets.get(ticket);
        tickets.delete(ticket);
        if (!item || item.until < Date.now()) return send(401);
        // Different panels can start on the same thread. Keep their navigation
        // grants separate, even when they follow the desktop at different times.
        const session = secret();
        sessions.set('Bearer ' + session, { id:item.id, seen:new Map(), shown:new Set(), touched:Date.now() });
        return send(200,{session,id:item.id});
      }
      if (url.pathname === '/navigate' && req.method === 'POST') {
        const session = sessions.get(auth);
        if (!session) return send(401);
        const { id, target } = await body(req);
        if (!validId(id) || !validId(target)) return send(400);
        if (session.id !== id || !workspace.canNavigate(target, session)) return send(403);
        if (!navigate) return send(503);
        await navigate(target);
        return send(200,{ok:true});
      }
      if (url.pathname === '/view' && req.method === 'GET') {
        const id = url.searchParams.get('id');
        if (!validId(id)) return send(400);
        const session = sessions.get(auth);
        if (!session || session.id !== id) return send(401);
        session.touched = touched = Date.now();
        const result = workspace.view({
          id, pin:url.searchParams.get('pin'), fallback:url.searchParams.get('fallback'), seen:session.seen
        });
        session.shown = new Set(result.connections.map(t => t.id));
        session.visibleAt = url.searchParams.get('visible') === '1' ? touched : 0;
        const payload = JSON.stringify(result);
        const tag = '"' + createHash('sha256').update(payload).digest('base64url') + '"';
        res.setHeader('ETag',tag);
        if (req.headers['if-none-match'] === tag) return send(304);
        return res.end(payload);
      }
      return send(404);
    } catch (e) {
      if (e instanceof RangeError) return send(400,{error:e.message});
      return send(503,{error:'本地记录暂时不可用，正在重试。'});
    }
  });
  server.requestTimeout = 10000;
  const idle = setInterval(() => {
    const now = Date.now();
    for (const [key, session] of sessions) if (now - session.touched > idleLimit) sessions.delete(key);
    if (now - touched > idleLimit) shutdown();
  },60000).unref();
  server.once('close',() => clearInterval(idle));
  return server;
}
