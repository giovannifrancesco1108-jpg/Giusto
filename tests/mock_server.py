import http.server,json,os,time
os.chdir('/home/claude/giusto/public')
def mode():
    try: return open('/tmp/mockmode').read().strip()
    except: return 'ok'
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self,*a): pass
    def j(self,o,code=200):
        b=(o if isinstance(o,bytes) else json.dumps(o).encode()); self.send_response(code); self.send_header('content-type','application/json'); self.send_header('content-length',str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        if self.path.startswith('/api/config'): return self.j({'stay22':'giustoTEST','search':True})
        return super().do_GET()
    def do_POST(self):
        n=int(self.headers['content-length']); body=json.loads(self.rfile.read(n)); m=mode()
        if m=='slow': time.sleep(4)
        if m=='err': return self.j({'error':'x'},500)
        if m=='garbage': return self.j(b'<<<not json',200)
        if self.path=='/api/listings': return self.j({'id':'casa-del-lago-roma-abc123'})
        if self.path=='/api/checkout': return self.j({'error':'presto'},503)
        if self.path=='/api/websearch':
            if m=='empty': return self.j({'structures':[]})
            return self.j({'structures':[{'name':'B&B Lilla al Lago <b>x</b>','type':'B&B','url':'https://www.example.it/lilla','price':45,'cap':2,'tags':['animali'],'image':'https://picsum.photos/600/400','why':'Accetta cani <img src=x onerror=window.__x=1>','miss':None,'where':'sito ufficiale'},{'name':'Casa Due','type':'Casa','url':'https://www.example.it/2','price':None,'cap':None,'tags':[],'why':'Seconda.','miss':'Parete non confermata','where':'Booking'},{'name':'Troppo cara','type':'Hotel','url':'https://x.it','price':900,'cap':2,'why':'no','where':'Booking'}]})
        if 'Proponi fino a 4' in json.dumps(body,ensure_ascii=False): return self.j({'text':'{"structures":[{"name":"Hotel Conosciuto","type":"Hotel","why":"Te lo dico io.","miss":"Verifica i cani","where":"Booking"}]}'})
        if m=='badai': return self.j({'text':'Ecco a te: niente json qui'})
        t='{"search_query":"B&B Castel Gandolfo animali","reply":"Ok!","city":"Castel Gandolfo","profile":"solo","prios":["animali"],"extra":["parete lilla"],"budget":50,"guests":1,"near":null}'
        self.j({'text':t})
http.server.ThreadingHTTPServer(('127.0.0.1',8765),H).serve_forever()
