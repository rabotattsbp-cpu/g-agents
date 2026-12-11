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

    def test_accounting_rejects_missing_zero_and_unrepresentable_usage(self):
        for usage in (None,0,-1,True,'20',10**100,4001):
            with self.subTest(usage=usage):
                ledger=Ledger(Path(self.tmp.name)/('quota-'+str(usage)+'.db'))
                def transport(p,k,payload):
                    self.calls.append(p.name)
                    return {'model':p.model,'choices':[{'message':{'content':'24'},'finish_reason':'stop'}],'usage':{'total_tokens':usage}}
                r=Router(ledger,self.env,transport)
                before=len(self.calls)
                with self.assertRaisesRegex(RouterError,'budget_guard_triggered'):r.route(self.req)
                self.assertEqual(self.calls[before:],[OVH.name])
                self.assertTrue(r.status()['providers'][OVH.name]['blocked'])
                self.assertGreater(r.status()['providers'][OVH.name]['day']['tokens_accounted'],0)
                with self.assertRaisesRegex(RouterError,'no_free_route_available'):r.route(self.req)
                self.assertEqual(self.calls[before:],[OVH.name])
    def test_probe_evidence_needs_verified_accounting_and_correct_answer(self):
        from live_probe import verify_probe_evidence
        from copy import deepcopy
        r=Router(self.ledger,{OVH.enable_env:'1'},self.transport)
        result=r.route(self.req); state=r.status()
        self.assertTrue(verify_probe_evidence(result,state))
        for bad in (dict(result,text='25'),dict(result,truncated=True),dict(result,attempted=[QWEN.name,OVH.name])):
            self.assertFalse(verify_probe_evidence(bad,state))
        for name,field,value in ((OVH.name,'blocked',True),(QWEN.name,'enabled',True)):
            bad=deepcopy(state);bad['providers'][name][field]=value
            self.assertFalse(verify_probe_evidence(result,bad))
        bad=deepcopy(state);bad['providers'][OVH.name]['day']['tokens_accounted']=49
        self.assertFalse(verify_probe_evidence(result,bad))

    def test_huge_usage_cannot_overflow_ledger_with_prior_requests(self):
        now=[200000.0]
        ledger=Ledger(Path(self.tmp.name)/'boundary.db',lambda:now[0])
        r=Router(ledger,{OVH.enable_env:'1'},self.transport)
        self.assertEqual(r.route(self.req)['usage_tokens'],50)
        now[0]+=61
        def malicious(p,k,payload):
            return {'model':p.model,'choices':[{'message':{'content':'24'},'finish_reason':'stop'}],
                    'usage':{'total_tokens':2**63-1}}
        r=Router(ledger,{OVH.enable_env:'1'},malicious)
        with self.assertRaisesRegex(RouterError,'budget_guard_triggered'):r.route(self.req)
        s=r.status()['providers'][OVH.name]
        self.assertEqual(s['day']['requests'],2)
        self.assertGreater(s['day']['tokens_accounted'],50)
        self.assertLessEqual(s['day']['tokens_accounted'],OVH.tpd)
        self.assertTrue(s['blocked'])
        self.assertEqual(s['block_reason'],'token_estimate_exceeded')
        self.assertIsNone(ledger.reserve(OVH,1))
    def test_direct_settlement_rejects_impossible_values_atomically(self):
        rid=self.ledger.reserve(OVH,100)
        self.assertIsNotNone(rid)
        self.ledger.settle(OVH,rid,2**63-1,status='usage_unverified')
        s=self.ledger.status()[OVH.name]
        self.assertEqual(s['day']['tokens_accounted'],100)
        self.assertTrue(s['blocked'])
        self.assertIsNone(self.ledger.reserve(OVH,1))
