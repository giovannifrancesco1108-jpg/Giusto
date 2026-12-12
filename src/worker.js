// Giusto: serve il sito e fa da ponte verso l'AI di Cloudflare (Workers AI, piano gratuito).
const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const SYSTEM = "Sei l'assistente di Giusto, un aggregatore di alloggi in Italia. Rispondi sempre in italiano. Segui alla lettera il formato richiesto. Non inventare dati che non ti sono stati forniti; quando proponi strutture reali, indica solo quelle che conosci con certezza.";

async function ogImage(u) {
  try {
    const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; GiustoBot/1.0; +https://giustohome.com)', accept: 'text/html' }, signal: AbortSignal.timeout(2500), redirect: 'follow' });
    if (!r.ok) return null;
    const reader = r.body.getReader(); let html = '', n = 0;
    while (n < 120000) { const { done, value } = await reader.read(); if (done) break; html += new TextDecoder().decode(value); n += value.length; if (/<\/head>/i.test(html)) break; }
    try { reader.cancel(); } catch {}
    const m = html.match(/<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)(?::secure_url)?["'][^>]*>/i);
    if (!m) return null;
    const c = m[0].match(/content=["']([^"']+)["']/i);
    if (!c) return null;
    const img = new URL(c[1].replace(/&amp;/g, '&'), u).href;
    return /^https:\/\//.test(img) ? img : null;
  } catch { return null; }
}


// ---------- sicurezza, annunci pubblici, sitemap ----------
const SEC = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(self), payment=(self "https://checkout.stripe.com")',
  'strict-transport-security': 'max-age=31536000; includeSubDomains'
};
function withSec(res, extra) {
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries(SEC)) if (!r.headers.has(k)) r.headers.set(k, v);
  if (extra) for (const [k, v] of Object.entries(extra)) r.headers.set(k, v);
  return r;
}
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const HITS = new Map();
function limited(ip, max, ms) {
  const now = Date.now(), a = (HITS.get(ip) || []).filter(t => now - t < ms);
  a.push(now); HITS.set(ip, a);
  if (HITS.size > 5000) HITS.clear();
  return a.length > max;
}
async function db(env) {
  if (!env.DB) return null;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS listings (id TEXT PRIMARY KEY, created INTEGER NOT NULL, data TEXT NOT NULL)').run();
  return env.DB;
}
function cleanListing(b) {
  const d = {
    name: clip(b.name, 90), city: clip(b.city, 80), type: clip(b.type, 40),
    guests: Math.max(1, Math.min(16, parseInt(b.guests, 10) || 2)),
    price: Math.max(0, Math.min(5000, Math.round(+b.price || 0))),
    desc: clip(b.desc, 2500), cin: clip(b.cin, 40).toUpperCase(),
    tags: Array.isArray(b.tags) ? b.tags.slice(0, 12).map(t => clip(t, 40)).filter(Boolean) : []
  };
  const ph = typeof b.photo === 'string' ? b.photo : '';
  if (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(ph) && ph.length < 400000) d.photo = ph;
  return d;
}
function listingPage(id, d) {
  const url = 'https://giustohome.com/s/' + encodeURIComponent(id);
  const ld = { '@context': 'https://schema.org', '@type': 'LodgingBusiness', name: d.name, url, description: d.desc || undefined,
    address: { '@type': 'PostalAddress', addressLocality: d.city, addressCountry: 'IT' }, petsAllowed: d.tags.some(t => /animal/i.test(t)) || undefined };
  if (d.price) ld.priceRange = 'da ' + d.price + ' € a notte';
  const jsonld = JSON.stringify(ld).replace(/</g, '\\u003c');
  const title = d.name + ' – ' + d.type + ' a ' + d.city + ' | Giusto';
  return '<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + esc(title) + '</title><meta name="description" content="' + esc((d.desc || d.type + ' a ' + d.city + ' per ' + d.guests + ' ospiti, su Giusto.').slice(0, 155)) + '">' +
    '<link rel="canonical" href="' + url + '"><meta property="og:title" content="' + esc(title) + '"><meta property="og:type" content="website"><meta property="og:url" content="' + url + '">' +
    '<script type="application/ld+json">' + jsonld + '</script>' +
    '<style>body{margin:0;font:16.5px/1.6 system-ui,sans-serif;background:#f0f5f1;color:#1c2a26}main{max-width:760px;margin:0 auto;padding:20px}' +
    '.c{background:#fff;border-radius:24px;overflow:hidden;box-shadow:0 10px 34px rgba(30,70,60,.12)}.ph{aspect-ratio:16/9;background:linear-gradient(135deg,#7FDCC4,#30B898);display:grid;place-items:center;font-size:56px}' +
    '.ph img{width:100%;height:100%;object-fit:cover;display:block}.b{padding:20px}h1{font-size:30px;line-height:1.1;margin:0 0 6px}.m{color:#58695f}.t{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0}' +
    '.t span{background:#e4f6f0;color:#1E8A70;border-radius:99px;padding:4px 12px;font-weight:700;font-size:14px}a.btn{display:inline-block;background:#30B898;color:#08241c;font-weight:800;text-decoration:none;padding:13px 20px;border-radius:16px;margin-top:12px}' +
    'header{display:flex;align-items:center;gap:10px;margin-bottom:16px;font-weight:800;font-size:20px}header a{color:#16324D;text-decoration:none}small{color:#58695f}</style></head><body><main>' +
    '<header><a href="/">Giusto</a></header><article class="c"><div class="ph">' + (d.photo ? '<img src="' + esc(d.photo) + '" alt="' + esc(d.name) + '">' : '🏡') + '</div><div class="b">' +
    '<h1>' + esc(d.name) + '</h1><p class="m">' + esc(d.type) + ' · ' + esc(d.city) + ' · fino a ' + d.guests + ' ospiti</p>' +
    (d.tags.length ? '<div class="t">' + d.tags.map(t => '<span>' + esc(t) + '</span>').join('') + '</div>' : '') +
    (d.desc ? '<p>' + esc(d.desc).replace(/\n/g, '<br>') + '</p>' : '') +
    (d.price ? '<p><b>Da ' + d.price + ' € a notte</b> <small>(prezzo indicativo: il totale lo vedi prima di pagare)</small></p>' : '') +
    (d.cin ? '<p><small>CIN ' + esc(d.cin) + '</small></p>' : '') +
    '<a class="btn" href="/#cerca">Chiedi le date su Giusto</a></div></article><p><small>Annuncio pubblicato dall\'host su Giusto. Contratto di soggiorno tra host e ospite; pagamento con carta su Giusto.</small></p></main></body></html>';
}

