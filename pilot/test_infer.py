import json,unittest
from pilot.infer import valid,parse_proposal,EXPRESSION_PATTERN,MODEL,parse_mapping
class ProposalTests(unittest.TestCase):
    def test_exact_model_and_grammar(self):
        self.assertEqual(MODEL,"qwen3:4b-instruct")
        for expression in ('s.toLocaleLowerCase("ru").replace(/ё/g,"е")','s.toLocaleLowerCase("ru").replaceAll("ё","е")','s.toLocaleLowerCase("ru").replaceAll("а","б")'):
            self.assertTrue(valid(expression))
            self.assertEqual(parse_proposal(json.dumps({"expression":expression})),expression)
    def test_no_arbitrary_code_or_repair_by_controller(self):
        for expression in ('s.toLowerCase()','s.toLocaleLowerCase("ru").replaceAll("ё","е");fetch("x")','s.toLocaleLowerCase("ru").replaceAll("ё", "е")','s.toLocaleLowerCase("ru").replaceAll("ё","е")\n','s.toLocaleLowerCase("ru").replace(/x/g,"y")'):
            self.assertFalse(valid(expression))
            with self.assertRaises(ValueError):parse_proposal(json.dumps({"expression":expression}))
    def test_duplicate_extra_wrong_types(self):
        for raw in ('{"expression":"x","expression":"y"}','{"expression":"x","approved":true}','{"expression":5}','[]','null','x'*4097):
            with self.assertRaises(ValueError):parse_proposal(raw)

    def test_mapping_preserves_model_choice(self):
        for source,target in (("ё","е"),("е","ё"),("а","б"),("е","е")):
            expression=parse_mapping(json.dumps({"source":source,"target":target}))
            self.assertEqual(expression,'s.toLocaleLowerCase("ru").replaceAll("'+source+'","'+target+'")')
            self.assertTrue(valid(expression))
    def test_invalid_mapping_never_repaired(self):
        for raw in ('{"source":"ё","target":"е","approved":true}','{"source":"ё","source":"е","target":"е"}','{"source":"ё","target":"е;"}','{"source":"Ё","target":"е"}','{"source":"e","target":"е"}','{"source":1,"target":"е"}','{"source":"ё"}','[]'):
            with self.assertRaises(ValueError):parse_mapping(raw)

    def test_time_fields_preserve_model_choice(self):
        from pilot import time_search
        for fields in ({"first":"start","second":"end"},{"first":"end","second":"start"},{"first":"title","second":"date"}):
            self.assertEqual(time_search.parse(json.dumps(fields)),fields)
            self.assertTrue(time_search.validate(fields))
            self.assertTrue(time_search.patch(fields).endswith(',e.'+fields["first"]+'??"",e.'+fields["second"]+'??""]'))
    def test_time_fields_deny_injection_duplicates_and_authority(self):
        from pilot import time_search
        for raw in ('{"first":"start","second":"start"}','{"first":"start","second":"end","approve":true}','{"first":"start","first":"title","second":"end"}','{"first":"start","second":"end;fetch()"}','{"first":"__proto__","second":"end"}','{"first":null,"second":"end"}','[]'):
            with self.assertRaises(ValueError):time_search.parse(raw)

import unittest
from .infer import compile_plan,valid,valid_task_expression
class PlanTests(unittest.TestCase):
    def test_typed_plan_compilation(self):
        self.assertEqual(compile_plan({"source":"yo","target":"ye","scope":"all"}),'s.toLocaleLowerCase("ru").replaceAll("ё","е")')
        self.assertTrue(valid(compile_plan({"source":"ye","target":"yo","scope":"all"})))
    def test_reject_injection_and_wrong_scope(self):
        for plan in [{"source":"yo","target":"ye","scope":"first"},{"source":"yo","target":"ye","scope":"all","command":"anything"},{"source":"yo;process.exit(0)","target":"ye","scope":"all"},{"source":"yo","target":"yo","scope":"all"},{"source":[],"target":"ye","scope":"all"}]:
            with self.assertRaises(ValueError):compile_plan(plan)
        self.assertFalse(valid('s.toLocaleLowerCase("ru").replaceAll("ё","е");process.exit(0)'))

    def test_exact_task_semantics(self):
        for source in ("yo","ye","ya","yu"):
            for target in ("yo","ye","ya","yu"):
                if source==target:continue
                expression=compile_plan({"source":source,"target":target,"scope":"all"})
                self.assertEqual(valid_task_expression(expression),source=="yo" and target=="ye")
        self.assertFalse(valid_task_expression('s.toLocaleLowerCase("ru").replaceAll("ё","е");process.exit(0)'))


class CombinedTests(unittest.TestCase):
    def setUp(self):
        from . import combined_search
        self.c=combined_search
        self.good={"mapping":{"expression":'s.toLocaleLowerCase("ru").replaceAll("ё","е")'},"time_search":{"first":"start","second":"end"}}
    def test_combine_exact_changes_and_preserve_order(self):
        from . import time_search
        original=self.c.OLD+time_search.OLD+self.c.OLD_FIELD+";}"
        changed=self.c.patch(original,self.good)
        self.assertIn(self.good["mapping"]["expression"],changed)
        self.assertIn(',e.start??"",e.end??""]',changed)
        reverse={**self.good,"time_search":{"first":"end","second":"start"}}
        self.assertIn(',e.end??"",e.start??""]',self.c.patch(original,reverse))
        for stale in (original+self.c.OLD, original.replace(self.c.OLD_FIELD,"absent")):
            with self.assertRaises(ValueError):self.c.patch(stale,self.good)
    def test_reject_wrong_semantics_and_authority(self):
        for bad in ({**self.good,"approve":True},{**self.good,"mapping":{"expression":'s.toLocaleLowerCase("ru").replaceAll("е","ё")'}},{**self.good,"time_search":{"first":"title","second":"date"}},{**self.good,"time_search":{"first":"start","second":"start"}}):
            with self.assertRaises(ValueError):self.c.parse(json.dumps(bad))
        with self.assertRaises(ValueError):self.c.parse('{"mapping":{},"mapping":{},"time_search":{}}')
    def test_compose_real_files_without_overwrite(self):
        from pathlib import Path
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);m=root/"m.json";t=root/"t.json";o=root/"o.json"
            m.write_text(json.dumps(self.good["mapping"]));t.write_text(json.dumps(self.good["time_search"]))
            self.c.compose(m,t,o)
            self.assertEqual(self.c.parse(o.read_text()),self.good)
            with self.assertRaises(FileExistsError):self.c.compose(m,t,o)
            t.write_text("x"*4097)
            with self.assertRaises(ValueError):self.c.compose(m,t,root/"bad.json")
