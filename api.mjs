// London 2147: the part that remembers. It keeps citizens, votes and ideas in Netlify's own storage.
//   c/<number>        one citizen: a scrambled copy of their private key, and where they are in the game
//   v/<issue>/<number> one vote. It can be written once and never changed.
//   i/<issue>/<number> one idea for the State, and Shaney's decision on it
//   e/<number>        an email address, kept once its owner has typed in the code we sent to it
//   result/<issue>    the result of the vote, once Shaney has announced it. Nobody can vote after that
//   p/<email hash>/<subscription>  a paid subscription, as Payhip reported it: when it began, and when it ends
//   h/<email hash>    the one citizen that email belongs to. Take the test again and you keep your number, your vote and your paper
//   l/<number>        which email a citizen has proved is theirs
//   k/<number>        a code we have emailed, scrambled, waiting to be typed in
//   r/<who>           how many codes have been asked for lately, so nobody can flood an inbox
//   f/<number>        a free pass, given in the office
//   paper/<issue>     pages 2 to 16. They are put in through the office, never through the public files.
//   pay               whether subscribing costs money yet. Until it is on, everybody can read everything.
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
  if (!c || ![c.hash, ...(c.more || [])].some(k => same(hash(key), k))) throw 401;      // one key for each device, the last four
  return c;
}
const mailOf = m => { m = String(m || '').trim().toLowerCase(); return m.length <= 200 && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(m) ? m : ''; };
const PAYLINK = 'https://payhip.com/order?link=2iDEJ&pricing_plan=lKzy2lM8BX';
const paying = async s => (await s.get('pay', { type: 'json' }))?.on === true && !!env('PAYHIP_KEY');
const live = p => !p.ended || p.ended > Date.now();
async function paidUp(s, num) {                        // the site decides who has subscribed, never the player's browser
  if (await s.get('f/' + num, { type: 'json' })) return true;
  const l = await s.get('l/' + num, { type: 'json' }); if (!l) return false;
  const h = await s.get('h/' + l.h, { type: 'json' }); if (!h?.nums?.includes(num)) return false;
  return (await all(s, `p/${l.h}/`)).some(live);
}
// Someone who cancels has paid to the end of their month (or year), so they keep the paper until then.
function paidTo(start, at, year) {
  for (let n = 1; n < 1200; n++) { const d = new Date(start), day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n * (year ? 12 : 1));
    d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate())); if (+d >= at - 36e5) return +d; }
  return at;
}
// Emails go out through Brevo. A code proves that an email belongs to the person typing it.
// The words are all written here. Nothing a player types ever goes into an email, so the site cannot be used to send rubbish to people.
const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const FACE = "'Hammersmith One','Gill Sans','Trebuchet MS',Calibri,sans-serif";
const P = (t, css = '') => `<p style="margin:0 0 16px;font:18px/1.5 ${FACE};color:#e9e3da;${css}">${t}</p>`;
const home = () => (/^https:\/\/[\w.-]+$/.exec(env('URL')) || ['https://funny-centaur-3bb0ed.netlify.app'])[0];
const frame = (title, inner, foot) => `<!DOCTYPE html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>${esc(title)}</title></head><body style="margin:0;padding:0;background:#000000"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#000000" style="background:#000000"><tr><td align="center" style="padding:28px 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px"><tr><td style="padding:0 0 14px;border-bottom:4px solid #ff6a00;font:34px/1 ${FACE};color:#ff6a00">LONDON 2147</td></tr><tr><td style="padding:26px 0 10px"><h1 style="margin:0 0 18px;font:400 27px/1.2 ${FACE};color:#ff6a00">${esc(title)}</h1>${inner}</td></tr><tr><td style="padding:18px 0 0;border-top:1px solid #5a2a08;font:14px/1.5 ${FACE};color:#b9aea2">${foot} London 2147 is a work of fiction and a game by Shayney Studios. <a href="${home()}/privacy.html" style="color:#ff9a55">Privacy</a></td></tr></table></td></tr></table></body></html>`;
const codeMail = code => ({ subject: 'Your London 2147 code', text: `Your code is ${code}\n\nType it into London 2147 to show that this email address is yours. It works for 15 minutes.\n\nIf you did not ask for it, you can ignore this email. Nobody can use your address without the code.\n\nLondon 2147 is a work of fiction and a game by Shayney Studios.`,
  html: frame('Prove who you are', P('The State does not take your word for it. Type this code into London 2147.') + `<p style="margin:0 0 18px;padding:16px 10px;background:#ff6a00;color:#000000;text-align:center;font:38px/1.1 ${FACE};letter-spacing:8px">${code}</p>` + P('It works for 15 minutes.'), 'If you did not ask for this code, you can ignore this email. Nobody can use your address without it.') });
