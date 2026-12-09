import time, random, json, sys
from playwright.sync_api import sync_playwright
R=[]; 
def ok(name,cond,info=''):
    R.append((name,bool(cond),info)); print(('PASS ' if cond else 'FAIL ')+name+(' — '+str(info) if info else ''),flush=True)
def setmode(m): open('/tmp/mockmode','w').write(m)
URL='http://127.0.0.1:8765/index.html'
WEIRD=['','   ','a','Roma','roma!!!','ROMA CENTRO VICINO AL COLOSSEO 2 persone 70€','io e il mio bassotto a Castel Gandolfo, parete lilla, sotto 50 euro',
 'siamo 10 persone ad agosto a Lecce','lontano dal centro, non voglio la movida, Napoli','senza animali, con parcheggio, Firenze 3 notti',
 '<img src=x onerror=window.__x=1>','"; alert(1); //','💩🐶🏖️ al mare','a'*3000,'Pasqua a Venezia in 2','zxqwv','12345','-5 euro','999999 €',
 'vicino a via del Corso 12, Roma','Natale a Montereale','in 0','Castelgandolfo','Castel Gandolfo (RM)','Torino ma anzi Milano','ricominciamo da capo','null','undefined','{}','\\n\\t']
with sync_playwright() as p:
    b=p.chromium.launch()
    def newpage(dev='iPhone 13',throttle=4):
        ctx=b.new_context(**(p.devices[dev] if dev else {'viewport':{'width':1280,'height':900}}))
        pg=ctx.new_page(); pg._errs=[]
        pg.on('pageerror',lambda e:pg._errs.append(str(e)[:200]))
        pg.on('console',lambda m:m.type=='error' and 'stay22' not in m.text and 'nominatim' not in m.text and 'Failed to load resource' not in m.text and pg._errs.append('console:'+m.text[:150]))
        if throttle: ctx.new_cdp_session(pg).send('Emulation.setCPUThrottlingRate',{'rate':throttle})
        pg.add_init_script("window.__lt=[];try{new PerformanceObserver(l=>l.getEntries().forEach(e=>window.__lt.push(Math.round(e.duration)))).observe({type:'longtask',buffered:true})}catch(e){}")
        pg.goto(URL); pg.wait_for_timeout(1500); return pg
    def mxtext(pg): return pg.evaluate("(document.querySelector('#mx')&&!document.querySelector('#mx').hidden)?document.querySelector('#mx .mxin').innerText:''")
    def close(pg): pg.evaluate("var c=document.querySelector('#mxClose');if(c&&!document.querySelector('#mx').hidden)c.click()")
    setmode('ok')
    # 1 load
    pg=newpage(); lt=pg.evaluate('window.__lt'); ok('caricamento senza errori',not pg._errs,pg._errs); ok('nessun blocco >800ms al caricamento (CPU telefono x4)',max(lt or [0])<800,'max %dms'%max(lt or [0]))
    ok('Dove vuoto all\'inizio',pg.input_value('#where')=='')
    # 2 suggestions
    pg.focus('#where'); pg.wait_for_timeout(1200); t=time.time(); pg.type('#where','mont',delay=60); pg.wait_for_timeout(500)
    n=pg.evaluate("document.querySelectorAll('#whereSug [data-wn]').length"); ok('suggerimenti comuni (max 8)',0<n<=8,n)
    lt=pg.evaluate('window.__lt.splice(0)'); ok('scrivere nel Dove non blocca (>300ms)',max(lt[-5:] or [0])<300,lt[-5:])
    pg.fill('#where',''); pg.type('#where','montereale',delay=40); pg.wait_for_timeout(400)
    s=pg.evaluate("[...document.querySelectorAll('#whereSug [data-wn]')].map(b=>b.textContent)"); ok('trova Montereale (AQ)','Montereale (AQ)' in s,s)
    if s: pg.click('#whereSug [data-wn]')
    pg.click('#qGo'); pg.wait_for_timeout(1500); tx=mxtext(pg); ok('match a Montereale',('Montereale' in tx),tx[:80].replace('\n',' '))
    ok('mappa NON caricata finché non la chiedi',pg.evaluate("!document.querySelector('#mxs22')"))
    ok('suggerimento web mostrato come match','IL TUO MATCH' in tx.upper())
    ok('struttura troppo cara scartata','Troppo cara' not in tx)
    ok('nessun XSS dal web',pg.evaluate('!window.__x'))
    pg.click('#mxmapGo'); pg.wait_for_timeout(500); ok('mappa caricata 1 volta su richiesta',pg.evaluate("document.querySelectorAll('#mxs22').length")==1)
    src1=pg.evaluate("document.querySelector('#mxs22').src")
    pg.click('#mxwNext'); pg.wait_for_timeout(300); pg.click('#mxwPrev'); pg.wait_for_timeout(300)
    ok('sfogliare non ricarica la mappa',pg.evaluate("document.querySelector('#mxs22').src")==src1)
    pg.click('[data-mxmap]'); pg.wait_for_timeout(300); src2=pg.evaluate("document.querySelector('#mxs22').src")
    ok('«Prezzi sulla mappa» cerca per nome',('address=' in src2) and 'Lilla' in src2, src2[-90:])
    close(pg); ok('nessun errore (flusso Dove)',not pg._errs,pg._errs)
    # 3 surprise
    pg=newpage(); pg.click('#qGo'); pg.wait_for_timeout(1200); tx=mxtext(pg); ok('Dove vuoto → meta a sorpresa',tx!='' and pg.input_value('#where')!='',pg.input_value('#where'))
    # 4 fuzz chat locale (senza AI: file://)
    pgf=b.new_context(**p.devices['iPhone 13']).new_page(); errs=[]; pgf.on('pageerror',lambda e:errs.append(str(e)[:150]))
    pgf.goto('file:///home/claude/giusto/public/index.html'); pgf.wait_for_timeout(1200)
    for w in WEIRD:
        pgf.fill('#free',w); pgf.click('#parseBtn'); pgf.wait_for_timeout(150); pgf.evaluate("var c=document.querySelector('#mxClose');if(c)c.click()")
    ok('chat senza AI: 30 frasi strane senza errori',not errs,errs[:3]); ok('nessun XSS dalla chat',pgf.evaluate('!window.__x'))
    def probe(txt):
        pgf.fill('#free',txt); pgf.click('#parseBtn'); pgf.wait_for_timeout(200); t=pgf.evaluate("document.querySelector('#mx .mxctx')?document.querySelector('#mx .mxctx').innerText:''"); pgf.evaluate("var c=document.querySelector('#mxClose');if(c)c.click()"); return t.replace('\n',' | ')
    t=probe('ricominciamo da capo. io e il mio bassotto a Roma'); ok('«io e il mio bassotto» = 1 ospite + animali',('1 ospite' in t) and ('animali' in t.lower()),t)
    t=probe('ricominciamo da capo. Napoli, lontano dal centro'); ok('«lontano dal centro» non diventa centro','centro' not in t.lower().replace('napoli',''),t)
    t=probe('ricominciamo da capo. siamo 10 persone a Firenze'); ok('«siamo 10 persone» = 10 ospiti','10 ospiti' in t,t)
    t=probe('ricominciamo da capo. Ad agosto a Lecce'); ok('«agosto» non è un luogo','Agosto' not in t,t)
    # 5 stress
    pg=newpage(); pg.fill('#where','Roma'); pg.dispatch_event('#where','change')
    n0=pg.evaluate("document.getElementsByTagName('*').length")
    for i in range(25):
        pg.click('#webBtn'); pg.wait_for_timeout(60); close(pg)
    for i in range(25):
        pg.click('#qGo'); pg.wait_for_timeout(40); close(pg)
    pg.wait_for_timeout(1500); n1=pg.evaluate("document.getElementsByTagName('*').length")
    ok('50 aperture/chiusure veloci senza errori',not pg._errs,pg._errs[:3]); ok('niente crescita di elementi nella pagina',n1-n0<400,(n0,n1))
    ok('al massimo 1 mappa caricata',pg.evaluate("document.querySelectorAll('iframe[src]').length")<=1,pg.evaluate("document.querySelectorAll('iframe[src]').length"))
    # 6 API in errore
    for m,lab in [('err','server in errore'),('garbage','risposta non valida'),('badai','AI risponde senza JSON'),('empty','web senza risultati')]:
        setmode(m); pg=newpage(); pg.fill('#where','Lecce'); pg.dispatch_event('#where','change'); pg.fill('#free','b&b con cani sotto 40 euro'); pg.click('#webBtn'); pg.wait_for_timeout(4000)
        tx=mxtext(pg); okk=(not pg._errs) and tx!='' and 'Sto cercando' not in tx and pg.evaluate("!document.querySelector('#parseBtn').disabled")
        ok('se '+lab+' l\'app non resta bloccata',okk,(pg._errs[:2],tx[:60].replace('\n',' ')))
    setmode('slow'); pg=newpage(); pg.fill('#where','Bari'); pg.dispatch_event('#where','change'); pg.click('#webBtn'); pg.wait_for_timeout(800)
    tx=mxtext(pg); ok('ricerca lenta: mostra «sto cercando»','cercando' in tx.lower()); pg.wait_for_timeout(14000); tx=mxtext(pg); ok('ricerca lenta: poi arriva il risultato','sto cercando il tuo match' not in tx.lower() and 'Lilla' in tx,tx[:60])
    setmode('ok')
    # 7 layout
    for dev in ['iPhone SE','iPhone 13','Pixel 7','iPad Mini',None]:
        pg=newpage(dev,0); ov=pg.evaluate("document.documentElement.scrollWidth-document.documentElement.clientWidth")
        pg.click('#qGo'); pg.wait_for_timeout(800); ov2=pg.evaluate("document.documentElement.scrollWidth-document.documentElement.clientWidth")
        mx=pg.evaluate("(()=>{var m=document.querySelector('#mx .mxin');return m?m.scrollWidth-m.clientWidth:0})()")
        ok('layout '+(dev or 'desktop')+': niente scorrimento orizzontale',ov<=1 and ov2<=1 and mx<=1,(ov,ov2,mx))
    # 8 host side: tocca tutti i pulsanti
    pg=newpage(None,0); pg.click('#segH'); pg.wait_for_timeout(500)
    btns=pg.evaluate("[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&!b.closest('#mx')).length")
    clicked=0
    for i in range(min(btns,80)):
        try:
            pg.evaluate("i=>{var L=[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&!b.closest('#mx'));if(L[i])L[i].click()}",i); clicked+=1; pg.wait_for_timeout(40)
            pg.keyboard.press('Escape')
        except Exception as e: pass
    ok('vista host: %d pulsanti toccati senza errori'%clicked,not pg._errs,pg._errs[:3])
    pg=newpage(None,0)
    btns=pg.evaluate("[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&!b.closest('#mx')).length")
    for i in range(min(btns,120)):
        pg.evaluate("i=>{var L=[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&!b.closest('#mx')&&b.id!=='micBtn');if(L[i])L[i].click()}",i); pg.wait_for_timeout(30); pg.keyboard.press('Escape')
    ok('vista ospite: %d pulsanti toccati senza errori'%btns,not pg._errs,pg._errs[:3])
    b.close()
