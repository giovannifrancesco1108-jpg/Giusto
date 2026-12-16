// Test dei pagamenti: database SQLite in memoria (come D1) e Stripe simulato.
// Uso: cp src/worker.js src/pay.js /tmp/ && node tests/test_pay.mjs
import { DatabaseSync } from 'node:sqlite';
import { createHmac } from 'node:crypto';
const w = (await import('/tmp/worker.js')).default;
const { fee, verifySig } = await import('/tmp/pay.js');
let ok = 0, fail = 0; const t = (n, c, i = '') => { c ? ok++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + n, c ? '' : i); };

const sql = new DatabaseSync(':memory:');
const DB = { prepare(q) { const st = { a: [], bind: (...a) => { st.a = a; return st; },
  run: async () => { sql.prepare(q).run(...st.a); return {}; }, first: async () => sql.prepare(q).get(...st.a) || null, all: async () => ({ results: sql.prepare(q).all(...st.a) }) }; return st; } };

const calls = []; let acctReady = false, failNext = false;
globalThis.fetch = async (u, o = {}) => {
  u = String(u); if (!u.startsWith('https://api.stripe.com/v1/')) throw new Error('rete bloccata: ' + u);
  const path = u.slice(26), body = Object.fromEntries(new URLSearchParams(o.body || ''));
  calls.push({ path, method: o.method, body, h: o.headers });
  if (failNext) { failNext = false; return new Response(JSON.stringify({ error: { message: 'Your card was declined' } }), { status: 402 }); }
  let out = {};
  if (path === 'accounts') out = { id: 'acct_123' };
  else if (path === 'account_links') out = { url: 'https://connect.stripe.com/setup/x' };
  else if (path.startsWith('accounts/acct_123/login_links')) out = { url: 'https://connect.stripe.com/express/x' };
  else if (path.startsWith('accounts/')) out = { id: 'acct_123', charges_enabled: acctReady, payouts_enabled: acctReady, requirements: { currently_due: acctReady ? [] : ['individual.id_number'] } };
  else if (path === 'checkout/sessions') out = { id: 'cs_' + calls.length, url: 'https://checkout.stripe.com/c/pay/cs_' + calls.length };
  else if (path === 'billing_portal/sessions') out = { url: 'https://billing.stripe.com/p/x' };
  else if (/payment_intents\/.+\/(capture|cancel)/.test(path)) out = { id: path.split('/')[1], status: 'ok' };
  return new Response(JSON.stringify(out), { status: 200 });
};
const WH = 'whsec_test';
const env = { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: WH, DB, ASSETS: { fetch: async () => new Response('asset') }, AI: { run: async () => ({ response: '' }) } };
const post = (p, b, e = env, h = {}) => w.fetch(new Request('https://giustohome.com' + p, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://giustohome.com', ...h }, body: typeof b === 'string' ? b : JSON.stringify(b) }), e);
const hook = (obj) => { const pl = JSON.stringify(obj), ts = Math.floor(Date.now() / 1000); const sig = createHmac('sha256', WH).update(ts + '.' + pl).digest('hex');
  return w.fetch(new Request('https://giustohome.com/api/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': 't=' + ts + ',v1=' + sig }, body: pl }), env); };
const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

// commissioni
t('Start 7% su 300 €', fee(30000, 'start', 0) === 2100);
t('Pro 5% su 300 €', fee(30000, 'pro', 0) === 1500);
t('Business 4% su 300 €', fee(30000, 'business', 0) === 1200);
t('sponsorizzazione +2% su Start', fee(30000, 'start', 2) === 2700);
t('sponsorizzazione oltre il 2% non conta', fee(30000, 'start', 9) === 2700);
t('minimo 3 € netti dopo Stripe (notte da 40 €)', fee(4000, 'start', 0) === 300 + 60 + 25, fee(4000, 'start', 0));
t('commissione mai sopra il totale', fee(200, 'start', 0) === 200);

// senza chiave Stripe
let r = await w.fetch(new Request('https://giustohome.com/api/config'), { ...env, STRIPE_SECRET_KEY: '' });
t('config: pagamenti spenti senza chiave', (await r.json()).pay === false);
r = await post('/api/pay/book', { listing: 'x' }, { ...env, STRIPE_SECRET_KEY: '' });
t('senza chiave → 503', r.status === 503);
r = await w.fetch(new Request('https://giustohome.com/api/pay/status'), env); let j = await r.json();
t('stato: test, webhook, db', j.live && j.mode === 'test' && j.webhook && j.db, JSON.stringify(j));