const RES = { full: ['Fully compliant', 'You are an exemplary citizen. London thanks you. No further action is needed.'], ord: ['Ordinary citizen', 'You may continue as normal.'], obs: ['Under observation', 'You have done nothing wrong yet. Report to have your barcode checked.'],
  low: ['Flagged for hunting', 'Report for assimilation.'], elite: ['Elite', 'The rules are for other people.'], pure: ['Rejected', 'No reading could be taken. Report for assimilation.'] };
const EXTRA = { glitch: 'We read your file before they did. Look for us.', savant: 'You saw the colours, didn’t you?' };
function letterMail({ num, k, p, sub, news, x, sv, key }) {
  const id = `LDN ${num.slice(0, 4)} ${num.slice(4)}`, [st, line] = RES[k] || RES.ord, extra = EXTRA[x] || '', link = `${home()}/#${num}.${key}`;
  const L = [line, 'In issue seven, a thousand Founding Citizen places will open. ' + (sub ? 'Your number is on the list as pending. If you miss a month, it comes off.' : 'Subscribe now and your number goes on the list as pending. If you don’t miss a month, you will be offered a place before the public.'),
    'Keep your citizen number. You will need it to return.', (news ? 'The next Acta London will be sent to you. You will be assessed again when it arrives.' : 'You chose not to receive Acta London. Check the site when the next issue is out. You will be assessed again then.') + ' Your percentage can go down.'];
  const w = Math.max(2, Math.min(100, p));
  return { subject: 'A letter from the State', text: [`Citizen ${id}${sv}, your compliance is ${p}%.`, `Status: ${st}`, ...L, ...(extra ? [extra] : []), `Return to London: ${link}`, 'This link opens your own file, so do not share it.', 'You are getting this because you took the test at London 2147 and typed in the code we sent. London 2147 is a work of fiction and a game by Shayney Studios.'].join('\n\n'),
    html: frame('A letter from the State', P(`Citizen ${id}${sv ? `<span style="color:#ff6a00">${sv}</span>` : ''}, your compliance is`, 'margin:0 0 4px') + `<p style="margin:0 0 10px;font:64px/1 ${FACE};color:#ff6a00">${p}%</p><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px;border:2px solid #ff6a00"><tr><td style="padding:3px"><table role="presentation" width="${w}%" cellpadding="0" cellspacing="0"><tr><td bgcolor="#ff6a00" height="16" style="height:16px;line-height:16px;font-size:1px;background:#ff6a00">&nbsp;</td></tr></table></td></tr></table>`
      + P(`Status: <span style="color:#ff6a00">${esc(st)}</span>`, 'font-size:22px') + L.map(t => P(esc(t))).join('') + (extra ? `<p style="margin:0 0 20px;padding:12px 14px;border-left:4px solid #ff6a00;font:700 18px/1.5 'Courier New',Courier,monospace;color:#ffffff">${esc(extra)}</p>` : '')
      + `<p style="margin:24px 0 10px"><a href="${link}" style="display:block;padding:16px 10px;background:#ff6a00;color:#000000;text-align:center;text-decoration:none;font:700 20px/1.2 ${FACE}">Return to London</a></p>` + P('This button opens your own file, so do not forward this letter.', 'font-size:15px;color:#b9aea2'),
      'You are getting this because you took the test at London 2147 and typed in the code we sent.') };
}
async function post(s, to, m) {                        // '' when it has gone, or what went wrong
  const key = env('BREVO_KEY'), from = env('CONTACT_EMAIL'); if (!key) return 'nomail';
  if (s && await tooMany(s, 'day', 280, 864e5)) return 'day';                            // Brevo's free plan stops at 300 a day
  try {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', { method: 'POST', signal: AbortSignal.timeout(8000), headers: { 'api-key': key, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender: { name: 'London 2147', email: from }, replyTo: { email: from }, to: [{ email: to }], subject: m.subject, textContent: m.text, htmlContent: m.html }) });
    if (r.ok) return ''; const o = await r.json().catch(() => ({})); console.error('Brevo', r.status, o.code); return `${r.status} ${String(o.message || o.code || '').slice(0, 200)}`;
  } catch (x) { console.error('Brevo', x.name); return 'Brevo did not answer'; }
}
// A new code, unless somebody is asking for too many. ip is only ever kept scrambled, and for a day at most.
async function sendCode(s, num, mail, ip, extra) {
  const h = hash(mail), who = ip ? 'ip' + hash(ip + env('ADMIN_KEY')).slice(0, 24) : '';
  if (!env('BREVO_KEY')) return out({ error: 'mail' }, 503);
  if (await tooMany(s, num, 5, 36e5) || await tooMany(s, h, 5, 36e5) || (who && await tooMany(s, who, 15, 36e5))) return out({ error: 'too many' }, 429);
  const code = String(randomInt(0, 1e6)).padStart(6, '0');
  await s.setJSON('k/' + num, { h, code: hash(num + code), until: Date.now() + 9e5, n: 0, ...extra });
  return await post(s, mail, codeMail(code)) ? out({ error: 'mail' }, 502) : out({ code: true });
}
async function sendLetter(s, c, w, key) {              // the address has been proved: keep it, and send the letter
  const sub = await paying(s) ? await paidUp(s, c.num) : c.state.sub === true;
  const bad = await tooMany(s, 'l' + hash(w.mail), 5, 864e5) ? 'many' : await post(s, w.mail, letterMail({ num: c.num, k: c.k, p: c.p, sub, news: w.news, x: w.x, sv: w.sv, key }));
  await s.setJSON('e/' + c.num, { num: c.num, email: w.mail, news: w.news, ok: true, letter: bad ? '' : ISSUE, at: new Date().toISOString() });
  return !bad;
}
async function tooMany(s, who, most, span) {
  const k = 'r/' + who, now = Date.now(), r = await s.get(k, { type: 'json' }), o = r && now - r.at < span ? r : { at: now, n: 0 };
  if (o.n >= most) return true; o.n++; await s.setJSON(k, o); return false;
}
// This person has shown the email is theirs. One email is one citizen: if it already has one, they get that number back, with the new test on it.
async function prove(s, c, h, token) {
  const [was, mine] = await Promise.all([s.get('h/' + h, { type: 'json' }), s.get('l/' + c.num, { type: 'json' })]);
  const t = token || randomBytes(18).toString('base64url'), keys = was?.keys || [], old = was?.nums?.[0], o = old && old !== c.num ? await s.get('c/' + old, { type: 'json' }) : null;
  let me = c, key = '';
  if (o) {
    key = randomBytes(18).toString('base64url'); o.more = [hash(key), ...(o.more || [])].slice(0, 3); me = o;
    if (!mine || mine.h === h) {                        // a fresh test, by somebody we know: move it across, and drop the spare number
      const n = c.state; o.state = { ...o.state, ...Object.fromEntries(['at', 'ans', 'shown', 'test', 'order', 'g', 'a', 'n', 'door'].filter(k => k in n).map(k => [k, n[k]])) }; o.p = c.p; o.k = c.k;
      if (o.k !== 'low') o.state.hunted = false;
    }
    o.updated = new Date().toISOString(); await s.setJSON('c/' + o.num, o); if (!mine || mine.h === h) await wipe(s, c.num);
  } else if (mine && mine.h !== h) { const p = await s.get('h/' + mine.h, { type: 'json' }); if (p?.nums?.[0] === c.num) await s.setJSON('h/' + mine.h, { ...p, nums: [] }); }   // they have changed address
  await s.setJSON('h/' + h, { nums: [me.num], keys: token ? keys : [hash(t), ...keys].slice(0, 5) }); await s.setJSON('l/' + me.num, { h });
  return { t, me, key, swap: key ? { num: me.num, key } : undefined };
}
async function payhip(req, s) {                        // Payhip tells us when a subscription starts or ends
  const key = env('PAYHIP_KEY'); if (!key) return out({ error: 'setup' }, 503);
  const t = await req.text(); if (t.length > MAX) throw 413;
  let b; try { b = JSON.parse(t); } catch { b = Object.fromEntries(new URLSearchParams(t)); }
  if (!b || typeof b.signature !== 'string' || !same(b.signature.toLowerCase(), hash(key))) return out({ error: 'no' }, 401);
  if (b.type !== 'subscription.created' && b.type !== 'subscription.deleted') return out({ ok: true });
  const mail = mailOf(b.customer_email), id = String(b.subscription_id || '').replace(/[^\w-]/g, '').slice(0, 60); if (!mail || !id) return out({ error: 'bad' }, 400);
  const ms = x => { const n = +x; return n > 0 ? (n < 1e11 ? n * 1000 : n) : Date.now(); }, began = ms(b.date_subscription_started), plan = String(b.plan_name || '').slice(0, 80);
  const k = `p/${hash(mail)}/${id}`, p = { id, email: mail, plan, began };
  if (b.type === 'subscription.created') await s.setJSON(k, p, { onlyIfNew: true });          // a late "started" never undoes an "ended"
  else await s.setJSON(k, { ...p, ended: paidTo(began, ms(b.date_subscription_deleted), /year|annual/i.test(plan)) });
  return out({ ok: true });
}
async function keep(s, c, state, seen) {               // save the game, then the vote and the idea, each of which counts once
  const idea = await s.get(`i/${ISSUE}/${c.num}`, { type: 'json' });
  const won = idea?.ok === true, pay = await paying(s); if (pay) state.sub = await paidUp(s, c.num);
  const marks = state.rep.length + (state.cw?.done === true && state.cw.t > 0 && state.cw.t <= 300 ? 1 : 0) + (won ? NEED : 0);
  let voted = await s.get(`v/${ISSUE}/${c.num}`, { type: 'json' });
  if (!voted && state.cast && !await s.get('result/' + ISSUE, { type: 'json' }) && state.vote && state.sub && marks >= NEED) {
    const v = { num: c.num, vote: state.vote, k: c.k, at: new Date().toISOString() };
    const r = await s.setJSON(`v/${ISSUE}/${c.num}`, v, { onlyIfNew: true });
    voted = r.modified ? v : await s.get(`v/${ISSUE}/${c.num}`, { type: 'json' });
  }
  state.cast = !!voted; if (voted) state.vote = voted.vote;
  if (!idea && state.idea.t.length > 4 && state.sub && !state.hunted) await s.setJSON(`i/${ISSUE}/${c.num}`, { num: c.num, t: state.idea.t, ok: null, at: new Date().toISOString() }, { onlyIfNew: true });
  state.idea = idea ? { t: idea.t, ok: won } : state.idea;
  c.state = state; c.p = Math.max(0, Math.min(100, Math.round(+seen?.p || 0))); c.updated = new Date().toISOString();
  await s.setJSON('c/' + c.num, c);
  return { ok: true, idea: state.idea.ok, cast: state.cast, ...(pay ? { sub: state.sub } : {}) };
}
const kind = k => KINDS.includes(k) ? k : 'ord';
async function all(s, prefix) {
  const { blobs } = await s.list({ prefix }), L = [];
  for (let i = 0; i < blobs.length; i += 25) L.push(...await Promise.all(blobs.slice(i, i + 25).map(b => s.get(b.key, { type: 'json' }))));
  return L.filter(Boolean);
}
const wipe = async (s, num) => { const l = await s.get('l/' + num, { type: 'json' }), h = l && await s.get('h/' + l.h, { type: 'json' });
  if (h?.nums?.[0] === num) await s.setJSON('h/' + l.h, { ...h, nums: [] });           // the email is free to have a new citizen
  return Promise.all([`c/${num}`, `v/${ISSUE}/${num}`, `i/${ISSUE}/${num}`, `e/${num}`, `l/${num}`, `f/${num}`, `k/${num}`, `r/${num}`].map(k => s.delete(k))); };

