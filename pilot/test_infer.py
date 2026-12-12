import unittest
from .infer import compile_plan,valid
class PlanTests(unittest.TestCase):
    def test_typed_plan_compilation(self):
        self.assertEqual(compile_plan({"source":"yo","target":"ye","scope":"all"}),'s.toLocaleLowerCase("ru").replaceAll("ё","е")')
        self.assertTrue(valid(compile_plan({"source":"ye","target":"yo","scope":"all"})))
    def test_reject_injection_and_wrong_scope(self):
        for plan in [{"source":"yo","target":"ye","scope":"first"},{"source":"yo","target":"ye","scope":"all","command":"anything"},{"source":"yo;process.exit(0)","target":"ye","scope":"all"},{"source":"yo","target":"yo","scope":"all"},{"source":[],"target":"ye","scope":"all"}]:
            with self.assertRaises(ValueError):compile_plan(plan)
        self.assertFalse(valid('s.toLocaleLowerCase("ru").replaceAll("ё","е");process.exit(0)'))