// pubblicazione con chiave di gestione
r = await post('/api/listings', { name: 'Pio XI Garden', city: 'Castel Gandolfo', type: 'Appartamento', cin: 'IT058022C2AAAAAA11', price: 100, guests: 4, sp: 1 });
j = await r.json(); const L = j.id, K = j.key;
t('pubblicazione restituisce id e chiave', !!L && typeof K === 'string' && K.length > 20, JSON.stringify(j));
t('la chiave non è salvata in chiaro', !JSON.stringify(sql.prepare('SELECT * FROM hosts').all()).includes(K));

// prenotare prima che l'host abbia collegato Stripe
r = await post('/api/pay/book', { listing: L, checkin: day(3), checkout: day(5), guests: 2, name: 'Paolo Bianchi', email: 'p@b.it', terms: true });
t('prenotazione bloccata se host non collegato', r.status === 409);
r = await w.fetch(new Request('https://giustohome.com/s/' + L), env); let html = await r.text();
t('pagina annuncio senza modulo di pagamento', !html.includes('id="bk"'));

// chiave sbagliata
r = await post('/api/pay/connect', { id: L, key: 'sbagliata' });
t('chiave sbagliata → 401', r.status === 401);
r = await post('/api/pay/connect', { id: L, key: K }, env, { origin: 'https://cattivo.com' });
t('altra origine → 403', r.status === 403);

// collegamento Stripe
r = await post('/api/pay/connect', { id: L, key: K, email: 'host@pio.it' }); j = await r.json();
const acc = calls.find(c => c.path === 'accounts');
t('crea conto Express con commissioni e perdite a carico di Giusto', acc && acc.body['controller[fees][payer]'] === 'application' && acc.body['controller[losses][payments]'] === 'application' && acc.body['controller[stripe_dashboard][type]'] === 'express' && acc.body.country === 'IT', JSON.stringify(acc && acc.body));
t('restituisce link di attivazione Stripe', j.url && j.url.startsWith('https://connect.stripe.com'));
t('chiave segreta solo nell\'header, mai nel corpo', acc.h.authorization === 'Bearer sk_test_x' && !JSON.stringify(acc.body).includes('sk_test'));
calls.length = 0; await post('/api/pay/connect', { id: L, key: K });
t('secondo collegamento non crea un altro conto', !calls.some(c => c.path === 'accounts'));
r = await post('/api/pay/host', { id: L, key: K }); j = await r.json();
t('stato host: collegato, non ancora attivo', j.connected && !j.ready && j.need === 1, JSON.stringify(j));
acctReady = true;
r = await post('/api/pay/host', { id: L, key: K }); j = await r.json();
t('stato host: attivo dopo la verifica', j.ready && j.plan === 'start');
r = await w.fetch(new Request('https://giustohome.com/s/' + L), env); html = await r.text();
t('pagina annuncio mostra il modulo Prenota', html.includes('id="bk"') && html.includes('/api/pay/book'));

// prenotazione
r = await post('/api/pay/book', { listing: L, checkin: day(3), checkout: day(5), guests: 9, name: 'Paolo Bianchi', email: 'p@b.it', tel: '333', msg: 'arriviamo tardi', terms: true }); j = await r.json();
const cs = calls.filter(c => c.path === 'checkout/sessions').pop();
t('checkout aperto', j.url && j.url.startsWith('https://checkout.stripe.com'), JSON.stringify(j));
t('totale calcolato dal server (2 notti × 100 €)', cs.body['line_items[0][price_data][unit_amount]'] === '20000');
t('commissione Start 7% + sponsor 1% = 16 €', cs.body['payment_intent_data[application_fee_amount]'] === '1600', cs.body['payment_intent_data[application_fee_amount]']);
t('denaro destinato al conto dell\'host', cs.body['payment_intent_data[transfer_data][destination]'] === 'acct_123' && cs.body['payment_intent_data[on_behalf_of]'] === 'acct_123');
t('pagamento solo autorizzato (incasso se l\'host accetta)', cs.body['payment_intent_data[capture_method]'] === 'manual');
const B1 = j.booking;
t('ospiti limitati alla capienza', sql.prepare('SELECT guests FROM bookings WHERE id=?').get(B1).guests === 4);
r = await post('/api/pay/book', { listing: L, checkin: day(3), checkout: day(5), name: 'X', email: 'x@y.it' });
t('senza accettare i termini → 400', r.status === 400);
r = await post('/api/pay/book', { listing: L, checkin: day(-2), checkout: day(1), name: 'X', email: 'x@y.it', terms: true });
t('date nel passato → 400', r.status === 400);
r = await post('/api/pay/book', { listing: L, checkin: day(1), checkout: day(60), name: 'X', email: 'x@y.it', terms: true });
t('oltre 28 notti → 400', r.status === 400);
r = await post('/api/pay/book', { listing: L, checkin: day(3), checkout: day(5), name: 'X', email: 'x@y.it', terms: true, price: 1, fee: 0 });
t('prezzo inviato dal browser ignorato', calls.filter(c => c.path === 'checkout/sessions').pop().body['line_items[0][price_data][unit_amount]'] === '20000');

