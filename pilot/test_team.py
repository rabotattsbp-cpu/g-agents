import json,tempfile,unittest
from pathlib import Path
from . import team

class TeamTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)/"team"
        self.calls=[]
        self.logs=[]
        self.proposals={"mapping":{"expression":'s.toLocaleLowerCase("ru").replaceAll("ё","е")'},"time_search":{"first":"start","second":"end"}}
    def infer(self,task,path):
        self.calls.append(("infer",task))
        path.write_text(json.dumps(self.proposals[task]))
    def review(self,path,task):
        self.calls.append(("review",task))
        p=team.read_proposal(path,task)
        n,m=team.COUNTS[task]
        return {"task":task,"actor":team.ROLES[task],"reviewer":"inspector","proposal_sha256":team.digest(p),
                "checks":n,"review_checks":m,"original_unchanged":True,"archive_unchanged":True,"candidate_sha256":"a"*64}
    def run_team(self,review=None,infer=None):
        return team.execute(self.root,infer or self.infer,review or self.review,self.logs.append)
    def test_fixed_task_order_and_distinct_roles(self):
        r=self.run_team()
        self.assertEqual(self.calls,[("infer","mapping"),("review","mapping"),("infer","time_search"),("review","time_search"),("review","combined")])
        self.assertEqual(len({x["actor"] for x in r.values()}),3)
        self.assertEqual(team.read_proposal(self.root/"combined.json","combined"),self.proposals)
        self.assertTrue(self.logs[-1].startswith("TEAM_COMPLETE "))
        with self.assertRaises(FileExistsError):self.run_team()
    def test_missing_review_blocks_dependents(self):
        def fail(path,task):raise RuntimeError("review failed")
        with self.assertRaises(RuntimeError):self.run_team(review=fail)
        self.assertEqual(self.calls,[("infer","mapping")])
        self.assertFalse((self.root/"combined.json").exists())
    def test_forged_receipt_denied(self):
        def forge(path,task):
            r=self.review(path,task);r["actor"]="developer_time";return r
        with self.assertRaises(ValueError):self.run_team(review=forge)
        self.assertFalse((self.root/"combined.json").exists())
    def test_wrong_digest_count_or_review_role_denied(self):
        for i,(k,v) in enumerate([("proposal_sha256","b"*64),("checks",True),("review_checks",0),("reviewer","developer_text"),("candidate_sha256","x"),("archive_unchanged",False),("releaseAllowed",True)]):
            self.root=Path(self.tmp.name)/("bad"+str(i))
            def forge(path,task):
                r=self.review(path,task);r[k]=v;return r
            with self.assertRaises(ValueError):self.run_team(review=forge)
    def test_model_cannot_supply_grant_or_role(self):
        def attack(task,path):path.write_text(json.dumps({**self.proposals[task],"actor":"inspector","approved":True}))
        with self.assertRaises(ValueError):self.run_team(infer=attack)
        self.assertEqual(self.calls,[])
    def test_mutated_proposal_rejected(self):
        def mutate(path,task):
            r=self.review(path,task);path.write_text(json.dumps({"expression":'s.toLocaleLowerCase("ru").replace(/ё/g,"е")'}));return r
        with self.assertRaises(ValueError):self.run_team(review=mutate)
    def test_second_failure_no_combination(self):
        def fail(path,task):
            if task=="time_search":raise RuntimeError("second failed")
            return self.review(path,task)
        with self.assertRaises(RuntimeError):self.run_team(review=fail)
        self.assertFalse((self.root/"combined.json").exists())
    def test_bounded_input_and_duplicate_keys(self):
        p=Path(self.tmp.name)/"input"
        for raw in ('x'*4097,'{"expression":"x","expression":"y"}','null'):
            p.write_text(raw)
            with self.assertRaises(ValueError):team.read_proposal(p,"mapping")
