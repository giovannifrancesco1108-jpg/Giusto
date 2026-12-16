// Giusto: pagamenti con Stripe Connect.
// - L'host collega il suo conto (account Express) e riceve il denaro della prenotazione meno la commissione.
// - L'ospite paga con carta: il pagamento è solo autorizzato e viene incassato quando l'host accetta.
// - Commissione calcolata qui sul server, mai dal browser: Start 7%, Pro 5%, Business 4%, + sponsorizzazione 0–2%,
//   minimo 3 € netti per Giusto dopo il costo di Stripe (che paga Giusto).
// Segreti (impostati su Cloudflare, mai nel codice): STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET.

const API = 'https://api.stripe.com/v1/';
export const RATES = { start: 0.07, pro: 0.05, business: 0.04 };
export const PLANS = {
  pro_m: { plan: 'pro', amount: 1790, interval: 'month', name: 'Giusto Pro (mensile)' },
  pro_y: { plan: 'pro', amount: 15900, interval: 'year', name: 'Giusto Pro (annuale)' },
  business_m: { plan: 'business', amount: 3499, interval: 'month', name: 'Giusto Business (mensile)' },
  business_y: { plan: 'business', amount: 29900, interval: 'year', name: 'Giusto Business (annuale)' }
};
const MAX_NIGHTS = 28;

// Commissione in centesimi sul totale in centesimi.
export function fee(totalCents, plan, sponsorPct) {
  const rate = (RATES[plan] || RATES.start) + Math.max(0, Math.min(2, +sponsorPct || 0)) / 100;
  const stripeCost = Math.round(totalCents * 0.015) + 25;
  const f = Math.max(Math.round(totalCents * rate), 300 + stripeCost);
  return Math.min(f, totalCents);
}

// Codifica come form di Stripe: { a: { b: 1 } } → a[b]=1
function form(obj, pre, out) {
  out = out || new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = pre ? pre + '[' + k + ']' : k;
    if (typeof v === 'object') form(v, key, out); else out.append(key, String(v));
  }
  return out;
}
async function stripe(env, method, path, params, idem) {
  const h = { authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, 'stripe-version': '2025-03-31.basil' };
  if (params) h['content-type'] = 'application/x-www-form-urlencoded';
  if (idem) h['idempotency-key'] = idem;
  const r = await fetch(API + path, { method, headers: h, body: params ? form(params).toString() : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error((j.error && j.error.message) || 'stripe ' + r.status); e.stripe = j.error || {}; throw e; }
  return j;
}

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
async function sha(s) { return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))); }
function same(a, b) { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; }
export function newKey() { const b = crypto.getRandomValues(new Uint8Array(24)); return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }

// Firma del webhook: header "t=...,v1=..." con HMAC-SHA256 di "t.payload".
export async function verifySig(payload, header, secret, now) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(',').map(p => p.split('=')).filter(p => p.length === 2).map(([k, v]) => [k.trim(), v.trim()]));
  const v1s = header.split(',').filter(p => p.trim().startsWith('v1=')).map(p => p.trim().slice(3));
  const t = +parts.t;
  if (!t || !v1s.length || Math.abs((now || Date.now() / 1000) - t) > 300) return false;
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = hex(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(t + '.' + payload)));
  return v1s.some(v => same(v, sig));
}

export async function payTables(DB) {
  await DB.prepare('CREATE TABLE IF NOT EXISTS hosts (id TEXT PRIMARY KEY, keyhash TEXT NOT NULL, acct TEXT, ready INTEGER DEFAULT 0, plan TEXT DEFAULT \'start\', cust TEXT, sub TEXT, updated INTEGER)').run();
  await DB.prepare('CREATE TABLE IF NOT EXISTS bookings (id TEXT PRIMARY KEY, listing TEXT NOT NULL, cin TEXT, cout TEXT, guests INTEGER, total INTEGER, fee INTEGER, name TEXT, email TEXT, tel TEXT, msg TEXT, status TEXT, pi TEXT, sess TEXT, created INTEGER)').run();
}

const J = (o, s) => Response.json(o, { status: s || 200 });
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const day = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(Date.parse(s + 'T00:00:00Z')) ? Date.parse(s + 'T00:00:00Z') : null;