export default async function handler(req, ctx) {
  const path = new URL(req.url).pathname.replace(/^\/api\/?/, ''), M = req.method;
  try {
    if (path === 'config' && M === 'GET') { let pay = false, result = null, back = ''; try { back = (await db().get('back', { type: 'json' }))?.url || ''; pay = await paying(db()); result = await db().get('result/' + ISSUE, { type: 'json' }); } catch {} return out({ save: true, result, back, contact: env('CONTACT_EMAIL'), pay, mail: !!env('BREVO_KEY') }); }
    const s = db();
    if (path === 'payhip' && M === 'POST') return await payhip(req, s);
    if (path === 'result' && M === 'GET') return out({ result: await s.get('result/' + ISSUE, { type: 'json' }) });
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
        if (await paying(s)) c.state.sub = await paidUp(s, c.num);
        return out({ num: c.num, state: c.state });
      }
      if (M === 'PUT') { const b = await body(req), state = clean(b.state); if (!state) return out({ error: 'bad state' }, 400); c.k = kind(b.k); return out(await keep(s, c, state, b)); }
      if (M === 'DELETE') { await wipe(s, c.num); return out({ ok: true }); }
    }
    if (path === 'email' && M === 'POST') {
      const c = await citizen(req, s), b = await body(req), mail = mailOf(b.email); if (!mail) return out({ error: 'bad email' }, 400);
      const h = hash(mail), was = await s.get('h/' + h, { type: 'json' }), t = String(b.token || '');
      const w = { mail, news: b.news === true, x: EXTRA[b.x] ? b.x : '', sv: Number.isInteger(b.sv) && b.sv >= 0 && b.sv <= 9 ? String(b.sv) : '' };
      if (t && (was?.keys || []).some(k => same(k, hash(t)))) { const o = await prove(s, c, h, t); return out({ sent: await sendLetter(s, o.me, w, o.key || req.headers.get('x-key')), swap: o.swap }); }
      return await sendCode(s, c.num, mail, ctx?.ip, w);
    }
    if (path === 'sub') {                                // "I subscribe with this email"
      const c = await citizen(req, s);
      if (M === 'POST') {
        const b = await body(req), mail = mailOf(b.email); if (!mail) return out({ error: 'bad email' }, 400);
        const h = hash(mail), was = await s.get('h/' + h, { type: 'json' }), t = String(b.token || '');
        if (t && (was?.keys || []).some(k => same(k, hash(t)))) { const o = await prove(s, c, h, t); return out({ sub: await paidUp(s, o.me.num), link: PAYLINK, swap: o.swap }); }   // this device has proved it before
        else if ((await s.get('l/' + c.num, { type: 'json' }))?.h !== h || !was?.nums?.includes(c.num)) {
          if (b.quiet === true) return out({ sub: false });
          return await sendCode(s, c.num, mail, ctx?.ip, {});
        }
      } else if (M !== 'GET') return out({ error: 'not found' }, 404);
      return out({ sub: await paidUp(s, c.num), link: PAYLINK });
    }
    if (path === 'code' && M === 'POST') {
      const c = await citizen(req, s), b = await body(req), k = await s.get('k/' + c.num, { type: 'json' });
      if (!k || k.until < Date.now() || k.n >= 5) return out({ error: 'old' }, 410);
      if (!same(k.code, hash(c.num + String(b.code || '').replace(/\D/g, '')))) { k.n++; await s.setJSON('k/' + c.num, k); return out({ error: 'wrong' }, 400); }
      await s.delete('k/' + c.num); const o = await prove(s, c, k.h);
      const sent = k.mail ? await sendLetter(s, o.me, k, o.key || req.headers.get('x-key')) : undefined;
      return out({ sub: await paidUp(s, o.me.num), link: PAYLINK, token: o.t, sent, swap: o.swap });
    }
    if (path === 'paper' && M === 'GET') {
      const pass = env('ADMIN_KEY'), pv = req.headers.get('x-preview') || '';
      if (await paying(s) && !(pass.length >= 12 && pv && same(pv, hash('preview:' + pass)))) { const c = await citizen(req, s); if (!await paidUp(s, c.num)) return out({ error: 'subscribe' }, 403); }
      const p = await s.get('paper/' + ISSUE, { type: 'json' }); return p ? out(p) : out({ error: 'none' }, 404);
    }
    if (path.startsWith('admin/')) {
      const pass = env('ADMIN_KEY'); if (pass.length < 12) return out({ error: 'setup' }, 503);
      if (!same(req.headers.get('x-admin') || '', pass)) return out({ error: 'no' }, 401);
      if (path === 'admin/all' && M === 'GET') {
        for (const [pre, old] of [['r/', x => x.at < Date.now() - 864e5], ['k/', x => x.until < Date.now()]])          // tidy away what is out of date
          for (const f of (await s.list({ prefix: pre })).blobs.slice(0, 200)) { const x = await s.get(f.key, { type: 'json' }); if (x && old(x)) await s.delete(f.key); }
        const [c, v, i, e, subs, f, pay, paper] = await Promise.all([all(s, 'c/'), all(s, `v/${ISSUE}/`), all(s, `i/${ISSUE}/`), all(s, 'e/'), all(s, 'p/'), all(s, 'f/'), s.get('pay', { type: 'json' }), s.get('paper/' + ISSUE, { type: 'json' })]), result = await s.get('result/' + ISSUE, { type: 'json' });
        return out({ citizens: c.map(x => ({ num: x.num, p: x.p, k: x.k, created: x.created, updated: x.updated })), votes: v, ideas: i, emails: e, result, back: (await s.get('back', { type: 'json' }))?.url || '',
          subs: subs.map(p => ({ email: p.email, plan: p.plan, began: p.began, ended: p.ended || 0, live: live(p) })), free: f.map(x => x.num), pay: pay?.on === true, key: !!env('PAYHIP_KEY'), mail: !!env('BREVO_KEY'), contact: env('CONTACT_EMAIL'), paper: paper ? paper.at : '', pv: hash('preview:' + pass) });
      }
      if (path === 'admin/paper' && M === 'POST') {
        const t = await req.text(); if (t.length > 3e6) throw 413; let p; try { p = JSON.parse(t); } catch { throw 400; }
        if (String(p?.issue) !== ISSUE || ![...Array(15).keys()].every(n => typeof p.pages?.[n + 2] === 'string' && p.pages[n + 2])) return out({ error: 'not the paper' }, 400);
        await s.setJSON('paper/' + ISSUE, { issue: ISSUE, pages: p.pages, at: new Date().toISOString() }); return out({ ok: true });
      }
      if (path === 'admin/result' && M === 'POST') {        // lock the doors and count, or take it back
        if ((await body(req)).on !== true) { await s.delete('result/' + ISSUE); return out({ ok: true }); }
        const v = await all(s, `v/${ISSUE}/`); if (!v.length) return out({ error: 'novotes' }, 400);
        const people = { For: 0, Against: 0, Abstain: 0 }, state = { ...people }; for (const x of v) if (x.vote in people) { people[x.vote]++; state[x.vote] += x.k === 'elite' ? 10 : 1; }
        await s.setJSON('result/' + ISSUE, { people, state, at: new Date().toISOString() }); return out({ ok: true });
      }
      if (path === 'admin/back' && M === 'POST') {          // where the Records Office sends people; empty takes the button away
        const u = String((await body(req)).url || '').trim(); if (!u) { await s.delete('back'); return out({ ok: true }); }
        let x; try { x = new URL(u); } catch {} if (u.length > 300 || x?.protocol !== 'https:' || !/^(www\.)?payhip\.com$/.test(x.hostname)) return out({ error: 'notpayhip' }, 400);
        await s.setJSON('back', { url: x.href }); return out({ ok: true });
      }
      if (path === 'admin/pay' && M === 'POST') { const on = (await body(req)).on === true;
        if (on && !env('PAYHIP_KEY')) return out({ error: 'nokey' }, 400); if (on && !env('BREVO_KEY')) return out({ error: 'nomail' }, 400); if (on && !await s.get('paper/' + ISSUE, { type: 'json' })) return out({ error: 'nopaper' }, 400);
        await s.setJSON('pay', { on, at: new Date().toISOString() }); return out({ ok: true }); }
      if (path === 'admin/mail' && M === 'POST') { const bad = await post(s, env('CONTACT_EMAIL'), letterMail({ num: '00000000', k: 'obs', p: 42, sub: false, news: true, x: 'glitch', sv: '', key: 'this-is-only-a-test' })); return bad ? out({ error: bad }, 502) : out({ ok: true }); }
      const b = await body(req); if (!NUM.test(b.num)) return out({ error: 'bad number' }, 400);
      if (path === 'admin/idea' && M === 'POST') { const k = `i/${ISSUE}/${b.num}`, i = await s.get(k, { type: 'json' }); if (!i) return out({ error: 'none' }, 404); i.ok = b.ok === true; await s.setJSON(k, i); return out({ ok: true }); }
      if (path === 'admin/free' && M === 'POST') { if (b.on === true) await s.setJSON('f/' + b.num, { num: b.num }); else await s.delete('f/' + b.num); return out({ ok: true }); }
      if (path === 'admin/delete' && M === 'POST') { await wipe(s, b.num); return out({ ok: true }); }
    }
    return out({ error: 'not found' }, 404);
  } catch (x) {
    if (typeof x === 'number') return out({ error: x === 401 ? 'not on file' : 'bad request' }, x);
    console.error(x); return out({ error: 'storage' }, 500);
  }
}
export const config = { path: '/api/*', rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
