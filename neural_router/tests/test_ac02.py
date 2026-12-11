import tempfile,unittest
from pathlib import Path
from router import Router,Ledger,RouterError,QWEN,GEMMA,OVH

class AnonymousGateTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.calls=[];self.ledger=Ledger(Path(self.tmp.name)/'quota.db')
        self.env={QWEN.enable_env:'1',QWEN.key_env:'test',GEMMA.enable_env:'1',GEMMA.key_env:'test',OVH.enable_env:'1'}
        self.req={'project':'G AI','task':'math','prompt':'2*3*4','data_class':'synthetic','anonymous_only':True,'max_output_tokens':512}
    def transport(self,p,k,payload):
        self.calls.append((p.name,k));return {'model':p.model,'choices':[{'message':{'content':'24'},'finish_reason':'stop'}],'usage':{'total_tokens':50,'cost':0}}
    def router(self):return Router(self.ledger,self.env,self.transport)
    def test_explicit_gate_only_anonymous_even_with_keys(self):
        self.assertEqual(self.router().route(self.req)['provider'],OVH.name);self.assertEqual(self.calls,[(OVH.name,'')])
    def test_unavailable_anonymous_does_not_fallback(self):
        del self.env[OVH.enable_env]
        with self.assertRaisesRegex(RouterError,'no_free_route_available'):self.router().route(self.req)
        self.assertEqual(self.calls,[])
    def test_public_and_non_boolean_denied(self):
        for r in (dict(self.req,data_class='public'),dict(self.req,anonymous_only='true'),dict(self.req,anonymous_only=1)):
            with self.assertRaises(RouterError):self.router().route(r)
        self.assertEqual(self.calls,[])
