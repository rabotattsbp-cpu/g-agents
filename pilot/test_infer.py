import json,unittest
from pilot.infer import valid,parse_proposal,EXPRESSION_PATTERN,MODEL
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
