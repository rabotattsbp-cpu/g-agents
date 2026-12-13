import json,tempfile,unittest
from pathlib import Path
from . import multi_term as m,combined_search as c,time_search as t

BASE={"mapping":{"expression":'s.toLocaleLowerCase("ru").replaceAll("ё","е")'},"time_search":{"first":"start","second":"end"}}
GOOD={"cause":"whole_query","match":"all","separator":"whitespace"}
ORIGINAL=c.OLD+'return events.filter(e=>(category==="all"||e.category===category)&&(!q||'+t.OLD+'.some(s=>'+c.OLD_FIELD+'))).sort(order)}'
def response(p):
    return {"model":"qwen3:4b-instruct","done":True,"done_reason":"stop","message":{"role":"assistant","content":json.dumps(p)},"eval_count":20,"prompt_eval_count":200}
class MultiTermTests(unittest.TestCase):
    def test_exact_diff_and_preserve_dependencies(self):
        p={"base":BASE,"plan":GOOD}
        changed=m.patch(ORIGINAL,p)
        self.assertIn(r'.split(/\s+/).filter(Boolean)',changed)
        self.assertIn('terms.every(term=>',changed)
        self.assertIn('normalizeSearchText(s).includes(term)',changed)
        self.assertIn(',e.start??"",e.end??""]',changed)
        self.assertTrue(changed.endswith('.sort(order)}'))
        for bad in (ORIGINAL+ORIGINAL,ORIGINAL.replace(c.OLD_FIELD,"absent")):
            with self.assertRaises(ValueError):m.patch(bad,p)
    def test_wrong_model_choices_not_silently_repaired(self):
        bad={**GOOD,"match":"any","separator":"space","cause":"category"}
        p={"base":BASE,"plan":bad}
        self.assertIn('terms.some(term=>',m.patch(ORIGINAL,p))
        self.assertIn('.split(" ")',m.patch(ORIGINAL,p))
        self.assertEqual(m.parse(json.dumps(bad)),bad)
    def test_scope_and_injection_denied(self):
        for bad in ({**GOOD,"grant":"main.write"},{**GOOD,"match":"every;process.exit()"}, {**GOOD,"separator":True},{**GOOD,"cause":None}):
            with self.assertRaises(ValueError):m.parse(json.dumps(bad))
        for raw in ('{"cause":"whole_query","cause":"category","match":"all","separator":"space"}',"null","x"*4097):
            with self.assertRaises(ValueError):m.parse(raw)
        for i in range(1000):
            self.assertFalse(m.validate_plan({**GOOD,"match":"extra-"+str(i)}))
    def test_bounded_format_retry_and_actual_choice(self):
        with tempfile.TemporaryDirectory() as d:
            calls=[]
            def ask(task,attempt,data):
                calls.append((task,attempt))
                return response({} if attempt==1 else GOOD)
            path=Path(d)/"p.json"
            result=m.propose(path,BASE,ask)
            self.assertEqual(result,{"base":BASE,"plan":GOOD})
            self.assertEqual(json.loads(path.read_text()),result)
            self.assertEqual(calls,[("multi_term",1),("multi_term",2)])
            with self.assertRaises(FileExistsError):m.propose(path,BASE,lambda *_:response(GOOD))
    def test_no_fallback_or_transport_retry(self):
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/"p.json";calls=[]
            def ask(*args):calls.append(args);raise OSError("offline")
            with self.assertRaises(OSError):m.propose(path,BASE,ask)
            self.assertEqual(len(calls),1);self.assertFalse(path.exists())
            with self.assertRaises(RuntimeError):m.propose(path,BASE,lambda *_:response({}))
            self.assertFalse(path.exists())

    def test_diagnostic_prompt_has_observations_and_unambiguous_choices(self):
        with tempfile.TemporaryDirectory() as d:
            calls=[]
            def ask(task,attempt,data):
                calls.append(data["messages"][-1]["content"])
                return response({**GOOD,"cause":"category"})
            result=m.propose(Path(d)/"p.json",BASE,ask)
            self.assertEqual(result["plan"]["cause"],"category")
            self.assertEqual(len(calls),1)
            for fragment in ("query 'елка' returned event a","query '10:00' returned event a","query 'елка 10:00' returned no event","whole_query means","category means","time_fields means"):
                self.assertIn(fragment,calls[0])
            self.assertNotIn(json.dumps(GOOD),calls[0])