f=[r for r in R if not r[1]]; print('\nRISULTATO: %d test, %d falliti'%(len(R),len(f)))
# --- nuovi test
with sync_playwright() as p:
    b=p.chromium.launch(); R2=[]
    ctx=b.new_context(**p.devices['iPhone 13']); pg=ctx.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)[:200]))
    pg.route('https://picsum.photos/**',lambda r:r.fulfill(path='/tmp/two.png',content_type='image/png'))
    setmode('ok'); pg.goto(URL); pg.wait_for_timeout(1500)
    ok('all\'avvio nessuna città preimpostata',pg.input_value('#where')=='' and 'Castelli' not in pg.evaluate("document.querySelector('#chat')?document.querySelector('#chat').innerText:document.body.innerText.slice(0,0)"))
    pg.fill('#where','Montereale (AQ)'); pg.dispatch_event('#where','change'); pg.click('#webBtn'); pg.wait_for_timeout(700)
    tx=pg.evaluate("document.querySelector('#mx .mxin').innerText"); ok('effetto «Ho trovato Giusto per te!»','Ho trovato Giusto per te' in tx)
    ok('immagine della struttura visibile',pg.evaluate("!!document.querySelector('.mxwimg img')"))
    ok('fonte indicata sotto','Trovata cercando su tutto il web' in tx)
    ok('nessun budget inventato (niente «fino a»)','fino a' not in pg.evaluate("document.querySelector('#mx .mxctx').innerText"))
    pg.wait_for_timeout(1800); pg.click('#mxwNext'); pg.wait_for_timeout(300); ok('l\'effetto non si ripete sfogliando','Ho trovato Giusto' not in pg.evaluate("document.querySelector('#mx .mxin').innerText"))
    pg.evaluate("document.querySelector('#mxClose').click()")
    setmode('empty'); pg.fill('#where','Lecce'); pg.dispatch_event('#where','change'); pg.fill('#free','b&b con cani'); pg.click('#webBtn'); pg.wait_for_timeout(2500)
    tx=pg.evaluate("document.querySelector('#mx .mxin').innerText"); ok('se Tavily non trova, propone l\'AI','Hotel Conosciuto' in tx and 'Suggerita dall' in tx, tx[:200].replace('\n',' '))
    ok('struttura senza link → tasto «Cercala»',pg.evaluate("[...document.querySelectorAll('.mxwacts a')].some(a=>a.href.includes('google.com/search'))"))
    pg.evaluate("document.querySelector('#mxClose').click()"); setmode('empty')
    pg.fill('#free','ricominciamo da capo. a Castel Gandolfo con il cane, parete lilla'); pg.click('#webBtn'); pg.wait_for_timeout(2500)
    tx=pg.evaluate("document.querySelector('#mx .mxin').innerText"); ok('risposta negativa → match più affine su Giusto (Pio XI)','Pio XI' in tx and 'Cosa cambia' in tx, tx[:300].replace('\n',' '))
    pgf=b.new_context(**p.devices['iPhone 13']).new_page(); pgf.goto('file:///home/claude/giusto/public/index.html'); pgf.wait_for_timeout(1000)
    for t in ['a Roma con il cane sotto 50 euro, vicino al Colosseo','a Roma con giardino']:
        pgf.fill('#free',t); pgf.click('#parseBtn'); pgf.wait_for_timeout(300); c=pgf.evaluate("document.querySelector('#mx .mxctx').innerText").replace('\n',' | '); pgf.evaluate("document.querySelector('#mxClose').click()")
    ok('nuova richiesta in chat cancella i filtri vecchi','animali' not in c.lower() and 'fino a' not in c and 'giardino' in c.lower(),c)
    ok('nessun errore nei nuovi flussi',not errs,errs[:3]); setmode('ok'); b.close()
f=[r for r in R if not r[1]]; print('\nTOTALE: %d test, %d falliti'%(len(R),len(f)))
