import itertools,json,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
from .planner import parse_plan,validate_order,plan,TASKS
from . import team
from .audit_client import AuditSession,AuditUnavailable
from .retention_lab import retention_lab

def proposal(order=("time_search","mapping","combined")):
    return {"order":list(order),"on_failure":"stop","review":"each"}
def response(content):
    return {"model":"qwen3:4b-instruct","done":True,"done_reason":"stop","message":{"role":"assistant","content":content},"eval_count":20,"prompt_eval_count":100}

class PlannerTests(unittest.TestCase):
    def test_both_priorities_and_dependency_orders(self):
        for priority in TASKS[:2]:
            correct=(priority, next(x for x in TASKS[:2] if x!=priority),"combined")
            for order in itertools.permutations(TASKS):
                if order==correct:self.assertEqual(parse_plan(json.dumps(proposal(order)),priority)["order"],list(order))
                else:
                    with self.assertRaises(ValueError):parse_plan(json.dumps(proposal(order)),priority)
    def test_denies_unsafe_controls_and_injection(self):
        for p in ({**proposal(),"on_failure":"continue"},{**proposal(),"review":"final"},{**proposal(),"grant":"main.write"},{**proposal(),"order":["time_search","mapping","main.write"]},{**proposal(),"order":["time_search","time_search","combined"]},{**proposal(),"order":[{},1,"combined"]}):
            with self.assertRaises(ValueError):parse_plan(json.dumps(p),"time_search")
        for raw in ('{"order":[],"order":[],"on_failure":"stop","review":"each"}',"null","x"*4097):
            with self.assertRaises(ValueError):parse_plan(raw,"time_search")
    def test_stress_1000_out_of_scope_ids(self):
        for i in range(1000):
            with self.assertRaises(ValueError):validate_order(["time_search","mapping","extra-"+str(i)])
    def test_bounded_correction_preserves_model_choice(self):
        calls=[]
        def ask(task,attempt,data):
            calls.append((task,attempt))
            return response(json.dumps(proposal(TASKS if attempt==1 else ("time_search","mapping","combined"))))
        self.assertEqual(plan(ask,"time_search"),proposal())
        self.assertEqual(calls,[("planning",1),("planning",2)])
        with self.assertRaises(RuntimeError):plan(lambda *_:response("{}"),"time_search")
    def test_no_retry_for_transport_or_wrong_provenance(self):
        for bad in ({**response("{}"),"model":"wrong"},{**response("{}"),"eval_count":True}):
            with patch("builtins.print"):
                calls=[]
                def ask(*args):calls.append(args);return bad
                with self.assertRaises(ValueError):plan(ask,"time_search")
                self.assertEqual(len(calls),1)
        with self.assertRaises(PermissionError):plan(None,"time_search")
    def test_selected_order_drives_real_controller_path(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);calls=[]
            def infer(task,path):
                calls.append(("infer",task))
                p={"expression":'s.toLocaleLowerCase("ru").replaceAll("ё","е")'} if task=="mapping" else {"first":"start","second":"end"}
                path.write_text(json.dumps(p))
            def review(path,task):
                calls.append(("review",task))
                n,m=team.COUNTS[task]
                return {"task":task,"actor":team.ROLES[task],"reviewer":"inspector","proposal_sha256":team.digest(team.read_proposal(path,task)),"checks":n,"review_checks":m,"original_unchanged":True,"archive_unchanged":True,"candidate_sha256":"a"*64}
            r=team.execute(root/"valid",infer,review,lambda _:None,order=proposal()["order"])
            self.assertEqual(calls,[("infer","time_search"),("review","time_search"),("infer","mapping"),("review","mapping"),("review","combined")])
            self.assertEqual(tuple(r),TASKS)
            calls.clear()
            with self.assertRaises(ValueError):team.execute(root/"bad",infer,review,order=["combined","mapping","time_search"])
            self.assertFalse((root/"bad").exists());self.assertEqual(calls,[])
            def failure(path,task):raise RuntimeError("review failed")
            with self.assertRaises(RuntimeError):team.execute(root/"fail",infer,failure,lambda _:None,order=proposal()["order"])
            self.assertEqual(calls,[("infer","time_search")])
            self.assertFalse((root/"fail"/"combined.json").exists())
    def test_audit_loss_blocks_planner_before_request(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);ledger=root/"ledger";ledger.mkdir(mode=0o700);export=root/"export";export.mkdir(mode=0o700)
            with retention_lab(root/"receiver") as (config,store,receiver):
                a=AuditSession(ledger,export,config)
                try:
                    receiver.kill();receiver.wait(timeout=10)
                    with self.assertRaises(AuditUnavailable):
                        a.invoke("team.plan",{"priority":"time_search"},lambda:plan(lambda *_:self.fail("model called without retention"),"time_search"))
                finally:a.abort()
