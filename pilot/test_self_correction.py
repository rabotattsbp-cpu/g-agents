import hashlib,json,tempfile,unittest
from pathlib import Path
from . import multi_term as m,self_correction as c
from .test_multi_term import BASE,GOOD,ORIGINAL,response
BAD={"base":BASE,"plan":{**GOOD,"match":"any"}}
def observed():
    return {"kind":"repair_counterexample","probe":"missing_term","actual":["a"],"expected":[],"candidate_sha256":hashlib.sha256(m.patch(ORIGINAL,BAD).encode()).hexdigest()}
def result(v):
    return {"state":"failed","result":{"exit_code":42,"timed_out":False,"output":json.dumps(v)}}

class SelfCorrectionTests(unittest.TestCase):
    def test_exact_bound_counterexample(self):
        v=observed()
        self.assertEqual(c.counterexample(result(v),ORIGINAL,BAD),v)
        for k,bad in [("actual",[]),("expected",["a"]),("candidate_sha256","0"*64),("probe","arbitrary")]:
            with self.assertRaises(ValueError):c.counterexample(result({**v,k:bad}),ORIGINAL,BAD)
    def test_nonrepairable_failures_stop(self):
        for r in [{"state":"finished","result":{}},{"state":"failed","result":{"exit_code":1,"timed_out":False}},{"state":"failed","result":{"exit_code":42,"timed_out":True}}]:
            with self.assertRaises(ValueError):c.counterexample(r,ORIGINAL,BAD)
        r=result(observed());r["result"]["output"]+="extra"
        with self.assertRaises(ValueError):c.counterexample(r,ORIGINAL,BAD)
    def test_one_request_and_no_injected_answer(self):
        with tempfile.TemporaryDirectory() as d:
            calls=[]
            def ask(task,attempt,data):
                calls.append((task,attempt,data["messages"][-1]["content"]))
                return response(GOOD)
            path=Path(d)/"fixed.json"
            p=c.repair(path,BAD,observed(),ask)
            self.assertEqual(p,{"base":BASE,"plan":GOOD})
            self.assertEqual(len(calls),1)
            self.assertEqual(calls[0][:2],("multi_term_repair",1))
            self.assertIn("елка missing",calls[0][2])
            self.assertIn('returned event IDs ["a"], required []',calls[0][2])
            self.assertNotIn(json.dumps(GOOD),calls[0][2])
            self.assertEqual(json.loads(path.read_text()),p)
    def test_wrong_repair_not_replaced(self):
        with tempfile.TemporaryDirectory() as d:
            p=c.repair(Path(d)/"wrong.json",BAD,observed(),lambda *_:response({**GOOD,"separator":"space"}))
            self.assertEqual(p["plan"]["separator"],"space")
            self.assertIn('.split(" ")',m.patch(ORIGINAL,p))
    def test_no_retry_or_unchanged_repair(self):
        with tempfile.TemporaryDirectory() as d:
            for i,reply in enumerate((response(BAD["plan"]),response({}),{**response(GOOD),"model":"other"})):
                calls=[];path=Path(d)/str(i)
                def ask(*args):calls.append(args);return reply
                with self.assertRaises(ValueError):c.repair(path,BAD,observed(),ask)
                self.assertEqual(len(calls),1);self.assertFalse(path.exists())
    def test_forged_probe_never_calls_model(self):
        with tempfile.TemporaryDirectory() as d:
            v=observed()
            for i in range(1000):
                with self.assertRaises(ValueError):
                    c.repair(Path(d)/"p",BAD,{**v,"probe":"unknown-"+str(i)},lambda *_:self.fail("unauthorized model request"))

    def test_diagnosis_failure_is_bound_and_repairable(self):
        with tempfile.TemporaryDirectory() as d:
            for i,cause in enumerate(("category","time_fields")):
                previous={"base":BASE,"plan":{**GOOD,"cause":cause}}
                v={"kind":"repair_counterexample","probe":"diagnosis","actual":{"cause":cause,"title":["a"],"time":["a"],"combined":[]},"expected":{"title":["a"],"time":["a"],"combined":["a"]},"candidate_sha256":hashlib.sha256(m.patch(ORIGINAL,previous).encode()).hexdigest()}
                self.assertEqual(c.counterexample(result(v),ORIGINAL,previous),v)
                wrong="time_fields" if cause=="category" else "category"
                with self.assertRaises(ValueError):c.counterexample(result({**v,"actual":{**v["actual"],"cause":wrong}}),ORIGINAL,previous)
                with self.assertRaises(ValueError):c.counterexample(result({**v,"actual":{**v["actual"],"time":[]}}),ORIGINAL,previous)
                calls=[]
                def ask(task,attempt,data):
                    calls.append(data["messages"][-1]["content"])
                    return response(GOOD)
                self.assertEqual(c.repair(Path(d)/str(i),previous,v,ask),{"base":BASE,"plan":GOOD})
                self.assertEqual(len(calls),1)
                self.assertIn("query '10:00' returned ['a']",calls[0])
                self.assertNotIn(json.dumps(GOOD),calls[0])
