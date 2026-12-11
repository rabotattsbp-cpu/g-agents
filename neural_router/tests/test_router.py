import concurrent.futures, dataclasses, json, os, tempfile, threading, unittest, urllib.request, urllib.error
from unittest.mock import patch, MagicMock
from http.server import ThreadingHTTPServer
from router import Router, Ledger, QWEN, GEMMA, RouterError, UpstreamError, http_transport, NoRedirect
from server import handler

ENV={QWEN.key_env:'test-q',QWEN.enable_env:'1',GEMMA.key_env:'test-g',GEMMA.enable_env:'1'}
REQ={'project':'Anatomy Engine','task':'geometry','prompt':'Compute mesh volume','data_class':'synthetic'}
def answer(cost=0,tokens=12):
    return {'model':GEMMA.model,'choices':[{'message':{'content':'technical answer'},'finish_reason':'stop'}],'usage':{'total_tokens':tokens,'cost':cost}}

class Suite(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.path=os.path.join(self.tmp.name,'quota.sqlite3'); self.now=200000.; self.clock=lambda:self.now
        self.ledger=Ledger(self.path,self.clock); self.calls=[]
        self.router=Router(self.ledger,ENV,self.transport)
    def transport(self,p,k,b): self.calls.append((p,k,b)); return dict(answer(),model=p.model)
    def error(self,code,req=None,router=None):
        with self.assertRaises(RouterError) as cm: (router or self.router).route(REQ if req is None else req)
        self.assertEqual(cm.exception.code,code)
    def test_code_qwen(self):
        self.assertEqual(self.router.route(REQ)['model'],QWEN.model)
        self.assertEqual(self.calls[0][2]['max_completion_tokens'],512)
    def test_review_gemma(self):
        self.assertEqual(self.router.route(dict(REQ,task='review'))['model'],GEMMA.model)
        body=self.calls[0][2]; self.assertTrue(body['model'].endswith(':free')); self.assertFalse(body['provider']['allow_fallbacks'])
        self.assertTrue(all(v==0 for v in body['provider']['max_price'].values())); self.assertNotIn('models',body)
    def test_no_keys(self):
        self.error('no_free_route_available',router=Router(self.ledger,{},self.transport)); self.assertEqual(self.calls,[])
    def test_paid_account_unconfirmed(self):
        self.error('no_free_route_available',router=Router(self.ledger,{QWEN.key_env:'test-q',QWEN.enable_env:'0'},self.transport)); self.assertEqual(self.calls,[])
    def test_private_denied(self): self.error('private_data_blocked',dict(REQ,data_class='private')); self.assertFalse(self.calls)
    def test_data_class_missing(self): self.error('private_data_blocked',{k:v for k,v in REQ.items() if k!='data_class'})
    def test_secret_denied(self): self.error('suspected_secret',dict(REQ,prompt='api_key = secretvalue12345')); self.assertFalse(self.calls)
    def test_model_injection(self): self.error('invalid_request',dict(REQ,model='paid/model'))
    def test_invalid_project(self): self.error('invalid_project_or_task',dict(REQ,project=[]))
    def test_invalid_task(self): self.error('invalid_project_or_task',dict(REQ,task='anything'))
    def test_invalid_cap(self):
        for value in (0,2049,True,'100'): self.error('invalid_output_limit',dict(REQ,max_output_tokens=value))
    def test_long_prompt(self): self.error('request_too_large_for_free_quota',dict(REQ,prompt='x'*9000))
    def test_unicode(self): self.error('invalid_prompt',dict(REQ,prompt='\ud800'))
    def test_fallback_429(self):
        def transport(p,k,b):
            if p==QWEN: raise UpstreamError(429,120)
            return answer()
        router=Router(self.ledger,ENV,transport); res=router.route(REQ)
        self.assertEqual(res['attempted'],['groq','openrouter']); self.assertTrue(router.status()['providers']['groq']['blocked'])
        self.assertEqual(router.route(REQ)['attempted'],['openrouter'])
    def test_fallback_503(self):
        def transport(p,k,b):
            if p==QWEN: raise UpstreamError(503)
            return answer()
        self.assertEqual(Router(self.ledger,ENV,transport).route(REQ)['provider'],'openrouter')
    def test_auth_block(self):
        def transport(p,k,b): raise UpstreamError(401)
        r=Router(self.ledger,ENV,transport); self.error('no_free_route_available',router=r)
        self.assertTrue(all(x['blocked'] for x in r.status()['providers'].values() if x['enabled']))
    def test_nonzero_cost_stop(self):
        r=Router(self.ledger,ENV,lambda *a:answer(cost=.01)); self.error('budget_guard_triggered',dict(REQ,task='review'),r)
        self.assertTrue(r.status()['providers']['openrouter']['blocked'])
        self.assertEqual(r.status()['providers']['groq']['day']['requests'],0)
    def test_unreported_cost_stop(self):
        data=answer(); del data['usage']['cost']; r=Router(self.ledger,ENV,lambda *a:data)
        self.error('budget_guard_triggered',dict(REQ,task='review'),r)
    def test_model_mismatch_stop(self):
        data=answer(); data['model']='paid/model'
        r=Router(self.ledger,ENV,lambda *a:data)
        self.error('budget_guard_triggered',dict(REQ,task='review'),r)
        self.assertTrue(r.status()['providers']['openrouter']['blocked'])
    def test_cooldown_expires(self):
        self.ledger.block(QWEN,60,'test'); self.assertIsNone(self.ledger.reserve(QWEN,1))
        self.now+=61; self.assertIsNotNone(self.ledger.reserve(QWEN,1))
    def test_malformed_fallback(self):
        r=Router(self.ledger,ENV,lambda p,*a:[] if p==QWEN else answer())
        self.assertEqual(r.route(REQ)['provider'],'openrouter')
    def test_quota_minute(self):
        for _ in range(QWEN.rpm): self.assertIsNotNone(self.ledger.reserve(QWEN,1))
        self.assertIsNone(self.ledger.reserve(QWEN,1)); self.now+=61; self.assertIsNotNone(self.ledger.reserve(QWEN,1))
    def test_quota_day(self):
        p=dataclasses.replace(QWEN,rpm=2,rpd=2)
        for _ in range(2): self.assertIsNotNone(self.ledger.reserve(p,1))
        self.now+=61; self.assertIsNone(self.ledger.reserve(p,1)); self.now+=86400; self.assertIsNotNone(self.ledger.reserve(p,1))
    def test_tokens_limit(self):
        self.assertIsNotNone(self.ledger.reserve(QWEN,6999)); self.assertIsNone(self.ledger.reserve(QWEN,2))
    def test_tokens_day(self):
        p=dataclasses.replace(QWEN,tpd=100,tpm=100)
        self.assertIsNotNone(self.ledger.reserve(p,80)); self.now+=61; self.assertIsNone(self.ledger.reserve(p,21))
    def test_persistence(self):
        self.router.route(REQ); other=Ledger(self.path,self.clock)
        self.assertEqual(other.status()['groq']['day'],{'requests':1,'tokens_accounted':12})
    def test_concurrency(self):
        p=dataclasses.replace(QWEN,rpm=5)
        with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool: ids=list(pool.map(lambda _:self.ledger.reserve(p,1),range(30)))
        self.assertEqual(sum(x is not None for x in ids),5)
    def test_overrun(self):
        rid=self.ledger.reserve(QWEN,10); self.ledger.settle(QWEN,rid,20)
        self.assertTrue(self.ledger.status()['groq']['blocked']); self.assertIsNone(self.ledger.reserve(QWEN,1))
    def test_unknown_usage_retains_reservation(self):
        rid=self.ledger.reserve(QWEN,99); self.ledger.settle(QWEN,rid,None)
        self.assertEqual(self.ledger.status()['groq']['day']['tokens_accounted'],99)
    def test_crash_reservation_persists(self):
        self.ledger.reserve(QWEN,100); self.assertEqual(Ledger(self.path,self.clock).status()['groq']['day']['tokens_accounted'],100)
    def test_quota_fallback(self):
        self.ledger.reserve(QWEN,QWEN.tpm); self.assertEqual(self.router.route(REQ)['provider'],'openrouter')
    def test_status_no_secrets(self):
        self.assertNotIn('test-q',json.dumps(self.router.status())); self.assertEqual(self.router.status()['budget_usd'],0)
    def test_transport_https_and_redirect(self):
        response=MagicMock(); response.__enter__.return_value.read.return_value=json.dumps(answer()).encode()
        opener=MagicMock(); opener.open.return_value=response
        with patch('urllib.request.build_opener',return_value=opener) as build:
            self.assertEqual(http_transport(QWEN,'test',{'model':QWEN.model}),answer())
            self.assertIsInstance(build.call_args.args[0],NoRedirect)
            req=opener.open.call_args.args[0]; self.assertEqual(req.full_url,QWEN.url); self.assertEqual(req.get_header('Authorization'),'Bearer test')
    def test_http_real_local(self):
        token='z'*32; server=ThreadingHTTPServer(('127.0.0.1',0),handler(self.router,token)); thread=threading.Thread(target=server.serve_forever,daemon=True); thread.start()
        try:
            url=f'http://127.0.0.1:{server.server_port}'
            with self.assertRaises(urllib.error.HTTPError) as e: urllib.request.urlopen(url+'/v1/status')
            self.assertEqual(e.exception.code,401)
            req=urllib.request.Request(url+'/v1/route',data=json.dumps(REQ).encode(),headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'})
            with urllib.request.urlopen(req) as r: self.assertEqual(json.load(r)['provider'],'groq')
        finally: server.shutdown(); server.server_close(); thread.join()

if __name__=='__main__': unittest.main()
