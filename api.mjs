// London 2147: the part that remembers. It keeps citizens, votes and ideas in Netlify's own storage.
//   c/<number>        one citizen: a scrambled copy of their private key, and where they are in the game
//   v/<issue>/<number> one vote. It can be written once and never changed.
//   i/<issue>/<number> one idea for the State, and Shaney's decision on it
//   e/<number>        an email address. Only used once CONTACT_EMAIL is set, because the privacy notice needs a contact.
import { getStore } from '@netlify/blobs';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

const ISSUE = '1', NEED = 5, MAX = 40000;
const db = () => getStore({ name: 'london2147', consistency: 'strong' });
const env = k => (process.env[k] || (k === 'CONTACT_EMAIL' ? 'actalondon2147@gmail.com' : '')).trim();   // the contact shown on the privacy page
const hash = s => createHash('sha256').update(String(s)).digest('hex');
const same = (a, b) => timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
const out = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const NUM = /^\d{8}$/, VOTES = ['For', 'Against', 'Abstain'], KINDS = ['elite', 'full', 'ord', 'obs', 'low', 'pure'];
const KEYS = ['at', 'ans', 'shown', 'vote', 'cast', 'rep', 'bad', 'told', 'hunted', 'word', 'alive', 'fell', 'spent', 'shut2', 'shut3', 'cw', 'told2', 'likes', 'said', 'nu', 'idea', 'look', 'door', 'sub', 'pn', 'test', 'order', 'g', 'a', 'n'];

