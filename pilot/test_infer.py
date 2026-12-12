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