// webhook
r = await w.fetch(new Request('https://giustohome.com/api/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': 't=1,v1=abc' }, body: '{}' }), env);
t('webhook con firma falsa → 400', r.status === 400);
t('firma scaduta rifiutata', !(await verifySig('x', 't=100,v1=' + createHmac('sha256', WH).update('100.x').digest('hex'), WH)));
r = await hook({ type: 'checkout.session.completed', data: { object: { payment_intent: 'pi_1', metadata: { kind: 'booking', booking: B1 } } } });
t('webhook valido → richiesta autorizzata', r.status === 200 && sql.prepare('SELECT status FROM bookings WHERE id=?').get(B1).status === 'authorized');
r = await post('/api/pay/book', { listing: L, checkin: day(4), checkout: day(6), name: 'Gerardo', email: 'g@r.it', terms: true });
t('date sovrapposte → 409', r.status === 409);

// l'host vede la richiesta senza contatti
r = await post('/api/pay/host', { id: L, key: K }); j = await r.json(); let bk = j.bookings.find(x => x.id === B1);
t('host vede la richiesta con il netto', bk && bk.status === 'authorized' && bk.net === 18400, JSON.stringify(bk));
t('contatti nascosti prima dell\'incasso', bk.email === null && bk.tel === null && bk.name === 'Paolo');
t('richieste non pagate non appaiono', j.bookings.every(x => x.status !== 'pending'));

// accetta
calls.length = 0;
r = await post('/api/pay/accept', { id: L, key: K, booking: B1 }); j = await r.json();
t('accetta → incasso su Stripe', calls.some(c => c.path === 'payment_intents/pi_1/capture') && j.status === 'paid');
t('contatti visibili dopo l\'incasso', j.email === 'p@b.it' && j.tel === '333');
r = await post('/api/pay/accept', { id: L, key: K, booking: B1 });
t('non si incassa due volte', r.status === 409);

// rifiuta
r = await post('/api/pay/book', { listing: L, checkin: day(10), checkout: day(11), name: 'Gianfranco', email: 'g@f.it', terms: true }); const B2 = (await r.json()).booking;
await hook({ type: 'checkout.session.completed', data: { object: { payment_intent: 'pi_2', metadata: { kind: 'booking', booking: B2 } } } });
calls.length = 0; r = await post('/api/pay/decline', { id: L, key: K, booking: B2 });
t('rifiuta → autorizzazione annullata', calls.some(c => c.path === 'payment_intents/pi_2/cancel') && (await r.json()).status === 'declined');

// abbonamento Pro
r = await post('/api/pay/subscribe', { id: L, key: K, plan: 'pro_y' }); j = await r.json();
const sub = calls.filter(c => c.path === 'checkout/sessions').pop();
t('abbonamento Pro annuale 159 €', sub.body.mode === 'subscription' && sub.body['line_items[0][price_data][unit_amount]'] === '15900' && sub.body['line_items[0][price_data][recurring][interval]'] === 'year');
r = await post('/api/pay/subscribe', { id: L, key: K, plan: 'gratis' }); t('piano inventato → 400', r.status === 400);
await hook({ type: 'checkout.session.completed', data: { object: { customer: 'cus_1', subscription: 'sub_1', metadata: { kind: 'plan', plan: 'pro', listing: L } } } });
r = await post('/api/pay/book', { listing: L, checkin: day(20), checkout: day(22), name: 'Ada', email: 'a@d.it', terms: true });
t('con il Pro la commissione scende al 5% (+1% sponsor)', calls.filter(c => c.path === 'checkout/sessions').pop().body['payment_intent_data[application_fee_amount]'] === '1200');
r = await post('/api/pay/portal', { id: L, key: K }); t('portale abbonamento', (await r.json()).url.includes('billing.stripe.com'));
await hook({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', status: 'canceled' } } });
r = await post('/api/pay/host', { id: L, key: K }); t('abbonamento disdetto → torna Start', (await r.json()).plan === 'start');

// errori Stripe
failNext = true; r = await post('/api/pay/dashboard', { id: L, key: K });
t('errore Stripe → 502 con messaggio', r.status === 502 && (await r.json()).error.startsWith('Stripe:'));
r = await post('/api/pay/dashboard', { id: L, key: K }); t('accesso alla dashboard Express', (await r.json()).url.includes('connect.stripe.com'));

console.log(`\n${ok} ok, ${fail} falliti`);
process.exit(fail ? 1 : 0);
