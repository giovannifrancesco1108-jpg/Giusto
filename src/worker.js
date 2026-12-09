// Giusto: serve il sito e fa da ponte verso l'AI di Cloudflare (Workers AI, piano gratuito).
const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const SYSTEM = "Sei l'assistente di Giusto, un aggregatore di alloggi in Italia. Rispondi sempre in italiano. Segui alla lettera il formato richiesto. Non inventare dati che non ti sono stati forniti; quando proponi strutture reali, indica solo quelle che conosci con certezza.";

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
    return env.ASSETS.fetch(request);
  }
};