async function auth(DB, id, key) {
  if (!id || !key) return null;
  const h = await DB.prepare('SELECT * FROM hosts WHERE id = ?').bind(String(id).slice(0, 80)).first();
  if (!h || !same(h.keyhash, await sha(String(key)))) return null;
  return h;
}

// Restituisce una Response se il percorso è dei pagamenti, altrimenti null.
export async function payRoute(request, env, url, base, limited) {
  const p = url.pathname;
  if (!p.startsWith('/api/pay/') && p !== '/api/stripe/webhook' && p !== '/api/checkout') return null;
  const live = !!(env.STRIPE_SECRET_KEY && base);
  if (p === '/api/pay/status') return J({ live, mode: env.STRIPE_SECRET_KEY ? (env.STRIPE_SECRET_KEY.startsWith('sk_live_') ? 'live' : 'test') : null, webhook: !!env.STRIPE_WEBHOOK_SECRET, db: !!base });
  if (request.method !== 'POST') return new Response('Metodo non ammesso', { status: 405 });
  if (!live) return J({ error: 'pagamenti non ancora attivi' }, 503);
  await payTables(base);

  if (p === '/api/stripe/webhook') return webhook(request, env, base);

  const origin = request.headers.get('origin');
  if (origin && new URL(origin).host !== url.host) return J({ error: 'origine non ammessa' }, 403);
  const ip = request.headers.get('cf-connecting-ip') || 'x';
  if (limited(ip + p, 30, 600e3)) return J({ error: 'troppe richieste' }, 429);
  let b; try { b = await request.json(); } catch { return J({ error: 'JSON non valido' }, 400); }
  b = b || {};
  const site = url.origin;

  try {
    // L'ospite prenota un annuncio: pagamento autorizzato, incassato solo se l'host accetta.
    if (p === '/api/pay/book' || p === '/api/checkout') {
      const id = clip(b.listing, 80);
      const row = await base.prepare('SELECT data FROM listings WHERE id = ?').bind(id).first();
      const host = await base.prepare('SELECT * FROM hosts WHERE id = ?').bind(id).first();
      if (!row) return J({ error: 'annuncio non trovato' }, 404);
      if (!host || !host.acct || !host.ready) return J({ error: 'questa struttura non ha ancora attivato i pagamenti' }, 409);
      const d = JSON.parse(row.data);
      const a = day(b.checkin), z = day(b.checkout), today = Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
      const nights = a && z ? Math.round((z - a) / 864e5) : 0;
      if (!a || !z || a < today || nights < 1 || nights > MAX_NIGHTS) return J({ error: 'date non valide (da 1 a ' + MAX_NIGHTS + ' notti, da oggi in poi)' }, 400);
      const guests = Math.max(1, Math.min(d.guests || 1, parseInt(b.guests, 10) || 1));
      const name = clip(b.name, 80), email = clip(b.email, 120), tel = clip(b.tel, 30), msg = clip(b.msg, 600);
      if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return J({ error: 'nome ed email obbligatori' }, 400);
      if (!b.terms) return J({ error: 'accetta Termini e Informativa privacy' }, 400);
      if (!d.price) return J({ error: 'prezzo non indicato dall\'host' }, 409);
      const busy = await base.prepare("SELECT id FROM bookings WHERE listing = ? AND status IN ('authorized','paid') AND cin < ? AND cout > ? LIMIT 1").bind(id, b.checkout, b.checkin).first();
      if (busy) return J({ error: 'date già occupate' }, 409);
      const total = d.price * nights * 100, f = fee(total, host.plan, d.sp);
      const bid = 'bk_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      const s = await stripe(env, 'POST', 'checkout/sessions', {
        mode: 'payment', locale: 'it', customer_email: email,
        success_url: site + '/s/' + encodeURIComponent(id) + '?pagato=' + bid,
        cancel_url: site + '/s/' + encodeURIComponent(id) + '?annullato=1',
        expires_at: Math.floor(Date.now() / 1000) + 1800,
        client_reference_id: bid,
        line_items: [{ quantity: 1, price_data: { currency: 'eur', unit_amount: total, product_data: { name: clip(d.name, 120) + ' – ' + nights + (nights > 1 ? ' notti' : ' notte'), description: 'Dal ' + b.checkin + ' al ' + b.checkout + ', ' + guests + (guests > 1 ? ' ospiti' : ' ospite') + '. Addebito solo se la struttura accetta.' } } }],
        payment_intent_data: { capture_method: 'manual', application_fee_amount: f, on_behalf_of: host.acct, transfer_data: { destination: host.acct }, description: 'Giusto ' + bid, metadata: { booking: bid, listing: id } },
        metadata: { booking: bid, listing: id, kind: 'booking' }
      }, bid);
      await base.prepare('INSERT INTO bookings (id, listing, cin, cout, guests, total, fee, name, email, tel, msg, status, sess, created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .bind(bid, id, b.checkin, b.checkout, guests, total, f, name, email, tel, msg, 'pending', s.id, Date.now()).run();
      return J({ url: s.url, booking: bid, total, nights });
    }

    // Da qui in poi serve la chiave di gestione dell'annuncio (data all'host quando pubblica).
    const host = await auth(base, clip(b.id, 80), b.key);
    if (!host) return J({ error: 'chiave di gestione non valida' }, 401);

    if (p === '/api/pay/connect') {
      let acct = host.acct;
      if (!acct) {
        const a = await stripe(env, 'POST', 'accounts', {
          country: 'IT', email: clip(b.email, 120) || undefined,
          controller: { fees: { payer: 'application' }, losses: { payments: 'application' }, stripe_dashboard: { type: 'express' }, requirement_collection: 'stripe' },
          capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
          business_profile: { url: site + '/s/' + encodeURIComponent(host.id), mcc: '7011' },
          metadata: { listing: host.id }
        }, 'acct_' + host.id);
        acct = a.id;
        await base.prepare('UPDATE hosts SET acct = ?, updated = ? WHERE id = ?').bind(acct, Date.now(), host.id).run();
      }
      const back = site + '/?gestisci=' + encodeURIComponent(host.id);
      const link = await stripe(env, 'POST', 'account_links', { account: acct, refresh_url: back + '#host', return_url: back + '&stripe=ok#host', type: 'account_onboarding' });
      return J({ url: link.url });
    }
    if (p === '/api/pay/host') {
      let ready = !!host.ready, need = null;
      if (host.acct) {
        const a = await stripe(env, 'GET', 'accounts/' + host.acct);
        ready = !!(a.charges_enabled && a.payouts_enabled);
        need = a.requirements && a.requirements.currently_due ? a.requirements.currently_due.length : 0;
        if (ready !== !!host.ready) await base.prepare('UPDATE hosts SET ready = ?, updated = ? WHERE id = ?').bind(ready ? 1 : 0, Date.now(), host.id).run();
      }
      const { results } = await base.prepare("SELECT * FROM bookings WHERE listing = ? AND status != 'pending' ORDER BY created DESC LIMIT 50").bind(host.id).all();
      return J({ connected: !!host.acct, ready, need, plan: host.plan || 'start', sub: !!host.sub,
        bookings: results.map(r => ({ id: r.id, checkin: r.cin, checkout: r.cout, guests: r.guests, total: r.total, fee: r.fee, net: r.total - r.fee, status: r.status, msg: r.msg,
          // i contatti dell'ospite si vedono solo dopo l'incasso
          name: r.status === 'paid' ? r.name : r.name.split(' ')[0], email: r.status === 'paid' ? r.email : null, tel: r.status === 'paid' ? r.tel : null })) });
    }
    if (p === '/api/pay/dashboard') {
      if (!host.acct) return J({ error: 'conto non collegato' }, 409);
      const l = await stripe(env, 'POST', 'accounts/' + host.acct + '/login_links', {});
      return J({ url: l.url });
    }
    if (p === '/api/pay/accept' || p === '/api/pay/decline') {
      const bk = await base.prepare('SELECT * FROM bookings WHERE id = ? AND listing = ?').bind(clip(b.booking, 40), host.id).first();
      if (!bk) return J({ error: 'prenotazione non trovata' }, 404);
      if (bk.status !== 'authorized' || !bk.pi) return J({ error: 'questa richiesta non è più in attesa' }, 409);
      if (p === '/api/pay/accept') {
        await stripe(env, 'POST', 'payment_intents/' + bk.pi + '/capture', {}, 'cap_' + bk.id);
        await base.prepare("UPDATE bookings SET status = 'paid' WHERE id = ?").bind(bk.id).run();
        return J({ ok: true, status: 'paid', name: bk.name, email: bk.email, tel: bk.tel });
      }
      await stripe(env, 'POST', 'payment_intents/' + bk.pi + '/cancel', {}, 'can_' + bk.id);
      await base.prepare("UPDATE bookings SET status = 'declined' WHERE id = ?").bind(bk.id).run();
      return J({ ok: true, status: 'declined' });
    }
    if (p === '/api/pay/subscribe') {
      const pl = PLANS[b.plan];
      if (!pl) return J({ error: 'piano non valido' }, 400);
      if (host.sub) return J({ error: 'hai già un abbonamento: gestiscilo dal portale' }, 409);
      const s = await stripe(env, 'POST', 'checkout/sessions', {
        mode: 'subscription', locale: 'it', customer: host.cust || undefined, customer_email: host.cust ? undefined : (clip(b.email, 120) || undefined),
        success_url: site + '/?gestisci=' + encodeURIComponent(host.id) + '&abbonamento=ok#host',
        cancel_url: site + '/?gestisci=' + encodeURIComponent(host.id) + '#host',
        line_items: [{ quantity: 1, price_data: { currency: 'eur', unit_amount: pl.amount, recurring: { interval: pl.interval }, product_data: { name: pl.name } } }],
        client_reference_id: host.id,
        metadata: { listing: host.id, kind: 'plan', plan: pl.plan },
        subscription_data: { metadata: { listing: host.id, plan: pl.plan } }
      });
      return J({ url: s.url });
    }
    if (p === '/api/pay/portal') {
      if (!host.cust) return J({ error: 'nessun abbonamento' }, 409);
      const s = await stripe(env, 'POST', 'billing_portal/sessions', { customer: host.cust, return_url: site + '/?gestisci=' + encodeURIComponent(host.id) + '#host' });
      return J({ url: s.url });
    }
    return J({ error: 'non trovato' }, 404);
  } catch (e) {
    return J({ error: e.stripe ? 'Stripe: ' + clip(e.message, 200) : 'errore nei pagamenti' }, 502);
  }
}

