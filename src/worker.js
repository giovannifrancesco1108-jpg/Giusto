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

export default {
  async fetch(request, env) {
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
    return env.ASSETS.fetch(request);
  }
};
