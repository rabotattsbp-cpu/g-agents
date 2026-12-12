"""Local authenticated HTTP interface. Deploy behind a TLS reverse proxy for remote use."""
import hmac,json,os,socket
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from router import make_router,RouterError

MAX_HTTP=32_768

def handler(router,token):
    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup(); self.connection.settimeout(15)
        def log_message(self,*args): pass # no prompt, key or header logging
        def reply(self,status,data):
            raw=json.dumps(data,ensure_ascii=False).encode()
            self.send_response(status); self.send_header('Content-Type','application/json; charset=utf-8'); self.send_header('Cache-Control','no-store'); self.send_header('Content-Length',str(len(raw))); self.end_headers(); self.wfile.write(raw)
        def authorized(self):
            if not hmac.compare_digest(self.headers.get('Authorization','').encode(),('Bearer '+token).encode()):
                self.reply(401,{'error':'unauthorized'}); return False
            return True
        def do_GET(self):
            if not self.authorized(): return
            if self.path!='/v1/status': self.reply(404,{'error':'not_found'}); return
            try: self.reply(200,router.status())
            except Exception: self.reply(503,{'error':'internal_unavailable'})
        def do_POST(self):
            if not self.authorized(): return
            if self.path!='/v1/route': self.reply(404,{'error':'not_found'}); return
            try:
                n=int(self.headers.get('Content-Length','0'))
                if not 0<n<=MAX_HTTP or self.headers.get('Transfer-Encoding'): raise ValueError()
                data=json.loads(self.rfile.read(n))
            except (ValueError,UnicodeError,RecursionError,socket.timeout): self.reply(400,{'error':'invalid_body'}); return
            try: self.reply(200,router.route(data))
            except RouterError as e:
                status=503 if e.code in ('no_free_route_available','budget_guard_triggered','billing_unverified','anonymous_credentials_forbidden','missing_credentials') else 400
                self.reply(status,{'error':e.code})
            except Exception: self.reply(503,{'error':'internal_unavailable'})
    return Handler

if __name__=='__main__':
    token=os.environ.get('G_ROUTER_TOKEN','')
    if len(token)<32: raise SystemExit('Set G_ROUTER_TOKEN to a random secret of at least 32 characters')
    ThreadingHTTPServer(('127.0.0.1',int(os.environ.get('G_ROUTER_PORT','8765'))),handler(make_router(),token)).serve_forever()
