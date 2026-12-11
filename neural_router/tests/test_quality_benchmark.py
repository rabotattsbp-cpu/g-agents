import json,tempfile,unittest,urllib.error,io
from pathlib import Path
from unittest.mock import patch
from email.message import Message
from router import Router, Ledger, OVH, QWEN, RouterError, UpstreamError, retry_after_seconds, http_transport
from quality_benchmark import CASES, EXPECTED, PROMPT, score, run
class QualityTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.now=200000.;self.db=Path(self.temp.name)/'ledger.db'
        self.ledger=Ledger(self.db,lambda:self.now);self.calls=[]
    def router(self,answer=None,error=None):
        def transport(p,key,payload):
            self.calls.append((p,key,payload))
            if error: raise error
            return {'model':OVH.model,'choices':[{'message':{'content':answer if answer is not None else json.dumps(EXPECTED)},'finish_reason':'stop'}],'usage':{'total_tokens':300}}
        return Router(self.ledger,{OVH.enable_env:'1'},transport)
    def test_exact_scoring(self):
        self.assertEqual(len(CASES),12)
        self.assertTrue(all(score(json.dumps(EXPECTED)).values()))
        data=dict(EXPECTED,A01=True,T01=81)
        self.assertEqual(sum(score(json.dumps(data)).values()),10)
        for value in ('{}','[]','{"A01":1,"A01":2}',json.dumps(EXPECTED)+'x',json.dumps(dict(EXPECTED,extra=1))):
            self.assertIsNone(score(value))
    def test_single_request_and_no_answer_key(self):
        r=run(self.router())
        self.assertEqual(r['score'],12);self.assertTrue(r['evidence_verified'])
        self.assertEqual(len(self.calls),1)
        p,k,body=self.calls[0];self.assertEqual(p,OVH);self.assertEqual(k,'')
        self.assertIn(PROMPT,body['messages'][1]['content'])
        self.assertNotIn(json.dumps(EXPECTED),body['messages'][1]['content'])
        self.assertLess(len(body['messages'][1]['content'].encode())+len(body['messages'][0]['content'].encode())+512+768,OVH.tpm+1)
        self.assertEqual(run(self.router())['status'],'preflight_blocked')
        self.assertEqual(len(self.calls),1)
    def test_infrastructure_failure_not_zero_score(self):
        r=run(self.router(error=UpstreamError(429,90000)))
        self.assertIsNone(r['score']);self.assertEqual(r['status'],'unavailable')
        self.assertEqual(r['retry_after_seconds'],90000)
        self.assertEqual(run(self.router())['status'],'preflight_blocked')
        self.assertEqual(len(self.calls),1)
    def test_wrong_and_malformed_are_distinct(self):
        r=run(self.router(answer='not json'));self.assertEqual(r['status'],'invalid_format')
        self.assertTrue(r['evidence_verified']);self.assertIsNone(r['score'])
        self.now+=61
        r=run(self.router(answer=json.dumps(dict(EXPECTED,A01=99))))
        self.assertEqual(r['score'],11);self.assertEqual(r['status'],'scored')
    def test_retry_after_formats(self):
        self.assertEqual(retry_after_seconds('120'),120)
        self.assertEqual(retry_after_seconds('Thu, 01 Jan 1970 00:05:00 GMT',now=100),200)
        for x in ('-1','1.2','junk',None):self.assertEqual(retry_after_seconds(x),0)
        self.assertGreater(retry_after_seconds('9'*100),86400)
    def test_http_header_reaches_guard(self):
        h=Message();h['Retry-After']='Thu, 01 Jan 1970 00:05:00 GMT'
        with patch('router.time.time',return_value=100),patch('urllib.request.OpenerDirector.open',side_effect=urllib.error.HTTPError(OVH.url,429,'rate',h,io.BytesIO())):
            with self.assertRaises(UpstreamError) as cm:http_transport(OVH,'',{})
        self.assertEqual(cm.exception.delay,200)
    def test_persistent_rate_limit_and_longer_block(self):
        run(self.router(error=UpstreamError(429,0)))
        self.assertEqual(self.ledger.status()[OVH.name]['retry_after_seconds'],300)
        self.ledger.block(OVH,90000,'long_block');self.ledger.block(OVH,30,'short')
        other=Ledger(self.db,lambda:self.now)
        self.assertEqual(other.status()[OVH.name]['block_reason'],'long_block')
        self.now+=86401;self.assertIsNone(other.reserve(OVH,1))
        self.now+=3600;self.assertIsNotNone(other.reserve(OVH,1))
