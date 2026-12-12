import json, tempfile, unittest, urllib.request
from pathlib import Path
from unittest.mock import patch, MagicMock
from router import (Router, Ledger, QWEN, GEMMA, OVH, RouterError, UpstreamError,
                    http_transport, guarded_transport, openrouter_preflight, zero)

REQ={'project':'Anatomy Engine','task':'geometry','prompt':'Compute 2*3*4','data_class':'synthetic'}
FREE={'is_free_tier':True,'limit':0,'limit_remaining':0,'is_management_key':False,
      'is_provisioning_key':False,'free_model_daily_requests':{'remaining':8}}
CAT={'data':[{'id':GEMMA.model,'pricing':{'prompt':'0','completion':'0','request':'0'}}]}
def answer(p):
    return {'model':p.model,'choices':[{'message':{'content':'24'},'finish_reason':'stop'}], 'usage':{'total_tokens':20,'cost':0}}

class AI03(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory(); self.addCleanup(t.cleanup)
        self.ledger=Ledger(Path(t.name)/'db.sqlite3'); self.calls=[]
    def transport(self,p,k,b):
        self.calls.append((p,k,b)); return answer(p)
    def denied(self,fn,code):
        with self.assertRaises(RouterError) as cm: fn()
        self.assertEqual(cm.exception.code,code)
    def test_anonymous_default_disabled(self):
        self.denied(lambda:Router(self.ledger,{},self.transport).route(REQ),'no_free_route_available'); self.assertEqual(self.calls,[])
    def test_anonymous_keyless(self):
        r=Router(self.ledger,{OVH.enable_env:'1','OVH_AI_ENDPOINTS_ACCESS_TOKEN':'do-not-send'},self.transport)
        self.assertEqual(r.route(REQ)['provider'],OVH.name)
        self.assertEqual(self.calls[0][1],''); self.assertEqual(self.calls[0][2]['max_tokens'],512)
    def test_anonymous_public_data_blocked(self):
        r=Router(self.ledger,{OVH.enable_env:'1'},self.transport)
        self.denied(lambda:r.route(dict(REQ,data_class='public')),'no_free_route_available'); self.assertFalse(self.calls)
    def test_anonymous_rate_cap(self):
        r=Router(self.ledger,{OVH.enable_env:'1'},self.transport); r.route(REQ)
        self.denied(lambda:r.route(REQ),'no_free_route_available'); self.assertEqual(len(self.calls),1)
    def test_anonymous_header_omitted(self):
        response=MagicMock(); response.__enter__.return_value.read.return_value=json.dumps(answer(OVH)).encode()
        opener=MagicMock(); opener.open.return_value=response
        with patch('urllib.request.build_opener',return_value=opener):
            http_transport(OVH,'',{'model':OVH.model})
            self.assertIsNone(opener.open.call_args.args[0].get_header('Authorization'))
    def test_anonymous_rejects_key(self):
        with patch('urllib.request.build_opener') as opener:
            self.denied(lambda:http_transport(OVH,'key',{}),'anonymous_credentials_forbidden'); opener.assert_not_called()
    def test_anonymous_fallback(self):
        def transport(p,k,b):
            if p==QWEN: raise UpstreamError(503)
            return self.transport(p,k,b)
        r=Router(self.ledger,{QWEN.enable_env:'1',QWEN.key_env:'test',OVH.enable_env:'1'},transport)
        self.assertEqual(r.route(REQ)['attempted'],['groq',OVH.name])
    def test_groq_model_mismatch_blocked(self):
        r=Router(self.ledger,{QWEN.enable_env:'1',QWEN.key_env:'test'},lambda *a:answer(GEMMA))
        self.denied(lambda:r.route(REQ),'budget_guard_triggered'); self.assertTrue(r.status()['providers']['groq']['blocked'])
    def test_anonymous_model_mismatch_blocked(self):
        r=Router(self.ledger,{OVH.enable_env:'1'},lambda *a:answer(GEMMA))
        self.denied(lambda:r.route(REQ),'budget_guard_triggered')
    def test_preflight_valid(self):
        with patch('router.read_json',side_effect=[{'data':FREE},CAT]) as read:
            openrouter_preflight('test'); self.assertEqual(read.call_count,2); self.assertEqual(len(read.call_args_list[1].args),1)
    def test_preflight_no_paid_or_uncapped_key(self):
        for fields in ({'is_free_tier':False},{'limit':None},{'limit_remaining':5},{'is_management_key':True},{'is_provisioning_key':True},{'limit':False}):
            with self.subTest(fields=fields), patch('router.read_json',return_value={'data':dict(FREE,**fields)}):
                self.denied(lambda:openrouter_preflight('test'),'billing_unverified')
    def test_preflight_no_quota(self):
        with patch('router.read_json',return_value={'data':dict(FREE,free_model_daily_requests={'remaining':0})}):
            with self.assertRaises(UpstreamError) as cm: openrouter_preflight('test')
            self.assertEqual(cm.exception.status,429)
    def test_preflight_rejects_nonzero_or_missing_price(self):
        for pricing in ({'prompt':'0','completion':'0.01'},{'prompt':'0'},{'prompt':'0','completion':'0','image':'0.01'},{'prompt':'NaN','completion':'0'}):
            with self.subTest(pricing=pricing), patch('router.read_json',side_effect=[{'data':FREE},{'data':[{'id':GEMMA.model,'pricing':pricing}]}]):
                self.denied(lambda:openrouter_preflight('test'),'billing_unverified')
    def test_preflight_denial_prevents_post(self):
        with patch('router.read_json',return_value={'data':{}}),patch('router.http_transport') as post:
            r=Router(self.ledger,{GEMMA.enable_env:'1',GEMMA.key_env:'test'})
            self.denied(lambda:r.route(dict(REQ,task='review')),'billing_unverified'); post.assert_not_called(); self.assertTrue(r.status()['providers']['openrouter']['blocked'])
    def test_preflight_success_allows_post(self):
        with patch('router.read_json',side_effect=[{'data':FREE},CAT]),patch('router.http_transport',return_value=answer(GEMMA)) as post:
            self.assertEqual(guarded_transport(GEMMA,'test',{})['model'],GEMMA.model); post.assert_called_once()
    def test_zero_strict(self):
        self.assertTrue(all(zero(v) for v in (0,0.0,'0','0.000')))
        self.assertFalse(any(zero(v) for v in (None,False,'NaN','Infinity','1','invalid',[])))