async function handle(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/ai') {
      if (request.method !== 'POST') return new Response('Metodo non ammesso', { status: 405 });
      let body;
      try { body = await request.json(); } catch { return Response.json({ error: 'JSON non valido' }, { status: 400 }); }
      let input = body && body.input;
      let messages;
      if (typeof input === 'string') messages = [{ role: 'user', content: input.slice(0, 12000) }];
      else if (Array.isArray(input)) messages = input.slice(-12).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, 6000) }));
      else return Response.json({ error: 'input mancante' }, { status: 400 });
      try {
        const out = await env.AI.run(MODEL, { messages: [{ role: 'system', content: SYSTEM }, ...messages], max_tokens: 1400, temperature: 0.3 });
        const text = typeof out.response === 'string' ? out.response : JSON.stringify(out.response ?? '');
        return Response.json({ text });
      } catch (e) {
        const msg = String(e && e.message || e);
        const limited = /limit|quota|429|neuron/i.test(msg);
        return Response.json({ error: limited ? 'Limite giornaliero gratuito raggiunto' : 'AI non disponibile' }, { status: limited ? 429 : 502 });
      }
    }
    if (url.pathname === '/api/config') {
      return Response.json({ stay22: env.STAY22_AID || null, search: !!env.TAVILY_API_KEY });
    }
    if (url.pathname === '/api/websearch') {
      if (request.method !== 'POST') return new Response('Metodo non ammesso', { status: 405 });
      if (!env.TAVILY_API_KEY) return Response.json({ error: 'no_key' }, { status: 503 });
      let body;
      try { body = await request.json(); } catch { return Response.json({ error: 'JSON non valido' }, { status: 400 }); }
      const query = String(body.query || '').slice(0, 300).trim();
      if (!query) return Response.json({ error: 'query mancante' }, { status: 400 });
      const req = body.req || {};
      let results = [], images = [];
      try {
        const r = await fetch('https://api.tavily.com/search', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.TAVILY_API_KEY },
          body: JSON.stringify({ query, search_depth: 'basic', max_results: 8, include_answer: false, include_images: true })
        });
        if (!r.ok) return Response.json({ error: r.status === 429 || r.status === 432 ? 'Limite di ricerche raggiunto' : 'Ricerca non disponibile' }, { status: 502 });
        const o = await r.json();
        images = (o.images || []).map(x => typeof x === 'string' ? x : x && x.url).filter(u => /^https:\/\//.test(u || '')).slice(0, 8);
        results = (o.results || []).map(x => ({ title: String(x.title || '').slice(0, 200), url: String(x.url || ''), content: String(x.content || '').slice(0, 900) })).filter(x => /^https:\/\//.test(x.url));
      } catch { return Response.json({ error: 'Ricerca non disponibile' }, { status: 502 }); }
      if (!results.length) return Response.json({ structures: [], query });
      const prompt = 'Richiesta del viaggiatore: ' + JSON.stringify(req) + '\n\nRisultati di una ricerca web (unica fonte che puoi usare):\n' +
        results.map((x, i) => '[' + i + '] ' + x.title + '\nURL: ' + x.url + '\n' + x.content).join('\n\n') +
        '\n\nScegli fino a 6 strutture ricettive SPECIFICHE (un hotel, un B&B, una casa vacanze con il suo nome) che compaiono nei risultati e che rispondono alla richiesta. Valuta ogni requisito parola per parola: luogo, vicinanza, ospiti, budget, priorità e richieste specifiche. Escludi pagine generiche senza il nome di una struttura, strutture in altri luoghi e strutture che contraddicono un requisito. Non inventare: prezzo solo se è scritto nel risultato, altrimenti null. Metti prima quelle che rispondono a tutto. ' +
        'Rispondi SOLO con JSON: {"structures":[{"name":"nome esatto","type":"tipo","url":"URL del risultato da cui la prendi","price":numero in euro a notte oppure null,"cap":numero di ospiti se scritto oppure null,"tags":["silenzio","vista","centro","animali","parcheggio","wifi","bambini","giardino"] solo quelli confermati dal testo,"why":"2 frasi simpatiche e calde, come un amico che ti consiglia: quale requisito del viaggiatore soddisfa (con le sue parole, es. il bassotto, la parete lilla) e cosa dice il risultato che lo conferma. Niente frasi fatte, niente inventato","miss":"cosa non è confermato o manca, oppure null","where":"Booking, Airbnb, Expedia o sito ufficiale"}]}. Se nessuna struttura va bene: {"structures":[]}.';
      try {
        const out = await env.AI.run(MODEL, { messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }], max_tokens: 1600, temperature: 0.1 });
        let t = typeof out.response === 'string' ? out.response : JSON.stringify(out.response ?? '');
        t = t.replace(/```(?:json)?/gi, '');
        const a = t.indexOf('{'), b = t.lastIndexOf('}');
        const parsed = a > -1 && b > a ? JSON.parse(t.slice(a, b + 1)) : { structures: [] };
        const okUrls = new Set(results.map(x => x.url));
        const structures = (parsed.structures || []).filter(s => s && s.name && okUrls.has(s.url)).slice(0, 6);
        await Promise.all(structures.map(async (s, i) => {
          s.image = await ogImage(s.url);
          if (!s.image && images[i]) s.image = images[i];
        }));
        return Response.json({ structures, query });
      } catch {
        return Response.json({ structures: [], query, error: 'lettura dei risultati non riuscita' });
      }
    }
    if (url.pathname === '/api/listings') {
      const base = await db(env);
      if (request.method === 'GET') {
        if (!base) return Response.json({ listings: [] });
        const { results } = await base.prepare('SELECT id, created, data FROM listings ORDER BY created DESC LIMIT 60').all();
        return Response.json({ listings: results.map(r => { const d = JSON.parse(r.data); delete d.photo; return { id: r.id, ...d }; }) });
      }
      if (request.method !== 'POST') return new Response('Metodo non ammesso', { status: 405 });
      const origin = request.headers.get('origin');
      if (origin && new URL(origin).host !== url.host) return Response.json({ error: 'origine non ammessa' }, { status: 403 });
      const ip = request.headers.get('cf-connecting-ip') || 'x';
      if (limited(ip, 8, 3600e3)) return Response.json({ error: 'troppe richieste' }, { status: 429 });
      const len = +request.headers.get('content-length') || 0;
      if (len > 500000) return Response.json({ error: 'troppo grande' }, { status: 413 });
      let b; try { b = await request.json(); } catch { return Response.json({ error: 'JSON non valido' }, { status: 400 }); }
      const d = cleanListing(b || {});
      if (!d.name || !d.city || !d.cin) return Response.json({ error: 'dati mancanti' }, { status: 400 });
      if (!base) return Response.json({ error: 'db' }, { status: 503 });
      const slug = (d.name + '-' + d.city).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
      const id = slug + '-' + crypto.randomUUID().slice(0, 6);
      await base.prepare('INSERT INTO listings (id, created, data) VALUES (?, ?, ?)').bind(id, Date.now(), JSON.stringify(d)).run();
      return Response.json({ id });
    }
    if (url.pathname === '/api/checkout') {
      return Response.json({ error: 'presto' }, { status: 503 });
    }
    if (url.pathname.startsWith('/s/')) {
      const id = decodeURIComponent(url.pathname.slice(3)).replace(/[^a-z0-9-]/g, '').slice(0, 80);
      const base = await db(env);
      const row = base && id ? await base.prepare('SELECT data FROM listings WHERE id = ?').bind(id).first() : null;
      if (!row) return new Response('<!doctype html><html lang="it"><meta charset="utf-8"><title>Annuncio non trovato | Giusto</title><meta name="robots" content="noindex"><p style="font:18px system-ui;padding:30px">Questo annuncio non c\'è (o non c\'è più). <a href="/">Torna su Giusto</a></p>', { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
      return new Response(listingPage(id, JSON.parse(row.data)), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' } });
    }
    if (url.pathname === '/sitemap.xml') {
      const base = await db(env);
      let rows = [];
      if (base) rows = (await base.prepare('SELECT id, created FROM listings ORDER BY created DESC LIMIT 5000').all()).results;
      const x = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n<url><loc>https://giustohome.com/</loc><changefreq>daily</changefreq></url>\n' +
        rows.map(r => '<url><loc>https://giustohome.com/s/' + esc(r.id) + '</loc><lastmod>' + new Date(r.created).toISOString().slice(0, 10) + '</lastmod></url>').join('\n') + '\n</urlset>';
      return new Response(x, { headers: { 'content-type': 'application/xml; charset=utf-8' } });
    }
    return env.ASSETS.fetch(request);
}

const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self' https:; frame-src https:; object-src 'none'; base-uri 'self'; form-action 'self' https://checkout.stripe.com; frame-ancestors 'none'; upgrade-insecure-requests";

export default {
  async fetch(request, env) {
    try {
      const res = await handle(request, env);
      const ct = res.headers.get('content-type') || '';
      return withSec(res, /text\/html/.test(ct) ? { 'content-security-policy': CSP } : null);
    } catch (e) {
      return withSec(Response.json({ error: 'errore interno' }, { status: 500 }));
    }
  }
};