async function webhook(request, env, base) {
  const payload = await request.text();
  if (!(await verifySig(payload, request.headers.get('stripe-signature'), env.STRIPE_WEBHOOK_SECRET))) return J({ error: 'firma non valida' }, 400);
  let ev; try { ev = JSON.parse(payload); } catch { return J({ error: 'json' }, 400); }
  const o = (ev.data && ev.data.object) || {}, md = o.metadata || {};
  if (ev.type === 'checkout.session.completed' && md.kind === 'booking') {
    await base.prepare("UPDATE bookings SET status = 'authorized', pi = ? WHERE id = ? AND status = 'pending'").bind(o.payment_intent, md.booking).run();
  } else if (ev.type === 'checkout.session.expired' && md.kind === 'booking') {
    await base.prepare("UPDATE bookings SET status = 'expired' WHERE id = ? AND status = 'pending'").bind(md.booking).run();
  } else if (ev.type === 'payment_intent.canceled' && md.booking) {
    // l'autorizzazione scade dopo circa 7 giorni se l'host non risponde
    await base.prepare("UPDATE bookings SET status = 'expired' WHERE id = ? AND status = 'authorized'").bind(md.booking).run();
  } else if (ev.type === 'checkout.session.completed' && md.kind === 'plan') {
    const plan = md.plan === 'business' ? 'business' : 'pro';
    await base.prepare('UPDATE hosts SET plan = ?, cust = ?, sub = ?, updated = ? WHERE id = ?').bind(plan, o.customer, o.subscription, Date.now(), md.listing).run();
  } else if (ev.type === 'customer.subscription.deleted' || (ev.type === 'customer.subscription.updated' && !['active', 'trialing', 'past_due'].includes(o.status))) {
    await base.prepare("UPDATE hosts SET plan = 'start', sub = NULL, updated = ? WHERE sub = ?").bind(Date.now(), o.id).run();
  } else if (ev.type === 'account.updated') {
    await base.prepare('UPDATE hosts SET ready = ?, updated = ? WHERE acct = ?').bind(o.charges_enabled && o.payouts_enabled ? 1 : 0, Date.now(), o.id).run();
  }
  return J({ received: true });
}