// Nothing a player sends is trusted: only known fields are kept, and no text can hold code.
function scrub(v, deep = 0) {
  if (typeof v === 'string') return v.slice(0, 300).replace(/[<>"&`]/g, '');
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'boolean' || v === null) return v;
  if (deep > 5) return null;
  if (Array.isArray(v)) return v.slice(0, 200).map(x => scrub(x, deep + 1));
  if (typeof v === 'object') return Object.fromEntries(Object.entries(v).slice(0, 200).filter(([k]) => /^[\w-]{1,40}$/.test(k) && k !== '__proto__').map(([k, x]) => [k, scrub(x, deep + 1)]));
  return null;
}
function clean(s) {
  const o = {};
  for (const k of KEYS) if (s && k in s) o[k] = scrub(s[k]);
  if (!Array.isArray(o.ans) || o.ans.length !== 10 || !o.ans.every(x => Number.isInteger(x) && x >= 0 && x <= 3)) return null;
  if (!Array.isArray(o.rep)) o.rep = [];
  o.rep = [...new Set(o.rep.filter(x => typeof x === 'string'))].slice(0, 20);
  if (!VOTES.includes(o.vote)) { o.vote = ''; o.cast = false; }
  o.idea = { t: typeof s.idea?.t === 'string' ? s.idea.t.replace(/[<>]/g, '').trim().slice(0, 240) : '', ok: false };
  return o;
}
async function body(req) {
  const t = await req.text();
  if (t.length > MAX) throw 413;
  try { const o = JSON.parse(t || '{}'); if (!o || typeof o !== 'object') throw 0; return o; } catch { throw 400; }
}
async function citizen(req, s) {                      // the number alone is never enough: it is printed on a card people share
  const num = req.headers.get('x-citizen') || '', key = req.headers.get('x-key') || '';
  if (!NUM.test(num) || !key) throw 401;
  const c = await s.get('c/' + num, { type: 'json' });
  if (!c || !same(hash(key), c.hash)) throw 401;
  return c;
}
async function keep(s, c, state, seen) {               // save the game, then the vote and the idea, each of which counts once
  const idea = await s.get(`i/${ISSUE}/${c.num}`, { type: 'json' });
  const won = idea?.ok === true;
  const marks = state.rep.length + (state.cw?.done === true && state.cw.t > 0 && state.cw.t <= 300 ? 1 : 0) + (won ? NEED : 0);
  let voted = await s.get(`v/${ISSUE}/${c.num}`, { type: 'json' });
  if (!voted && state.cast && state.vote && state.sub && marks >= NEED) {
    const v = { num: c.num, vote: state.vote, k: c.k, at: new Date().toISOString() };
    const r = await s.setJSON(`v/${ISSUE}/${c.num}`, v, { onlyIfNew: true });
    voted = r.modified ? v : await s.get(`v/${ISSUE}/${c.num}`, { type: 'json' });
  }
  state.cast = !!voted; if (voted) state.vote = voted.vote;
  if (!idea && state.idea.t.length > 4 && state.sub && !state.hunted) await s.setJSON(`i/${ISSUE}/${c.num}`, { num: c.num, t: state.idea.t, ok: null, at: new Date().toISOString() }, { onlyIfNew: true });
  state.idea = idea ? { t: idea.t, ok: won } : state.idea;
  c.state = state; c.p = Math.max(0, Math.min(100, Math.round(+seen?.p || 0))); c.updated = new Date().toISOString();
  await s.setJSON('c/' + c.num, c);
  return { ok: true, idea: state.idea.ok, cast: state.cast };
}
const kind = k => KINDS.includes(k) ? k : 'ord';
async function all(s, prefix) {
  const { blobs } = await s.list({ prefix }), L = [];
  for (let i = 0; i < blobs.length; i += 25) L.push(...await Promise.all(blobs.slice(i, i + 25).map(b => s.get(b.key, { type: 'json' }))));
  return L.filter(Boolean);
}
const wipe = (s, num) => Promise.all([`c/${num}`, `v/${ISSUE}/${num}`, `i/${ISSUE}/${num}`, `e/${num}`].map(k => s.delete(k)));

export default async function handler(req) {
  const path = new URL(req.url).pathname.replace(/^\/api\/?/, ''), M = req.method;
  try {
    if (path === 'config' && M === 'GET') return out({ save: true, contact: env('CONTACT_EMAIL') });
    const s = db();
    if (path === 'citizen') {
      if (M === 'POST') {
        const b = await body(req), state = clean(b.state); if (!state) return out({ error: 'bad state' }, 400);
        const key = randomBytes(18).toString('base64url'); let num = NUM.test(b.num) ? b.num : '';
        for (let n = 0; n < 8; n++) {                  // every number belongs to one person
          if (!num) num = String(randomInt(0, 1e8)).padStart(8, '0');
          const c = { num, hash: hash(key), k: kind(b.k), created: new Date().toISOString(), state };
          const r = await s.setJSON('c/' + num, c, { onlyIfNew: true });
          if (r.modified) return out({ num, key, ...await keep(s, c, state, b) });
          num = '';
        }
        return out({ error: 'try again' }, 503);
      }
      const c = await citizen(req, s);
      if (M === 'GET') {
        const [v, i] = await Promise.all([s.get(`v/${ISSUE}/${c.num}`, { type: 'json' }), s.get(`i/${ISSUE}/${c.num}`, { type: 'json' })]);
        if (v) { c.state.cast = true; c.state.vote = v.vote; } if (i) c.state.idea = { t: i.t, ok: i.ok === true };
        return out({ num: c.num, state: c.state });
      }
      if (M === 'PUT') { const b = await body(req), state = clean(b.state); if (!state) return out({ error: 'bad state' }, 400); c.k = kind(b.k); return out(await keep(s, c, state, b)); }
      if (M === 'DELETE') { await wipe(s, c.num); return out({ ok: true }); }
    }
    if (path === 'email' && M === 'POST') {
      if (!env('CONTACT_EMAIL')) return out({ error: 'off' }, 403);
      const c = await citizen(req, s), b = await body(req), mail = String(b.email || '').trim().toLowerCase();
      if (mail.length > 200 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(mail)) return out({ error: 'bad email' }, 400);
      await s.setJSON('e/' + c.num, { num: c.num, email: mail, news: b.news === true, at: new Date().toISOString() });
      return out({ ok: true });
    }
    if (path.startsWith('admin/')) {
      const pass = env('ADMIN_KEY'); if (pass.length < 12) return out({ error: 'setup' }, 503);
      if (!same(req.headers.get('x-admin') || '', pass)) return out({ error: 'no' }, 401);
      if (path === 'admin/all' && M === 'GET') {
        const [c, v, i, e] = await Promise.all([all(s, 'c/'), all(s, `v/${ISSUE}/`), all(s, `i/${ISSUE}/`), all(s, 'e/')]);
        return out({ citizens: c.map(x => ({ num: x.num, p: x.p, k: x.k, created: x.created, updated: x.updated })), votes: v, ideas: i, emails: e });
      }
      const b = await body(req); if (!NUM.test(b.num)) return out({ error: 'bad number' }, 400);
      if (path === 'admin/idea' && M === 'POST') { const k = `i/${ISSUE}/${b.num}`, i = await s.get(k, { type: 'json' }); if (!i) return out({ error: 'none' }, 404); i.ok = b.ok === true; await s.setJSON(k, i); return out({ ok: true }); }
      if (path === 'admin/delete' && M === 'POST') { await wipe(s, b.num); return out({ ok: true }); }
    }
    return out({ error: 'not found' }, 404);
  } catch (x) {
    if (typeof x === 'number') return out({ error: x === 401 ? 'not on file' : 'bad request' }, x);
    console.error(x); return out({ error: 'storage' }, 500);
  }
}
export const config = { path: '/api/*', rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
